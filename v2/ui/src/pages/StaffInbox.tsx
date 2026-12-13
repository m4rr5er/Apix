import { useState } from "react";
import {ownsApproval} from "../workbench/policy";
import { useAtomValue, useSetAtom } from "jotai";
import { invoke } from "@tauri-apps/api/core";
import { companyAsksAtom, securityAsksAtom, inboxRevisionAtom, pendingMemoriesAtom, pendingErrorAtom, toastAtom } from "../atoms";
import { ct } from "../companyCopy";
import { companyApi, type Employee, type Room } from "../company";
import { B } from "./StaffControls";
import { Avatar } from "../components/RoomPortrait";

/** The room and inbox share a single approval queue. Retain failed requests for retry. */
export function useAnswerAsk() {
	const set = useSetAtom(securityAsksAtom);
	return async (askId: string, allowed: boolean) => {
		await invoke("pi_security_answer", { askId, allowed });
		set((rows) => rows.filter((a) => a.askId !== askId));
	};
}
function Decision({ respond, accept }: { respond: (allowed: boolean) => Promise<void>; accept: string }) {
	const [busy, set] = useState(false),
		toast = useSetAtom(toastAtom);
	async function answer(allowed: boolean) {
		if (busy) return;
		set(true);
		try {
			await respond(allowed);
		} catch (err) {
			toast(String(err));
			set(false);
		}
	}
	return (
		<div className="row">
			<B c="outline" disabled={busy} onClick={() => void answer(false)}>
				{ct("拒绝")}
			</B>
			<B c="primary" disabled={busy} onClick={() => void answer(true)}>
				{accept}
			</B>
		</div>
	);
}
export function StaffInbox({ rooms, people, enter }: { rooms: Room[]; people: Employee[]; enter: (r: Room) => void }) {
	const asks = useAtomValue(companyAsksAtom),
		memories = useAtomValue(pendingMemoriesAtom),
		error = useAtomValue(pendingErrorAtom),
		refresh = useSetAtom(inboxRevisionAtom),
		answer = useAnswerAsk();
	function source(p?: Employee, r?: Room) {
		return (
			<div className="row">
				<Avatar avatar={p?.avatar ?? null} name={p?.name} />
				<b>{p?.name ?? ct("员工")}</b>
				{r && (
					<B c="link" i="forum" onClick={() => enter(r)}>
						{r.title}
					</B>
				)}
			</div>
		);
	}
	return (
		<section className="hub scroll">
			<header>
				<h1>
					{ct("待我确认")} · {asks.length + memories.length}
				</h1>
			</header>
			{asks.map((a) => {
				const r = rooms.find((x) => a.sessionId.startsWith(`company-${x.id}-`));
				const p = r && people.find((x) => ownsApproval(a.sessionId,r.id,x.id));
				return (
					<div className="entry" key={a.askId}>
						{source(p, r)}
						<div className="approval">
							<b>
								{a.tool} · {a.level}
							</b>
							<p>{a.detail}</p>
							<Decision respond={(v) => answer(a.askId, v)} accept={ct("允许执行")} />
						</div>
					</div>
				);
			})}
			{memories.map((m) => (
				<div className="entry" key={m.id}>
					{source(
						people.find((p) => p.id === m.employee_id),
						rooms.find((r) => r.id === m.room_id),
					)}
					<div className="approval">
						<b>{ct("全局记忆")}</b>
						<p>{m.text}</p>
						<Decision
							respond={async (accept) => {
								await companyApi.memoryAccept(m.id, accept);
								refresh((x) => x + 1);
							}}
							accept={ct("写入记忆")}
						/>
					</div>
				</div>
			))}
			{error ? (
				<div className="empty">
					{error}
					<B i="undo" onClick={() => refresh((x) => x + 1)}>
						{ct("重试")}
					</B>
				</div>
			) : (
				!asks.length && !memories.length && <div className="empty">{ct("没有待确认的请求")}</div>
			)}
		</section>
	);
}
