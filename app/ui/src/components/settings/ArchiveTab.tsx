import { useEffect, useState } from "react";
import { useAtomValue, useStore } from "jotai";
import {
	activeProjectIdAtom,
	companyRevisionAtom,
	currentRoomIdAtom,
	loadProjectsAtom,
	loadSessionsAtom,
	openSessionInTabsAtom,
	pageAtom,
	pinnedRoomsAtom,
	projectsAtom,
	sidebarTabAtom,
	sidebarCollapsedAtom,
} from "../../atoms";
import { bridge, type ScannedSession } from "../../bridge";
import { companyApi, type Employee, type Room } from "../../company";
import { useT } from "../../i18n";
import { MIcon } from "../MIcon";
import { RoomPortrait } from "../RoomPortrait";
import { Confirm, Dialog, Head, Icon, Notice, Pick, useCenter } from "./kit";
import { matches } from "./policy";

const tabs = ["消息", "项目会话", "工作区"];
type Item = { id: string; name: string; kind: string; desc: string; time: number; members?: Employee[]; room?: Room; session?: ScannedSession };
function kindOf(r: Room) {
	return r.employee_ids.length === 1 && r.employee_ids[0] === "builtin-hr" ? "HR 会话" : r.kind === "group" ? "群聊" : "私聊";
}
export function ArchiveTab() {
	const t = useT(),
		store = useStore(),
		{ target, lock, busy, leave, toast } = useCenter();
	const projects = useAtomValue(projectsAtom),
		pins = useAtomValue(pinnedRoomsAtom);
	const [counts, count] = useState<Record<number, number>>({});
	const [tab, pick] = useState(target === "projects" ? 2 : target === "sessions" ? 1 : 0);
	useEffect(() => {
		let live = true;
		if (tab !== 0)
			void companyApi
				.listRooms(true)
				.then((list) => {
					if (live) count((prev) => ({ ...prev, 0: list.filter((r) => r.archived).length }));
				})
				.catch(() => {});
		if (tab !== 1)
			void bridge
				.sessionsListArchived()
				.then((list) => {
					if (live) count((prev) => ({ ...prev, 1: list.length }));
				})
				.catch(() => {});
		return () => {
			live = false;
		};
	}, [tab]);
	const [rows, setRows] = useState<Item[] | null>(null),
		[error, fail] = useState(false),
		[rev, refresh] = useState(0);
	const [search, find] = useState(""),
		[type, filter] = useState("全部类型"),
		[order, sort] = useState("最近更新"),
		[multi, select] = useState(false),
		[ids, mark] = useState<string[]>([]),
		[detail, inspect] = useState<Item>(),
		[batch, confirm] = useState(false),
		[receipt, done] = useState<Item[]>([]);
	useEffect(() => {
		let live = true;
		fail(false);
		setRows(null);
		async function read(): Promise<Item[]> {
			if (tab === 2) return projects.filter((p) => p.archived).map((p) => ({ id: p.id, name: p.name, kind: "工作区", desc: p.path, time: p.lastOpenedAt }));
			if (tab === 1)
				return (await bridge.sessionsListArchived()).map((s) => ({
					id: s.path,
					name: s.custom_title || s.first_user_text || s.id,
					desc: s.cwd,
					kind: "项目会话",
					session: s,
					time: s.modified_ms,
				}));
			const [rooms, people] = await Promise.all([companyApi.listRooms(true), companyApi.listEmployees()]);
			return rooms
				.filter((r) => r.archived)
				.map((r) => {
					const members = people.filter((p) => r.employee_ids.includes(p.id));
					return {
						id: r.id,
						name: r.title,
						kind: kindOf(r),
						desc: projects.find((p) => p.id === r.project_id)?.name || members.map((p) => p.name).join("、"),
						time: r.updated_at || r.last_message_at || r.created_at,
						room: r,
						members,
					};
				});
		}
		void read()
			.then((result) => {
				if (live) {
					setRows(result);
					count((prev) => ({ ...prev, [tab]: result.length }));
				}
			})
			.catch(() => {
				if (live) fail(true);
			});
		return () => {
			live = false;
		};
	}, [tab, projects, rev]);
	const visible = (rows || [])
		.filter((x) => (type === "全部类型" || x.kind === type) && matches(search, x.name, x.desc, ...(x.members || []).map((p) => p.name)))
		.sort((a, b) => (order === "按名称" ? a.name.localeCompare(b.name) : order === "最早更新" ? a.time - b.time : b.time - a.time));
	const selected = visible.filter((r) => ids.includes(r.id));
	function navigate(row: Item) {
		store.set(sidebarCollapsedAtom, false);
		store.set(sidebarTabAtom, row.room ? "messages" : "projects");
		if (row.room) {
			store.set(currentRoomIdAtom, row.id);
			store.set(pageAtom, "room");
		} else if (row.session) {
			store.set(openSessionInTabsAtom, row.session);
			store.set(pageAtom, "sessions");
		} else store.set(activeProjectIdAtom, row.id);
	}
	function restore(items: Item[], open = false, undo = false) {
		if (busy || !items.length) return;
		inspect(undefined);
		confirm(false);
		const apply = async () => {
			lock(true);
			const completed: Item[] = [];
			let failures = 0;
			try {
				for (const x of items) {
					try {
						if (x.room) await companyApi.archiveRoom(x.id, undo);
						else if (x.session) {
							const path = await bridge.sessionsRestoreArchived(x.session.path);
							completed.push({ ...x, session: { ...x.session, path } });
							continue;
						} else await bridge.projectsSetArchived(x.id, false);
						completed.push(x);
					} catch {
						failures++;
					}
				}
				if (items[0].room) store.set(companyRevisionAtom, (v) => v + 1);
				else if (items[0].session) await store.set(loadSessionsAtom);
				else await store.set(loadProjectsAtom);
				if (open && completed[0]) {
					navigate(completed[0]);
					return true;
				}
				done(undo ? [] : completed);
				refresh((v) => v + 1);
				select(false);
				mark([]);
				if (failures) toast(t("部分操作失败，请刷新后核对。") + " · " + failures);
			} catch {
				toast(t("刷新列表失败，请重新核对。"));
			} finally {
				lock(false);
			}
			return false;
		};
		if (open) leave(apply);
		else void apply();
	}
	function reset() {
		mark([]);
		select(false);
		find("");
		filter("全部类型");
		done([]);
	}
	function portrait(x: Item) {
		return x.room ? <RoomPortrait room={x.room} people={x.members || []} /> : <MIcon name={x.session ? "forum" : "folder"} size={26} />;
	}
	const choose = (label: string, items: string[], value: string, change: (s: string) => void) => (
		<Pick
			label={t(label)}
			value={value}
			items={items.map((value) => ({ value, label: t(value) }))}
			on={(v) => {
				mark([]);
				change(v);
			}}
		/>
	);

	return (
		<div className="archivepage">
			<Head title={t("归档管理")} sub={t("归档仅从侧栏隐藏，不删除记录。恢复后会回到原分组。")}>
				<button
					className="btn"
					onClick={() =>
						leave(() => {
							store.set(sidebarCollapsedAtom, false);
							store.set(sidebarTabAtom, tab ? "projects" : "messages");
						})
					}
				>
					<MIcon name="view_sidebar" />
					{t("查看侧栏")}
				</button>
			</Head>
			<div className="shelftabs">
				{tabs.map((s, i) => (
					<button
						key={s}
						aria-pressed={i === tab}
						onClick={() => {
							reset();
							pick(i);
						}}
					>
						{t(s)}
						{(i === 2 || counts[i] !== undefined) && <em>{i === 2 ? projects.filter((p) => p.archived).length : counts[i]}</em>}
					</button>
				))}
			</div>
			<div className="archivebar">
				<div className="finder">
					<MIcon name="search" />
					<input
						aria-label={t("搜索归档")}
						placeholder={t("搜索会话、成员或项目")}
						value={search}
						onChange={(e) => {
							find(e.target.value);
							mark([]);
						}}
					/>
					{search && (
						<Icon
							name="close"
							label={t("清空搜索")}
							click={() => {
								find("");
								mark([]);
							}}
						/>
					)}
				</div>
				{!tab && choose("筛选消息类型", ["全部类型", "群聊", "私聊", "HR 会话"], type, filter)}
				{choose("排序", ["最近更新", "最早更新", "按名称"], order, sort)}
				<button
					className="link"
					onClick={() => {
						select(!multi);
						mark([]);
					}}
				>
					{t(multi ? "取消" : "多选")}
				</button>
			</div>
			{multi && (
				<div className="multi">
					<button className="link" onClick={() => mark(visible.map((x) => x.id))}>
						{t("全选当前结果")}
					</button>
					<span className="grow">
						{t("已选")} {selected.length}
					</span>
					<button className="btn primary" disabled={!selected.length} onClick={() => confirm(true)}>
						{t("批量恢复")}
					</button>
				</div>
			)}
			{!!receipt.length && (
				<div role="status" className="receipt">
					<MIcon name="check_circle" />
					<span className="grow">
						{t("已恢复")} · {receipt.length}
					</span>
					{receipt.length === 1 && <button onClick={() => leave(() => navigate(receipt[0]))}>{t("打开")}</button>}
					{!tab && <button onClick={() => restore(receipt, false, true)}>{t("撤销")}</button>}
					<Icon name="close" label={t("关闭")} click={() => done([])} />
				</div>
			)}
			{error ? (
				<Notice warn>
					{t("读取归档失败")}{" "}
					<button className="link" onClick={() => refresh((v) => v + 1)}>
						{t("重试")}
					</button>
				</Notice>
			) : !rows ? (
				<div className="loading">{t("正在读取归档…")}</div>
			) : !visible.length ? (
				<div className="empty">
					<MIcon name="archive" size={28} />
					{t(search || type !== "全部类型" ? "没有匹配的会话" : "没有已归档的内容")}
				</div>
			) : (
				<div className="box shelfbox">
					{visible.map((x) => {
						const checked = ids.includes(x.id);
						return (
							<div className={"record " + (checked ? "marked" : "")} key={x.id}>
								<button className="identity" onClick={() => (multi ? mark(checked ? ids.filter((k) => k !== x.id) : [...ids, x.id]) : inspect(x))}>
									{multi && <span className="checkbox">{checked && <MIcon name="check" />}</span>}
									{portrait(x)}
									<div className="grow">
										<div className="recordname">
											<b>{x.name}</b>
											{x.room && pins.includes(x.id) && (
												<span className="pinflag">
													<MIcon name="keep" />
													{t("原置顶")}
												</span>
											)}
										</div>
										<small>
											{t(x.kind)}
											{x.desc ? " · " + x.desc : ""}
										</small>
									</div>
								</button>
								<time>{x.time ? new Date(x.time).toLocaleDateString() : "—"}</time>
								{!multi && (
									<button className="btn restore" onClick={() => restore([x])}>
										<MIcon name="unarchive" />
										{t("恢复")}
									</button>
								)}
							</div>
						);
					})}
				</div>
			)}
			<div className="fine pref-note">
				<MIcon name="info" />
				{t("点击名称查看详情。按最后更新时间排序，恢复后保留原来的置顶状态。")}
			</div>
			{detail && (
				<Dialog label={detail.name} cancel={() => inspect(undefined)}>
					<div className="snapshot">
						<div className="snapshothead">
							{portrait(detail)}
							<h2>{detail.name}</h2>
							<Icon name="close" label={t("关闭")} click={() => inspect(undefined)} />
						</div>
						<div className="excerpt">
							<small>{t(detail.room ? "最近一条消息" : "位置")}</small>
							<p>{detail.room?.last_preview || detail.desc || "—"}</p>
						</div>
						{detail.members && (
							<div className="pair">
								<span>{t("群成员")}</span>
								<span>{detail.members.map((p) => p.name).join("、")}</span>
							</div>
						)}
						<div className="pair">
							<span>{t("恢复位置")}</span>
							<span>
								{t(detail.kind)} · {detail.desc}
							</span>
						</div>
						<Notice>{t("只恢复列表中的显示，不会发送消息或重启任务。")}</Notice>
						<div className="modalfoot">
							<button className="btn" onClick={() => inspect(undefined)}>
								{t("取消")}
							</button>
							<button className="btn" onClick={() => restore([detail])}>
								{t("仅恢复")}
							</button>
							<button className="btn primary" onClick={() => restore([detail], true)}>
								{t("恢复并打开")}
							</button>
						</div>
					</div>
				</Dialog>
			)}
			{batch && (
				<Confirm title={t("批量恢复") + " · " + selected.length} desc={t("所选内容将回到原分组，不会重启任务。")} cancel={() => confirm(false)}>
					<button className="btn" onClick={() => confirm(false)}>
						{t("取消")}
					</button>
					<button className="btn primary" onClick={() => restore(selected)}>
						{t("确认恢复")}
					</button>
				</Confirm>
			)}
		</div>
	);
}
