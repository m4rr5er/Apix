import type { Message, Turn } from "../company";

export type PlanNode = { title: string; owner: string; after: number[] };
export type Plan = { id: string; goal: string; criteria: string; kind: "main" | "quick"; nodes: PlanNode[] };
export type BoardPlan = { plan: Plan; rev: number; state: "active" | "paused" | "accepted" | "cancelled"; turns: (Turn | null)[] };
export type PlanAction = "accept" | "pause" | "resume" | "cancel";
/** IDs are opaque and frequently contain hyphens. Match the known room and employee
 * before interpreting a generated attempt suffix. Never infer ownership by splitting UUIDs. */
export function ownsApproval(sid: string, room: string, employee: string) {
	const root = `company-${room}-${employee}`;
	return sid === root || (sid.startsWith(root) && /^:(work|vision):[a-f0-9-]+$/i.test(sid.slice(root.length)));
}
export type Panel = "timeline" | "tasks" | "files" | "versions" | "memory" | "members";

/** An employee's reply is not a test result. Only the operator can accept a complete plan. */
export function progress(p: BoardPlan) {
	const delivered = p.turns.filter((t) => t?.status === "done" && t.output?.trim()).length;
	const waiting = p.turns.some((t) => t && ["failed", "aborted", "blocked"].includes(t.status));
	const review = p.plan.nodes.length > 0 && delivered === p.plan.nodes.length && p.state === "active";
	return {
		delivered,
		review,
		label:
			p.state === "accepted"
				? "已验收"
				: p.state === "cancelled"
					? "已取消"
					: p.state === "paused"
						? "暂停新派工"
						: review
							? "待你验收"
							: waiting
								? "需要处理"
								: "进行中",
	};
}

/** Never lose previously paged-in history when a new tail snapshot arrives. */
export function mergeMessages(roomId: string, old: Message[], incoming: Message[]) {
	const byId = new Map<string, Message>();
	for (const row of [...old, ...incoming]) if (row.room_id === roomId) byId.set(row.id, row);
	return [...byId.values()].sort((a, b) => a.seq - b.seq);
}
export function contextPercent(raw: number | null | undefined) {
	return typeof raw === "number" && Number.isFinite(raw) && raw >= 0 ? Math.round(raw) : null;
}
export function removeNode(nodes: PlanNode[], index: number) {
	return nodes
		.filter((_, i) => i !== index)
		.map((n) => ({ ...n, after: n.after.filter((i) => i !== index).map((i) => (i > index ? i - 1 : i)) }));
}
export function readyToStart(plan: Plan, ids: string[]) {
	return (
		!!plan.goal.trim() &&
		!!plan.criteria.trim() &&
		plan.nodes.length > 0 &&
		plan.nodes.length <= 12 &&
		plan.nodes.every(
			(n, i) =>
				n.title.trim() &&
				ids.includes(n.owner) &&
				n.owner !== "builtin-hr" &&
				n.after.every((a) => Number.isInteger(a) && a >= 0 && a < i) &&
				new Set(n.after).size === n.after.length,
		)
	);
}
export function turnName(t: Turn | null) {
	if (!t) return "等待前置节点";
	return { running: "工作中", queued: "排队中", done: "已回复", failed: "执行失败", aborted: "已停止", blocked: "待核对" }[t.status];
}
