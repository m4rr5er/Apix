import type { Message, Turn } from "../company";

export type PlanNode = { title: string; owner: string; after: number[] };
export type KnowledgeRef = { key: string; rev: number; digest: string };
export type KnowledgeScope = { room: string; project: string; members: string[]; epoch: number };
export type Publication = {
	reference: KnowledgeRef;
	active: boolean;
	body: string | null;
	source: string;
	created: number;
	members: string[];
	epoch: number;
};
export type KnowledgeBoard = { scope: KnowledgeScope; items: Publication[] };
export type KnowledgeEdit = { scope: KnowledgeScope; key: string; expected: number; source: string; body: string | null };
/** Replacement is explicit, even when a newer edition has the same text. */
export function selectReference(items: KnowledgeRef[], next: KnowledgeRef) {
	const rest = items.filter((i) => i.key !== next.key);
	return items.some((i) => i.key === next.key && i.rev === next.rev && i.digest === next.digest) ? rest : [...rest, next];
}
export type QualityRule = "nonempty" | "json";
export type QualityCheck = { node: number; file: string; rule: QualityRule };
export type QualityResult = {
	check: QualityCheck;
	state: "passed" | "missing" | "empty" | "invalid_json" | "pending" | "unverifiable";
	candidate: string | null;
	digest: string | null;
};
export type HelpSuggestion = { node: number; employee: string; reason: string };
export type Consultation = { node: number; employee: string; model: string };
export type ExecutionPolicy = { help?: { leader: string; model: string }; consult?: { employee: string; model: string }; consults?: Consultation[]; dispatch_limit?: number | null; rework_limit?: number; device?: string | null };
export type Plan = {
	execution?: ExecutionPolicy;
	quality_checks?: QualityCheck[];
	workspace_version?: string;
	knowledge?: KnowledgeRef[];
	independent_review?: boolean;
	allow_continuation?: boolean;
	allow_fallback?: boolean;
	id: string;
	goal: string;
	criteria: string;
	delivery_owner?: string;
	kind: "main" | "quick";
	nodes: PlanNode[];
};
export type HelpStatus = {
	request: string;
	node: number;
	question: string;
	peer: string | null;
	model: string | null;
	reason: string | null;
	expires: number | null;
	phase: "reviewing" | "pending" | "approved" | "consulting" | "rejected" | "expired" | "interrupted" | "declined" | "received" | "unknown" | "unavailable";
};
export type RejectedRevision = { rev:number; node:number; title:string; correction:string; reviewer:string; reason:string; candidate:string; changed:number[] };
export type Delivery = { rejected?:RejectedRevision[]; phase: "ready" | "submitted" | "invalid" | "held" | "accepted"; rev: number; digest?: string; failed?: number; leader?: string | null; at?: number | null; entries?: { turn: string; employee: string; output: string; failed: number; workspace?: { result?: string } | null }[] };
export type BoardPlan = {
	delivery?: Delivery | null;
	alerts?: { node: number; kind: "quiet" | "repeat"; at: number }[];
	help?: HelpStatus | null;
	waits?: ("budget" | "device" | "employee" | "hold" | "slots" | "directory" | "review" | null)[];
	exchanges?: { kind: "consult" | "transfer"; source: number; target: string; receiver: number | null; phase: "asking" | "answered" | "received" | "unknown" | "interrupted" | "queued"; at: number }[];
	dispatches?: number;
	reworks?: number;
	device_waiting?: boolean;
	device_owner?: string | null;
	device_held?: boolean;
	device_order?: (number | null)[];
	device_receipts?: { from: string; to: string; at: number; revision: number; device: string }[];
	quality?: { rev: number; results: QualityResult[] } | null;
	knowledge_stale?: boolean;
	prior_operations?: { turn_id: string; rev: number; ordinal: number; started: number; pending: number }[];
	review_passed?: boolean | null;
	acceptance?: { evidence: string; accepted: number } | null;
	plan: Plan;
	rev: number;
	state: "active" | "paused" | "accepted" | "cancelled";
	turns: (Turn | null)[];
};
export type PlanAction = "submit" | "reconcile" | "accept" | "pause" | "resume" | "cancel";
/** IDs are opaque and frequently contain hyphens. Match the known room and employee
 * before interpreting a generated attempt suffix. Never infer ownership by splitting UUIDs. */
export function ownsApproval(sid: string, room: string, employee: string) {
	const root = `company-${room}-${employee}`;
	return sid === root || (sid.startsWith(root) && /^:(work|vision):[a-f0-9-]+$/i.test(sid.slice(root.length)));
}
export type Panel = "timeline" | "tasks" | "files" | "versions" | "memory" | "project" | "members" | "handoff" | "acceptance";

/** An employee's reply is not a test result. Only the operator can accept a complete plan. */
export function progress(p: BoardPlan) {
	const delivered = p.turns.filter((t) => t?.status === "done" && t.output?.trim()).length;
	const waiting = p.turns.some((t) => t && ["failed", "aborted", "blocked"].includes(t.status));
	const complete = p.plan.nodes.length > 0 && delivered === p.plan.nodes.length && p.state === "active";
	const checks = p.plan.quality_checks ?? [];
	const report = p.quality;
	const checked = !checks.length || (report?.rev === p.rev && report.results.length === checks.length && checks.every((c) => report.results.some((r) => r.state === "passed" && !!r.candidate && !!r.digest && r.check.node === c.node && r.check.file === c.file && r.check.rule === c.rule)));
	const failedChecks = !!report && report.rev === p.rev && report.results.some((r) => r.state !== "pending" && r.state !== "passed");
	const packet = p.delivery;
	const held = packet?.phase === "held" || packet?.phase === "invalid";
	const submitted = !p.plan.delivery_owner || (packet?.phase === "submitted" && packet.rev === p.rev && !!packet.digest);
	const review = !held && submitted && complete && checked && !p.knowledge_stale && !p.prior_operations?.length && (!p.plan.independent_review || p.review_passed === true);
	return {
		delivered,
		review,
		label:
			p.state === "accepted"
				? held || !p.acceptance || (!!p.plan.delivery_owner && (packet?.phase !== "accepted" || packet.rev !== p.rev || !packet.digest))
					? "交付依据待核对"
					: "已完成"
				: p.state === "cancelled"
					? "已取消"
					: p.knowledge_stale
						? "依据待核对"
						: p.state === "paused"
							? "暂停新派工"
							: failedChecks
								? "文件检查未通过"
								: held
									? "交付依据待核对"
									: complete && p.review_passed === false
										? "复核未通过"
										: complete && checked && p.plan.delivery_owner && !submitted
											? packet?.phase === "ready"
												? "待提交交付包"
												: "交付依据待核对"
											: review
												? "待你验收"
												: complete
													? checked
														? "复核未通过"
														: "文件检查未通过"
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
/** Topologically ordered nodes: only the correction and its successors rerun. */
export function affectedSteps(nodes: PlanNode[], index: number) {
	const changed = new Set<number>();
	nodes.forEach((n, i) => {
		if (i === index || n.after.some((k) => changed.has(k))) changed.add(i);
	});
	return [...changed];
}
export function removeNode(nodes: PlanNode[], index: number) {
	return nodes.filter((_, i) => i !== index).map((n) => ({ ...n, after: n.after.filter((i) => i !== index).map((i) => (i > index ? i - 1 : i)) }));
}
/** A review cannot be delegated to one of the authors, or skip part of the work. */
export function validReview(plan: Plan) {
	if (!plan.independent_review) return true;
	const last = plan.nodes[plan.nodes.length - 1];
	const authors = plan.nodes.slice(0, -1);
	return !!last && authors.length > 0 && last.after.length === authors.length && authors.every((n, i) => n.owner !== last.owner && last.after.includes(i));
}
export function removeStepChecks(checks: QualityCheck[], index: number) {
	return checks.filter((c) => c.node !== index).map((c) => (c.node > index ? { ...c, node: c.node - 1 } : c));
}
export function validChecks(plan: Plan) {
	const checks = plan.quality_checks ?? [];
	return (
		checks.length <= 8 &&
		(!checks.length || !!plan.workspace_version) &&
		new Set(checks.map((c) => JSON.stringify([c.node, c.file, c.rule]))).size === checks.length &&
		checks.every(
			(c) =>
				Number.isInteger(c.node) &&
				c.node >= 0 &&
				c.node < plan.nodes.length - (plan.independent_review ? 1 : 0) &&
				(c.rule === "nonempty" || c.rule === "json") &&
				!!c.file &&
				new TextEncoder().encode(c.file).length <= 500 &&
				!/[\\:\x00-\x1f\x7f]/.test(c.file) &&
				c.file.split("/").every((p) => !!p && !p.startsWith(".") && !p.endsWith(".") && p.trim() === p),
		)
	);
}
export function consultations(plan: Plan): Consultation[] {
	const limits = plan.execution;
	return limits?.consult ? [{ ...limits.consult, node: 0 }] : (limits?.consults ?? []);
}
export function validExecution(plan: Plan) {
	const { help, consult, consults, dispatch_limit: cap, rework_limit: rework = 0, device } = plan.execution ?? {};
	const grants = consultations(plan);
	const reviewer = plan.independent_review ? plan.nodes.at(-1)?.owner : undefined;
	return (
		(!help || (!!help.leader && /^[^/]+\/.+/.test(help.model) && !plan.knowledge?.length && grants.length + Number(!!plan.independent_review) < plan.nodes.length)) &&
		!(consult && consults?.length) &&
		grants.length + Number(!!help) <= 4 &&
		new Set(grants.map((c) => c.node)).size === grants.length &&
		grants.every((g) => Number.isInteger(g.node) && !!plan.nodes[g.node] && !plan.knowledge?.length && !!g.employee && g.employee !== plan.nodes[g.node].owner && g.employee !== reviewer && plan.nodes[g.node].owner !== reviewer && /^[^/]+\/.+/.test(g.model)) &&
		(cap == null || (Number.isInteger(cap) && cap >= plan.nodes.length + grants.length + (help ? 2 : 0) && cap <= 96)) &&
		Number.isInteger(rework) &&
		rework >= 0 &&
		rework <= 3 &&
		(!rework || ((!!plan.independent_review || (!!plan.workspace_version && !!plan.quality_checks?.length)) && !device)) &&
		(device == null || /^[a-z0-9_-]{1,64}$/i.test(device))
	);
}
export function readyToStart(plan: Plan, ids: string[]) {
	return (
		(!plan.delivery_owner || plan.nodes.some((n, i) => n.owner === plan.delivery_owner && (!plan.independent_review || i !== plan.nodes.length - 1))) &&
		validReview(plan) &&
		validExecution(plan) &&
		validChecks(plan) &&
		!!plan.goal.trim() &&
		!!plan.criteria.trim() &&
		plan.nodes.length > 0 &&
		plan.nodes.length <= 12 &&
		plan.nodes.every((n, i) => n.title.trim() && ids.includes(n.owner) && n.owner !== "builtin-hr" && n.after.every((a) => Number.isInteger(a) && a >= 0 && a < i) && new Set(n.after).size === n.after.length)
	);
}
/** Feature the main task while it is live or after completion; a live side task comes first only without a main. */
export function primaryPlan(plans: BoardPlan[]) {
	const live = (p: BoardPlan) => p.state === "active" || p.state === "paused";
	return plans.find((p) => p.plan.kind === "main" && live(p)) ?? plans.find(live) ?? plans.find((p) => p.plan.kind === "main") ?? plans[0];
}
export function turnName(t: Turn | null) {
	if (!t) return "等待前置节点";
	return { running: "工作中", queued: "排队中", done: "已回复", failed: "执行失败", aborted: "已停止", blocked: "待核对" }[t.status];
}
