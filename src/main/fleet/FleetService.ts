import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import type { FleetTeam, FleetAgent, FleetArtifact, FleetEvent, FleetSubtask, FleetTask } from "../../shared/types/fleet";
import { collectArtifacts, type WorkerOutcome } from "./FleetWorkerRuntime";
import { parseLeaderJson, type FleetLeaderRuntime, type LeaderReviewResult } from "./FleetLeaderRuntime";
import { buildRiskControlConsultPrompt } from "./fleetLeaderPrompt";
import { scopeAgentsForTask } from "./fleetPlan";
import { FleetOrchestrator } from "./FleetOrchestrator";
import type { FleetStore } from "./FleetStore";
import { openSystemPath } from "../fs/openPath";
import { collectReviewEvidence, formatReviewEvidence } from "./fleetReviewEvidence";

/**
 * Fleet 服务层：IPC 只面向本类（对齐 AutomationRunCoordinator 的装配位置）。
 * 把「Leader 结构化判断 → 编排器状态机」串成完整回路；每次状态变化后广播 fleetChanged。
 */

export type FleetChangedEvent = { taskId: string };

export type FleetServiceDeps = {
	store: FleetStore;
	orchestrator: FleetOrchestrator;
	leader?: FleetLeaderRuntime;
	resolveProjectDir: (projectId: string) => string | undefined;
	/** 澄清图片物化落盘根（userData/fleet-clarify-images/<taskId>/）——pi CLI @path 引用要真实文件。 */
	userDataDir: string;
	onChanged: (event: FleetChangedEvent) => void;
	/** 诊断日志（appLogger.warn 形状）：Leader 步骤失败等非阻断异常都进这里。 */
	log?: (message: string) => void;
	/** 在途工蚁实时观测（装配层注入 FleetWorkerRuntime.liveStats）：
	 * 看板水位芯片的数据源——service 不直接持有 worker runtime（中止走编排器 effects），
	 * 观测走只读供应商函数，保持单向依赖。 */
	liveWorkerStats?: () => Map<string, { contextPercent?: number; tokensIn?: number; tokensOut?: number }>;
};

export class FleetService {
	private readonly store: FleetStore;
	private readonly orch: FleetOrchestrator;
	private readonly leader?: FleetLeaderRuntime;
	private readonly resolveProjectDir: (projectId: string) => string | undefined;
	private readonly userDataDir: string;
	private readonly emit: (event: FleetChangedEvent) => void;
	private readonly log?: (message: string) => void;

	private readonly liveWorkerStats?: FleetServiceDeps["liveWorkerStats"];

	constructor(deps: FleetServiceDeps) {
		this.store = deps.store;
		this.userDataDir = deps.userDataDir;
		this.orch = deps.orchestrator;
		this.leader = deps.leader;
		this.resolveProjectDir = deps.resolveProjectDir;
		this.emit = deps.onChanged;
		this.log = deps.log;
		this.liveWorkerStats = deps.liveWorkerStats;
	}

	/** 任务级观测快照：在途工蚁水位（轮询级新鲜）+ 已落账 token 累计——
	 * 看板芯片与任务成本合计的单一取用点。 */
	workerStatsSnapshot(taskId: string): { live: Record<string, { contextPercent?: number; tokensIn?: number; tokensOut?: number }>; totals: { tokens: number; costUsd: number } } {
		const live: Record<string, { contextPercent?: number; tokensIn?: number; tokensOut?: number }> = {};
		const all = this.liveWorkerStats?.();
		if (all) {
			for (const st of this.store.listSubtasks(taskId)) {
				const snap = all.get(st.id);
				if (snap) live[st.id] = snap;
			}
		}
		return { live, totals: this.store.budgetUsed(taskId) };
	}

	listTasks(projectId?: string): FleetTask[] {
		return this.store.listTasks(projectId);
	}

	getTask(taskId: string): FleetTask | null {
		return this.store.getTask(taskId);
	}

	listSubtasks(taskId: string): FleetSubtask[] {
		return this.store.listSubtasks(taskId);
	}

	listArtifacts(taskId: string): FleetArtifact[] {
		return this.store.listArtifacts(taskId);
	}

	/** 交付验收时刻的核心动作：系统默认方式打开产物。
	 * 安全边界——相对路径必须解析在任务 workspace 内（normalize 后以 workspace 前缀校验），
	 * 拒绝 `..` 逃逸与绝对路径：产物路径来自 LLM 与文件系统扫描，不作信任假设。 */
	async openArtifact(taskId: string, relPath: string): Promise<{ ok: boolean; error?: string }> {
		const task = this.mustTask(taskId);
		if (!task.workspaceDir) return { ok: false, error: "workspace 不存在" };
		const trimmed = relPath.trim();
		if (!trimmed || trimmed.includes("\0")) return { ok: false, error: "路径非法" };
		const resolved = resolve(task.workspaceDir, trimmed);
		const root = resolve(task.workspaceDir);
		if (resolved !== root && !resolved.startsWith(root + sep)) return { ok: false, error: "路径越出 workspace" };
		if (!existsSync(resolved)) return { ok: false, error: "文件不存在" };
		const error = await openSystemPath(resolved);
		return error ? { ok: false, error } : { ok: true };
	}

	listEvents(taskId: string, afterId = 0): FleetEvent[] {
		return this.store.listEvents(taskId, afterId);
	}

	listAgents(): FleetAgent[] {
		return this.store.listAgents();
	}

	listTeams(): FleetTeam[] {
		return this.store.listTeams();
	}

	createTeam(input: { name: string; roles: string[] }): FleetTeam {
		return this.store.createTeam({ name: input.name.trim(), roles: input.roles.filter((r) => typeof r === "string" && r.trim()).map((r) => r.trim()) });
	}

	updateTeam(id: string, patch: { name?: string; roles?: string[] }): FleetTeam | null {
		return this.store.updateTeam(id, patch);
	}

	deleteTeam(id: string): void {
		this.store.deleteTeam(id);
	}

	/** 指挥蚁调用在飞状态（taskId → 阶段）：渲染层思考动画的数据源。瞬时不落盘。 */
	listLeaderActivity(): Record<string, string> {
		return Object.fromEntries(this.leaderBusy);
	}

	private readonly leaderBusy = new Map<string, string>();

	private setLeaderBusy(taskId: string, stage: string | null) {
		if (stage) this.leaderBusy.set(taskId, stage);
		else this.leaderBusy.delete(taskId);
		this.changed(taskId);
	}

	createTask(projectId: string, title: string, intakeText: string, agentIds?: string[]): FleetTask {
		const task = this.orch.createTask(projectId, title, intakeText, agentIds);
		this.changed(task.id);
		// intake 即澄清的第一轮输入：建完立刻让 Leader 开问（后台跑，失败在 stepClarify 内落账）。
		void this.stepClarify(task.id).catch((err) => this.log?.(`stepClarify 未捕获异常: ${err instanceof Error ? err.message : String(err)}`));
		return task;
	}

	/** 用户在 clarify 里答了一句：落账后立刻返回，Leader 推下一步后台跑——
	 * 调用要十几秒，阻塞会让渲染层输入框迟迟不敢清空（fleetChanged 广播负责后续界面更新）。 */
	/** 澄清图片物化：base64 落盘为确定性路径的临时文件——pi CLI stdin 的 @path 引用需要真实文件，
	 * 路径确定性（taskId/turnIndex/imgIndex）保证幂等重写；cli cwd 不在工作区，必须用绝对路径。 */
	private materializeClarifyImages(taskId: string, turnIndex: number, images: { data: string; mimeType: string }[]): { data: string; mimeType: string; path: string }[] {
		const dir = join(this.userDataDir, "fleet-clarify-images", taskId);
		mkdirSync(dir, { recursive: true });
		const extOf = (mime: string) => (mime.includes("png") ? "png" : mime.includes("gif") ? "gif" : mime.includes("webp") ? "webp" : "jpg");
		return images.map((img, i) => {
			const filePath = join(dir, `turn${turnIndex}-${i}.${extOf(img.mimeType)}`);
			writeFileSync(filePath, Buffer.from(img.data, "base64"));
			return { ...img, path: filePath };
		});
	}

	async answerClarify(taskId: string, text: string, images?: { data: string; mimeType: string }[]): Promise<{ leaderTurn?: string; ready?: boolean }> {
		const before = this.mustTask(taskId);
		if (before.status === "done" || before.status === "failed" || before.status === "canceled") {
			this.orch.reopenForContinuation(taskId);
		}
		const turnImages = images?.length ? this.materializeClarifyImages(taskId, before.clarifyLog.length, images) : undefined;
		this.orch.appendClarifyTurn(taskId, { role: "user", text, ts: Date.now(), ...(turnImages ? { images: turnImages } : {}) });
		this.changed(taskId);
		void this.stepClarify(taskId).catch((err) => this.log?.("answerClarify 后台澄清异常: " + (err instanceof Error ? err.message : String(err))));
		return { ready: false };
	}

	/** Leader 推一轮 clarify：要么补问一句，要么 ready 并自动起草计划卡。 */
	async stepClarify(taskId: string): Promise<{ leaderTurn?: string; ready?: boolean }> {
		const task = this.mustTask(taskId);
		if (!this.leader) return { ready: false };
		let result: Awaited<ReturnType<FleetLeaderRuntime["clarify"]>>;
		this.setLeaderBusy(taskId, "clarify");
		try {
			result = await this.leader.clarify(task);
		} catch (err) {
			this.recordLeaderError(taskId, err);
			return { ready: false };
		} finally {
			this.setLeaderBusy(taskId, null);
		}
		if (result.type === "questions") {
			// 模型常自带编号（prompt 示例未禁止）——已编号则原样保留否则补序号；历史双重编号由渲染层解析时剥重
			const text = result.questions.map((q, i) => (/^\s*\d{1,2}[.、]/.test(q) ? q : `${i + 1}. ${q}`)).join("\n");
			this.orch.appendClarifyTurn(taskId, { role: "leader", text, ts: Date.now() });
			this.changed(taskId);
			return { leaderTurn: text };
		}
		this.store.updateTask(taskId, { understanding: result.understanding });
		await this.stepPlan(taskId);
		return { ready: true };
	}

	/** Leader 起草计划卡：结构不过把 issues 当驳回原因回喂（留 clarify 继续对齐）。 */
	async stepPlan(taskId: string): Promise<void> {
		const task = this.mustTask(taskId);
		if (!this.leader) return;
		// 任务级编制（§1）：任务限定了专家名单时，只把编制内的角色交给指挥官排兵——
		// 与 proposePlan 的结构校验走同一个裁剪函数，投喂面与校验面不得分叉
		const effectiveRoles = scopeAgentsForTask(this.store.listAgents(), task.agentIds).map((a) => ({ role: a.role, name: a.name, description: a.description }));
		const playbooks = this.store.listPlaybooks(5);
		let plan: Awaited<ReturnType<FleetLeaderRuntime["draftPlan"]>>;
		this.setLeaderBusy(taskId, "plan");
		try {
			plan = await this.leader.draftPlan(task, effectiveRoles, playbooks);
		} catch (err) {
			this.recordLeaderError(taskId, err);
			return;
		} finally {
			this.setLeaderBusy(taskId, null);
		}
		const res = this.orch.proposePlan(taskId, plan);
		if (!res.ok) {
			const reason = res.issues.map((i) => `${i.nodeId ?? "plan"}: ${i.message}`).join("; ");
			this.store.updateTask(taskId, { rejectReason: `计划卡结构问题：${reason}` });
		}
		this.changed(taskId);
	}

	/** clarify 到达上限/用户点「直接出计划」：跳过剩余追问直接让 Leader 写计划卡。 */
	async forcePlan(taskId: string): Promise<void> {
		return this.stepPlan(taskId);
	}

	async approvePlan(taskId: string): Promise<FleetTask> {
		const task = await this.orch.approvePlan(taskId);
		this.changed(taskId);
		return task;
	}

	rejectPlan(taskId: string, reason: string): FleetTask {
		const task = this.orch.rejectPlan(taskId, reason);
		this.changed(taskId);
		// 驳回后必须自动推一轮 leader loop——否则死锁：用户等重草、leader 等用户说话（T5 实证卡死 10 分钟）。
		// 走 stepClarify 而非直接 stepPlan：驳回可能是计划缺陷（直接重草）也可能是理解偏差（需要补问用户），
		// 让指挥官拿着 rejectReason 自己判断——clarify 与 plan 的 prompt 都会消费驳回原因。
		void this.stepClarify(taskId).catch((err) => this.log?.("rejectPlan 后台澄清异常: " + (err instanceof Error ? err.message : String(err))));
		return task;
	}

	/** 任务级编制编辑（§1 用户需求）：开工前可增删本任务专家——指挥官派工只看编制内角色。
	 * 状态守卫：intake/clarify/plan 直接改；awaiting-plan-approval 改了等价于计划作废——
	 * 旧计划是按老编制排的兵，不能让用户误批准一个编制已变的计划，自动退回 clarify 重走。
	 * 开工后（dispatch 起）编制冻结：在途子任务的 role 已经落账，改编制没有意义只有混乱。
	 * agentIds 空数组/null = 全队（与列 NULL 语义一致）。 */
	setTaskAgents(taskId: string, agentIds: string[] | null): FleetTask {
		const task = this.mustTask(taskId);
		// 可编辑 = 无在途执行的全部相位：开工前（澄清/待审批）+ 落地后（待交付确认/终态）——
		// 终态编辑是续作编排：reopenForContinuation 后的新派工本就该用新编制。
		// dispatch/monitor/review/paused 在途相位保持冻结（在途节点已按老编制派工）。
		const editable = ["intake", "clarify", "plan", "awaiting-plan-approval", "awaiting-deliverable-approval", "done", "failed", "canceled"];
		if (!editable.includes(task.status)) {
			throw new Error(`任务执行中（${task.status}），编制冻结——执行暂停或落地后才能调整团队`);
		}
		const roster = this.store.listAgents();
		const knownKeys = new Set(roster.flatMap((a) => [a.role, a.id]));
		const clean = [...new Set((agentIds ?? []).filter((id): id is string => typeof id === "string" && id.trim().length > 0).map((id) => id.trim()))];
		const unknown = clean.filter((id) => !knownKeys.has(id));
		if (unknown.length > 0) throw new Error(`编制包含未知专家（已移出花名册？）：${unknown.join(", ")}`);
		const normalized = clean.length > 0 ? clean : undefined;
		if (task.status === "awaiting-plan-approval") {
			this.store.recordEvent(taskId, "task-roster-changed", { count: normalized?.length ?? 0, invalidatedPlan: true });
			const updated = this.store.updateTask(taskId, {
				agentIds: normalized,
				status: "clarify",
				rejectReason: "任务编制已变更——原计划按老编制排兵，需指挥官按新编制重新起草",
			});
			this.changed(taskId);
			void this.stepClarify(taskId).catch((err) => this.log?.(`编制变更后重澄清异常: ${err instanceof Error ? err.message : String(err)}`));
			return updated;
		}
		this.store.recordEvent(taskId, "task-roster-changed", { count: normalized?.length ?? 0 });
		const updated = this.store.updateTask(taskId, { agentIds: normalized });
		this.changed(taskId);
		return updated;
	}

	/** 启动恢复：intake 状态 = 澄清从未启动（崩溃/旧版本遗留），逐条重启澄清首轮。 */
	recoverIntakeTasks(): string[] {
		const kicked: string[] = [];
		for (const task of this.store.listTasks()) {
			if (task.status !== "intake") continue;
			kicked.push(task.id);
			void this.stepClarify(task.id).catch((err) => this.log?.(`recover intake 未捕获异常: ${err instanceof Error ? err.message : String(err)}`));
		}
		return kicked;
	}

	/** 启动恢复：review 是瞬态（正常链路上验收随收官自动触发）——重启时仍停在 review 的任务
	 * 必然是验收环节被打断的孤儿（崩溃在验收中，或中止收官 tick 刚翻过来还没人验收），逐条补推。 */
	recoverReviewTasks(): string[] {
		const kicked: string[] = [];
		for (const task of this.store.listTasks()) {
			if (task.status !== "review") continue;
			kicked.push(task.id);
			void this.runReview(task.id).catch((err) => this.log?.(`recover review 未捕获异常: ${err instanceof Error ? err.message : String(err)}`));
		}
		return kicked;
	}

	/** Leader 验收一轮：approved→自动交付 done；rework→自动重派返工节点。 */
	async runReview(taskId: string): Promise<LeaderReviewResult | null> {
		if (!this.leader) return null;
		const task = this.mustTask(taskId);
		// 验收证据由编排器真实采集——Leader 没有文件系统权限，不喂证据它只会幻觉实测
		const evidenceText = formatReviewEvidence(collectReviewEvidence(task.workspaceDir));
		const checkRunsText = this.store
			.listEvents(taskId)
			.filter((e) => e.type === "check-run")
			.map((e) => {
				const p = e.payload as { command?: string; pass?: boolean; outputTail?: string };
				return `- ${p.pass ? "通过" : "失败"}: ${p.command ?? ""}${p.outputTail ? `\n  输出: ${p.outputTail}` : ""}`;
			})
			.join("\n");
		this.setLeaderBusy(taskId, "review");
		let result: Awaited<ReturnType<FleetLeaderRuntime["review"]>>;
		try {
			result = await this.leader.review(task, this.store.listSubtasks(taskId), this.store.listArtifacts(taskId), evidenceText, checkRunsText);
		} finally {
			this.setLeaderBusy(taskId, null);
		}
		if (result.approved) {
			this.orch.reviewApprove(taskId, result.report);
			// 预案沉淀：验收通过的分工结构进 playbook 库，下次同类任务起草时供指挥蚁参考。
			// 同 goal 查重——重跑相同任务不产生重复预案；沉淀失败只告警，不影响交付主链路。
			try {
				const goal = task.understanding?.goal ?? task.title;
				if (task.plan && !this.store.findPlaybookByGoal(goal)) {
					this.store.insertPlaybook({ title: task.title, goal, intakeSummary: task.intakeText.slice(0, 300), planJson: JSON.stringify(task.plan) });
				}
			} catch (err) {
				this.log?.(`playbook capture failed: ${err}`);
			}
		} else if (result.verdict === "impossible") {
			this.orch.failTaskImpossible(taskId, result.evidence);
		} else {
			await this.orch.reviewReject(taskId, result.reworkNodes, result.reason);
		}
		this.changed(taskId);
		return result;
	}

	/** 会诊定夺：check 连续失败达阈值后由编排器触发。
	 * rework→以新思路回炉上游；impossible→证据宣判终止任务。
	 * 会诊调用本身失败不能卡死任务——退回机械返工继续（无限返工语义），失败进日志。 */
	async runConsult(taskId: string, checkSubtaskId: string): Promise<void> {
		if (!this.leader) return;
		const task = this.mustTask(taskId);
		const st = this.store.listSubtasks(taskId).find((s) => s.id === checkSubtaskId);
		if (!st) return;
		const failuresText = this.store
			.listEvents(taskId)
			.filter((e) => {
				if (e.type !== "check-run") return false;
				const p = e.payload as { subtaskId?: string; pass?: boolean };
				return p.subtaskId === st.id && !p.pass;
			})
			.slice(-3)
			.map((e, i) => {
				const p = e.payload as { outputTail?: string };
				return `--- 失败${i + 1} ---\n${p.outputTail ?? "（无输出）"}`;
			})
			.join("\n");
		this.setLeaderBusy(taskId, "consult");
		try {
			// 风控硬路由（A1）：花名册有风控对抗工程师时，会诊先由它定夺——escalate/异常才升级指挥官。
			const rcAgent = this.store.listAgents().find((a) => a.name.includes("风控"));
			if (rcAgent?.systemPrompt?.trim()) {
				try {
					const rcVerdict = await this.consultRiskControl(rcAgent.systemPrompt, task, st, failuresText || "（无失败输出留证）");
					if (rcVerdict.decision === "rework") {
						this.store.recordEvent(taskId, "riskcontrol-consult", { subtaskId: st.id, decision: "rework", targetExpert: rcVerdict.targetExpert, reasoning: rcVerdict.reasoning });
						const instructions = `【风控对抗工程师会诊】归因：${rcVerdict.reasoning}\n责任专家：${rcVerdict.targetExpert}\n优化方向：${rcVerdict.instructions}`;
						await this.orch.applyConsultRework(taskId, st.nodeId, instructions);
						this.changed(taskId);
						return;
					}
					if (rcVerdict.decision === "impossible") {
						this.store.recordEvent(taskId, "riskcontrol-consult", { subtaskId: st.id, decision: "impossible" });
						this.orch.failTaskImpossible(taskId, rcVerdict.evidence);
						this.changed(taskId);
						return;
					}
					this.store.recordEvent(taskId, "riskcontrol-consult", { subtaskId: st.id, decision: "escalate", reason: rcVerdict.reason });
					this.log?.(`风控会诊升级指挥官(task ${taskId}): ${rcVerdict.reason}`);
				} catch (err) {
					this.log?.(`风控会诊调用失败(task ${taskId})，回落指挥官会诊: ${err instanceof Error ? err.message : String(err)}`);
				}
			}
			const verdict = await this.leader.consult(task, st, failuresText || "（无失败输出留证）");
			if (verdict.decision === "impossible") {
				this.orch.failTaskImpossible(taskId, verdict.evidence);
			} else {
				await this.orch.applyConsultRework(taskId, st.nodeId, verdict.instructions);
			}
		} catch (err) {
			this.log?.(`会诊失败(task ${taskId})，退回机械返工: ${err instanceof Error ? err.message : String(err)}`);
			await this.orch.applyConsultRework(taskId, st.nodeId, "（会诊调用失败，沿原路继续返工）");
		} finally {
			this.setLeaderBusy(taskId, null);
		}
		this.changed(taskId);
	}

	/** 风控对抗会诊：用 roster 里风控专家自己的人格+知识库做结构化裁决，复用 leader 的结构化补全端口。 */
	private async consultRiskControl(persona: string, task: FleetTask, checkNode: FleetSubtask, failuresText: string): Promise<{ decision: "rework"; targetExpert: string; instructions: string; reasoning: string } | { decision: "impossible"; evidence: string } | { decision: "escalate"; reason: string }> {
		const leader = this.leader;
		if (!leader) throw new Error("leader runtime unavailable");
		const userText = buildRiskControlConsultPrompt(task, checkNode, failuresText);
		return leader.completeStructured(persona, userText, (raw) => {
			const parsed = parseLeaderJson<{ decision?: string; targetExpert?: string; instructions?: string; reasoning?: string; evidence?: string; reason?: string }>(raw);
			const evidence = typeof parsed.evidence === "string" ? parsed.evidence.trim() : "";
			if (parsed.decision === "impossible" && evidence) {
				return { decision: "impossible", evidence };
			}
			if (parsed.decision === "escalate") {
				return { decision: "escalate", reason: (parsed.reason ?? "").trim() || "（未说明）" };
			}
			if (parsed.decision === "rework" && typeof parsed.instructions === "string" && parsed.instructions.trim()) {
				return {
					decision: "rework",
					targetExpert: (parsed.targetExpert ?? "").trim() || "（未指定）",
					instructions: parsed.instructions.trim(),
					reasoning: (parsed.reasoning ?? "").trim() || "（未给出归因）",
				};
			}
			throw new Error("风控会诊输出既不是合法 rework/impossible/escalate");
		});
	}

	pauseTask(taskId: string): FleetTask {
		const task = this.orch.pauseTask(taskId);
		this.changed(taskId);
		return task;
	}

	resumeTask(taskId: string): FleetTask {
		const task = this.orch.resumeTask(taskId);
		this.changed(taskId);
		return task;
	}

	cancelTask(taskId: string): FleetTask {
		const task = this.orch.cancelTask(taskId);
		this.changed(taskId);
		return task;
	}

	async skipSubtask(taskId: string, subtaskId: string): Promise<void> {
		await this.orch.skipSubtask(taskId, subtaskId);
		this.changed(taskId);
	}

	deliver(taskId: string): FleetTask {
		const task = this.orch.deliver(taskId);
		this.changed(taskId);
		return task;
	}

	/** 工蚁会话事件心跳：续租（编排器 recover 靠 lease 判进程失联）。 */
	workerHeartbeat(subtaskId: string) {
		this.store.acquireLease(subtaskId, 5 * 60 * 1000);
	}

	/** 工蚁终态回填：ok→验收产物存在性后 completeSubtask；fail→走重试/失败链。 */
	async handleWorkerDone(subtaskId: string, outcome: WorkerOutcome): Promise<void> {
		const st = this.store.getSubtask(subtaskId);
		if (!st) return;
		// 成本落账（F2/D4 链闭环的最后一块）：终态用量快照进 budget_ledger——成功失败都记，
		// 返工/超时的 token 同样是成本；cost_est 暂无定价数据先记 0，tokens 是硬通货
		if (outcome.usage && (outcome.usage.tokensIn != null || outcome.usage.tokensOut != null)) {
			try {
				this.store.recordBudget(st.taskId, outcome.usage.provider ?? "unknown", outcome.usage.tokensIn ?? 0, outcome.usage.tokensOut ?? 0, 0);
			} catch (err) {
				this.log?.(`成本落账异常(subtask ${subtaskId}): ${err instanceof Error ? err.message : String(err)}`);
			}
		}
		if (!outcome.ok) {
			await this.orch.failSubtask(subtaskId, outcome.summary);
		} else {
			const task = this.mustTask(st.taskId);
			const found = task.workspaceDir ? await collectArtifacts(task.workspaceDir, st) : [];
			const artifacts = [...outcome.artifacts, ...found.filter((f) => !outcome.artifacts.some((o) => o.path === f.path))];
			await this.orch.completeSubtask(subtaskId, outcome.summary, artifacts);
			// B3 台账纪律观测：完工时 workspace 有无 worklog.md——纪律遵守度的第一步数据，不惩罚只观测
			if (task.workspaceDir) {
				try {
					this.store.recordEvent(st.taskId, "worklog-observed", { subtaskId, present: existsSync(join(task.workspaceDir, "worklog.md")) });
				} catch {
					// 观测失败不影响完工结算
				}
			}
			// 全部 done 后编排器停在 review——自动让 Leader 验收一轮
			if (this.store.getTask(st.taskId)?.status === "review") {
				try {
					await this.runReview(st.taskId);
				} catch (err) {
					// Leader 验收异常不阻断：任务停在 review 可重试，但异常必须留痕
					this.log?.(`runReview 异常(task ${st.taskId}): ${err instanceof Error ? err.message : String(err)}`);
					this.store.recordEvent(st.taskId, "leader-error", { stage: "review", message: err instanceof Error ? err.message : String(err) });
				}
			}
		}
		this.changed(st.taskId);
	}

	/**
	 * Leader 调用失败可见化：错误落进 clarify 线程（用户能看到并知道怎么处理），
	 * 而不是无声卡在 intake/clarify。用户回复任意内容即自然触发重试。
	 */
	private recordLeaderError(taskId: string, err: unknown) {
		const message = err instanceof Error ? err.message : String(err);
		this.log?.(`Leader 调用失败(task ${taskId}): ${message}`);
		try {
			const task = this.store.getTask(taskId);
			if (task && (task.status === "intake" || task.status === "clarify" || task.status === "plan")) {
				this.orch.appendClarifyTurn(taskId, {
					role: "leader",
					text: `（智能体指挥官调用失败：${message}。请检查「设置 → 通用 → 提示词增强」的模型配置，然后回复任意内容重试）`,
					ts: Date.now(),
				});
			}
		} catch (nested) {
			this.log?.(`recordLeaderError 落账失败: ${nested instanceof Error ? nested.message : String(nested)}`);
		}
		this.changed(taskId);
	}

	private mustTask(taskId: string): FleetTask {
		const t = this.store.getTask(taskId);
		if (!t) throw new Error(`fleet task not found: ${taskId}`);
		return t;
	}

	private changed(taskId: string) {
		this.emit({ taskId });
	}
}
