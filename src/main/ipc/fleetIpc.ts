import { ipcMain } from "electron";
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { ipcChannels } from "../../shared/ipc";
import type { FleetEvent, FleetSubtask, FleetTask, FleetTeam } from "../../shared/types";
import type { FleetService } from "../fleet/FleetService";
import type { AppLogger } from "../logging/AppLogger";

export type FleetIpcDeps = {
	fleetService: FleetService;
	appLogger: AppLogger;
};

const validId = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;

/** fleet:* 域 IPC：边界校验 + 转调 FleetService（对照 automationIpc 的模式）。 */
export function registerFleetIpc(deps: FleetIpcDeps): () => void {
	const { fleetService, appLogger } = deps;

	const guard = <T>(taskId: unknown, fn: (id: string) => T): T => {
		if (!validId(taskId)) throw new Error("Valid task ID is required");
		try {
			return fn(taskId.trim());
		} catch (err) {
			void appLogger.error("fleet", "fleet IPC 调用失败", { error: err instanceof Error ? err.message : String(err) });
			throw err;
		}
	};

	ipcMain.handle(ipcChannels.fleetListTasks, async (_e, projectId?: string) => fleetService.listTasks(typeof projectId === "string" ? projectId : undefined));
	ipcMain.handle(ipcChannels.fleetGetTask, async (_e, taskId: string): Promise<FleetTask | null> => guard(taskId, (id) => fleetService.getTask(id)));
	ipcMain.handle(ipcChannels.fleetListSubtasks, async (_e, taskId: string): Promise<FleetSubtask[]> => guard(taskId, (id) => fleetService.listSubtasks(id)));
	ipcMain.handle(ipcChannels.fleetListArtifacts, async (_e, taskId: string) => guard(taskId, (id) => fleetService.listArtifacts(id)));
	ipcMain.handle(ipcChannels.fleetListEvents, async (_e, taskId: string, afterId?: number): Promise<FleetEvent[]> => guard(taskId, (id) => fleetService.listEvents(id, typeof afterId === "number" && afterId > 0 ? afterId : 0)));
	ipcMain.handle(ipcChannels.fleetListAgents, async () => fleetService.listAgents());
	ipcMain.handle(ipcChannels.fleetLeaderActivity, async () => fleetService.listLeaderActivity());
	ipcMain.handle(ipcChannels.fleetListTeams, async (): Promise<FleetTeam[]> => fleetService.listTeams());
	ipcMain.handle(ipcChannels.fleetCreateTeam, async (_e, input: { name?: string; roles?: unknown }): Promise<FleetTeam> => {
		if (!input || typeof input.name !== "string" || !input.name.trim() || input.name.length > 100) throw new Error("团队名无效");
		const roles = Array.isArray(input.roles) ? input.roles.filter((r): r is string => typeof r === "string") : [];
		if (roles.length === 0) throw new Error("团队至少一名成员");
		return fleetService.createTeam({ name: input.name, roles });
	});
	ipcMain.handle(ipcChannels.fleetUpdateTeam, async (_e, id: string, patch: { name?: string; roles?: unknown }): Promise<FleetTeam | null> => {
		if (typeof id !== "string" || !id.trim()) throw new Error("团队 id 无效");
		const clean: { name?: string; roles?: string[] } = {};
		if (typeof patch?.name === "string" && patch.name.trim() && patch.name.length <= 100) clean.name = patch.name;
		if (Array.isArray(patch?.roles)) clean.roles = patch.roles.filter((r): r is string => typeof r === "string");
		return fleetService.updateTeam(id, clean);
	});
	ipcMain.handle(ipcChannels.fleetDeleteTeam, async (_e, id: string): Promise<void> => {
		if (typeof id !== "string" || !id.trim()) throw new Error("团队 id 无效");
		fleetService.deleteTeam(id);
	});

	ipcMain.handle(ipcChannels.fleetCreateTask, async (_e, input: { projectId?: string; title?: string; intakeText?: string }): Promise<FleetTask> => {
		if (!input || !validId(input.projectId) || !validId(input.title) || !validId(input.intakeText)) {
			throw new Error("创建任务需要 projectId / title / intakeText");
		}
		const agentIds = Array.isArray((input as { agentIds?: unknown }).agentIds) ? ((input as { agentIds: unknown[] }).agentIds.filter((v) => typeof v === "string" && v.trim().length > 0) as string[]) : undefined;
		const task = fleetService.createTask(input.projectId!.trim(), input.title!.trim(), input.intakeText!.trim(), agentIds);
		void appLogger.info("fleet", "创建任务", { taskId: task.id, title: task.title });
		return task;
	});

	/** 创建任务前置：在父目录下建干净子文件夹。只校验名字安全，不做项目注册（渲染层走 projects:add-by-path）。 */
	ipcMain.handle(ipcChannels.fleetPrepareProjectDir, async (_e, input: { parentDir?: string; name?: string }): Promise<string> => {
		if (!input || !validId(input.parentDir) || !validId(input.name)) throw new Error("需要 parentDir 和 name");
		const name = input.name!.trim();
		if (/[\/\:*?"<>|]/.test(name) || name === ".." || name === ".") throw new Error("文件夹名包含非法字符");
		const parent = resolve(input.parentDir!.trim());
		const full = join(parent, name);
		mkdirSync(full, { recursive: true });
		void appLogger.info("fleet", "创建任务项目目录", { dir: full });
		return full;
	});

	ipcMain.handle(ipcChannels.fleetAnswerClarify, async (_e, taskId: string, text: string, images?: unknown) => {
		if (typeof text !== "string" || !text.trim()) throw new Error("回答不能为空");
		// 图片边界校验：最多 4 张、单张 base64 ≤ 4MB、mimeType 白名单 image/*——
		// 渲染层不该能写出任意体积的 clarifyLog 拖垮 db 与 leader stdin。
		let cleanImages: { data: string; mimeType: string }[] | undefined;
		if (images != null) {
			if (!Array.isArray(images) || images.length > 4) throw new Error("图片最多 4 张");
			cleanImages = images.map((img) => {
				const o = img as { data?: unknown; mimeType?: unknown };
				if (typeof o?.data !== "string" || o.data.length === 0 || o.data.length > 4 * 1024 * 1024) throw new Error("图片数据缺失或超过 4MB");
				if (typeof o?.mimeType !== "string" || !/^image\/(png|jpe?g|gif|webp)$/.test(o.mimeType)) throw new Error("仅支持 png/jpg/gif/webp 图片");
				return { data: o.data, mimeType: o.mimeType };
			});
		}
		return guard(taskId, (id) => fleetService.answerClarify(id, text.trim(), cleanImages));
	});
	ipcMain.handle(ipcChannels.fleetForcePlan, async (_e, taskId: string) => guard(taskId, (id) => fleetService.forcePlan(id)));
	ipcMain.handle(ipcChannels.fleetApprovePlan, async (_e, taskId: string): Promise<FleetTask> => guard(taskId, (id) => fleetService.approvePlan(id)));
	ipcMain.handle(ipcChannels.fleetRejectPlan, async (_e, taskId: string, reason: string): Promise<FleetTask> => guard(taskId, (id) => fleetService.rejectPlan(id, typeof reason === "string" ? reason : "")));
	ipcMain.handle(ipcChannels.fleetSetTaskAgents, async (_e, taskId: string, agentIds: unknown): Promise<FleetTask> => {
		const ids = Array.isArray(agentIds) ? agentIds.filter((v): v is string => typeof v === "string") : null;
		return guard(taskId, (id) => fleetService.setTaskAgents(id, ids));
	});
	ipcMain.handle(ipcChannels.fleetWorkerStats, async (_e, taskId: string) => guard(taskId, (id) => fleetService.workerStatsSnapshot(id)));
	ipcMain.handle(ipcChannels.fleetOpenArtifact, async (_e, taskId: string, relPath: string) => guard(taskId, (id) => fleetService.openArtifact(id, typeof relPath === "string" ? relPath : "")));
	ipcMain.handle(ipcChannels.fleetRunReview, async (_e, taskId: string) => guard(taskId, (id) => fleetService.runReview(id)));
	ipcMain.handle(ipcChannels.fleetPauseTask, async (_e, taskId: string): Promise<FleetTask> => guard(taskId, (id) => fleetService.pauseTask(id)));
	ipcMain.handle(ipcChannels.fleetResumeTask, async (_e, taskId: string): Promise<FleetTask> => guard(taskId, (id) => fleetService.resumeTask(id)));
	ipcMain.handle(ipcChannels.fleetCancelTask, async (_e, taskId: string): Promise<FleetTask> => guard(taskId, (id) => fleetService.cancelTask(id)));
	ipcMain.handle(ipcChannels.fleetDeliver, async (_e, taskId: string): Promise<FleetTask> => guard(taskId, (id) => fleetService.deliver(id)));
	ipcMain.handle(ipcChannels.fleetSkipSubtask, async (_e, taskId: string, subtaskId: string): Promise<void> => {
		if (typeof subtaskId !== "string" || !subtaskId.trim()) throw new Error("子任务 id 无效");
		return guard(taskId, (id) => fleetService.skipSubtask(id, subtaskId));
	});

	return () => {
		for (const ch of [
			ipcChannels.fleetListTasks,
			ipcChannels.fleetGetTask,
			ipcChannels.fleetListSubtasks,
			ipcChannels.fleetListArtifacts,
			ipcChannels.fleetListEvents,
			ipcChannels.fleetListAgents,
			ipcChannels.fleetCreateTask,
			ipcChannels.fleetPrepareProjectDir,
			ipcChannels.fleetAnswerClarify,
			ipcChannels.fleetForcePlan,
			ipcChannels.fleetApprovePlan,
			ipcChannels.fleetRejectPlan,
			ipcChannels.fleetRunReview,
			ipcChannels.fleetPauseTask,
			ipcChannels.fleetResumeTask,
			ipcChannels.fleetCancelTask,
			ipcChannels.fleetDeliver,
			ipcChannels.fleetSetTaskAgents,
			ipcChannels.fleetSkipSubtask,
			ipcChannels.fleetWorkerStats,
		]) {
			ipcMain.removeHandler(ch);
		}
	};
}
