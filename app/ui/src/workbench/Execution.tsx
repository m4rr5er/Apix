import { useState } from "react";
import type { Employee, Turn } from "../company";
import { ct } from "../companyCopy";
import { Input } from "../components/ui-shadcn/input";
import { Sheet } from "../pages/StaffControls";
import { workApi, type AssigneeSuggestion } from "./api";
import { ConsultationEditor } from "./ConsultationEditor";
import { affectedSteps, consultations, validExecution, type BoardPlan, type ExecutionPolicy, type Plan } from "./policy";

export function AssigneePicker({ roomId, plan, index, people, choose }: { roomId: string; plan: Plan; index: number; people: Employee[]; choose: (id: string) => void }) {
	const [busy, lock] = useState(false),
		[error, fail] = useState(false);
	const [result, set] = useState<{ key: string; items: AssigneeSuggestion[] }>();
	const query = plan.nodes[index]?.title.trim();
	const exclude = plan.independent_review ? [...new Set((index === plan.nodes.length - 1 ? plan.nodes.slice(0, -1) : plan.nodes.slice(-1)).map((n) => n.owner).filter(Boolean))] : [];
	const key = JSON.stringify([roomId, query, exclude, people.map((e) => [e.id, e.role, e.skills, e.status])]);
	async function suggest() {
		if (!query || busy) return;
		lock(true);
		fail(false);
		set(undefined);
		try {
			set({ key, items: await workApi.suggestAssignees(roomId, query, exclude) });
		} catch {
			fail(true);
		} finally {
			lock(false);
		}
	}
	const items = result?.key === key ? result.items.filter((r) => people.some((p) => p.id === r.employee)) : null;
	return (
		<div className="basis-full">
			<button type="button" className="co-btn is-sm" disabled={busy || !query} onClick={() => void suggest()}>
				{ct(busy ? "读取中…" : "建议执行员工")}
			</button>
			{error && (
				<p role="alert" className="text-danger">
					{ct("暂时无法获取员工建议")}
				</p>
			)}
			{items && (
				<div className="mt-1 flex flex-wrap gap-1">
					{!items.length && <small>{ct("没有符合条件的员工")}</small>}
					{items.map((r) => (
						<button
							key={r.employee}
							type="button"
							className="co-btn is-sm"
							onClick={() => {
								choose(r.employee);
								set(undefined);
							}}
						>
							{people.find((p) => p.id === r.employee)?.name} · {ct("匹配词项")} {r.matched} · {ct(r.running ? "工作中" : "排队中")} {r.queued}
						</button>
					))}
				</div>
			)}
		</div>
	);
}

export function ExecutionEditor({ leader, people, plan, previous, revising, change }: { leader?: Employee; plan: Plan; people: Employee[]; previous?: ExecutionPolicy; revising: boolean; change: (value: ExecutionPolicy) => void }) {
	const limits = plan.execution ?? {};
	const grants = consultations(plan);
	const reworkEnabled = (plan.independent_review || (!!plan.workspace_version && !!plan.quality_checks?.length)) && !limits.device;
	return (
		<details className="text-caption" open={!validExecution(plan) || undefined}>
			<summary className="cursor-pointer">
				{ct("执行限制")}
				{people.length > 0 && !revising && " · " + ct("工作中请教")}
			</summary>
			{!!people.length && !revising && <ConsultationEditor leader={leader} plan={plan} people={people} change={change} />}
			<div className="mt-2 flex flex-col gap-2">
				<label>
					{ct("任务派工额度")}
					<Input
						className="field"
						type="number"
						min={revising ? (previous?.dispatch_limit ?? plan.nodes.length) : plan.nodes.length + grants.length + (limits.help ? 2 : 0)}
						max={96}
						placeholder={ct("不限")}
						disabled={revising && previous?.dispatch_limit == null}
						value={limits.dispatch_limit ?? ""}
						onChange={(e) => change({ ...limits, dispatch_limit: e.target.value === "" ? null : Number(e.target.value) })}
					/>
				</label>
				<label>
					{ct("共享设备标识")}
					<small className="block text-secondary">{ct("已批准的步骤入队后自动申请，使用结束须在原群核对释放。仅协调逻辑标识，不连接实体设备。")}</small>
					<Input className="field" placeholder="lab-phone-1" maxLength={64} disabled={revising} value={limits.device ?? ""} onChange={(e) => change({ ...limits, device: e.target.value || null, rework_limit: e.target.value ? 0 : limits.rework_limit })} />
				</label>
				<label>
					{ct("产物返工上限")}
					<Input className="field" type="number" min={0} max={3} disabled={revising || !reworkEnabled} value={limits.rework_limit ?? 0} onChange={(e) => change({ ...limits, rework_limit: Number(e.target.value) })} />
				</label>
				{!validExecution(plan) && (
					<p role="alert" className="text-danger">
						{ct("请核对任务执行限制")}
					</p>
				)}
				{revising && previous?.dispatch_limit != null && (limits.dispatch_limit ?? 0) < previous.dispatch_limit && (
					<p role="alert" className="text-danger">
						{ct("已有额度只可提高")}
					</p>
				)}
			</div>
		</details>
	);
}

export function ExecutionStatus({ item, members }: { item: BoardPlan; members: Employee[] }) {
	const grants = consultations(item.plan);
	const limits = item.plan.execution;
	if (!limits || (!limits.device && limits.dispatch_limit == null && !limits.rework_limit && !grants.length)) return null;
	const used = item.dispatches ?? 0,
		exhausted = limits.dispatch_limit != null && used >= limits.dispatch_limit && item.turns.some((t) => t?.status === "queued");
	return (
		<div className="my-2 flex flex-wrap gap-x-3 gap-y-1 text-caption text-secondary">
			{limits.dispatch_limit != null && (
				<span className={exhausted ? "text-danger" : ""}>
					{ct(exhausted ? "任务派工额度已用尽" : "任务派工额度")} {used}/{limits.dispatch_limit}
				</span>
			)}
			{!!limits.rework_limit && (
				<span>
					{ct("产物返工上限")} {item.reworks ?? 0}/{limits.rework_limit}
				</span>
			)}
			{grants.length > 0 && (
				<span>
					{ct("原计划请教上限")} · {grants.length}
				</span>
			)}
			{limits.device && (
				<span className="break-all">
					{ct(item.device_held ? "设备待核对释放" : item.device_waiting ? "等待设备释放" : "共享设备标识")} · {limits.device}
					{item.device_owner ? (
						<span className="block">
							{ct("本群占用人")} · {members.find((e) => e.id === item.device_owner)?.name ?? ct("成员已离开")}
						</span>
					) : (
						item.device_waiting && <span className="block">{ct("设备已占用，等待原群核对释放")}</span>
					)}
				</span>
			)}
		</div>
	);
}

export function ReworkButton({ roomId, item, index, turn, reload }: { roomId: string; item: BoardPlan; index: number; turn: Turn; reload: () => void }) {
	const [title, set] = useState<string | null>(null);
	const limits = item.plan.execution;
	const affected = affectedSteps(item.plan.nodes, index);
	const over = limits?.dispatch_limit != null && (item.dispatches ?? 0) + affected.length > limits.dispatch_limit;
	if (
		!limits?.rework_limit ||
		limits.device ||
		(item.reworks ?? 0) >= limits.rework_limit ||
		item.state !== "active" ||
		item.knowledge_stale ||
		item.prior_operations?.length ||
		item.turns.some((t) => t?.status === "running") ||
		turn.status !== "done" ||
		item.delivery?.phase === "held" ||
		(!(item.plan.independent_review && item.review_passed === false && index < item.plan.nodes.length - 1) && (item.quality?.rev !== item.rev || !item.quality?.results.some((r) => r.check.node === index && ["missing", "empty", "invalid_json"].includes(r.state))))
	)
		return null;
	return (
		<div className="staff mt-2">
			<button type="button" className="co-btn is-sm" onClick={() => set(item.plan.nodes[index].title)}>
				{ct("返工此步骤")}
			</button>
			{title !== null && (
				<Sheet
					name={ct("返工此步骤")}
					yes={ct("确认返工")}
					off={over || !title.trim() || (!!item.plan.independent_review && title.trim() === item.plan.nodes[index].title.trim())}
					close={() => set(null)}
					save={async () => {
						await workApi.qualityRework(roomId, item, index, turn.id, title.trim());
						reload();
					}}
				>
					<label>
						{ct("修正要求")}
						{item.review_passed === false && <span className="block break-words text-caption text-danger">{item.turns.at(-1)?.output}</span>}
						<Input className="field" maxLength={256} value={title} onChange={(e) => set(e.target.value)} />
					</label>
					<p className="mt-2 text-caption text-secondary">{ct("返工会重新执行此步骤并使依赖它的结果失效。请先核对旧操作。")}</p>
					<b>{ct("将重新执行的步骤")}</b>
					{affected.map((k) => (
						<p key={k} className="break-words text-caption">
							{k + 1} · {item.plan.nodes[k].title}
						</p>
					))}
					{over && (
						<p role="alert" className="text-danger">
							{ct("返工及复核额度不足")}
						</p>
					)}
				</Sheet>
			)}
		</div>
	);
}
