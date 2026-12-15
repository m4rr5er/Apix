import { useState } from "react";
import { teamSnapshot } from "./leaderPolicy";
import { useSetAtom } from "jotai";
import { toastAtom } from "../atoms";
import type { Employee, Room } from "../company";
import { isLeader } from "../pages/staffPolicy";
import { ct } from "../companyCopy";
import { Avatar } from "../components/RoomPortrait";
import { MIcon } from "../components/MIcon";
import { Input } from "../components/ui-shadcn/input";
import { Sheet } from "../pages/StaffControls";
import { ScenePicker } from "./Scenes";
import { SharedResources } from "./SharedResources";
import { Cooperation, waitReason } from "./Cooperation";
import { AssigneePicker, ExecutionEditor, ExecutionStatus, ReworkButton } from "./Execution";
import { Delivery } from "./Delivery";
import { QualityEditor, QualityResults } from "./Quality";
import { ReferencePicker } from "./Knowledge";
import { workApi } from "./api";
import { Suggestions, AttemptEvidence } from "./Assistance";
import { type BoardPlan, type Plan, type PlanNode, type PlanAction, progress, readyToStart, removeNode, removeStepChecks, consultations, turnName, validReview } from "./policy";

export type NewPlan = { kind: Plan["kind"]; goal: string; previous?: BoardPlan; lead?: { plan: Plan; scope: string; understanding: string; snapshot: string } };

/** Only an explicitly approved plan sends work. The initial text is a draft, not an instruction to broadcast. */
export function PlanEditor({
    leader,
	room,
	members,
	initial,
	close,
	started,
}: {
	room: Room;
	members: Employee[];
	initial: NewPlan;
 leader?:Employee;
	close: () => void;
	started: () => void;
}) {
	const stale = !!initial.lead && initial.lead.snapshot !== teamSnapshot(room, members);
	const people = members.filter((e) => !isLeader(e) && e.id !== "builtin-hr" && (!initial.lead || (!e.builtin && e.status !== "paused")));
	const first = people.find((e) => initial.goal.includes("@" + e.name)) ?? people[0];
	const [plan, set] = useState<Plan>(
		() =>
			(initial.previous && {...(initial.lead?.plan ?? initial.previous.plan),execution:{...initial.previous.plan.execution,help:undefined,consult:undefined,consults:undefined}}) ??
            (initial.lead ? {...initial.lead.plan,delivery_owner:initial.lead.plan.delivery_owner??initial.lead.plan.nodes[0]?.owner} : undefined) ?? {
                delivery_owner:first?.id,
				kind: initial.kind,
				goal: initial.goal,
				id: crypto.randomUUID(),
				criteria: "",
				nodes: [{ title: initial.goal, owner: first?.id ?? "", after: [] }],
			},
	);
	const interrupt = initial.previous?.turns.some((t) => t?.status === "running") ?? false;
	const change = (i: number, patch: Partial<PlanNode>) => set((p) => ({ ...p, nodes: p.nodes.map((n, k) => (i === k ? { ...n, ...patch } : n)),execution:patch.owner?{...p.execution,consult:undefined,consults:consultations(p).filter(c=>c.node!==i)}:p.execution }));
	return (
		<div className="staff workbench-scope">
			<Sheet
				name={ct(initial.previous ? "修订任务" : plan.kind === "main" ? "安排主线任务" : "安排临时任务")}
				close={close}
				wide
				off={
					stale ||
                    (!!plan.execution?.help && (plan.execution.help.leader!==leader?.id || plan.execution.help.model!==leader.model_chain[0] || leader.status==='paused')) ||
                    consultations(plan).some(c=>!people.some(e=>e.id===c.employee && e.model_chain?.[0]===c.model && e.status!=="paused")) ||
					!readyToStart(
						plan,
						people.map((p) => p.id),
					)
				}
				yes={ct(interrupt ? "修订并暂停" : initial.previous ? "确认修订" : "确认并派工")}
				save={async () => {
					if (initial.previous) await workApi.revise(room.id, initial.previous.rev, plan, interrupt,initial.lead?.scope);
					else {
						try {
							await workApi.start(room.id, plan, initial.lead?.scope);
						} catch (e) {
							throw ct(String(e));
						}
					}
					started();
				}}
			>
				<div className="flex flex-col gap-3 text-control">
					{initial.lead && (
						<div className="rounded-lg bg-muted p-3">
							<b>
								{ct("项目负责人")} · {ct("需求理解")}
							</b>
							<div className="mt-1 whitespace-pre-wrap break-words">{initial.lead.understanding}</div>
							{stale && (
								<div role="alert" className="text-danger">
									{ct("群聊或成员状态已变化，请重新规划")}
								</div>
							)}
						</div>
					)}
					{initial.previous && (
						<p className="text-caption text-secondary">
							{ct("修改目标或验收要求会重开全部节点。仅调整步骤时保留无关结果；已暂停的计划仍需恢复。请先核实已执行的操作。")}
							{interrupt && <span className="mt-2 block text-danger">{ct("将暂停派工并请求停止受影响的步骤。已发出的操作可能仍会完成，恢复前请核对。")}</span>}
						</p>
					)}
					<label>
						{ct("工作目标")}
						<textarea
							rows={initial.lead ? 4 : 2}
							className="field"
							value={plan.goal}
							maxLength={initial.lead ? 4096 : 1000}
							onChange={(e) => {
								const goal = e.target.value;
								set((p) => ({ ...p, goal, nodes: p.nodes.map((n, i) => (i === 0 && n.title === p.goal ? { ...n, title: goal } : n)) }));
							}}
						/>
					</label>
					<label>
						{ct("验收要求")}
						<textarea
							rows={2}
							className="field"
							value={plan.criteria}
							maxLength={initial.lead ? 2048 : 500}
							placeholder={ct("写明交付物、检查项与禁止事项")}
							onChange={(e) => set({ ...plan, criteria: e.target.value })}
						/>
					</label>
					{room.project_id && room.kind === "group" && !room.employee_ids.includes("builtin-hr") && (
						<ScenePicker
							key={room.id}
							roomId={room.id}
							locked={!!initial.previous}
							selected={plan.workspace_version}
							choose={(workspace_version) => set((p) => ({ ...p, workspace_version, quality_checks: workspace_version ? p.quality_checks : [] }))}
						/>
					)}
					{plan.delivery_owner && <label className="flex flex-wrap items-center gap-2">{ct("交付负责人")}<select aria-label={ct("交付负责人")} value={plan.delivery_owner} onChange={(e)=>set({...plan,delivery_owner:e.target.value})}><option disabled value={plan.delivery_owner} hidden>{people.find(p=>p.id===plan.delivery_owner)?.name??ct("待指派")}</option>{people.filter(p=>plan.nodes.some((n,i)=>n.owner===p.id&&(!plan.independent_review||i!==plan.nodes.length-1))).map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label>}
                    {plan.workspace_version && <QualityEditor plan={plan} change={(quality_checks) => set((p) => ({ ...p, quality_checks }))} />}
					<ReferencePicker key={room.id} room={room} selected={plan.knowledge ?? []} change={(knowledge) => set((p) => ({ ...p, knowledge, execution:knowledge.length?{...p.execution,help:undefined,consults:undefined,consult:undefined}:p.execution }))} />
					<ExecutionEditor leader={leader} people={room.team?people:[]}
						plan={plan}
						previous={initial.previous?.plan.execution}
						revising={!!initial.previous}
						change={(execution) => set((p) => ({ ...p, execution }))}
					/>
					{!initial.lead && <Suggestions roomId={room.id} plan={plan} people={people} apply={next=>set({...next,execution:{...next.execution,consult:undefined,consults:undefined}})} />}
					{plan.nodes.map((n, i) => (
						<div key={i} className="flex flex-col gap-2 rounded-lg bg-muted p-3">
							<div className="flex items-center gap-2">
								<b>{i + 1}</b>
								<Input
									aria-label={ct("节点内容")}
									className="field flex-1"
									value={n.title}
									maxLength={256}
									placeholder={ct("节点内容")}
									onChange={(e) => change(i, { title: e.target.value })}
								/>
								{plan.nodes.length > 1 && (
									<button
										title={ct("移除节点")}
										onClick={() => set((p) => ({ ...p, nodes: removeNode(p.nodes, i), execution:{...p.execution,consults:undefined,consult:undefined}, quality_checks: removeStepChecks(p.quality_checks ?? [], i) }))}
									>
										<MIcon name="close" />
									</button>
								)}
							</div>
							<div className="flex flex-wrap items-center gap-1">
								<small>{ct(plan.independent_review && i===plan.nodes.length-1 ? "独立文本复核" : "执行员工")}</small>
								<AssigneePicker roomId={room.id} plan={plan} index={i} people={people} choose={(owner) => change(i, { owner })} />
								{people.map((p) => (
									<button
										key={p.id}
										aria-pressed={p.id === n.owner}
										className={p.id === n.owner ? "co-btn is-sm is-primary" : "co-btn is-sm is-ghost"}
										onClick={() => change(i, { owner: p.id })}
									>
										{p.name}
									</button>
								))}
							</div>
							{i > 0 && (
								<div className="flex flex-wrap items-center gap-1">
									<small>{ct("等待回复")}</small>
									{plan.nodes.slice(0, i).map((other, k) => (
										<button
											key={k}
											title={other.title}
											className={"co-btn is-sm " + (n.after.includes(k) ? "is-primary" : "is-ghost")}
											aria-pressed={n.after.includes(k)}
											onClick={() => change(i, { after: n.after.includes(k) ? n.after.filter((a) => a !== k) : [...n.after, k] })}
										>
											{k + 1}
										</button>
									))}
									{n.after.length === 0 && <small>{ct("无依赖")}</small>}
								</div>
							)}
						</div>
					))}
					<button
						className="co-btn"
						disabled={plan.nodes.length >= 12}
						onClick={() =>
							set({
								...plan,
								nodes: [...plan.nodes, { title: "", owner: people[plan.nodes.length % people.length]?.id ?? "", after: [plan.nodes.length - 1] }],
							})
						}
					>
						<MIcon name="add" />
						{ct("增加节点")}
					</button>
					{!initial.previous && (
						<button
							type="button"
							className="co-btn is-sm"
							disabled={!!initial.lead?.plan.independent_review}
							aria-pressed={!!plan.independent_review}
							onClick={() => set({ ...plan, independent_review: !plan.independent_review, execution:{...plan.execution,consult:undefined,consults:undefined} })}
						>
							<MIcon name={plan.independent_review ? "check_circle" : "radio_button_unchecked"} />
							{ct("最后一步独立复核交付文本")}
						</button>
					)}
					{!initial.previous && (
						<button
							type="button"
							className="co-btn is-sm"
							aria-pressed={!!plan.allow_continuation}
							onClick={() => set({ ...plan, allow_continuation: !plan.allow_continuation })}
						>
							<MIcon name={plan.allow_continuation ? "check_circle" : "radio_button_unchecked"} />
							{ct("允许员工在上下文紧张时压缩并续作一次（每次执行）")}
						</button>
					)}
					{plan.independent_review && (
						<p className={validReview(plan) ? "text-caption text-secondary" : "text-caption text-danger"}>
							{ct("最后一步须由未参与前序工作的员工负责，并等待所有前序步骤。复核模型只读交付文本，不能执行工具或验证文件。复核未通过时请修订任务。")}
						</p>
					)}
					{!initial.previous && (
						<button
							type="button"
							className="co-btn is-sm"
							aria-pressed={!!plan.allow_fallback}
							onClick={() => set({ ...plan, allow_fallback: !plan.allow_fallback })}
						>
							<MIcon name={plan.allow_fallback ? "check_circle" : "radio_button_unchecked"} />
							{ct("本任务允许同供应商备用模型接手（最多两次）")}
						</button>
					)}
					<p className="text-caption text-secondary">
						{ct("确认后会真实调用员工模型。后续节点将收到上游回复，不代表测试通过。共享目录没有写隔离，修改同一文件请设置前置依赖。")}
					</p>
				</div>
			</Sheet>
		</div>
	);
}

/** Render the actual durable node → pi turn relationship. Acceptance never commits or deploys. */
export function Tasks({
	reviewing = false,
	room,
	members,
	plans,
	onNew,
	reload,
	revise,
}: {
	reviewing?: boolean;
	revise: (item: BoardPlan) => void;
	room: Room;
	members: Employee[];
	plans: BoardPlan[];
	onNew: (kind: Plan["kind"]) => void;
	reload: () => void;
}) {
	const [retry, reviewAttempt] = useState<{ item: BoardPlan; turnId: string; owner: string; title: string } | null>(null);
	const [confirm, ask] = useState<{ item: BoardPlan; action: "accept" | "cancel" | "reconcile"; evidence?: string } | null>(null);
	const toast = useSetAtom(toastAtom);
	const [busy, setBusy] = useState(false);
	const canStart = !room.archived && members.some((e) => !isLeader(e) && e.id !== "builtin-hr");
	async function act(item: BoardPlan, action: PlanAction) {
		if (busy) return;
		setBusy(true);
		try {
			await workApi.control(room.id, item, action);
			reload();
		} finally {
			setBusy(false);
		}
	}
	return (
		<>
			{!reviewing && <SharedResources plans={plans} members={members} />}
            {reviewing && <h3 className="mb-4 text-body">{ct("验收")}</h3>}
			{(["main", "quick"] as const).map((kind) => (
				<section key={kind} className="mb-5">
					<div className="mb-2 flex items-center justify-between">
						<b>{ct(kind === "main" ? "主线任务" : "临时任务")}</b>
						{canStart && !reviewing && (
							<button className="co-btn is-sm is-ghost" onClick={() => onNew(kind)}>
								<MIcon name="add" />
								{ct(kind === "main" ? "新建任务" : "插单")}
							</button>
						)}
					</div>
					{!plans.some((p) => p.plan.kind === kind) && (
						<div className="rounded-lg border border-dashed border-edge p-3 text-center text-caption text-dim">
							{ct(kind === "main" ? "尚未安排主线任务" : "可单独交付，不改变主线进度")}
						</div>
					)}
					{plans
						.filter((p) => p.plan.kind === kind)
						.map((p) => {
							const { review, label, delivered } = progress(p);
							return (
								<details key={p.plan.id} className="mb-2 rounded-lg py-1" open={reviewing || p.state === "active" || p.state === "paused"}>
									<summary className="cursor-pointer break-words">
										<b>{p.plan.goal}</b> · v{p.rev}
										<span className="ml-2 text-caption text-secondary">
											{ct(label)} · {delivered}/{p.plan.nodes.length}
										</span>
									</summary>
									<p className="my-2 whitespace-pre-wrap text-caption text-secondary">
										{p.plan.delivery_owner&&<span className="block">{ct("交付负责人")} · {members.find(m=>m.id===p.plan.delivery_owner)?.name??ct("成员已离开")}</span>}
                                        {ct("验收要求")} · {p.plan.criteria}
										{p.plan.workspace_version && (
											<span className="block">
												{ct("节点独立工作树")} · {p.plan.workspace_version.slice(0, 8)}
											</span>
										)}
										{p.plan.independent_review && (
											<span className="block">
												{ct(p.review_passed === true ? "文本复核通过" : p.review_passed === false ? "复核未通过" : "最后一步独立复核交付文本")}
											</span>
										)}
									</p>
									{!!p.plan.knowledge?.length && (
										<div className="my-2 break-words text-caption">
											<b>{ct("本次依据")}</b>
											{p.plan.knowledge.map((k) => (
												<div key={k.key}>
													{k.key} · v{k.rev} · {k.digest.slice(0, 10)}
												</div>
											))}
											{p.knowledge_stale && <p className="text-danger">{ct("资料已变更或授权失效。旧结果仅供核对，继续前请修订任务。")}</p>}
										</div>
									)}
									<ExecutionStatus item={p} members={members}/>
                                    <Cooperation item={p} members={members}/>
									<QualityResults plan={p} />
                                    <Delivery roomId={room.id} item={p} members={members} reload={reload}/>
									{p.acceptance && (
										<p className="my-2 whitespace-pre-wrap break-words text-caption">
											{ct("验收依据")} · {new Date(p.acceptance.accepted).toLocaleString()}
											<br />
											{p.acceptance.evidence}
										</p>
									)}
									{p.plan.nodes.map((n, i) => {
										const t = p.turns[i],
											e = members.find((x) => x.id === n.owner);
										return (
											<details key={i} className="my-0.5">
												<summary
													className={
														"flex min-h-10 cursor-pointer list-none items-center gap-2 rounded-md px-2 text-control hover:bg-muted " +
														(t?.status === "running" ? "bg-[var(--room-mine)]" : t?.status === "failed" ? "text-danger" : "")
													}
												>
													<MIcon name={p.review_passed === false && i === p.plan.nodes.length-1 ? "warning" : t?.status === "done" ? "check_circle" : t?.status === "running" ? "play_arrow" : "radio_button_unchecked"} />
													<span className="min-w-0 flex-1 break-words">
														<small className="block text-caption text-secondary">
															{i + 1} · {e?.name ?? ct("成员已离开")}
															{n.after.length > 0 ? " ← " + n.after.map((k) => k + 1).join(", ") : ""}
														</small>
														{n.title}
													</span>
													{p.plan.independent_review && i===p.plan.nodes.length-1 && p.review_passed!=null ? (
												<span className={"shrink-0 text-caption " + (p.review_passed ? "text-mark" : "text-danger")}>{ct(p.review_passed ? "复核通过" : "复核未通过")}</span>
											) : <span className="shrink-0 text-caption text-secondary">{ct(waitReason(p,i) ?? (p.state === "cancelled" && !t ? "已取消" : turnName(t)))}</span>}
													<Avatar name={e?.name} avatar={e?.avatar ?? null} size="s24" />
												</summary>
												<div className="text-caption text-secondary">
													{i + 1}. {e?.name ?? ct("成员已离开")}
													{n.after.length > 0 && " ← " + n.after.map((k) => k + 1).join(", ")}
												</div>
												<div className="mt-2 whitespace-pre-wrap break-words text-caption">{t?.error || t?.output || ct("暂无回复")}</div>
												{t && <AttemptEvidence roomId={room.id} key={t.id} id={t.id} reload={reload} />}
												{t && canStart && <ReworkButton key={t.id} roomId={room.id} item={p} index={i} turn={t} reload={reload} />}
												{t && !p.knowledge_stale && canStart && ["active", "paused"].includes(p.state) && ["blocked", "failed", "aborted"].includes(t.status) && (
													<button className="co-btn is-sm" onClick={() => reviewAttempt({ item: p, turnId: t.id, owner: n.owner, title: n.title })}>
														{ct("核对后重派")}
													</button>
												)}
											</details>
										);
									})}
									{["active", "paused"].includes(p.state) && (
										<div className="mt-2 flex flex-wrap gap-1">
											<button
												className="co-btn is-sm"
												disabled={busy || p.knowledge_stale}
												onClick={() =>
													p.prior_operations?.length
														? ask({ item: p, action: "reconcile" })
														: void act(p, p.state === "paused" ? "resume" : "pause").catch((e) => toast(String(e)))
												}
											>
												{ct(p.prior_operations?.length ? "核对旧操作" : p.state === "paused" ? "恢复派工" : "暂停新派工")}
											</button>
											{(p.knowledge_stale || !p.turns.some((t) => t && !["queued", "done", "running"].includes(t.status))) && (
												<button className="co-btn is-sm" onClick={() => revise(p)}>
													{ct("修订任务")}
												</button>
											)}
											{review && (
												<button className="co-btn is-sm is-primary" onClick={() => ask({ item: p, action: "accept" })}>
													{ct("人工验收")}
												</button>
											)}
											<button className="co-btn is-sm is-ghost" onClick={() => ask({ item: p, action: "cancel" })}>
												{ct("取消任务")}
											</button>
										</div>
									)}
								</details>
							);
						})}
				</section>
			))}
			<small className="text-dim">{ct("计数为已回复节点。暂停不打断在途操作；取消会请求中止。")}</small>
			{retry && (
				<div className="staff">
					<Sheet
						name={ct("核对后重派")}
						yes={ct("已核对，重新指派")}
						off={!members.some((m) => !m.builtin && m.id === retry.owner)}
						close={() => reviewAttempt(null)}
						save={async () => {
							await workApi.reassign(room.id, retry.item, retry.turnId, retry.owner);
							reload();
						}}
					>
						<h3>{retry.title}</h3>
						<p>{ct("请核实上次操作未产生重复风险。重派仅针对当前节点，旧记录保留，暂停中的计划不会自动恢复。")}</p>
						{members
							.filter((m) => !m.builtin)
							.map((m) => (
								<button
									key={m.id}
									className={retry.owner === m.id ? "co-btn is-primary" : "co-btn"}
									aria-pressed={retry.owner === m.id}
									onClick={() => reviewAttempt({ ...retry, owner: m.id })}
								>
									{m.name}
								</button>
							))}
					</Sheet>
				</div>
			)}
			{confirm && (
				<div className="staff">
					<Sheet
						name={ct(confirm.action === "reconcile" ? "核对旧操作" : confirm.action === "accept" ? "人工验收" : "取消任务")}
						close={() => ask(null)}
						yes={ct(confirm.action === "reconcile" ? "已核对，恢复派工" : confirm.action === "accept" ? "确认验收" : "确认取消")}
						off={(confirm.action !== "cancel" && !confirm.evidence?.trim()) || (confirm.action==='accept' && !plans.some(p=>p.plan.id===confirm.item.plan.id && p.rev===confirm.item.rev && p.delivery?.digest===confirm.item.delivery?.digest && progress(p).review))}
						save={async () => {
							if (confirm.action !== "cancel" && !confirm.evidence?.trim()) throw Error(ct("请填写实际核对的交付证据。"));
							await workApi.control(room.id, confirm.item, confirm.action, confirm.evidence);
							reload();
							ask(null);
						}}
					>
						<h3>{confirm.item.plan.goal}</h3>
                        {confirm.action==='accept' && confirm.item.delivery?.digest && <p className="break-all text-caption">{ct('交付包')} · v{confirm.item.rev} · {confirm.item.delivery.digest.slice(0,12)}<br/>{ct('实际环境未验证')}</p>}
						{confirm.action === "reconcile" &&
							confirm.item.prior_operations?.map((op) => (
								<div className="my-2 rounded-lg bg-muted p-3 text-caption" key={op.turn_id}>
									<b>
										v{op.rev} · {ct("步骤")} {op.ordinal + 1}
									</b>
									<p>
										{ct("工具调用")} {op.started} · {ct("回执缺失")} {op.pending}
									</p>
									<AttemptEvidence roomId={room.id} id={op.turn_id} />
								</div>
							))}
						{confirm.action !== "cancel" && (
							<label>
								{ct(confirm.action === "reconcile" ? "请记录已检查的文件、外部操作和核对结果。" : "实际核对了哪些交付物和验收条件？")}
								<textarea
									className="field min-h-24 w-full"
									maxLength={4000}
									required
									value={confirm.evidence ?? ""}
									onChange={(e) => ask({ ...confirm, evidence: e.target.value })}
								/>
							</label>
						)}
						<p>{confirm.item.plan.criteria}</p>
						<p>
							{ct(
								confirm.action === "reconcile"
									? "停止无法撤销外部操作。结果不明时请保留暂停。"
									: confirm.action === "accept"
										? "请先核对实际交付物。这里只记录你的验收，不会提交或发布。"
										: "已发出的工具操作可能仍会完成。未派发的后续步骤将取消。",
							)}
						</p>
					</Sheet>
				</div>
			)}
		</>
	);
}
