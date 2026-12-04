import { randomUUID } from "node:crypto";
import { access } from "node:fs/promises";
import { join } from "node:path";
import type { FleetAgent, FleetArtifact, FleetSubtask, FleetTask } from "../../shared/types/fleet";
import type { SessionRuntimeEvent, SessionRuntimeTarget } from "../../shared/types/session";
import { composeAgentBaseline } from "../agents/agentBaseline";

/**
 * 工蚁运行时：把「编排器 spawn 效果」落到真实 pi 会话（docs/fleet-plan.md §7）。
 * 形态照 AutomationRunCoordinator：catalog 草稿 + SessionRuntimeCoordinator.send 派工
 * + agents:state 事件判终态。工蚁会话打 sideTask 标记——不进主会话列表，活在做工抽屉里。
 * 依赖全部收窄成结构化端口，测试可以纯桩驱动。
 */

export type WorkerSpawnContext = {
	task: FleetTask;
	subtask: FleetSubtask;
	agent: FleetAgent | null;
	/** 上游依赖节点已交付产物（workspace 相对路径），注入开工指令。 */
	upstreamArtifacts: string[];
};

export type WorkerOutcome = {
	ok: boolean;
	summary: string;
	artifacts: { path: string; kind: FleetArtifact["kind"]; summary?: string }[];
	/** 终态时的会话用量快照（自 runtime-state 捕捞）：成本观测的数据源，缺省=该会话从没吐过统计。 */
	usage?: { tokensIn?: number; tokensOut?: number; provider?: string };
};

export type FleetWorkerCatalog = {
	createDraft(input: { projectId: string; title: string; environment: "native" | "wsl"; source?: string; backend?: string; model?: { provider: string; modelId: string }; titleOrigin?: string; sideTask?: boolean; fleetTaskId?: string }): Promise<{ id: string }>;
};

export type FleetWorkerRuntimePort = {
	send(input: { sessionId: string; requestId: string; message: string; agentMessage?: string; description?: string }): Promise<{ accepted?: boolean; agentId?: string; runtimeGeneration?: number; error?: string }>;
	getTarget?(sessionId: string): SessionRuntimeTarget | null | undefined;
	/** 超时处决：终止失控会话（编排层 abortRuntime 的可选透出）。 */
	abortRuntime?(target: SessionRuntimeTarget): Promise<unknown>;
};

export type FleetWorkerDeps = {
	catalog: FleetWorkerCatalog;
	runtime: FleetWorkerRuntimePort;
	resolveProject: (projectId: string) => { path: string; environment?: string } | undefined;
	onDone: (subtaskId: string, outcome: WorkerOutcome) => void;
	/** 事件心跳：驱动编排器续租（进程活着 = 会话在吐事件）。 */
	onHeartbeat?: (subtaskId: string) => void;
	/** 回合硬超时（默认 15min）：租约只防进程崩溃，防不了 agent 无限重试/空转——
	 * 真实案例：GitHub API 限流 403，工蚁陷入重试循环 20 分钟无产出，编排器永远等不到终态。 */
	turnTimeoutMs?: number;
	logger?: { warn?: (m: string) => void; error?: (m: string) => void };
};

type WorkerTracker = {
	sessionId: string;
	taskId: string;
	subtaskId: string;
	target?: SessionRuntimeTarget;
	turnStarted: boolean;
	done: boolean;
	/** 静默超时（无活动判卡死）：每个运行时事件都重置。 */
	silenceMs: number;
	timer?: NodeJS.Timeout;
	/** 硬上限计时（防永动）：不随活动重置，计划卡 timeoutMinutes 可提档。 */
	hardTimer?: NodeJS.Timeout;
	/** 实时观测快照（自 runtime-state 捕捞）：上下文水位 + 累计 token——
	 * 看板水位芯片与成本落账的数据源，不捕捞就随事件流扔掉了。 */
	contextPercent?: number;
	tokensIn?: number;
	tokensOut?: number;
	provider?: string;
};

const DEFAULT_TURN_TIMEOUT_MS = 15 * 60 * 1000;

/** 工蚁开工指令：角色 + brief + 工作目录 + 上游产物 + 授权约束。 */
export function buildWorkerPrompt(ctx: WorkerSpawnContext): { message: string; agentMessage: string } {
	const { task, subtask, agent, upstreamArtifacts } = ctx;
	const lines: string[] = [
		`你是一支 AI 工作团队里的「${agent?.name ?? subtask.role}」专家，只做你分内的子任务，不越界、不等待追问。`,
		``,
		`【子任务】${subtask.title}`,
		`【派工指令】${subtask.brief}`,
		`【任务背景】${task.understanding?.goal ?? task.title}`,
		`【工作目录】${task.workspaceDir ?? "（未初始化）"} —— 所有产物写到此目录内，路径相对该目录。`,
	];
	if (upstreamArtifacts.length > 0) {
		lines.push(`【上游交付的产物】`, ...upstreamArtifacts.map((p) => `- ${p}`));
	}
	if (subtask.expectedArtifacts && subtask.expectedArtifacts.length > 0) {
		lines.push(`【本节点预期产物】`, ...subtask.expectedArtifacts.map((p) => `- ${p}`));
	}
	const consent = task.consent;
	if (consent) {
		lines.push(`【授权】网络出站=${consent.networkEgress === "proxy" ? `代理 ${consent.proxyUrl ?? "未提供"}` : "本机直连"}；高危动作=${consent.allowedHighRisk.length > 0 ? consent.allowedHighRisk.join(",") : "未授权任何高危动作"}`);
	}
	if (agent?.systemPrompt?.trim()) {
		lines.push(``, `【你的角色设定】`, agent.systemPrompt.trim(), ``, composeAgentBaseline(agent.role));
	}
	if (subtask.resultSummary?.startsWith("返工原因")) {
		lines.push(``, `【注意】本子任务曾被验收打回：${subtask.resultSummary}——先修正这点再交付。`);
	}
	lines.push(``, `完成后：把产物写进工作目录，并在最后一条消息里列出「产物路径 + 一句话说明」。`);
	const message = `${subtask.title}：${subtask.brief}`;
	return { message, agentMessage: lines.join("\n") };
}

export class FleetWorkerRuntime {
	private readonly trackers = new Map<string, WorkerTracker>();

	constructor(private readonly deps: FleetWorkerDeps) {}

	/** 编排器 spawnWorker 效果：建 sideTask 草稿 → 派工 → 登记 tracker。返回 sessionId。 */
	async spawn(ctx: WorkerSpawnContext): Promise<string | undefined> {
		const project = this.deps.resolveProject(ctx.task.projectId);
		if (!project) {
			this.deps.logger?.warn?.(`fleet worker: project not found ${ctx.task.projectId}`);
			return undefined;
		}
		const { message, agentMessage } = buildWorkerPrompt(ctx);
		const draft = await this.deps.catalog.createDraft({
			projectId: ctx.task.projectId,
			title: `[Fleet] ${ctx.task.title} · ${subtaskTitle(ctx.subtask)}`,
			environment: project.environment === "wsl" ? "wsl" : "native",
			source: "pi",
			backend: "pi",
			model: ctx.subtask.modelChain?.[0] ?? ctx.agent?.modelChain[0],
			titleOrigin: "manual",
			sideTask: true,
			fleetTaskId: ctx.task.id,
		});
		const sessionId = draft.id;
		const silenceMs = this.deps.turnTimeoutMs ?? DEFAULT_TURN_TIMEOUT_MS;
		const tracker: WorkerTracker = { sessionId, taskId: ctx.task.id, subtaskId: ctx.subtask.id, turnStarted: false, done: false, silenceMs };
		this.trackers.set(sessionId, tracker);

		const result = await this.deps.runtime.send({
			sessionId,
			requestId: randomUUID(),
			message,
			agentMessage,
			description: `Fleet worker: ${ctx.subtask.role} - ${ctx.subtask.title}`,
		});
		if (!result.accepted) {
			this.trackers.delete(sessionId);
			this.deps.logger?.warn?.(`fleet worker dispatch rejected: ${result.error ?? "unknown"}`);
			return undefined;
		}
		if (result.agentId && result.runtimeGeneration !== undefined) {
			tracker.target = { sessionId, agentId: result.agentId, runtimeGeneration: result.runtimeGeneration };
		} else {
			tracker.target = this.deps.runtime.getTarget?.(sessionId) ?? undefined;
		}
		this.armSilenceTimer(tracker);
		// A6 双保险：静默超时判卡死（任何活动即重置）；硬上限防永动——计划卡声明 timeoutMinutes 则提档，缺省 8×静默（默认 2h）
		const hardCapMs = ctx.subtask.timeoutMinutes ? ctx.subtask.timeoutMinutes * 60_000 : silenceMs * 8;
		tracker.hardTimer = setTimeout(() => void this.onTurnTimeout(tracker, "hardcap"), hardCapMs);
		tracker.hardTimer.unref?.();
		return sessionId;
	}

	/** 静默计时重置：任何运行时事件都是「还活着在干活」的证据——批量采集类长任务靠这个不被误杀。 */
	private armSilenceTimer(tracker: WorkerTracker): void {
		if (tracker.timer) clearTimeout(tracker.timer);
		tracker.timer = setTimeout(() => void this.onTurnTimeout(tracker, "silence"), tracker.silenceMs);
		tracker.timer.unref?.();
	}

	/** 回合超时处决：先尽力终止失控会话（止血 token 燃烧），再按失败终态走重试链。
	 * silence=静默判卡死（有活动还超时说明真卡了）；hardcap=超声明/默认最长执行时间（防永动）。 */
	private async onTurnTimeout(tracker: WorkerTracker, reason: "silence" | "hardcap"): Promise<void> {
		if (tracker.done) return;
		if (tracker.target && this.deps.runtime.abortRuntime) {
			try {
				await this.deps.runtime.abortRuntime(tracker.target);
			} catch {
				// 处决失败不阻塞终态判定——超时结论本身已经成立
			}
		}
		this.deps.logger?.warn?.(`fleet worker turn timeout (${reason}): subtask ${tracker.subtaskId}`);
		const summary = reason === "silence" ? `工蚁回合静默超时（${Math.round(tracker.silenceMs / 60000)} 分钟无任何活动，判定卡死，进程已终止）` : "工蚁回合超最长执行时间（进程已终止；若任务确实需要更长时间，请在计划卡声明 timeoutMinutes）";
		await this.finish(tracker, { ok: false, summary, artifacts: [] });
	}

	/** 终态判定：running 证据 + 回落 idle = 交付；error/closed = 失败。 */
	observeRuntimeEvent(event: SessionRuntimeEvent): void {
		const tracker = this.trackers.get(event.sessionId);
		if (!tracker || tracker.done) return;
		this.deps.onHeartbeat?.(tracker.subtaskId);
		this.armSilenceTimer(tracker);

		const channel = typeof event.sourceChannel === "string" ? event.sourceChannel : "";
		const payload = isRecord(event.payload) ? event.payload : undefined;
		if (!channel.includes("state") || channel.includes("runtime-state") || !payload) {
			// runtime-state 的工具调用边沿同样是「回合开始」的证据；同帧捕捞水位与 token 累计——
			// 数据本来就在事件流里，不抓就随流扔掉了（成本观测/看板水位芯片的唯一数据源）
			if (channel.includes("runtime-state") && isRecord(payload?.state)) {
				const st = payload.state;
				if (st.isExecutingTool === true) tracker.turnStarted = true;
				if (typeof st.contextPercent === "number") tracker.contextPercent = st.contextPercent;
				if (typeof st.inputTokens === "number") tracker.tokensIn = st.inputTokens;
				if (typeof st.outputTokens === "number") tracker.tokensOut = st.outputTokens;
				if (typeof st.provider === "string" && st.provider) tracker.provider = st.provider;
			}
			return;
		}
		const status = payload.status;
		if (status === "running") tracker.turnStarted = true;
		if (status === "error") void this.finish(tracker, { ok: false, summary: typeof payload.error === "string" ? payload.error : "工蚁运行错误", artifacts: [] });
		if (status === "closed") void this.finish(tracker, { ok: false, summary: "工蚁进程提前退出", artifacts: [] });
		if (status === "idle" && tracker.turnStarted) void this.finish(tracker, { ok: true, summary: "工蚁回合完成", artifacts: [] });
	}

	private async finish(tracker: WorkerTracker, outcome: WorkerOutcome): Promise<void> {
		if (tracker.done) return;
		tracker.done = true;
		if (tracker.timer) clearTimeout(tracker.timer);
		if (tracker.hardTimer) clearTimeout(tracker.hardTimer);
		this.trackers.delete(tracker.sessionId);
		// 终态用量快照随 outcome 回流——成功失败都落账，失败/超时的 token 也是成本
		if (!outcome.usage && (tracker.tokensIn != null || tracker.tokensOut != null || tracker.provider)) {
			outcome.usage = { tokensIn: tracker.tokensIn, tokensOut: tracker.tokensOut, provider: tracker.provider };
		}
		this.deps.onDone(tracker.subtaskId, outcome);
	}

	/** 在途工蚁的实时观测快照（看板水位芯片轮询用）：subtaskId → 最新水位/累计 token。 */
	liveStats(): Map<string, { contextPercent?: number; tokensIn?: number; tokensOut?: number }> {
		const out = new Map<string, { contextPercent?: number; tokensIn?: number; tokensOut?: number }>();
		for (const tracker of this.trackers.values()) {
			if (tracker.done) continue;
			out.set(tracker.subtaskId, { contextPercent: tracker.contextPercent, tokensIn: tracker.tokensIn, tokensOut: tracker.tokensOut });
		}
		return out;
	}

	/** A10 人工中止：处决在途会话并结算终态——终态回流 failSubtask 时子任务已 skipped，重试链空转。 */
	async abortWorker(subtaskId: string): Promise<void> {
		const tracker = [...this.trackers.values()].find((t) => t.subtaskId === subtaskId);
		if (!tracker || tracker.done) return;
		if (tracker.target && this.deps.runtime.abortRuntime) {
			try {
				await this.deps.runtime.abortRuntime(tracker.target);
			} catch {
				// 处决失败不阻塞结算
			}
		}
		await this.finish(tracker, { ok: false, summary: "人工中止", artifacts: [] });
	}

	activeWorkerCount(): number {
		return this.trackers.size;
	}
}

function subtaskTitle(st: FleetSubtask): string {
	return st.title.length > 24 ? `${st.title.slice(0, 24)}…` : st.title;
}

function isRecord(v: unknown): v is Record<string, unknown> {
	return typeof v === "object" && v !== null;
}

/** 验收产物存在性：expectedArtifacts 里确实落在 workspace 的路径才算交付。 */
export async function collectArtifacts(workspaceDir: string, subtask: FleetSubtask): Promise<{ path: string; kind: FleetArtifact["kind"] }[]> {
	const out: { path: string; kind: FleetArtifact["kind"] }[] = [];
	for (const p of subtask.expectedArtifacts ?? []) {
		try {
			await access(join(workspaceDir, p));
			out.push({ path: p, kind: "other" });
		} catch {
			// 未落盘的不算产物
		}
	}
	return out;
}
