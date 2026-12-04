import type { FleetDagNode, FleetPlanCard } from "../../shared/types/fleet";

/**
 * 计划卡校验：Leader 的 LLM 提案必须先过这道结构校验才能进人审/台账（docs/fleet-plan.md §5）。
 * 纯函数、无 IO；每个问题一条 PlanIssue，全部收集后一次返回，供 UI 逐条标红或回给 Leader 重出。
 */

export type PlanIssue = { nodeId?: string; code: string; message: string };

/** 任务级编制裁剪（§1）：task.agentIds 存 role/entity id 混合（TeamPicker 用 role 键，历史数据两可），
 * NULL/空 = 全队。编制过滤后为空（例如成员全部被移出花名册）则回退全队——
 * 宁可全队可用也不让任务因编制悬空而锁死。派工投喂与 plan 结构校验必须走同一个裁剪，
 * 否则指挥官看到一套、校验认另一套。 */
export function scopeAgentsForTask<T extends { role: string; id?: string }>(agents: T[], agentIds: string[] | undefined): T[] {
	if (!agentIds || agentIds.length === 0) return agents;
	const scoped = agents.filter((a) => agentIds.includes(a.role) || (a.id != null && agentIds.includes(a.id)));
	return scoped.length > 0 ? scoped : agents;
}

const NODE_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;

function validateNodeId(id: unknown): id is string {
	return typeof id === "string" && NODE_ID_RE.test(id);
}

/** workspace 相对路径白名单：不允许绝对路径、不允许越界 ..、不允许反斜杠开头。 */
function validateArtifactPath(p: unknown): p is string {
	if (typeof p !== "string" || p.trim() === "") return false;
	if (p.startsWith("/") || /^[a-zA-Z]:[\\/]/.test(p) || p.startsWith("\\\\")) return false;
	return !p.split(/[\\/]+/).some((seg) => seg === "..");
}

export function validatePlanCard(plan: FleetPlanCard, knownRoles?: ReadonlySet<string>): PlanIssue[] {
	const issues: PlanIssue[] = [];
	const nodes = Array.isArray(plan?.nodes) ? plan.nodes : [];
	if (nodes.length === 0) issues.push({ code: "empty-dag", message: "计划必须至少包含一个子任务节点" });

	if (!plan?.understanding || typeof plan.understanding.goal !== "string" || plan.understanding.goal.trim() === "") {
		issues.push({ code: "no-goal", message: "任务理解缺少 goal" });
	}
	if (plan?.consent?.networkEgress === "proxy" && !plan.consent.proxyUrl?.trim()) {
		issues.push({ code: "proxy-missing", message: "出站选择代理时必须填 proxyUrl" });
	}

	const ids = new Set<string>();
	for (const n of nodes) {
		if (!validateNodeId(n?.id)) {
			issues.push({ nodeId: String(n?.id ?? "?"), code: "bad-node-id", message: `节点 id 非法：${String(n?.id)}（小写字母数字开头，可含 -_）` });
			continue;
		}
		if (ids.has(n.id)) issues.push({ nodeId: n.id, code: "dup-node-id", message: `节点 id 重复：${n.id}` });
		ids.add(n.id);
	}

	for (const n of nodes) {
		if (n.kind !== "agent" && n.kind !== "check") issues.push({ nodeId: n.id, code: "bad-kind", message: `节点 ${n.id} 的 kind 必须是 agent/check` });
		if (n.kind === "agent") {
			if (typeof n.role !== "string" || n.role.trim() === "") issues.push({ nodeId: n.id, code: "no-role", message: `节点 ${n.id} 缺少角色` });
			else if (knownRoles && !knownRoles.has(n.role)) issues.push({ nodeId: n.id, code: "unknown-role", message: `节点 ${n.id} 的角色 ${n.role} 不在本任务编制内` });
			if (typeof n.brief !== "string" || n.brief.trim() === "") issues.push({ nodeId: n.id, code: "no-brief", message: `节点 ${n.id} 缺少派工 brief` });
		}
		if (n.kind === "check" && (typeof n.checkCommand !== "string" || n.checkCommand.trim() === "")) {
			issues.push({ nodeId: n.id, code: "no-check-command", message: `check 节点 ${n.id} 缺少 checkCommand` });
		}
		// check 节点是纯机械执行器：不派专家、不写文件，它消费的校验脚本必须由上游 agent 节点产出。
		// 给 check 节点声明产物 = 拆解事故（T0 实证：brief 里写「写一个 check.js」但无任何执行者，首轮必败烧掉一次完整返工）。
		if (n.kind === "check" && Array.isArray(n.expectedArtifacts) && n.expectedArtifacts.length > 0) {
			issues.push({ nodeId: n.id, code: "check-node-artifacts", message: `check 节点 ${n.id} 不得声明产物——它是纯执行器不写文件；把校验脚本的产出挪到上游 agent 节点的 expectedArtifacts` });
		}
		for (const dep of Array.isArray(n.deps) ? n.deps : []) {
			if (!ids.has(dep)) issues.push({ nodeId: n.id, code: "missing-dep", message: `节点 ${n.id} 依赖不存在的节点 ${dep}` });
			if (dep === n.id) issues.push({ nodeId: n.id, code: "self-dep", message: `节点 ${n.id} 不能依赖自己` });
		}
		if (n.timeoutMinutes !== undefined && (typeof n.timeoutMinutes !== "number" || !Number.isFinite(n.timeoutMinutes) || n.timeoutMinutes < 1 || n.timeoutMinutes > 480)) {
			issues.push({ nodeId: n.id, code: "bad-timeout", message: `节点 ${n.id} 的 timeoutMinutes 必须是 1-480 的数字` });
		}
		for (const p of n.expectedArtifacts ?? []) {
			if (!validateArtifactPath(p)) issues.push({ nodeId: n.id, code: "bad-artifact-path", message: `节点 ${n.id} 产物路径越界/非法：${String(p)}` });
		}
	}

	if (hasCycle(nodes)) issues.push({ code: "cycle", message: "依赖关系存在环" });
	return issues;
}

/** Kahn 拓扑：有环返回 true。 */
export function hasCycle(nodes: FleetDagNode[]): boolean {
	const indeg = new Map<string, number>();
	for (const n of nodes) indeg.set(n.id, n.deps.filter((d) => indeg.has(d) || nodes.some((m) => m.id === d)).length);
	const queue = nodes.filter((n) => (indeg.get(n.id) ?? 0) === 0).map((n) => n.id);
	let seen = 0;
	while (queue.length > 0) {
		const cur = queue.pop()!;
		seen += 1;
		for (const n of nodes) {
			if (!n.deps.includes(cur)) continue;
			const d = (indeg.get(n.id) ?? 0) - 1;
			indeg.set(n.id, d);
			if (d === 0) queue.push(n.id);
		}
	}
	return seen !== nodes.length;
}

/** 拓扑分层（看板分栏与调度顺序共用同一口径）：每层节点 deps 全部落在更浅层。 */
export function topoLayers(nodes: FleetDagNode[]): FleetDagNode[][] {
	const byId = new Map(nodes.map((n) => [n.id, n]));
	const depth = new Map<string, number>();
	const visit = (id: string, guard: Set<string>): number => {
		if (depth.has(id)) return depth.get(id)!;
		if (guard.has(id)) return 0;
		guard.add(id);
		const n = byId.get(id);
		const d = !n || n.deps.length === 0 ? 0 : Math.max(...n.deps.map((dep) => visit(dep, guard) + 1));
		depth.set(id, d);
		return d;
	};
	for (const n of nodes) visit(n.id, new Set());
	const layers: FleetDagNode[][] = [];
	for (const n of nodes) {
		const d = depth.get(n.id) ?? 0;
		(layers[d] ??= []).push(n);
	}
	return layers.filter((l) => l.length > 0);
}
