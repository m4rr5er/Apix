import { useEffect, useState } from "react";
import type { Room, Employee } from "../company";
import { ct } from "../companyCopy";
import type { BoardPlan, HelpStatus } from "./policy";
import { workApi } from "./api";

const labels = { reviewing: "负责人正在协调", pending: "协助待确认", approved: "正在核对协助人", consulting: "正在请教", rejected: "已拒绝请教", expired: "求助已超时", interrupted: "协调已中断", declined: "负责人未推荐人选", received: "答复已送达", unknown: "送达待核对", unavailable: "协助人或执行位不可用" };
export const helpLabel = (h: HelpStatus) => ct(labels[h.phase]);

// Authorization stays in Rust. This timer only expires the visible controls.
export function HelpRequest({ room, plan, help, roster, reload }: { room: Room; plan: BoardPlan; help: HelpStatus; roster: Record<string, Employee>; reload: () => void }) {
	const [busy, lock] = useState(false),
		[error, fail] = useState(""),
		[now, tick] = useState(Date.now);
	const pending = help.phase === "pending";
	const left = Math.max(0, Math.ceil(((help.expires ?? 0) - now) / 1000));
	useEffect(() => {
		if (!pending || !left) return;
		const timer = window.setTimeout(() => tick(Date.now()), 1000);
		return () => window.clearTimeout(timer);
	}, [pending, left, now]);
	const step = plan.plan.nodes[help.node],
		peer = help.peer ? roster[help.peer] : null;
	const unavailable = !peer || !room.employee_ids.includes(peer.id) || peer.status !== "idle" || peer.model_chain[0] !== help.model;
	async function decide(approve: boolean) {
		if (busy || !pending || !left) return;
		lock(true);
		fail("");
		try {
			await workApi.decideHelp(room.id, help.request, approve);
			reload();
		} catch (e) {
			const msg = e instanceof Error ? e.message : String(e);
			fail(ct(msg === "Peer busy" ? "协助人或执行位不可用" : msg));
			lock(false);
			reload();
		}
	}
	return (
		<article className="w-96 max-w-full self-center break-words rounded-xl border border-solid border-edge bg-paper p-4 text-control">
			<div className="flex items-center justify-between gap-2">
				<b>{pending && !left ? ct("求助已超时") : helpLabel(help)}</b>
				{pending && <small className="text-dim">{left} s</small>}
			</div>
			<div className="my-2 text-caption text-secondary">
				{help.node + 1} · {roster[step?.owner]?.name ?? ct("成员已离开")} · {step?.title}
			</div>
			<p>{help.question}</p>
			{peer && (
				<div className="mt-2 rounded-lg bg-muted p-2">
					<b>{peer.name}</b> · {peer.role}
					<p className="text-caption text-secondary">{help.reason}</p>
				</div>
			)}
			{pending && left > 0 && (
				<>
					<p className="my-2 text-caption text-secondary">
						{help.model} · {ct("向对方模型发送问题及其姓名、岗位，问答在本群公开。另计一次派工，可能产生费用。超时不发起请教。")}
					</p>
					{unavailable && <p role="status">{ct("协助人或执行位不可用")}</p>}
					<div className="flex flex-wrap justify-end gap-2">
						<button className="co-btn" disabled={busy} onClick={() => void decide(false)}>
							{ct("暂不请教")}
						</button>
						<button className="co-btn is-primary" disabled={busy || unavailable} onClick={() => void decide(true)}>
							{ct("确认请教")}
						</button>
					</div>
				</>
			)}
			{error && (
				<p role="alert" className="mt-2 text-danger">
					{error}
				</p>
			)}
		</article>
	);
}
