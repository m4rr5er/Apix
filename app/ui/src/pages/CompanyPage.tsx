import { useState, useEffect } from "react";
import { WorkspaceChoice } from "../workbench/WorkspaceChoice";
import { Input } from "../components/ui-shadcn/input";
import { useAtom, useAtomValue, useSetAtom } from "jotai";
import { companyApi, companyRevisionAtom, relativeTime, randomAvatar, type Employee, type Room } from "../company";
import {
	projectsAtom,
	companyActionAtom,
	companyAsksAtom,
	currentRoomIdAtom,
	sidebarTabAtom,
	pageAtom,
	roomDraftsAtom,
	selectedEmployeeAtom,
	toastAtom,
	pendingMemoriesAtom,
} from "../atoms";
import { ct } from "../companyCopy";
import { MIcon } from "../components/MIcon";
import { Avatar } from "../components/RoomPortrait";
import { AvatarSheet } from "./EmployeeAvatar";
import { StaffMemory, Runs } from "./StaffActivity";
import { StaffInbox } from "./StaffInbox";
import { B, Search, Sheet, Details, ChainConfig, SkillConfig, ModelRows, type Close } from "./StaffControls";

const HR = "builtin-hr";
const statuses = { idle: "空闲", working: "工作中", ask: "待确认", paused: "已暂停" };
const sorts = ["默认排序", "最近活跃", "姓名排序", "记忆数量"];
const tabs = ["概览", "全局记忆", "任务"];
type Panel = "actions" | "details" | "edit" | "chain" | "avatar" | "skills" | "delete" | "join" | "group" | "dm" | "archive";
type Open = (kind: Panel, p?: Employee) => void;
type Enter = (room: Room) => void;
function Face({ p, size = "s36" }: { p: Employee; size?: string }) {
	return <Avatar avatar={p.avatar} name={p.name} size={size} />;
}
function Status({ p }: { p: Employee }) {
	return <span className={"status " + p.status}>{ct(statuses[p.status])}</span>;
}
function Tags({ p, compact = false }: { p: Employee; compact?: boolean }) {
	return (
		<div className={"tags " + (compact ? "sk" : "wrap")} title={p.skills.join(" · ")}>
			{p.skills.slice(0, compact ? 2 : undefined).map((s, i) => (
				<span key={s + i}>{s}</span>
			))}
			{compact && p.skills.length > 2 && <small>+{p.skills.length - 2}</small>}
			{!p.skills.length && <small>{compact ? "—" : ct("暂无技能")}</small>}
		</div>
	);
}

/** Bind every editor to a stable employee id, independent of sorting and live status changes. */
export function CompanyPage() {
	const [page, setPage] = useAtom(pageAtom),
		[action, setAction] = useAtom(companyActionAtom),
		setRoom = useSetAtom(currentRoomIdAtom),
		setSidebar = useSetAtom(sidebarTabAtom),
		toast = useSetAtom(toastAtom);
	const revision = useAtomValue(companyRevisionAtom),
		asks = useAtomValue(companyAsksAtom),
		pending = useAtomValue(pendingMemoriesAtom);
	const [people, setPeople] = useState<Employee[]>([]),
		[rooms, setRooms] = useState<Room[]>([]),
		[counts, setCounts] = useState<Record<string, number>>({});
	const [panel, setPanel] = useState<{ kind: Panel; id?: string } | null>(null),
		[error, fail] = useState(""),
		[loaded, ready] = useState(false),
		[refresh, bump] = useState(0);
	const close = () => {
		setPanel(null);
		bump((v) => v + 1);
	};
	const show: Open = (kind, p) => setPanel({ kind, id: p?.id });
	useEffect(() => {
		if (action) {
			setPanel({ kind: action });
			setAction(null);
		}
	}, [action, setAction]);
	useEffect(() => {
		let live = true;
		void Promise.all([companyApi.listEmployees(), companyApi.listRooms(true), page === "company" ? companyApi.memoryCounts() : {}])
			.then(([emps, rs, cs]) => {
				if (live) {
					setPeople(emps.map((p) => ({ ...p, skills: [...new Set(p.skills)], model_chain: [...new Set(p.model_chain)] })));
					setRooms(rs);
					setCounts(cs);
					fail("");
					ready(true);
				}
			})
			.catch((e) => {
				if (live) fail(String(e));
			});
		return () => {
			live = false;
		};
	}, [revision, page, refresh]);
	const enter: Enter = (r) => {
		setRoom(r.id);
		setSidebar("messages");
		setPage("room");
	};
	const active = rooms.filter((r) => !r.archived);
	const target = people.find((x) => x.id === panel?.id);
	async function dm(p: Employee) {
		try {
			const existing = rooms.find((r) => r.kind === "dm" && r.employee_ids[0] === p.id);
			if (existing?.archived) await companyApi.archiveRoom(existing.id, false);
			enter(existing ?? (await companyApi.createRoom({ kind: "dm", title: p.name, employeeIds: [p.id] })));
		} catch (e) {
			toast(String(e));
		}
	}
	const awaiting = new Set(pending.map((m) => m.employee_id));
	for (const a of asks) {
		const r = rooms.find((r) => a.sessionId.startsWith(`company-${r.id}-`));
		if (r) awaiting.add(a.sessionId.slice(r.id.length + 9));
	}
	const list = people.map((p) => (awaiting.has(p.id) ? { ...p, status: "ask" as const } : p));
	return (
		<div className="co-root staff">
			{error && (
				<div className="row red">
					{error}
					<B i="undo" onClick={() => bump((n) => n + 1)}>
						{ct("重试")}
					</B>
				</div>
			)}
			{page === "approvals" ? (
				<StaffInbox people={people} rooms={rooms} enter={enter} />
			) : !loaded ? (
				<div className="empty">{!error && ct("加载中…")}</div>
			) : page === "recruit" ? (
				<Recruit hr={people.find((p) => p.id === HR)} rooms={active} enter={enter} />
			) : (
				<Directory people={list} counts={counts} show={show} dm={dm} rooms={active} enter={enter} />
			)}
			{loaded && panel && (
				<StaffPanels key={panel.kind + panel.id} kind={panel.kind} p={target} people={people} rooms={rooms} show={show} close={close} enter={enter} dm={dm} />
			)}
		</div>
	);
}
function Directory({
	people,
	counts,
	show,
	dm,
	rooms,
	enter,
}: {
	people: Employee[];
	counts: Record<string, number>;
	show: Open;
	dm: (p: Employee) => void;
	rooms: Room[];
	enter: Enter;
}) {
	const [selected, select] = useAtom(selectedEmployeeAtom),
		[peek, setPeek] = useState(false),
		[filter, setFilter] = useState("all"),
		[q, search] = useState(""),
		[order, sort] = useState(0),
		[tab, setTab] = useState(0),
		setPage = useSetAtom(pageAtom);
	const list = people.filter(
		(p) => (filter === "all" || filter === p.status) && [p.name, p.role, ...p.skills].join(" ").toLowerCase().includes(q.trim().toLowerCase()),
	);
	list.sort((a, b) =>
		order === 1
			? b.updated_at - a.updated_at
			: order === 2
				? a.name.localeCompare(b.name, "zh")
				: order === 3
					? (counts[b.id] ?? 0) - (counts[a.id] ?? 0)
					: Number(b.builtin) - Number(a.builtin) || a.created_at - b.created_at,
	);
	const p = list.find((x) => x.id === selected) ?? list.find((x) => !x.builtin) ?? list[0];
	function choose(x: Employee, i = 0) {
		select(x.id);
		setTab(i);
		setPeek(true);
	}
	return (
		<div className="work">
			<section className="directory">
				<header className="heading">
					<h1>{ct("数字员工")}</h1>
					<div className="row">
						<B c="outline" i="group" onClick={() => show("group")}>
							{ct("发起群聊")}
						</B>
						<B i="person_add" c="primary" onClick={() => setPage("recruit")}>
							{ct("招聘员工")}
						</B>
					</div>
				</header>
				<div className="tools">
					<div className="filters">
						{(["all", "working", "ask", "idle", "paused"] as const).map((f) => {
							const n = people.filter((p) => f === "all" || p.status === f).length;
							return f === "paused" && !n && filter !== f ? null : (
								<B
									key={f}
									c={filter === f ? "chosen" : ""}
									onClick={() => {
										setFilter(f);
										setTab(0);
									}}
								>
									{ct(f === "all" ? "全部" : statuses[f])}
									<small>{n}</small>
								</B>
							);
						})}
					</div>
					<div className="row">
						<Search value={q} change={search} />
						<label className={"sort " + (order ? "chosen" : "")} title={ct(sorts[order])}>
							<MIcon name="tune" />
							<select aria-label={ct("排序")} value={order} onChange={(e) => sort(+e.target.value)}>
								{sorts.map((t, i) => (
									<option key={t} value={i}>
										{ct(t)}
									</option>
								))}
							</select>
						</label>
					</div>
				</div>
				<div className="grid head">
					<span>{ct("员工 / 岗位")}</span>
					<span>{ct("状态")}</span>
					<span className="sk">Skills</span>
					<span className="mn">{ct("记忆")}</span>
					<span className="last">{ct("最近活跃")}</span>
				</div>
				<div className="scroll grow rows">
					{list.map((x) => (
						<div
							key={x.id}
							className={"grid emp " + (x === p ? "sel" : "")}
							tabIndex={0}
							role="button"
							onClick={() => choose(x)}
							onKeyDown={(e) => {
								if (e.key === "Enter" && e.target === e.currentTarget) choose(x);
							}}
							onContextMenu={(e) => {
								e.preventDefault();
								show("actions", x);
							}}
						>
							<div className="row ident">
								<Face p={x} />
								<div className="cut" title={x.name}>
									<b>{x.name}</b>
									{x.builtin && <em>{ct("内置")}</em>}
									<small className="cut">{x.role}</small>
								</div>
							</div>
							<Status p={x} />
							<Tags compact p={x} />
							<B
								c="mn"
								t={ct("查看记忆")}
								onClick={(e) => {
									e.stopPropagation();
									choose(x, 1);
								}}
							>
								{String(counts[x.id] ?? 0)}
							</B>
							<small className="last">{relativeTime(x.updated_at)}</small>
							<B
								i="more_vert"
								t={ct("员工操作")}
								onClick={(e) => {
									e.stopPropagation();
									show("actions", x);
								}}
							/>
						</div>
					))}
					{!list.length && (
						<div className="empty">
							{ct("没有匹配的员工")}
							<B
								c="outline"
								onClick={() => {
									search("");
									setFilter("all");
								}}
							>
								{ct("清空筛选")}
							</B>
						</div>
					)}
				</div>
			</section>
			{p && (
				<aside className={"profile " + (peek ? "peek" : "")} key={p.id}>
					<div className="between">
						<Status p={p} />
						<div className="row">
							<B i="more_vert" t={ct("员工操作")} onClick={() => show("actions", p)} />
							<B c="mobile" i="close" t={ct("关闭")} onClick={() => setPeek(false)} />
						</div>
					</div>
					<div className="center hero">
						<B c="photo" t={ct("编辑头像")} onClick={() => show("avatar", p)}>
							<Face p={p} size="s72" />
							<i><MIcon name="edit" size={14} /></i>
						</B>
						<B c="personName" disabled={p.builtin} onClick={() => show("edit", p)}>
							{p.name}
							{!p.builtin && <MIcon name="edit" />}
						</B>
						<small>{p.role}</small>
					</div>
					<div className="row split">
						<B c="primary" i="forum" onClick={() => dm(p)}>
							{ct("私聊")}
						</B>
						<B c="surface" i="group" onClick={() => show("join", p)}>
							{ct("拉进群聊")}
						</B>
					</div>
					<div className="tabs">
						{tabs.map((t, i) => (
							<B key={t} c={tab === i ? "chosen" : ""} onClick={() => setTab(i)}>
								{ct(t)}
							</B>
						))}
					</div>
					<div className="scroll info" key={tab}>
						{tab === 0 ? (
							<>
								{p.status === "ask" ? (
									<B c="area doing" i="check_circle" onClick={() => setPage("approvals")}>
										{ct("待我确认")}
									</B>
								) : (
									p.task && (
										<B c="area doing" i="work" onClick={() => setTab(2)}>
											{p.task}
										</B>
									)
								)}
								<div className="between">
									<b>{ct("模型链")}</b>
									<B i="tune" c="link" onClick={() => show("chain", p)}>
										{ct("配置")}
									</B>
								</div>
								<ModelRows items={p.model_chain} open={() => show("chain", p)} />
								<div className="between">
									<b>Skills</b>
									{!p.builtin && <B i="add" t={ct("配置技能")} onClick={() => show("skills", p)} />}
								</div>
								<Tags p={p} />
								<div className="between">
									<b>{ct("岗位职责")}</b>
									<B c="link" onClick={() => show("details", p)}>
										{ct("员工详情")}
										<MIcon name="chevron_right" />
									</B>
								</div>
								<p>{p.purpose || "—"}</p>
								<B c="area" i="psychology" onClick={() => setTab(1)}>
									{ct("全局记忆")}
									<small>{counts[p.id] ?? 0}</small>
									<MIcon name="chevron_right" />
								</B>
							</>
						) : tab === 1 ? (
							<StaffMemory p={p} />
						) : (
							<Runs p={p} rooms={rooms} enter={enter} />
						)}
					</div>
				</aside>
			)}
		</div>
	);
}

function Recruit({ hr, rooms, enter }: { hr?: Employee; rooms: Room[]; enter: Enter }) {
	const [q, search] = useState(""),
		[busy, set] = useState(false),
		toast = useSetAtom(toastAtom),
		draft = useSetAtom(roomDraftsAtom);
	const items = rooms.filter((r) => r.employee_ids.includes(HR) && (r.title + " " + (r.last_preview ?? "")).toLowerCase().includes(q.toLowerCase()));
	async function start(role = "") {
		if (busy || !hr) return;
		set(true);
		try {
			const room = await companyApi.createRoom({ kind: "group", title: ct("招聘") + " · " + (role || new Date().toLocaleDateString()), employeeIds: [HR] });
			if (role) draft((prev) => ({ ...prev, [room.id]: ct("招一名") + role + "，" + ct("负责") }));
			enter(room);
		} catch (e) {
			toast(String(e));
			set(false);
		}
	}
	return (
		<section className="hub scroll">
			<header>
				<h1>{ct("招聘中心")}</h1>
				<B i="add" c="primary" disabled={busy || !hr} onClick={() => void start()}>
					{ct("新建对话")}
				</B>
			</header>
			<div className="recruit">
				{hr && <Face p={hr} size="s72" />}
				<div className="grow">
					<h2>{ct("想招一位什么样的同事？")}</h2>
					<p>{hr ? ct("与 HR 讨论岗位和职责，确认招聘后查看员工名册。") : ct("HR 暂不可用")}</p>
					<div className="row wrap">
						{["用户研究员", "数据工程师", "内容运营"].map((x) => (
							<B c="surface" key={x} disabled={busy || !hr} onClick={() => void start(ct(x))}>
								{ct(x)}
								<MIcon name="chevron_right" />
							</B>
						))}
					</div>
				</div>
			</div>
			<div className="between">
				<h2>{ct("与 HR 的对话")}</h2>
				<Search value={q} change={search} placeholder={ct("搜索招聘记录")} />
			</div>
			{items.map((r) => (
				<B key={r.id} c="area hrrow" i="forum" onClick={() => enter(r)}>
					<div className="grow cut">
						<b>{r.title}</b>
						<small className="cut">{r.last_preview || ct("还没有消息")}</small>
					</div>
					<small>{relativeTime(r.last_message_at ?? r.created_at)}</small>
					<MIcon name="chevron_right" />
				</B>
			))}
			{!items.length && <div className="empty">{ct("没有相关会话")}</div>}
		</section>
	);
}

function StaffPanels({
	kind,
	p,
	people,
	rooms,
	show,
	close,
	enter,
	dm,
}: {
	kind: Panel;
	p?: Employee;
	people: Employee[];
	rooms: Room[];
	show: Open;
	close: Close;
	enter: Enter;
	dm: (p: Employee) => void;
}) {
	const projects=useAtomValue(projectsAtom).filter(item=>!item.archived&&item.id!=="builtin-chat");
 const [projectId,bind]=useState('');
 const [head,chooseTree]=useState<string|null>(null);
 const [q, search] = useState(""),
		[name, input] = useState(""),
		[ids, pick] = useState<string[]>(p ? [p.id] : []),
		toast = useSetAtom(toastAtom),
		[avatar] = useState(() => p?.avatar ?? randomAvatar());
	const run = async (fn: () => Promise<void>) => {
		try {
			await fn();
		} catch (e) {
			toast(String(e));
		}
	};
	if (kind === "archive") {
		const list = rooms.filter((r) => r.archived);
		return (
			<Sheet name={ct("归档会话")} close={close}>
				{!list.length && ct("暂无归档会话")}
				{list.map((r) => (
					<B
						key={r.id}
						c="area"
						onClick={() =>
							void run(async () => {
								await companyApi.archiveRoom(r.id, false);
								enter(r);
							})
						}
					>
						{r.title}
						<small>{ct("恢复并打开")}</small>
					</B>
				))}
			</Sheet>
		);
	}
	if (kind === "group" || kind === "dm") {
		const group = kind === "group";
		return (
			<Sheet
				name={ct(group ? "发起群聊" : "发起私聊")}
				close={close}
				off={ids.length < 2}
				yes={ct(head&&!ids.includes(HR)?"创建群聊和工作树":"创建群聊") + ` (${ids.length})`}
				save={
					group
						? async () => {
								enter(
									await companyApi.createRoom({
										kind: "group",
										title:
											name.trim() ||
											people
												.filter((x) => ids.includes(x.id))
												.map((x) => x.name)
												.join("、")
												.slice(0, 40),
										employeeIds: ids,
          projectId:ids.includes(HR)?null:projectId||null,
          worktreeHead:ids.includes(HR)||!projectId?null:head,
									}),
								);
							}
						: undefined
				}
			>
				{group && <Input className="field" placeholder={ct("群聊名称（可选）")} value={name} onChange={(e) => input(e.target.value)} />}
                {group && projects.length>0 && !ids.includes(HR) && <details>
                    <summary>{ct('项目记忆')} · {projects.find(x=>x.id===projectId)?.name??ct('未绑定')}</summary>
                    {!head&&<p>{ct('仅关联员工项目记忆，文件仍保存在独立会话目录。')}</p>}
                    {[{id:'',name:ct('未绑定')},...projects].map(item=><B key={item.id} c="area" aria-pressed={projectId===item.id} onClick={()=>{chooseTree(null);bind(item.id)}}>{item.name}<MIcon name={projectId===item.id?'check_circle':'radio_button_unchecked'}/></B>)}
                    {projectId&&<WorkspaceChoice key={projectId} projectId={projectId} head={head} select={chooseTree}/>}
                </details>}
    {head&&!ids.includes(HR)&&<p>{ct('将创建独立工作树')} · {head.slice(0,10)}</p>}
    <Search value={q} change={search} />
				{people
					.filter((x) => [x.name, x.role, ...x.skills].join(" ").includes(q))
					.map((x) => (
						<B c="area" key={x.id} onClick={() => {if(!group)return dm(x);if(x.id===HR)chooseTree(null);pick(ids.includes(x.id)?ids.filter(id=>id!==x.id):[...ids,x.id])}}>
							<Face p={x} />
							{x.name}
							<small>{x.role}</small>
							{group && <MIcon name={ids.includes(x.id) ? "check_circle" : "radio_button_unchecked"} />}
						</B>
					))}
			</Sheet>
		);
	}
	if (!p)
		return (
			<Sheet name={ct("员工")} close={close}>
				{ct("员工已移除")}
			</Sheet>
		);
	switch (kind) {
		case "chain":
			return <ChainConfig p={p} close={close} />;
		case "avatar":
			return (
				<AvatarSheet
					initial={avatar}
					onCancel={close}
					onSave={(a) =>
						run(async () => {
							await companyApi.setAvatar(p.id, a);
							close();
						})
					}
				/>
			);
		case "details":
		case "edit":
			return <Details p={p} edit={kind === "edit"} close={close} />;
		case "skills":
			return <SkillConfig p={p} close={close} />;
		case "delete":
			return (
				<Sheet name={ct("移除员工") + " · " + p.name} close={close} yes={ct("确认移除")} save={() => companyApi.deleteEmployee(p.id)}>
					<p>{ct("此操作无法撤销，磁盘上的记忆文件会保留。")}</p>
				</Sheet>
			);
		case "join":
			return (
				<Sheet name={ct("拉进群聊")} close={close}>
					{rooms
						.filter((r) => r.kind === "group" && !r.archived && !(r.employee_ids.length === 1 && r.employee_ids[0] === HR))
						.map((r) => (
							<B
								c="area"
								i="group"
								key={r.id}
								disabled={r.employee_ids.includes(p.id)}
								onClick={() => void run(async () => enter(await companyApi.updateRoom(r.id, { employeeIds: [...r.employee_ids, p.id] })))}
							>
								{r.title}
								<small>{r.employee_ids.includes(p.id) ? ct("已加入") : r.employee_ids.length}</small>
							</B>
						))}
					<B i="add" c="area" onClick={() => show("group", p)}>
						{ct("发起群聊")}
					</B>
				</Sheet>
			);
		case "actions":
			return (
				<Sheet name={p.name} close={close}>
					<B c="area" i="forum" onClick={() => dm(p)}>
						{ct("私聊")}
					</B>
					<B c="area" i="group" onClick={() => show("join", p)}>
						{ct("拉进群聊")}
					</B>
					<B c="area" i="model" onClick={() => show("chain", p)}>
						{ct("模型链")}
					</B>
					{!p.builtin && (
						<>
							<B c="area" i="edit" onClick={() => show("edit", p)}>
								{ct("编辑员工")}
							</B>
							<B c="area red" i="delete" onClick={() => show("delete", p)}>
								{ct("移除员工")}
							</B>
						</>
					)}
				</Sheet>
			);
	}
}
