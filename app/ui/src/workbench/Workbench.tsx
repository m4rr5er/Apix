import { useEffect, useRef, useState, type ReactNode } from "react";
import { useAtomValue, useSetAtom } from "jotai";
import { projectsAtom, toastAtom } from "../atoms";
import { type Employee, type Room, type Turn, type Message, companyApi } from "../company";
import { ct } from "../companyCopy";
import { bridge } from "../bridge";
import { Avatar } from "../components/RoomPortrait";
import { MIcon } from "../components/MIcon";
import { Input } from "../components/ui-shadcn/input";
import { StaffMemory } from "../pages/StaffActivity";
import { workApi } from "./api";
import { type BoardPlan, type Panel, contextPercent, primaryPlan, progress, turnName } from "./policy";
import { Tasks, type NewPlan } from "./Tasks";
import { Versions } from "./Versions";
import { AttemptEvidence } from "./Assistance";
import { DirectoryReview } from "./DirectoryReview";
import { Usage } from "./Usage";
import "./utilities.css";

const ALL_TABS = [
	["timeline", "时间线"],
	["tasks", "任务"],
	["files", "文件"],
	["versions", "版本"],
] as const;
const clamp = (width: number) => Math.min(540, Math.max(320, width));

/** Scope all async reads to the current room. Poll only while an expanded employee is working. */
function EmployeeUsage({ session, live }: { session: string; live: boolean }) {
	const [stats, set] = useState<Awaited<ReturnType<typeof bridge.piGetStats>>["stats"]>(null);
	useEffect(() => {
		let mounted = true,
			timer = 0;
		async function sample() {
			try {
				const { stats } = await bridge.piGetStats(session);
				if (mounted) set(stats);
			} catch {
				if (mounted) set(null);
			} finally {
				if (mounted && live) timer = window.setTimeout(sample, 8000);
			}
		}
		void sample();
		return () => {
			mounted = false;
			window.clearTimeout(timer);
		};
	}, [session, live]);
	const pct = contextPercent(stats?.contextUsage?.percent),
		t = stats?.tokens;
	const input = t && t.cacheWrite !== undefined ? t.input + t.cacheRead + t.cacheWrite : 0;
	return (
		<span
			title={[ct("会话累计"), t?.total.toLocaleString() ?? "—", ct("缓存读取份额"), input && t ? Math.round((t.cacheRead / input) * 100) + "%" : "—"].join(" ")}
			className="flex shrink-0 items-center gap-2 text-caption text-secondary"
		>
			<span className="h-1 w-[70px] overflow-hidden rounded-full bg-muted">
				{pct !== null && <span className={"block h-full " + (pct >= 80 ? "bg-gold" : "bg-mark")} style={{ width: Math.min(100, pct) + "%" }} />}
			</span>
			{pct === null ? "—" : pct + "%"}
		</span>
	);
}
import { SharedKnowledge, canShare } from "./Knowledge";
function Notes({ room, employee }: { room: Room; employee: Employee }) {
	const [text, change] = useState(""),
		[list, set] = useState<string[] | null>(null),
		[busy, lock] = useState(false),
		[error, fail] = useState("");
	const project = useAtomValue(projectsAtom).find((p) => p.id === room.project_id && !p.archived);
	const seq = useRef(0);
	async function load(edit?: [string, boolean]) {
		if (!project) return;
		const ticket = ++seq.current;
		lock(true);
		fail("");
		try {
			const data = await workApi.notes(room.id, employee.id, project.id, edit);
			if (ticket === seq.current) {
				set(data);
				if (edit && !edit[1]) change("");
			}
		} catch (e) {
			if (ticket === seq.current) fail(String(e));
		} finally {
			if (ticket === seq.current) lock(false);
		}
	}
	useEffect(() => {
		void load();
		return () => {
			seq.current++;
		};
	}, [room.id, employee.id, project?.id]);
	if (!project || employee.builtin) return <p className="text-secondary">{ct("未绑定有效项目，无法使用项目记忆。")}</p>;
	return (
		<>
			<b>{project.name}</b>
			<p className="my-2 text-caption text-secondary">{ct("仅供该员工在此项目的会话参考。移除不会改写已发送的历史。")}</p>
			<form
				className="flex gap-2"
				onSubmit={(e) => {
					e.preventDefault();
					if (!busy && text.trim()) void load([text.trim(), false]);
				}}
			>
				<Input
					className="min-w-0 flex-1 rounded-md border border-solid border-edge bg-paper px-2 py-1 text-ink"
					maxLength={300}
					disabled={busy}
					placeholder={ct("添加项目记忆")}
					value={text}
					onChange={(e) => change(e.target.value)}
				/>
				<button className="co-btn" disabled={busy || !text.trim()}>
					{ct("添加")}
				</button>
			</form>
			{error && (
				<p role="alert" className="break-words text-danger">
					{error}
				</p>
			)}
			{busy && <p>{ct("读取中…")}</p>}
			{!list?.length && !busy && !error && <p className="my-3 text-dim">{ct("暂无项目记忆")}</p>}
			{list?.map((note) => (
				<div key={note} className="flex items-center gap-2 border-0 border-b border-solid border-edge py-3">
					<span className="min-w-0 flex-1 break-words">{note}</span>
					<button className="co-btn is-ghost is-sm" title={ct("删除")} disabled={busy} onClick={() => void load([note, true])}>
						<MIcon name="delete" />
					</button>
				</div>
			))}
		</>
	);
}
function Timeline({ turns, messages, members, plans }: { turns: Turn[]; messages: Message[]; members: Employee[]; plans: BoardPlan[] }) {
	const [filter, pick] = useState("");
	const toast = useSetAtom(toastAtom);
	const rows = [...turns].reverse().filter((t) => !filter || t.employee_id === filter);
	return (
		<>
			<div className="mb-3 flex flex-wrap gap-1">
				{[{ id: "", name: ct("全部") }, ...members].map((e) => (
					<button key={e.id} className={"co-btn is-sm " + (e.id === filter ? "is-on" : "is-ghost")} onClick={() => pick(e.id)}>
						{e.name}
					</button>
				))}
			</div>
			{!rows.length && <p className="text-dim">{ct("还没有工作记录")}</p>}
			{rows.map((t) => {
				const e = members.find((x) => x.id === t.employee_id),
					p = plans.find((x) => x.plan.id === t.chain_id),
					idx = p?.turns.findIndex((item) => item?.id === t.id) ?? -1;
				const title = p?.plan.nodes[idx]?.title ?? messages.find((m) => m.id === t.trigger_message_id)?.body;
				return (
					<details key={t.id} className="border-0 border-l border-solid border-edge pb-4 pl-3">
						<summary className="cursor-pointer list-none">
							<span className="flex items-center gap-2">
								<Avatar name={e?.name} avatar={e?.avatar ?? null} size="s24" />
								<b>{e?.name ?? ct("成员已离开")}</b>
								<small className="ml-auto text-dim">{new Date(t.created_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</small>
							</span>
							<span className="my-1 block truncate text-secondary">{title || ct("查看回合详情")}</span>
							<small className={t.status === "failed" ? "text-danger" : t.status === "running" ? "text-mark" : "text-dim"}>
								{ct(turnName(t))} · {ct("工具")} {t.tool_count}
								{t.duration_ms !== null ? " · " + Math.round(t.duration_ms / 1000) + "s" : ""}
							</small>
						</summary>
						<div className="mt-2 whitespace-pre-wrap break-words rounded-lg bg-muted p-3 text-caption">
							{t.error && <p className="text-danger">{t.error}</p>}{t.output || (!t.error && ct("暂无回复"))}
							{t.tools.map((v, k) => (
								<p key={k} className={v.failed ? "text-danger" : "text-secondary"}>
									{v.name} · {v.summary} · {v.duration_ms}ms
								</p>
							))}
						</div>
						{["failed", "aborted"].includes(t.status) && !p && e && !e.builtin && (
							<button className="co-btn is-sm" onClick={() => void companyApi.retryTurn(t.id).catch((err) => toast(String(err)))}>
								{ct("重试这一回合")}
							</button>
						)}
					</details>
				);
			})}
		</>
	);
}

/** Share one plan snapshot between the chat shortcuts and the collapsible workbench. */
export function useRoomPlans(roomId: string | null, turns: Turn[]) {
	const [ready, loaded] = useState(false);
	const [plans, set] = useState<BoardPlan[]>([]),
		[error, fail] = useState(""),
		[revision, refresh] = useState(0);
	const primary = primaryPlan(plans);
	useEffect(() => {
		let live = true;
		if (!roomId) return;
		void workApi
			.list(roomId)
			.then((list) => {
				if (live) {
					loaded(true);
					set(list);
					fail("");
				}
			})
			.catch((e) => {
				if (live) fail(String(e));
			});
		return () => {
			live = false;
		};
	}, [roomId, turns, revision]);
	return { primary, plans, error, revision, refresh, ready };
}
/** One resizable right column shared by groups, DMs and HR. */
export function Workbench({
 source,closeSource,
 leader,
	board,
	room,
	members,
	turns,
	messages,
	panel,
	select,
	openPlan,
	files,
	invite,
	profile,
}: {
	board: ReturnType<typeof useRoomPlans>;
 source?: Message; closeSource:()=>void;
 leader?:Employee;
	room: Room;
	members: Employee[];
	turns: Turn[];
	messages: Message[];
	panel: Panel;
	select: (p: Panel | null) => void;
	openPlan: (p: NewPlan) => void;
	files: ReactNode;
	invite: () => void;
	profile: (id: string) => void;
}) {
	const hrRoom = room.employee_ids.length === 1 && room.employee_ids[0] === "builtin-hr";
	const tabs = hrRoom ? ALL_TABS.filter(([id]) => id !== "tasks") : ALL_TABS;
	const [width, resize] = useState(() =>
			clamp(Number(localStorage.getItem("apix.work.width")) || (room.kind === "group" && room.employee_ids[0] !== "builtin-hr" ? 396 : 382)),
		),
		[expanded, toggle] = useState(room.employee_ids.length === 1),
		[memory, choose] = useState(""),
		[project, scope] = useState<boolean | "shared">(false);
	useEffect(() => {
		const update = () =>
			resize(clamp(Number(localStorage.getItem("apix.work.width")) || (room.kind === "group" && room.employee_ids[0] !== "builtin-hr" ? 396 : 382)));
		window.addEventListener("apix-work-width", update);
		return () => window.removeEventListener("apix-work-width", update);
	}, [room]);
	useEffect(() => {
		if (panel === "project") scope(true);
		else if (panel === "memory") scope(false);
	}, [panel]);
	const { primary, plans, error, revision, refresh } = board;
	const person = members.find((e) => e.id === memory) ?? members[0];
	const active = new Set(turns.filter((t) => t.status === "running").map((t) => t.employee_id));
	const waiting = new Set(turns.filter((t) => t.status === "queued" && !active.has(t.employee_id)).map((t) => t.employee_id));
	const bar = useRef<HTMLElement>(null);
	return (
		<aside
			ref={bar}
			className="relative flex min-h-0 shrink-0 flex-col border-0 border-l border-solid border-edge bg-paper text-control text-ink max-w-full min-[1101px]:max-w-[46%] max-[1100px]:absolute max-[1100px]:inset-y-0 max-[1100px]:right-0 max-[1100px]:z-20 max-[1100px]:shadow-xl"
			style={{ width }}
		>
			<div
				role="separator"
				aria-label={ct("调整工作台宽度")}
				aria-orientation="vertical"
				aria-valuenow={width}
				aria-valuemin={320}
				aria-valuemax={540}
				tabIndex={0}
				className="absolute -left-1 top-0 z-10 h-full w-2 cursor-col-resize touch-none hover:bg-muted"
				onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
				onPointerMove={(e) => {
					if (e.currentTarget.hasPointerCapture(e.pointerId) && bar.current) resize(clamp(bar.current.getBoundingClientRect().right - e.clientX));
				}}
				onLostPointerCapture={() => localStorage.setItem("apix.work.width", String(width))}
				onKeyDown={(e) => {
					if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
						e.preventDefault();
						resize(clamp(width + (e.key === "ArrowLeft" ? 16 : -16)));
					}
				}}
			/>
			<div className="flex h-[72px] shrink-0 items-center gap-1 border-0 border-b border-solid border-edge px-5">
				<strong className="mr-auto text-[16px]">{ct("工作台")}</strong>
				<button className="co-btn is-ghost is-sm" title={ct("成员")} onClick={() => select("members")}>
					<MIcon name="group" size={17} />
				</button>
				<button className="co-btn is-ghost is-sm" title={ct("员工记忆")} onClick={() => select("memory")}>
					<MIcon name="psychology" size={17} />
				</button>
				<button className="co-btn is-ghost is-sm" title={ct("收起工作台")} onClick={() => select(null)}>
					<MIcon name="right_panel_close" size={17} />
				</button>
			</div>
			{primary && (
				<button className="mx-5 mt-3 shrink-0 rounded-xl bg-muted p-[14px] text-left" onClick={() => select("tasks")}>
					<span className="flex items-center justify-between gap-2">
						<b className="truncate">{primary.plan.goal}</b>
						<small className="shrink-0 text-mark">{ct(progress(primary).label)}</small>
					</span>
					<span className="mt-2 flex items-center gap-1">
						{primary.turns.map((t, i) => (
							<i key={i} className={"h-1 flex-1 rounded-full " + (t?.status === "done" ? "bg-mark" : t?.status === "running" ? "bg-mark opacity-50" : "bg-edge")} />
						))}
						<small className="ml-2 text-secondary">
							{ct("已回复")} {progress(primary).delivered}/{primary.turns.length}
						</small>
					</span>
				</button>
			)}
			<button className="mx-5 mt-2 flex shrink-0 items-center gap-2 py-1 text-caption text-secondary" onClick={() => toggle(!expanded)} aria-expanded={expanded}>
				{members.length === 1 ? (
					<span>{ct("成员状态")} · 1</span>
				) : (
					<>
						<span className="flex -space-x-1">
							{members.slice(0, 5).map((e) => (
								<Avatar key={e.id} name={e.name} avatar={e.avatar} size="s24" />
							))}
						</span>
						{active.size} {ct("人工作中")}
						{waiting.size > 0 && (
							<span>
								{" "}
								· {waiting.size} {ct("排队中")}
							</span>
						)}
					</>
				)}
				<MIcon name={expanded ? "expand_less" : "expand_more"} />
				<span className="ml-auto">{ct("上下文已用")}</span>
			</button>
			{expanded && (
				<div className="max-h-[24vh] shrink-0 overflow-auto px-4">
					{members.map((e) => {
						const sid = [...turns].reverse().find((t) => t.employee_id === e.id && t.session_id)?.session_id;
						return (
							<button
								key={e.id}
								className="flex w-full items-center gap-2 py-2 text-left"
								onClick={() => {
									choose(e.id);
									select("memory");
								}}
							>
								<Avatar avatar={e.avatar} name={ct(e.name)} size="s36" />
								<div className="min-w-0 flex-1">
									<b>{ct(e.name)}</b>
									<small className="block truncate text-dim">{active.has(e.id) ? ct("工作中") : waiting.has(e.id) ? ct("排队中") : ct(e.role)}</small>
								</div>
								{sid ? <EmployeeUsage key={sid} session={sid} live={active.has(e.id)} /> : <span>—</span>}
							</button>
						);
					})}
				</div>
			)}
			<nav className="mx-5 flex shrink-0 gap-4 border-0 border-b border-solid border-edge">
				{tabs.map(([id, label]) => (
					<button
						key={id}
						onClick={() => select(id)}
						className={
							"border-0 border-b-2 border-solid py-2 " + (id === panel ? "border-ink font-semibold text-ink" : "border-transparent text-dim hover:text-ink")
						}
					>
						{ct(label)}
					</button>
				))}
			</nav>
			<div className="min-h-0 flex-1 overflow-y-auto p-5" key={panel+ (source?.id??"")}>
				{error && (
					<p role="alert" className="text-danger">
						{error}
					</p>
				)}
				{(panel === "timeline" || panel === "tasks") && <Usage key={`usage:${room.id}`} room={room.id} plans={plans} archived={room.archived} people={leader ? [leader,...members] : members} />}
				<DirectoryReview key={room.id} room={room} members={members} turns={turns} revision={revision} />
				{panel === "handoff" ? (
					<>
						<h3 className="mb-3 text-body">{ct("交接现场")}</h3>
						{!plans.length && <p className="text-dim">{ct("还没有工作记录")}</p>}
						{plans.map((p) => (
							<section key={p.plan.id} className="mb-4 break-words">
								<b>
									{p.plan.goal} · v{p.rev}
								</b>
								{p.plan.nodes.map((n, i) => {
									const t = p.turns[i];
									return (
										<div className="mt-2 border-0 border-t border-solid border-edge py-2" key={i}>
											{n.title} · {ct(turnName(t))}
											{t && <AttemptEvidence key={t.id} roomId={room.id} id={t.id} reload={() => refresh((n) => n + 1)} />}
										</div>
									);
								})}
							</section>
						))}
					</>
				) : panel === "files" ? (
					files
				) : panel === "versions" ? (
					<Versions room={room} />
				) : panel === "timeline" ? (
					source ? <section className="reply-source"><button className="co-btn is-sm mb-3" onClick={closeSource}>{ct("返回时间线")}</button><h3>{ct("回复原文")} · {new Date(source.created_at).toLocaleTimeString()}</h3><div className="whitespace-pre-wrap break-words">{source.body}</div></section> : <Timeline turns={turns} messages={messages} members={leader?[leader,...members]:members} plans={plans} />
				) : panel === "tasks" || panel === "acceptance" ? (
					<Tasks
						reviewing={panel === "acceptance"}
						plans={plans}
						room={room}
						members={members}
						onNew={(kind) => openPlan({ kind, goal: "" })}
						revise={(item) => openPlan({ kind: item.plan.kind, goal: item.plan.goal, previous: item })}
						reload={() => refresh((n) => n + 1)}
					/>
				) : panel === "members" ? (
					<>
						<h3>{ct("成员")}</h3>
      {leader && <div className="flex items-center gap-2 border-0 border-b border-solid border-edge py-3"><Avatar avatar={leader.avatar} name={ct(leader.name)} size="s28"/><b className="truncate">{ct(leader.name)}</b><small className="text-mark">{ct("项目负责人")}</small></div>}
						{members.map((e) => (
							<button key={e.id} className="flex w-full items-center gap-2 py-3" onClick={() => profile(e.id)}>
								<Avatar avatar={e.avatar} name={ct(e.name)} size="s28" />
								{ct(e.name)}
								<small className="text-dim">{ct(e.role)}</small>
							</button>
						))}
						{room.kind === "group" && !hrRoom && (
							<button className="co-btn" onClick={invite}>
								{ct("拉人进群")}
							</button>
						)}
					</>
				) : person ? (
					<>
						<div className="mb-3 flex flex-wrap gap-1">
							{members.map((e) => (
								<button key={e.id} className={"co-btn is-sm " + (e.id === person.id ? "is-primary" : "is-ghost")} onClick={() => choose(e.id)}>
									{e.name}
								</button>
							))}
						</div>
						<div className="mb-3 flex gap-1">
							{[false, true].map((flag) => (
								<button key={String(flag)} onClick={() => scope(flag)} className={"co-btn is-sm " + (project === flag ? "is-on" : "is-ghost")}>
									{ct(flag ? "项目记忆" : "全局记忆")}
								</button>
							))}
							{canShare(room) && (
								<button className={"co-btn is-sm " + (project === "shared" ? "is-on" : "is-ghost")} onClick={() => scope("shared")}>
									{ct("共享资料")}
								</button>
							)}
						</div>
						{project === "shared" && canShare(room) ? (
							<SharedKnowledge
								key={JSON.stringify([room.id, room.project_id, room.employee_ids])}
								room={room}
								members={members}
								changed={() => refresh((v) => v + 1)}
							/>
						) : project === true ? (
							<Notes key={person.id} room={room} employee={person} />
						) : (
							<div className="staff">
								<StaffMemory key={person.id} p={person} />
							</div>
						)}
					</>
				) : null}
			</div>
			{room.kind === "group" && !room.employee_ids.includes("builtin-hr") && (
				<footer className="flex h-12 shrink-0 items-center gap-2 border-0 border-t border-solid border-edge px-4 text-caption text-secondary">
					<button className="co-btn is-ghost is-sm" aria-expanded={expanded} onClick={() => toggle(!expanded)}>
						<MIcon name="token" size={17} />
						{ct("上下文已用")}
					</button>
					<button className="co-btn is-ghost is-sm" onClick={() => select("handoff")}>
						<MIcon name="call_split" />
						{ct("交接")}
					</button>
					<button className="co-btn is-sm ml-auto" onClick={() => select("acceptance")}>
						<MIcon name="check_circle" />
						{ct("验收")}
					</button>
				</footer>
			)}
		</aside>
	);
}
