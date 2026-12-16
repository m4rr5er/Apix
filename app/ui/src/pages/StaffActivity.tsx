import { useState, useEffect } from "react";
import { useAtom, useAtomValue, useSetAtom } from "jotai";
import { companyApi, companyRevisionAtom, relativeTime, type Employee, type Room, type Turn, type MemorySnapshot } from "../company";
import { employeeTodosAtom, toastAtom, pageAtom } from "../atoms";
import { ct } from "../companyCopy";
import { MIcon } from "../components/MIcon";
import { B, Sheet } from "./StaffControls";
import { memoryFactText } from "./staffPolicy";

/** Shared by the inspector and room drawer. Only read the archive when opened. */
export function StaffMemory({ p }: { p: Employee }) {
	const [snap, set] = useState<MemorySnapshot>(),
		[v, input] = useState(""),
		[busy, wait] = useState(false),
		revision = useAtomValue(companyRevisionAtom),
		toast = useSetAtom(toastAtom),
		page = useSetAtom(pageAtom),
		[archive, show] = useState<string[] | null>(null);
	useEffect(() => {
		let live = true;
		void companyApi
			.memory(p.id)
			.then((x) => live && set(x))
			.catch((e) => live && toast(String(e)));
		return () => {
			live = false;
		};
	}, [p.id, revision, toast]);
	async function change(action: () => Promise<MemorySnapshot>) {
		if (busy) return;
		wait(true);
		try {
			set(await action());
		} catch (e) {
			toast(String(e));
		} finally {
			wait(false);
		}
	}
	function move(fact: string, restore: boolean) {
		void change(async () => {
			const list = await companyApi.archiveFacts(p.id, [fact, restore]);
			if (restore) show(list);
			return companyApi.memory(p.id);
		});
	}
	return (
		<>
			<div className="between">
				<b>
					{ct("全局记忆")} · {snap?.facts.length ?? 0}
				</b>
				<B
					c="link"
					onClick={() =>
						void companyApi
							.archiveFacts(p.id)
							.then(show)
							.catch((e) => toast(String(e)))
					}
				>
					{ct("查看归档")} {snap?.archived ?? 0}
				</B>
			</div>
			<form
				className="row"
				onSubmit={(e) => {
					e.preventDefault();
					if (v.trim())
						void change(async () => {
							const result = await companyApi.memoryWrite(p.id, v.trim());
							input("");
							return result;
						});
				}}
			>
				<input className="grow" placeholder={ct("添加长期记忆")} value={v} disabled={busy} onChange={(e) => input(e.target.value)} />
				<button className="primary icon" title={ct("添加")} disabled={busy || !v.trim()}>
					<MIcon name="add" />
				</button>
			</form>
			{!!snap?.pending.length && (
				<B c="area" onClick={() => page("approvals")}>
					{ct("待我确认")} · {snap.pending.length}
				</B>
			)}
			{snap?.facts.map((x, i) => (
				<div key={i} className="entry row">
					<p className="grow">{memoryFactText(x)}</p>
					<B i="history" disabled={busy} t={ct("归档")} onClick={() => move(x, false)} />
					<B i="delete" disabled={busy} t={ct("删除")} onClick={() => void change(() => companyApi.memoryDelete(p.id, i))} />
				</div>
			))}
			{snap?.topics.map((t) => (
				<small key={t}>{t}</small>
			))}
			{archive && (
				<Sheet name={`${ct("归档")} · ${archive.length}`} close={() => show(null)}>
					{archive.map((x, i) => (
						<div key={i} className="entry row">
							<p className="grow">{memoryFactText(x)}</p>
							<B disabled={busy} c="outline" onClick={() => move(x, true)}>
								{ct("恢复")}
							</B>
						</div>
					))}
				</Sheet>
			)}
		</>
	);
}

/** Manual checklist is local UI state; actual agent turns below it are read-only. */
export function Runs({ p, rooms, enter }: { p: Employee; rooms: Room[]; enter: (room: Room) => void }) {
	const [rows, set] = useState<Turn[]>(),
		revision = useAtomValue(companyRevisionAtom),
		toast = useSetAtom(toastAtom);
	const [all, write] = useAtom(employeeTodosAtom),
		[title, input] = useState("");
	const tasks = all[p.id] ?? [];
	useEffect(() => {
		let live = true;
		void companyApi
			.listEmployeeTurns(p.id)
			.then((x) => live && set(x))
			.catch((e) => {
				if (live) {
					set([]);
					toast(String(e));
				}
			});
		return () => {
			live = false;
		};
	}, [p.id, revision, toast]);
	return (
		<>
			<div className="between">
				<b>{ct("任务清单")}</b>
				<small>
					{tasks.filter((x) => x.done).length} / {tasks.length}
				</small>
			</div>
			<form
				className="row"
				onSubmit={(e) => {
					e.preventDefault();
					if (!title.trim()) return;
					write({ ...all, [p.id]: [{ id: crypto.randomUUID(), title: title.trim(), done: false }, ...tasks] });
					input("");
				}}
			>
				<input className="grow" placeholder={ct("新增任务")} maxLength={300} value={title} onChange={(e) => input(e.target.value)} />
				<button className="primary icon" title={ct("添加")} disabled={!title.trim()}>
					<MIcon name="add" />
				</button>
			</form>
			{tasks.map((t) => (
				<div key={t.id} className="entry row">
					<B
						c={"grow " + (t.done ? "strike" : "")}
						i={t.done ? "check_circle" : "radio_button_unchecked"}
						onClick={() => write({ ...all, [p.id]: tasks.map((x) => (x.id === t.id ? { ...x, done: !x.done } : x)) })}
					>
						{t.title}
					</B>
					<B i="delete" t={ct("删除任务")} onClick={() => write({ ...all, [p.id]: tasks.filter((x) => x.id !== t.id) })} />
				</div>
			))}
			<div className="between">
				<b>{ct("执行记录")}</b>
			</div>
			{!rows?.length ? (
				<small>{rows ? ct("还没跑过回合") : ct("加载中…")}</small>
			) : (
				rows.map((t) => {
					const r = rooms.find((x) => x.id === t.room_id);
					return (
						<B c="area" key={t.id} disabled={!r} onClick={() => r && enter(r)}>
							<div className="grow cut">
								<small>
									{r?.title ?? ct("归档")} · {t.status} · {relativeTime(t.created_at, ct)}
								</small>
								{t.output || t.error || p.task || "—"}
							</div>
							<MIcon name="chevron_right" />
						</B>
					);
				})
			)}
		</>
	);
}
