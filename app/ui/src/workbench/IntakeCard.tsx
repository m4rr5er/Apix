import { useState } from "react";
import type { Employee, Intake, Message, Room } from "../company";
import { ct } from "../companyCopy";
import { workApi } from "./api";
import { teamSnapshot } from "./leaderPolicy";
import type { BoardPlan } from "./policy";
import type { NewPlan } from "./Tasks";

/** The message, not a component mount, owns the proposal. No automatic model or task calls. */
export function IntakeCard({ room, members, message, card, plans, edit, stale, reload }: { room: Room; members: Employee[]; message: Message; card: Intake; plans: BoardPlan[]; edit: (draft: NewPlan) => void; stale: boolean; reload: () => Promise<void> }) {
	const [busy, wait] = useState(false),
		[error, fail] = useState("");
	const current = card.kind === "revise" ? plans.find((p) => p.plan.id === card.id && p.rev === card.rev && ["active", "paused"].includes(p.state)) : undefined;
	const plan = card.kind === "plan" ? card.plan : current?.plan;
	const name = (id?: string) => members.find((e) => e.id === id)?.name ?? ct("成员已离开");
	if (!plan || stale || card.stale) return <small className="text-caption text-secondary">{ct("此建议已失效")}</small>;
	const draft = card.kind === "revise" ? { ...plan, goal: plan.goal + "\n" + card.change } : plan;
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
		<article className="w-96 max-w-full break-words rounded-xl border border-solid border-edge bg-paper p-4 text-control">
			<div className="flex items-center justify-between gap-2">
				<b>{ct(current ? "修订任务" : plan.kind === "quick" ? "临时任务" : "主线任务")}</b>
				<small className="text-caption text-mark">{ct("待确认")}</small>
			</div>
			{current ? (
				<p className="my-2">
					{plan.goal} · v{current.rev}
				</p>
			) : (
				<p className="my-2 text-secondary">
					<span className="block whitespace-pre-wrap text-ink">{plan.goal}</span>
					{ct("交付负责人")} · {name(plan.delivery_owner)}
				</p>
			)}
			{plan.nodes.map((n, i) => (
				<div key={i} className="border-0 border-t border-solid border-edge py-2">
					<b>
						{i + 1} · {name(n.owner)}
					</b>
					{" · "}
					{n.title}
					{n.after.length > 0 && (
						<small className="block text-caption text-secondary">
							{ct("等待步骤")} {n.after.map((k) => k + 1).join(" / ")}
						</small>
					)}
				</div>
			))}
			<div className="mt-1 text-caption text-secondary">
				{ct("验收要求")} · {plan.criteria}
			</div>
			{card.kind === "revise" && (
				<p className="mt-2 whitespace-pre-wrap">
					{ct("修改要求")} · {card.change}
				</p>
			)}
			{error && (
				<p role="alert" className="text-danger">
					{error}
				</p>
			)}
			<div className="mt-3 flex flex-wrap gap-2">
				<button className="co-btn" disabled={busy} onClick={() => void act(false)}>
					{ct("暂不执行")}
				</button>
				<button className="co-btn" disabled={busy} onClick={() => edit({ kind: plan.kind, goal: plan.goal, previous: current, lead: { scope: card.scope, snapshot: teamSnapshot(room, members), understanding: message.body, plan: draft } })}>
					{ct(current ? "核对修订" : "调整分工")}
				</button>
				{!current && (
					<button className="co-btn is-primary" disabled={busy} onClick={() => void act(true)}>
						{ct("确认并派工")}
					</button>
				)}
			</div>
		</article>
	);
}
