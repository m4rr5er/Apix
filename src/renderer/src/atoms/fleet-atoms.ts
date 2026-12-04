import { atom } from "jotai";
import type { FleetAgent, FleetEvent, FleetSubtask, FleetTask } from "../../../shared/types/fleet";
import { desktopApi } from "../desktopApi";
import { closeWorkspacePageAtom, openWorkspacePageAtom, workspacePageTabStateAtom } from "./workspace-page-atoms";

/** 任务台账快照：任务 + 各任务子任务（看板数据），onChanged 驱动增量重拉。 */
export const fleetTasksAtom = atom<FleetTask[]>([]);
export const fleetSubtasksAtom = atom<Record<string, FleetSubtask[]>>({});
export const fleetAgentsAtom = atom<FleetAgent[]>([]);

/** 指挥蚁在飞调用（taskId → clarify/plan/review/consult）：思考动画数据源。 */
export const fleetLeaderActivityAtom = atom<Record<string, string>>({});

/** 「任务」总览页 Tab 是否打开（页面式工作区，同定时任务页）。 */
export const fleetPageOpenAtom = atom((get) => get(workspacePageTabStateAtom).tabs.includes("fleet"));

/** 总览页锁定项目范围（null = 全部项目）。 */
export const fleetPageProjectIdAtom = atom<string | null>(null);

export const openFleetPageAtom = atom(null, (_get, set, projectId?: string) => {
	set(fleetPageProjectIdAtom, projectId ?? null);
	set(openWorkspacePageAtom, "fleet");
});

export const closeFleetPageAtom = atom(null, (_get, set) => {
	set(closeWorkspacePageAtom, "fleet");
});

/** 打开某任务的工作区页签（fleet:<taskId> 多实例）。 */
export const openFleetTaskAtom = atom(null, (_get, set, taskId: string) => {
	set(openWorkspacePageAtom, `fleet:${taskId}`);
});

export const closeFleetTaskAtom = atom(null, (_get, set, taskId: string) => {
	set(closeWorkspacePageAtom, `fleet:${taskId}`);
});

/** 全量重拉任务 + 工蚁清单（页面挂载/订阅回调用）。 */
export const refreshFleetAtom = atom(null, async (get, set) => {
	try {
		const [tasks, agents, activity] = await Promise.all([desktopApi.fleet.listTasks(), desktopApi.fleet.listAgents(), desktopApi.fleet.leaderActivity()]);
		set(fleetTasksAtom, tasks);
		set(fleetAgentsAtom, agents);
		set(fleetLeaderActivityAtom, activity);
		// 已打开的任务页签顺带重拉子任务
		const openTaskIds = get(workspacePageTabStateAtom)
			.tabs.filter((t) => t.startsWith("fleet:"))
			.map((t) => t.slice(6));
		const entries = await Promise.all(openTaskIds.map(async (id) => [id, await desktopApi.fleet.listSubtasks(id)] as const));
		set(fleetSubtasksAtom, Object.fromEntries(entries));
	} catch {
		// 主进程未就绪/通道缺失时静默：下次 onChanged 会再拉
	}
});

/** 单任务重拉（fleetChanged 粒度）。 */
export const refreshFleetTaskAtom = atom(null, async (_get, set, taskId: string) => {
	try {
		const [task, subtasks, activity] = await Promise.all([desktopApi.fleet.getTask(taskId), desktopApi.fleet.listSubtasks(taskId), desktopApi.fleet.leaderActivity()]);
		set(fleetLeaderActivityAtom, activity);
		if (!task) return;
		set(fleetTasksAtom, (prev) => {
			const idx = prev.findIndex((t) => t.id === taskId);
			return idx === -1 ? [...prev, task] : prev.map((t) => (t.id === taskId ? task : t));
		});
		set(fleetSubtasksAtom, (prev) => ({ ...prev, [taskId]: subtasks }));
	} catch {
		// 同上：静默
	}
});

/** 单个任务的本地事件流水（看板事件栏，不进全局 atom——页签内 useState 持有）。 */
export async function fetchFleetEvents(taskId: string, afterId = 0): Promise<FleetEvent[]> {
	try {
		return await desktopApi.fleet.listEvents(taskId, afterId);
	} catch {
		return [];
	}
}

/** 「需要人」状态集合——页签黄脉冲角标。 */
export const FLEET_NEEDS_HUMAN = new Set(["awaiting-plan-approval", "awaiting-deliverable-approval"]);
