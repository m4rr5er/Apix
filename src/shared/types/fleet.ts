import type { AgentModelRef } from "./agentProfile";

/**
 * Fleet（多 Agent 任务编排）跨层契约。
 * 设计依据 docs/fleet-plan.md：编排/状态机/产物路由是主进程确定性代码，
 * LLM 只做澄清/规划/验收三类判断；工蚁协作只走产物文件，不走互聊。
 */

/** 任务状态机。awaiting-* 两态是「需要人」的显式信号（页签黄脉冲角标）。 */
export type FleetTaskStatus = "intake" | "clarify" | "plan" | "awaiting-plan-approval" | "dispatch" | "monitor" | "review" | "awaiting-deliverable-approval" | "done" | "failed" | "paused" | "canceled";

/** 子任务状态。blocked = 依赖未就绪；rework = 验收打回待重做。 */
export type FleetSubtaskStatus = "queued" | "blocked" | "running" | "done" | "rework" | "failed" | "skipped" | "consulting";

/** 子任务类别：agent = 工蚁执行；check = 编排器直接跑命令的机器验收节点。 */
export type FleetSubtaskKind = "agent" | "check";

/** 工蚁会话运行时形态：active = 进程在跑；sleeping = 进程已回收、会话文件保留可唤醒。 */
export type FleetWorkerRuntimeState = "active" | "sleeping" | "done" | "failed";

/** 开工授权契约：计划确认时一次性授予，此后不再逐条弹窗。 */
export type FleetConsent = {
	/** 网络出站：local = 本机直连；proxy = 用户提供代理。 */
	networkEgress: "local" | "proxy";
	proxyUrl?: string;
	/** 高危动作白名单（如 "delete-data" "hit-production" "install-deps"），缺省全不授权。 */
	allowedHighRisk: string[];
};

/** 项目级资源约束（不设则回落 FleetSettings 默认）。 */
export type FleetBudget = {
	concurrencyCap?: number;
	maxCostUsd?: number;
	maxTokens?: number;
	maxDurationMs?: number;
};

/** 全局默认 + 项目可覆盖。 */
export type FleetSettings = {
	defaultConcurrencyCap: number;
	defaultMaxCostUsd?: number;
	defaultMaxTokens?: number;
	/** true = 高危动作仍需逐条审批（覆盖开工契约的一揽子授权）。 */
	requirePerActionApproval: boolean;
	/** 工蚁空闲 TTL：超时回收进程转 sleeping（毫秒）。 */
	workerIdleTtlMs: number;
	/** 单工蚁传输层失败多少次后走模型链转移。 */
	modelFailoverThreshold: number;
	/** 单个子任务允许的最大返工轮数，超限升级人决定。 */
	maxReworkRounds: number;
};

/** 指挥蚁产出的任务理解（clarify 阶段收敛物）。 */
export type FleetTaskUnderstanding = {
	goal: string;
	deliverables: string[];
	boundary: string;
};

/** DAG 节点（计划卡/台账共用）。 */
export type FleetDagNode = {
	/** 计划内唯一 id（seq 号或短 slug），供 deps 引用。 */
	id: string;
	kind: FleetSubtaskKind;
	/** kind=agent 时为角色 id（fleetRoles 内置或用户 agentProfileId）；kind=check 时可为 "check"。 */
	role: string;
	title: string;
	/** 派工 brief：工蚁开工指令的正文（Leader 提案，人可改）。 */
	brief: string;
	/** 依赖的上游节点 id（数据依赖：上游产物注入本节点开工指令）。 */
	deps: string[];
	/** 预期产物相对 workspace 的路径/说明。 */
	expectedArtifacts?: string[];
	/** 预期最长执行分钟数（A6 超时分级）：批量采集类长任务由 Leader 声明，缺省走系统默认。 */
	timeoutMinutes?: number;
	/** kind=check 时编排器要执行的命令（cwd = workspace）。 */
	checkCommand?: string;
	/** 覆盖角色默认模型链（计划卡上可换模型）。 */
	modelChainOverride?: AgentModelRef[];
};

/** 计划卡 = 理解 + 授权 + DAG，人签字的唯一对象。 */
export type FleetPlanCard = {
	understanding: FleetTaskUnderstanding;
	consent: FleetConsent;
	budget: FleetBudget;
	nodes: FleetDagNode[];
};

export type FleetTask = {
	id: string;
	projectId: string;
	title: string;
	intakeText: string;
	clarifyLog: FleetClarifyTurn[];
	understanding?: FleetTaskUnderstanding;
	consent?: FleetConsent;
	budget?: FleetBudget;
	plan?: FleetPlanCard;
	status: FleetTaskStatus;
	workspaceDir?: string;
	leaderSessionId?: string;
	rejectReason?: string;
	/** 团队约束：限定的专家角色 id（role 值）列表；undefined/空 = 全员可用。 */
	agentIds?: string[];
	createdAt: number;
	updatedAt: number;
};

/** 澄清随附图片：data 用于渲染层回显（base64 内联），path 为主进程落盘的绝对路径——
 * leader 走 pi CLI stdin 的 @path 引用看图（pi print 实证支持），path 由 service 在答复时物化。 */
export type FleetClarifyImage = { data: string; mimeType: string; path?: string };
export type FleetClarifyTurn = { role: "leader" | "user"; text: string; ts: number; images?: FleetClarifyImage[] };

export type FleetSubtask = {
	id: string;
	taskId: string;
	nodeId: string;
	seq: number;
	kind: FleetSubtaskKind;
	role: string;
	agentEntityId?: string;
	title: string;
	brief: string;
	deps: string[];
	expectedArtifacts?: string[];
	checkCommand?: string;
	modelChain?: AgentModelRef[];
	timeoutMinutes?: number;
	status: FleetSubtaskStatus;
	sessionId?: string;
	/** 最近一次进入 running 的时间（F2 耗时观测）：duration = updatedAt - startedAt。 */
	startedAt?: number;
	resultSummary?: string;
	retryCount: number;
	reworkCount: number;
	failoverCount: number;
	createdAt: number;
	updatedAt: number;
};

export type FleetArtifactKind = "capture" | "analysis" | "script" | "service" | "frontend" | "doc" | "check-output" | "other";

export type FleetArtifact = {
	id: string;
	taskId: string;
	subtaskId: string;
	/** workspace 相对路径。 */
	path: string;
	kind: FleetArtifactKind;
	summary?: string;
	createdAt: number;
};

/** 持久化工蚁实体：身份 + 模型链 + 权限档 + 知识库目录（跨项目复用）。 */
/** 专家团队预设（C1）：存 fleet.db teams 表——编排层可感知、换机不丢。 */
export type FleetTeam = {
	id: string;
	name: string;
	/** 成员角色 id（FleetAgent.role）。 */
	roles: string[];
	createdAt: number;
	updatedAt: number;
};

export type FleetAgent = {
	id: string;
	name: string;
	/** 简介（用户工蚁档案同步而来）；内置种子蚁为空串。 */
	description?: string;
	role: string;
	systemPrompt: string;
	modelChain: AgentModelRef[];
	permissionProfile: string;
	knowledgeDir: string;
	builtin: boolean;
	stats: { tasks: number; succeeded: number; lastActiveAt?: number };
	createdAt: number;
	updatedAt: number;
};

/** Leader/工蚁之间不产生互聊；事件流水是唯一的跨方通信面（UI 看板/未来 IM）。 */
export type FleetEventType =
	| "task-created"
	| "task-status"
	| "leader-message"
	| "clarify-turn"
	| "plan-proposed"
	| "plan-approved"
	| "plan-rejected"
	| "subtask-status"
	| "subtask-artifact"
	| "subtask-rework"
	| "subtask-retry"
	| "subtask-failed"
	| "check-run"
	| "leader-consult"
	| "leader-error"
	| "task-impossible"
	| "review-approved"
	| "worker-recovered"
	| "approval-requested"
	| "worker-spawned"
	| "worker-slept"
	| "worker-woke"
	| "model-failover"
	| "budget-warning"
	| "task-done"
	| "task-failed"
	| "task-reopened"
	| "riskcontrol-consult"
	| "subtask-skipped"
	| "worklog-observed"
	| "downstream-stale"
	| "task-roster-changed";

export type FleetEvent = {
	id: number;
	taskId: string;
	type: FleetEventType;
	payload: Record<string, unknown>;
	ts: number;
};

/** 校验节点执行结果（由编排器记录，不进 LLM）。 */
export type FleetCheckResult = {
	subtaskId: string;
	command: string;
	exitCode: number;
	stdoutTail: string;
	stderrTail: string;
	durationMs: number;
};

/** 预案：验收通过的任务计划沉淀（Raven playbook 概念）——同类新任务起草计划时供指挥蚁参考分工结构。 */
export type FleetPlaybook = {
	id: string;
	title: string;
	goal: string;
	intakeSummary: string;
	/** 原始计划卡 JSON 文本（结构随 Leader 版本演进，台账户不解释只透传）。 */
	planJson: string;
	createdAt: number;
	useCount: number;
};
