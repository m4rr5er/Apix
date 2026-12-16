import { useState } from "react";
import type { Employee, Intake, Message, Room } from "../company";
import { ct } from "../companyCopy";
import { Avatar } from "../components/RoomPortrait";
import { MIcon } from "../components/MIcon";
import { workApi } from "./api";
import { teamSnapshot } from "./leaderPolicy";
import type { BoardPlan } from "./policy";
import type { NewPlan } from "./Tasks";

/** The message, not a component mount, owns the proposal. No automatic model or task calls. */
export function IntakeCard({ room, members, message, card, plans, edit, stale, reload }: { room: Room; members: Employee[]; message: Message; card: Intake; plans: BoardPlan[]; edit: (draft: NewPlan) => void; stale: boolean; reload: () => Promise<void> }) {
	const [allowCorrection, setCorrection] = useState(false);
	const [selected, select] = useState<Record<number, string>>({});
	const [busy, wait] = useState(false),
		[error, fail] = useState("");
	const current = card.kind === "revise" ? plans.find((p) => p.plan.id === card.id && p.rev === card.rev && ["active", "paused"].includes(p.state)) : undefined;
	const plan = card.kind === "plan" ? card.plan : current?.plan;
	const name = (id?: string) => members.find((e) => e.id === id)?.name ?? ct("成员已离开");
	if (!plan || stale || card.stale) return <small className="text-caption text-secondary">{ct("此建议已失效")}</small>;
	const options = card.kind === "plan" ? (card.assistance ?? []) : [];
	const grants = options.flatMap((h) => {
		const model = selected[h.node];
		return model ? [{ node: h.node, employee: h.employee, model }] : [];
	});
	const review = card.kind === "plan" && plan.independent_review;
	const draft = card.kind === "revise" ? { ...plan, goal: plan.goal + "\n" + card.change } : grants.length || (review && allowCorrection) ? { ...plan, execution: { ...plan.execution, consults: grants, rework_limit: review && allowCorrection ? 1 : 0 } } : plan;
	async function act(approve: boolean) {
		if (busy) return;
		wait(true);
		fail("");
		try {
			if (approve) await workApi.start(room.id, draft, card.scope);
			else await workApi.discardProposal(room.id, card.scope);
			await reload();
		} catch (e) {
			fail(ct(String(e)));
		} finally {
			wait(false);
		}
	}
	return (
		<article className="w-[600px] max-w-full break-words rounded-xl border border-solid border-edge bg-paper p-4 text-control">
			<header className="flex items-start gap-3">
				<span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-muted text-mark">
					<MIcon name={plan.kind === "quick" ? "bolt" : "account_tree"} size={18} />
				</span>
				<div className="min-w-0 flex-1">
					<div className="flex flex-wrap items-center gap-2">
						<b className="text-body">{ct(current ? "修订任务" : plan.kind === "quick" ? "临时任务" : "主线任务")}</b>
						<span className="rounded-full bg-muted px-2 py-0.5 text-caption text-mark">{ct("待确认")}</span>
					</div>
					<small className="mt-0.5 block text-caption text-secondary">
						{plan.nodes.length} {ct("个步骤")} · {new Set(plan.nodes.map((n) => n.owner)).size} {ct("位员工")}
					</small>
				</div>
			</header>
			<div className="my-3 rounded-lg bg-muted p-3">
				{current ? (
					<p className="whitespace-pre-wrap">{plan.goal} · v{current.rev}</p>
				) : (
					<p className="whitespace-pre-wrap">{plan.goal}</p>
				)}
				<div className="mt-2 flex flex-col gap-1 text-caption text-secondary">
					<span>
						<b className="font-medium text-secondary">{ct("验收要求")}</b> · {plan.criteria}
					</span>
					{!current && (
						<span>
							<b className="font-medium text-secondary">{ct("交付负责人")}</b> · {name(plan.delivery_owner)}
						</span>
					)}
					{card.kind === "revise" && (
						<span>
							<b className="font-medium text-secondary">{ct("修改要求")}</b> · {card.change}
						</span>
					)}
				</div>
			</div>
			<div className="grid grid-cols-1 gap-2 min-[640px]:grid-cols-2">
				{plan.nodes.map((n, i) => {
					const owner = members.find((e) => e.id === n.owner);
					const reviewer = review && i === plan.nodes.length - 1;
					return (
						<div key={i} className={"min-w-0 rounded-lg border border-solid p-2.5 " + (reviewer ? "border-[var(--accent-line)] bg-muted" : "border-edge bg-paper")}>
							<div className="flex items-center gap-1.5">
								<span className="grid h-5 w-5 shrink-0 place-items-center rounded-md bg-muted text-caption text-secondary">{i + 1}</span>
								<Avatar avatar={owner?.avatar ?? null} name={owner?.name} size="s24" />
								<span className="min-w-0 flex-1 truncate text-caption font-medium" title={name(n.owner)}>
									{name(n.owner)}
								</span>
								{reviewer && <MIcon name="verified_user" size={15} />}
							</div>
							<div className="mt-1.5 break-words text-control">{n.title}</div>
							<div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-caption text-secondary">
								<span>{n.after.length > 0 ? ct("等待步骤") + " " + n.after.map((k) => k + 1).join(" / ") : ct("无依赖")}</span>
								{reviewer && <span className="text-mark">{ct("独立文本复核")}</span>}
							</div>
						</div>
					);
				})}
			</div>
			{review && (
				<div className="my-2 mt-3 rounded-lg bg-muted p-3 text-caption">
					<div className="flex flex-wrap items-center gap-x-2">
						<b>
							{ct("独立文本复核")} · {name(plan.nodes.at(-1)?.owner)}
						</b>
						<span className="text-secondary">{ct("只核对交付文本，不执行工具或验证实际环境。")}</span>
					</div>
					<label className="mt-2 flex items-start gap-2">
						<input type="checkbox" checked={allowCorrection} disabled={busy} onChange={(event) => setCorrection(event.target.checked)} />
						<span>{ct("允许一次定点返工，仍需另行确认，可能产生费用。")}</span>
					</label>
				</div>
			)}
			{!!options.length && (
				<div className="my-2 rounded-lg bg-muted p-3 text-caption">
					<b>{ct("负责人建议 · 按需请教")}</b>
					{options.map((h) => {
						const e = members.find((x) => x.id === h.employee);
						const model = e?.model_chain?.[0];
						return (
							<label key={h.node} className="mt-2 flex items-start gap-2">
								<input type="checkbox" disabled={!model || busy || e?.status === "paused"} checked={!!selected[h.node]} onChange={(ev) => select((prev) => ({ ...prev, [h.node]: ev.target.checked && model ? model : "" }))} />
								<span className="min-w-0 flex-1 break-words">
									{h.node + 1} · {name(plan.nodes[h.node]?.owner)} → {name(h.employee)}
									<small className="block text-secondary">
										{h.reason} · {model}
									</small>
								</span>
							</label>
						);
					})}
					<p className="mt-2 text-secondary">{ct("未勾选不调用。每项最多一次，问答在本群公开，调用对方模型会占用派工额度，可能产生费用。")}</p>
				</div>
			)}
			{error && (
				<p role="alert" className="mt-2 text-danger">
					{error}
				</p>
			)}
			<div className="mt-3 flex flex-wrap gap-2 border-0 border-t border-solid border-edge pt-3">
				<button className="co-btn" disabled={busy} onClick={() => void act(false)}>
					{ct("暂不执行")}
				</button>
				<button className="co-btn" disabled={busy} onClick={() => edit({ kind: plan.kind, goal: plan.goal, previous: current, lead: { scope: card.scope, snapshot: teamSnapshot(room, members), understanding: message.body, plan: draft } })}>
					{ct(current ? "核对修订" : "调整分工")}
				</button>
				{!current && (
					<button className="co-btn is-primary ml-auto" disabled={busy} onClick={() => void act(true)}>
						{ct("确认并派工")}
					</button>
				)}
			</div>
		</article>
	);
}
