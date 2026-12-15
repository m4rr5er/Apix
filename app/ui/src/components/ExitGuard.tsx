import { useEffect, useRef, useState } from "react";
import { getDefaultStore } from "jotai";
import { exitApi, type ExitActivity } from "../workbench/api";
import { coversLocal, draftRisks, localRisks, needsConfirmation } from "../workbench/exitPolicy";
import {
	queuedMessageCounts,
	ordinaryDraftsAtom,
	pictureDraftsAtom,
	roomDraftsAtom,
	securityAsksAtom,
	sessionActivityAtom,
	notebookOpenAtom,
	settingsRiskAtom,
} from "../atoms";
import { configureDrafts, draftGeneration, draftPolicyAtom, flushDrafts } from "./DraftRecovery";
import { toastAtom } from "../atoms";
import { flushOutboxes, queueVersion } from "./queuePersistence";
import { flushForQuit } from "../workbench/saveParticipant";
import { useT } from "../i18n";
import "../workbench/utilities.css";

function localSnapshot() {
	const store = getDefaultStore();
	const drafts = draftRisks(
		store.get(roomDraftsAtom),
		Object.keys(store.get(pictureDraftsAtom)),
		Object.keys(store.get(ordinaryDraftsAtom)),
	);
	const queues = queuedMessageCounts();
	return {
		drafts,
		settings: store.get(settingsRiskAtom),
		requests: store.get(securityAsksAtom).map((ask) => ask.askId),
		version: queueVersion() + draftGeneration(),
		saveDrafts: store.get(draftPolicyAtom)?.enabled === true,
		pending: localRisks(queues, {}) + drafts.length,
		asks: store.get(securityAsksAtom).length,
		active: Object.keys(store.get(sessionActivityAtom)).sort(),
	};
}
type Snapshot = { activity: ExitActivity; local: ReturnType<typeof localSnapshot> };
/** Capture the real global activity. Never infer idle from the visible tab alone. */
async function inspect(): Promise<Snapshot> {
	return { activity: await exitApi.inspect(), local: localSnapshot() };
}
function warn({ activity: a, local: l }: Snapshot) {
	return needsConfirmation({
		normal: a.normal.length,
		rooms: a.rooms.length,
		pending: l.pending + l.asks + (a.approvals?.length ?? 0) + (a.operations?.length ?? 0) + l.active.length + Number(!!(l.settings?.busy || l.settings?.dirty)),
		unknown: a.unknown,
	});
}

export function ExitGuard() {
	const t = useT(),
		dialog = useRef<HTMLDialogElement>(null),
		pending = useRef(false),
		live = useRef(false);
	const [prompt, show] = useState<Snapshot | null>(null),
		[busy, lock] = useState(false),
		[error, fail] = useState("");
	useEffect(() => {
		void configureDrafts().catch(() => getDefaultStore().set(toastAtom, t("无法读取草稿设置")));
	}, []);
	const clear = () => {
		show(null);
		fail("");
		pending.current = false;
	};
	const finishing = useRef(false);
	async function finish(snapshot: Snapshot) {
		if (finishing.current) return;
		finishing.current = true;
		lock(true);
		fail("");
		try {
			if (snapshot.activity.unknown) {
				show(await inspect());
				return;
			}
			if (!(await flushOutboxes())) throw Error(t("队列未保存，请检查本地存储后重试。"));
			if (!(await flushDrafts())) throw Error(t("草稿保存失败，请检查本地存储。"));
			const notebook = getDefaultStore().get(notebookOpenAtom);
			if (!(await flushForQuit(notebook))) throw Error(t("笔记尚未保存，请返回处理后再退出。"));
			if (!live.current) return;
			const now = localSnapshot();
            if (now.settings?.busy || (now.settings?.dirty && now.settings !== snapshot.local.settings) || !coversLocal(snapshot.local, now) || !(await exitApi.finish(snapshot.activity))) {
				show(await inspect());
				fail(t("工作状态已变化，请重新核对。"));
			}
		} catch (err) {
			show(snapshot);
			fail(String(err));
		} finally {
			finishing.current = false;
			lock(false);
		}
	}
	const request = useRef(async () => {});
	request.current = async () => {
		if (pending.current) return;
		pending.current = true;
		try {
			const current = await inspect();
			if (!live.current) return;
			if (warn(current)) show(current);
			else await finish(current);
		} catch (err) {
			fail(String(err));
			show({ activity: { normal: [], rooms: [], turns: [], unknown: true }, local: localSnapshot() });
		}
	};
	useEffect(() => {
		live.current = true;
		let active = true;
		const sub = exitApi.listen(() => {
			if (active) void request.current();
		});
		void sub.catch((err) => {
			if (active) fail(String(err));
		});
		return () => {
			live.current = false;
			active = false;
			void sub.then((un) => un()).catch(() => undefined);
		};
	}, []);
	useEffect(() => {
		const el = dialog.current;
		if (!el) return;
		if (prompt && !el.open) el.showModal();
		return () => el.close();
	}, [!!prompt]);
	if (!prompt) return null;
	const { activity: a, local: l } = prompt;
	const approvals = new Set([...l.requests,...(a.approvals ?? [])]).size;
	return (
		<dialog
			ref={dialog}
			aria-labelledby="quit-caption"
			className="workbench-scope confirm-card"
			style={{
				margin: "auto",
				color: "var(--fg-100)",
				background: "var(--bg-popover)",
				maxWidth: "94vw",
				width: 432,
				padding: 0,
				border: "1px solid var(--line)",
			}}
			onCancel={(ev) => {
				ev.preventDefault();
				if (!busy) clear();
			}}
			onKeyDown={(ev) => ev.stopPropagation()}
		>
			<section className="flex flex-col gap-3 p-5 text-control text-ink">
				<h2 id="quit-caption" className="text-heading">
					{t("确认退出 Apix？")}
				</h2>
				{l.settings?.busy && <p>{t("设置正在保存，请稍后重试。")}</p>}
                {l.settings?.dirty && <p>{t(l.settings.volatile ? "未保存的设置或接入凭据会丢失。" : "设置草稿已保留，尚未应用。")}</p>}
                {a.unknown && <p className="text-gold">{t("暂时无法核实后台工作状态。")}</p>}
				{a.rooms.length > 0 && (
					<p>
						{t("工作中的员工会话")} · {a.rooms.length}
					</p>
				)}
				{a.normal.length > 0 && (
					<p>
						{t("普通聊天及其他运行实例")} · {a.normal.length}
					</p>
				)}
				{!a.normal.length && !a.rooms.length && l.active.length > 0 && <p>{t("会话仍有活动记录")}</p>}
				{!!a.queued && <p>{t("排队中的员工任务")} · {a.queued}</p>}
				{!!a.help && <p>{t("正在协调或等待协助")} · {a.help}</p>}
				{!!a.handoffs && <p>{t("正在压缩交接")} · {a.handoffs}</p>}
				{approvals > 0 && (
					<p>
						{t("等待审批")} · {approvals}
					</p>
				)}
				{l.pending > l.drafts.length && (
					<p>
						{t("待发队列将保存在本机，重启后需手动核对")} · {l.pending - l.drafts.length}
					</p>
				)}
				{l.drafts.length > 0 && (
					<p className="text-danger">
						{t(l.saveDrafts ? "已建立会话的草稿将保存在本机，未建立的会话或未处理完的附件可能丢失" : "尚未发送的消息和草稿会丢失")} ·{" "}
						{l.drafts.length}
					</p>
				)}
				<p className="text-secondary">{t("退出会中断本机 AI。已发出的操作可能仍会完成，重新打开后请先核对结果。")}</p>
				{error && (
					<p role="alert" className="break-words text-danger">
						{error}
					</p>
				)}
				<footer className="flex flex-wrap justify-end gap-2">
					<button className="co-btn" disabled={busy} onClick={clear}>
						{t("取消")}
					</button>
					<button
						className="co-btn"
						disabled={busy}
						onClick={() =>
							void exitApi
								.background()
								.then(clear)
								.catch((err) => fail(String(err)))
						}
					>
						{t("转入后台继续")}
					</button>
					<button className="co-btn is-primary" disabled={busy} onClick={() => void finish(prompt)}>
						{busy ? t("正在核对…") : a.unknown ? t("重新检查后台工作") : t("停止并退出")}
					</button>
				</footer>
			</section>
		</dialog>
	);
}
