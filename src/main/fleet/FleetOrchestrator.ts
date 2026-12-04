import type { FleetAgent, FleetArtifactKind, FleetClarifyTurn, FleetPlanCard, FleetSubtask, FleetTask, FleetTaskStatus } from "../../shared/types/fleet";
import type { FleetStore } from "./FleetStore";
import { scopeAgentsForTask, topoLayers, validatePlanCard, type PlanIssue } from "./fleetPlan";

/**
 * Fleet 编排器：确定性状态机 + DAG 调度（docs/fleet-plan.md §6）。
 * 本类只做「状态判定与台账写入」，一切外部效果（起 pi 会话/跑 check/git checkpoint）
 * 经 FleetEffects 注入——F1 允许部分效果缺省，编排逻辑自身可单测。
 */

export type FleetEffects = {
	/** 起工蚁会话，返回 sessionId（F1 可缺省，缺省时 running 由测试驱动）。 */
	spawnWorker?: (ctx: { task: FleetTask; subtask: FleetSubtask; agent: FleetAgent | null; upstreamArtifacts: string[] }) => Promise<string | undefined>;
	/** 运行 check 节点命令：pass=通过，outputTail=输出留证（事件流/看板可查）。 */
	runCheck?: (ctx: { task: FleetTask; subtask: FleetSubtask }) => Promise<{ pass: boolean; outputTail?: string }>;
	/** 任务工作区初始化（强制 git init），返回目录。 */
	initWorkspace?: (ctx: { task: FleetTask }) => Promise<string>;
	/** 子任务完成后 workspace checkpoint 提交。 */
	checkpointWorkspace?: (ctx: { task: FleetTask; message: string }) => Promise<void>;
	/** check 连续失败达阈值时的指挥蚁会诊（fire-and-forget）：服务层收集失败证据问 Leader 换思路返工还是证据宣判不可能。 */
	consultLeader?: (ctx: { task: FleetTask; subtask: FleetSubtask }) => void;
	/** 中止在途工蚁会话（A10 人工中止）：终态经 onDone 回流，但子任务已标 skipped，重试链自然空转。 */
	abortWorker?: (ctx: { subtaskId: string }) => Promise<void>;
};

export type OrchestratorOptions = {
	maxClarifyTurns?: number; // clarify 上限（默认 3），到达后必须出计划卡
	maxRetry?: number; // 传输级失败重试上限（默认 2）
	concurrencyPerTask?: number; // 单任务并行 running 上限
};

const TERMINAL_TASK: ReadonlySet<FleetTaskStatus> = new Set(["done", "failed", "canceled"]);
const ACTIVE_SUBTASK = new Set(["queued", "running", "rework"]);
/** check 连续失败多少次后暂停机械返工、请指挥蚁会诊（换思路 or 证据宣判）。
 * 返工本身无上限——会诊只是让「同样的错不再无脑重复第三次以上」。 */
const CHECK_CONSULT_THRESHOLD = 3;

export class FleetOrchestrator {
	constructor(
		private readonly store: FleetStore,
		private readonly effects: FleetEffects = {},
		private readonly opts: OrchestratorOptions = {},
	) {}

	createTask(projectId: string, title: string, intakeText: string, agentIds?: string[]): FleetTask {
		return this.store.createTask({ projectId, title, intakeText, agentIds });
	}

	/** clarify 对话推进：intake 首条即入 clarify；用户应答累计到上限后仍停留，直到出计划卡。 */
	appendClarifyTurn(taskId: string, turn: FleetClarifyTurn): FleetTask {
		const task = this.mustTask(taskId);
		this.assertStatus(task, ["intake", "clarify"]);
		const clarifyLog = [...task.clarifyLog, { ...turn, ts: turn.ts ?? Date.now() }];
		this.store.recordEvent(taskId, "clarify-turn", { role: turn.role });
		return this.store.updateTask(taskId, { clarifyLog, status: "clarify" });
	}

	/** 续作：终态任务（done/failed/canceled）重新打开——用户交付后继续提需求，状态回到 clarify 重走澄清-计划流程。 */
	reopenForContinuation(taskId: string): FleetTask {
		const task = this.mustTask(taskId);
		this.assertStatus(task, ["done", "failed", "canceled"]);
		this.store.recordEvent(taskId, "task-reopened", {});
		return this.store.updateTask(taskId, { status: "clarify", rejectReason: undefined });
	}

	clarifyTurnCount(taskId: string): number {
		const task = this.mustTask(taskId);
		return task.clarifyLog.filter((t) => t.role === "user").length;
	}

	clarifyCapped(taskId: string): boolean {
		return this.clarifyTurnCount(taskId) >= (this.opts.maxClarifyTurns ?? 3);
	}

	/** Leader 提案计划卡：结构校验不过则返回 issues（任务停 clarify，issues 回喂 Leader）。 */
	proposePlan(taskId: string, plan: FleetPlanCard): { ok: true } | { ok: false; issues: PlanIssue[] } {
		const task = this.mustTask(taskId);
		this.assertStatus(task, ["intake", "clarify", "plan", "awaiting-plan-approval"]);
		// 任务级编制（§1）：role 校验必须认任务编制而非全局花名册——编制内的角色才是合法派工对象
		const scoped = scopeAgentsForTask(this.store.listAgents(), task.agentIds);
		const knownRoles = new Set(scoped.map((a) => a.role));
		const issues = validatePlanCard(plan, knownRoles.size > 0 ? knownRoles : undefined);
		if (issues.length > 0) {
			this.store.recordEvent(taskId, "plan-rejected", { stage: "structure", count: issues.length });
			return { ok: false, issues };
		}
		this.store.updateTask(taskId, { plan, understanding: plan.understanding, consent: plan.consent, budget: plan.budget, status: "awaiting-plan-approval" });
		this.store.recordEvent(taskId, "plan-proposed", { nodes: plan.nodes.length });
		return { ok: true };
	}

	/** 人批准计划：落子任务台账 + 初始化 workspace + 进 dispatch 并立刻做一轮调度。 */
	async approvePlan(taskId: string): Promise<FleetTask> {
		const task = this.mustTask(taskId);
		this.assertStatus(task, ["awaiting-plan-approval"]);
		const plan = task.plan;
		if (!plan) throw new Error(`task ${taskId} has no plan`);
		this.store.insertSubtasks(taskId, plan);
		this.store.recordEvent(taskId, "plan-approved", { nodes: plan.nodes.length });
		let workspaceDir = task.workspaceDir;
		if (this.effects.initWorkspace) {
			workspaceDir = workspaceDir ?? (await this.effects.initWorkspace({ task }));
		}
		const next = this.store.updateTask(taskId, { status: "dispatch", workspaceDir });
		await this.tick(taskId);
		return next;
	}

	/** 驳回计划卡：回 clarify 继续对齐，附驳回原因回喂 Leader。 */
	rejectPlan(taskId: string, reason: string): FleetTask {
		const task = this.mustTask(taskId);
		this.assertStatus(task, ["awaiting-plan-approval"]);
		this.store.recordEvent(taskId, "plan-rejected", { stage: "user", reason });
		return this.store.updateTask(taskId, { status: "clarify", rejectReason: reason });
	}

	/**
	 * 调度轮：dispatch/monitor 态下推进 DAG，不动点循环——单遍内产生的状态变化
	 * （check 跑完、返工回炉）会在下一遍继续推进，直到无变化或越出 dispatch/monitor。
	 * 必须有这个循环：check 节点没有外部完成回调，单遍调度会让它的下游永远等不到 unblock。
	 */
	async tick(taskId: string): Promise<void> {
		for (let guard = 0; guard < 32; guard++) {
			const task = this.mustTask(taskId);
			if (task.status !== "dispatch" && task.status !== "monitor") return;
			const changed = await this.tickPass(taskId);
			if (!changed) return;
		}
	}

	/** 单遍调度：blocked→queued→running/check执行。返回本遍是否有状态变化。 */
	private async tickPass(taskId: string): Promise<boolean> {
		let changed = false;
		const subtasks = this.store.listSubtasks(taskId);
		const doneByNodeId = new Set(subtasks.filter((s) => s.status === "done").map((s) => s.nodeId));

		for (const st of subtasks) {
			if (st.status === "blocked" && st.deps.every((d) => doneByNodeId.has(d))) {
				this.store.updateSubtask(st.id, { status: "queued" });
				changed = true;
			}
		}

		const task = this.mustTask(taskId);
		const cap = task.budget?.concurrencyCap ?? this.opts.concurrencyPerTask ?? Number.MAX_SAFE_INTEGER;
		let running = subtasks.filter((s) => s.status === "running").length;
		for (const st of this.store.listSubtasks(taskId)) {
			if ((st.status !== "queued" && st.status !== "rework") || running >= cap) continue;
			// rework 节点同样受依赖约束：上游没重做完成前不得并行起跑
			// （否则下游会基于上游的旧产物开工——check 重跑刷新数据、report 拿旧版的荒诞剧）
			if (!st.deps.every((d) => doneByNodeId.has(d))) continue;
			if (st.kind === "check") {
				await this.runCheckNode(task, st);
				changed = true;
				continue;
			}
			const agent = this.store.getAgentByRole(st.role);
			let sessionId: string | undefined;
			if (this.effects.spawnWorker) {
				this.store.updateSubtask(st.id, { status: "running", startedAt: Date.now() });
				this.store.acquireLease(st.id, this.leaseTtlMs());
				sessionId = await this.effects.spawnWorker({ task, subtask: { ...st, status: "running" }, agent, upstreamArtifacts: this.upstreamArtifactsFor(task.id, st) });
				if (sessionId) {
					this.store.updateSubtask(st.id, { sessionId });
					this.store.incrementAgentStat(st.role, "tasks");
				}
			} else {
				this.store.updateSubtask(st.id, { status: "running", startedAt: Date.now() });
			}
			running += 1;
			changed = true;
		}

		if (task.status === "dispatch") {
			this.store.updateTask(taskId, { status: "monitor" });
			changed = true;
		}
		const latest = this.store.listSubtasks(taskId);
		// 收官判据：全部节点终态（done 或 skipped）即进验收。skipped 是用户人工中止的裁量——
		// 用户砍掉的范围不该把任务吊死在 monitor：幸存交付物必须能走到验收收官。
		// T3 实战教训：旧判据只认 all-done，中止级联后的任务永远没有终态。
		if (latest.length > 0 && latest.every((s) => s.status === "done" || s.status === "skipped")) {
			this.store.updateTask(taskId, { status: "review" });
		} else if (latest.some((s) => s.status === "failed")) {
			const anyActive = latest.some((s) => ACTIVE_SUBTASK.has(s.status) || s.status === "blocked");
			if (!anyActive) this.store.updateTask(taskId, { status: "failed", rejectReason: "存在失败子任务且无在途节点" });
		}
		return changed;
	}

	/**
	 * check 节点：机器验收。通过→done；失败→被校验的上游依赖节点回炉 rework
	 * （下游 done 级联回 blocked），check 节点自身退回 blocked 等上游重做后重跑；
	 * 上游返工超限或无依赖可回炉→check 节点 failed。
	 */
	private async runCheckNode(task: FleetTask, st: FleetSubtask) {
		this.store.updateSubtask(st.id, { status: "running", startedAt: Date.now() });
		const result = this.effects.runCheck ? await this.effects.runCheck({ task, subtask: st }) : { pass: true, outputTail: "" };
		this.store.recordEvent(task.id, "check-run", { subtaskId: st.id, command: st.checkCommand ?? null, pass: result.pass, outputTail: result.outputTail?.slice(-500) ?? null });
		if (result.pass) {
			this.store.updateSubtask(st.id, { status: "done", resultSummary: "check 通过" });
			return;
		}

		const reason = `check 失败：${st.checkCommand ?? ""}${result.outputTail ? ` — ${result.outputTail.slice(-200)}` : ""}`;
		// 返工无上限：不成功就继续回炉。唯一的纪律是同样的失败不许无脑重复——
		// 连续失败达阈值则暂停机械返工，请指挥蚁会诊（换具体新思路，或证据宣判不可能）。
		const failures = this.consecutiveCheckFailures(task.id, st.id);
		if (failures >= CHECK_CONSULT_THRESHOLD && this.effects.consultLeader) {
			this.store.updateSubtask(st.id, { status: "consulting", resultSummary: `连续 ${failures} 次校验失败，等待会诊裁决` });
			this.store.recordEvent(task.id, "leader-consult", { subtaskId: st.id, failures });
			this.effects.consultLeader({ task, subtask: st });
			return;
		}
		this.reworkCheckUpstream(task, st, reason);
	}

	/** 同一 check 节点自上次通过/上次会诊以来的连续失败次数（含本次）。
	 * 事件台账永续，重启后节奏不丢。 */
	private consecutiveCheckFailures(taskId: string, subtaskId: string): number {
		const events = this.store.listEvents(taskId);
		let count = 0;
		for (let i = events.length - 1; i >= 0; i--) {
			const e = events[i];
			const p = e.payload as { subtaskId?: string; pass?: boolean };
			if (e.type === "leader-consult" && p.subtaskId === subtaskId) break;
			if (e.type !== "check-run" || p.subtaskId !== subtaskId) continue;
			if (p.pass) break;
			count += 1;
		}
		return count;
	}

	/** check 失败回炉：被校验的上游 done 节点回 rework（无上限），check 退回 blocked 等重跑，
	 * 下游 done 级联回 blocked。无上游可回炉才是真的死路——check 节点 failed。 */
	private reworkCheckUpstream(task: FleetTask, st: FleetSubtask, reason: string): void {
		const subtasks = this.store.listSubtasks(task.id);
		let reworkedAny = false;
		for (const depNodeId of st.deps) {
			const dep = subtasks.find((s) => s.nodeId === depNodeId);
			if (!dep || dep.status !== "done") continue;
			// check 节点没有「重做」可言——上游返工后它会自动重跑，点名它只白烧在途节点
			if (dep.kind === "check") continue;
			const count = dep.reworkCount + 1;
			reworkedAny = true;
			this.store.updateSubtask(dep.id, { status: "rework", reworkCount: count, resultSummary: `返工原因：${reason}` });
			this.store.recordEvent(task.id, "subtask-rework", { subtaskId: dep.id, reason, count });
		}
		if (!reworkedAny) {
			this.store.updateSubtask(st.id, { status: "failed", resultSummary: `${reason}（无上游可返工）` });
			return;
		}
		// 自身退回 blocked：上游重做完成后 unblock 重跑
		this.store.updateSubtask(st.id, { status: "blocked", resultSummary: reason.slice(0, 300) });
		// 下游 done 级联回 blocked（被返工的上游结论作废，下游同样作废）
		const rest = this.store.listSubtasks(task.id);
		for (const s of rest) {
			if (s.status !== "done") continue;
			const depsReworked = s.deps.some((d) => rest.some((x) => x.nodeId === d && x.status === "rework"));
			if (depsReworked) this.store.updateSubtask(s.id, { status: "blocked" });
		}
		this.markStaleDownstream(task);
	}

	/** A4 在途预警：上游被返工时，仍拿着旧产物快照在跑的下游节点不会立刻停——
	 * 它们跑到完工后 check 会基于新产物复验兜底，但「输入已作废」必须留痕，
	 * 否则看板上看不出这个节点当前的成果其实建立在过期数据上。 */
	private markStaleDownstream(task: FleetTask): void {
		const rest = this.store.listSubtasks(task.id);
		const invalidated = new Set(rest.filter((x) => x.status === "rework" || x.status === "blocked").map((x) => x.nodeId));
		if (invalidated.size === 0) return;
		for (const s of rest) {
			if (s.status !== "running") continue;
			const staleDeps = s.deps.filter((d) => invalidated.has(d));
			if (staleDeps.length > 0) {
				this.store.recordEvent(task.id, "downstream-stale", { subtaskId: s.id, staleDeps });
				this.store.updateSubtask(s.id, { resultSummary: "上游已返工，当前在途成果基于旧产物（完工后将以新版复验）" });
			}
		}
	}

	/** 会诊结论「换思路返工」：以 Leader 的新指令为返工原因回炉 check 上游，然后继续调度。 */
	async applyConsultRework(taskId: string, checkNodeId: string, instructions: string): Promise<void> {
		const task = this.mustTask(taskId);
		const st = this.store.listSubtasks(taskId).find((s) => s.nodeId === checkNodeId);
		if (!st || st.kind !== "check") return;
		this.reworkCheckUpstream(task, st, `会诊新思路：${instructions}`);
		await this.tick(taskId);
	}

	/** 指挥蚁证据宣判：目标客观无法实现。这是无限返工的唯一出口——
	 * 不成功永远继续返工，除非有具体证据支撑的「真的做不出来」。证据进事件流与 rejectReason。 */
	failTaskImpossible(taskId: string, evidence: string): FleetTask {
		const task = this.mustTask(taskId);
		if (TERMINAL_TASK.has(task.status)) return task;
		this.store.recordEvent(taskId, "task-impossible", { evidence });
		return this.store.updateTask(taskId, { status: "failed", rejectReason: `会诊判定无法实现：${evidence.slice(0, 300)}` });
	}

	/** 工蚁交付：记产物 + checkpoint + 标 done + 再调度一轮。 */
	async completeSubtask(subtaskId: string, resultSummary: string, artifacts: { path: string; kind: FleetArtifactKind; summary?: string }[] = []): Promise<void> {
		const st = this.mustSubtask(subtaskId);
		if (st.status !== "running" && st.status !== "rework") throw new Error(`subtask ${subtaskId} not active (${st.status})`);
		for (const a of artifacts) this.store.addArtifact({ taskId: st.taskId, subtaskId, ...a });
		this.store.updateSubtask(subtaskId, { status: "done", resultSummary });
		this.store.incrementAgentStat(st.role, "succeeded");
		this.store.releaseLease(subtaskId);
		const task = this.mustTask(st.taskId);
		if (this.effects.checkpointWorkspace) {
			await this.effects.checkpointWorkspace({ task, message: `fleet: ${st.role} - ${st.title}` });
		}
		await this.tick(st.taskId);
	}

	/** 传输级失败（模型连不上/进程崩）：retryCount 内重排；超限标 failed。 */
	async failSubtask(subtaskId: string, error: string): Promise<void> {
		const st = this.mustSubtask(subtaskId);
		if (!ACTIVE_SUBTASK.has(st.status)) return;
		this.store.releaseLease(subtaskId);
		const maxRetry = this.opts.maxRetry ?? 2;
		if (st.retryCount < maxRetry) {
			this.store.updateSubtask(subtaskId, { status: "queued", retryCount: st.retryCount + 1, resultSummary: `重试(${st.retryCount + 1})：${error}` });
			this.store.recordEvent(st.taskId, "subtask-retry", { subtaskId, error, count: st.retryCount + 1 });
		} else {
			this.store.updateSubtask(subtaskId, { status: "failed", resultSummary: error });
			this.store.recordEvent(st.taskId, "subtask-failed", { subtaskId, error });
		}
		await this.tick(st.taskId);
	}

	/** Leader 验收通过：review → done 直接交付。review 态本身已蕴含全部 check 节点通过
	 * （有节点没 done 到不了 review），验收签字权在计划卡阶段已授权，不再二次问人。 */
	reviewApprove(taskId: string, report: string): FleetTask {
		const task = this.mustTask(taskId);
		this.assertStatus(task, ["review"]);
		this.store.recordEvent(taskId, "review-approved", { report });
		this.store.recordEvent(taskId, "task-done", { auto: true });
		return this.store.updateTask(taskId, { status: "done" });
	}

	/** 人确认交付：awaiting-deliverable-approval → done。 */
	deliver(taskId: string): FleetTask {
		const task = this.mustTask(taskId);
		this.assertStatus(task, ["awaiting-deliverable-approval"]);
		this.store.recordEvent(taskId, "task-done", {});
		return this.store.updateTask(taskId, { status: "done" });
	}

	/** 验收不通过：点名节点返工（rework→queued，注入原因到 resultSummary）。
	 * 返工无上限——不成功就继续返工；放弃只能走指挥蚁的证据宣判（failTaskImpossible）。 */
	async reviewReject(taskId: string, reworkNodeIds: string[], reason: string): Promise<FleetTask> {
		const task = this.mustTask(taskId);
		this.assertStatus(task, ["review"]);
		const subtasks = this.store.listSubtasks(taskId);
		for (const nodeId of reworkNodeIds) {
			const st = subtasks.find((s) => s.nodeId === nodeId);
			if (!st || st.status !== "done") continue;
			// check 节点没有「重做」可言——它在上游返工后会自动重跑，跳过；级联逻辑会把它退回 blocked。
			if (st.kind === "check") continue;
			const count = st.reworkCount + 1;
			this.store.updateSubtask(st.id, { status: "rework", reworkCount: count, resultSummary: `返工原因：${reason}` });
			this.store.recordEvent(taskId, "subtask-rework", { subtaskId: st.id, reason, count });
		}
		const rest = this.store.listSubtasks(taskId);
		for (const st of rest) {
			if (st.status !== "done") continue;
			const depsReworked = st.deps.some((d) => rest.some((s) => s.nodeId === d && s.status === "rework"));
			if (depsReworked) this.store.updateSubtask(st.id, { status: "blocked" });
		}
		this.markStaleDownstream(task);
		const next = this.store.updateTask(taskId, { status: "dispatch" });
		await this.tick(taskId);
		return next;
	}

	/** A10 人工中止单个子任务：标记 skipped 并级联跳过「依赖它因而永远无法起跑」的下游。
	 * 顺序关键：先标 skipped 再 abort——abort 的终态回流走 failSubtask，看到 skipped 非活跃态自然空转，
	 * 反过来的话重试链会把节点重新排回 queued。done 下游不级联（成果已在），未终态下游递归跳过。 */
	async skipSubtask(taskId: string, subtaskId: string): Promise<void> {
		const task = this.mustTask(taskId);
		const st = this.mustSubtask(subtaskId);
		const active = ["queued", "blocked", "running", "rework"];
		if (!active.includes(st.status)) return;
		this.store.updateSubtask(subtaskId, { status: "skipped", resultSummary: "人工中止" });
		this.store.releaseLease(subtaskId);
		this.store.recordEvent(taskId, "subtask-skipped", { subtaskId });
		if (st.status === "running" && this.effects.abortWorker) {
			await this.effects.abortWorker({ subtaskId }).catch(() => {});
		}
		const skippedNodeIds = new Set([st.nodeId]);
		let cascaded = true;
		while (cascaded) {
			cascaded = false;
			for (const s of this.store.listSubtasks(taskId)) {
				if (!active.includes(s.status) || !s.deps.some((d) => skippedNodeIds.has(d))) continue;
				this.store.updateSubtask(s.id, { status: "skipped", resultSummary: "上游被中止，级联跳过" });
				this.store.releaseLease(s.id);
				this.store.recordEvent(taskId, "subtask-skipped", { subtaskId: s.id, cascadeFrom: st.nodeId });
				if (s.status === "running" && this.effects.abortWorker) {
					await this.effects.abortWorker({ subtaskId: s.id }).catch(() => {});
				}
				skippedNodeIds.add(s.nodeId);
				cascaded = true;
			}
		}
		await this.tick(taskId);
	}

	pauseTask(taskId: string): FleetTask {
		const task = this.mustTask(taskId);
		if (TERMINAL_TASK.has(task.status)) throw new Error(`task ${taskId} is ${task.status}`);
		return this.store.updateTask(taskId, { status: "paused" });
	}

	resumeTask(taskId: string): FleetTask {
		const task = this.mustTask(taskId);
		this.assertStatus(task, ["paused"]);
		return this.store.updateTask(taskId, { status: "dispatch" });
	}

	cancelTask(taskId: string): FleetTask {
		const task = this.mustTask(taskId);
		if (task.status === "done" || task.status === "failed") throw new Error(`task ${taskId} already terminal`);
		for (const st of this.store.listSubtasks(taskId)) this.store.releaseLease(st.id);
		return this.store.updateTask(taskId, { status: "canceled" });
	}

	/** 崩溃恢复：dispatch/monitor 中 lease 过期的 running 子任务回收重排（docs/fleet-plan.md §10）。
	 * consulting 节点一并回 blocked——重启把在飞会诊打断了；重跑 check 后失败计数
	 * 在事件台账里永续，会自然再走「机械返工→会诊」节奏，无需特判。 */
	async recover(): Promise<string[]> {
		const recovered: string[] = [];
		for (const task of this.store.listTasks()) {
			if (task.status !== "dispatch" && task.status !== "monitor") continue;
			for (const st of this.store.listSubtasks(task.id)) {
				if (st.status === "consulting") {
					this.store.updateSubtask(st.id, { status: "blocked", resultSummary: "会诊被重启打断，重新排队校验" });
				}
			}
		}
		for (const subtaskId of this.store.expiredLeases()) {
			const st = this.store.getSubtask(subtaskId);
			if (!st || st.status !== "running") {
				this.store.releaseLease(subtaskId);
				continue;
			}
			this.store.updateSubtask(subtaskId, { status: "queued", resultSummary: "进程失联，重新排队" });
			this.store.releaseLease(subtaskId);
			this.store.recordEvent(st.taskId, "worker-recovered", { subtaskId, reason: "lease-expired" });
			recovered.push(subtaskId);
		}
		// 恢复收官：对每个在途任务补一轮调度——lease 回收重排的节点需要重新派工，
		// 全终态但卡在 monitor 的任务（T3 实战：中止级联后幸存节点早已完工）需要收官判据翻 review。
		// tick 是不动点循环，对无需推进的任务天然 no-op。
		for (const task of this.store.listTasks()) {
			if (task.status !== "dispatch" && task.status !== "monitor") continue;
			await this.tick(task.id);
		}
		return recovered;
	}

	layersFor(taskId: string) {
		const task = this.mustTask(taskId);
		if (!task.plan) return [];
		return topoLayers(task.plan.nodes);
	}

	/** 上游产物注入：依赖节点已登记的产物路径（数据依赖的实体传递面）。 */
	private upstreamArtifactsFor(taskId: string, st: FleetSubtask): string[] {
		if (st.deps.length === 0) return [];
		const byNodeId = new Map(this.store.listSubtasks(taskId).map((s) => [s.nodeId, s.id]));
		const depSubtaskIds = new Set(st.deps.map((d) => byNodeId.get(d)).filter((id): id is string => !!id));
		return this.store
			.listArtifacts(taskId)
			.filter((a) => depSubtaskIds.has(a.subtaskId))
			.map((a) => a.path);
	}

	private leaseTtlMs() {
		return 5 * 60 * 1000;
	}

	private mustTask(id: string): FleetTask {
		const t = this.store.getTask(id);
		if (!t) throw new Error(`fleet task not found: ${id}`);
		return t;
	}

	private mustSubtask(id: string): FleetSubtask {
		const s = this.store.getSubtask(id);
		if (!s) throw new Error(`fleet subtask not found: ${id}`);
		return s;
	}

	private assertStatus(task: FleetTask, allowed: FleetTaskStatus[]) {
		if (!allowed.includes(task.status)) throw new Error(`task ${task.id} in ${task.status}, expected ${allowed.join("/")}`);
	}
}
