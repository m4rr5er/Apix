// Room-level conversation, controls and the shared workbench.
import { createPortal } from "react-dom";
import { Choice } from "../components/ui-shadcn/choice";
import { Input } from "../components/ui-shadcn/input";
import { bindAudience } from "../components/draftJournal";
import { DraftRecovery } from "../components/DraftRecovery";
import { isLeader } from "./staffPolicy";
import { MessageRow, ApprovalCard, TypingRow, dayLabel, dayKey } from "../workbench/RoomMessages";
import { RoomHeader, ChatFilter, ComposerTools, QuickActions } from "../workbench/RoomChrome";
import { filterChat } from "../roomAppearance";
import { useRoomImage } from "../workbench/Pictures";
import { Workbench, useRoomPlans } from "../workbench/Workbench";
import { ProjectLead } from '../workbench/ProjectLead';
import {canCoordinate,coordinationKey,leadRoute} from '../workbench/leaderPolicy';
import { PlanEditor, type NewPlan } from "../workbench/Tasks";
import { mergeMessages, ownsApproval, type Panel } from "../workbench/policy";
import { CSSProperties, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useAtom, useAtomValue, useSetAtom } from "jotai";
import { listen } from "@tauri-apps/api/event";
import { useAnswerAsk } from "./StaffInbox";

import { MIcon } from "../components/MIcon";
import { bridge } from "../bridge";
import { ct } from "../companyCopy";
import { Avatar } from "../components/RoomPortrait";
import {RenameGroup} from './RenameGroup';
import { RoomCoverSheet } from "./RoomCoverSheet";
import {
	draftAudiencesAtom,
	roomDraftsAtom,
	selectedEmployeeAtom,
	currentRoomIdAtom,
	openRoomIdsAtom,
	pageAtom,
	securityAsksAtom,
	toastAtom,
} from "../atoms";
import { companyApi, Employee, Message, Room, Turn, parseMentionsForDisplay } from "../company";

type Roster = Record<string, Employee>;

export function RoomPage() {
	const id = useAtomValue(currentRoomIdAtom);
	return <RoomView key={id} />;
}
function RoomView() {
	const [roomId, setRoomId] = useAtom(currentRoomIdAtom);
	const [openRoomIds, setOpenRoomIds] = useAtom(openRoomIdsAtom);
	const setPage = useSetPage();
	const setToast = useSetAtom(toastAtom);
	const [newPlan, openPlan] = useState<NewPlan | null>(null);
 const [chatOnce,regular]=useState(false);
 const [leadGoal,brief]=useState<string|null>(null);
 const [leadMode,setLead]=useState(()=>{try{return !!roomId&&localStorage.getItem(coordinationKey(roomId))==='1'}catch{return false}});
 function toggleLead(){if(!roomId)return;try{localStorage.setItem(coordinationKey(roomId),leadMode?'0':'1');regular(false);setLead(!leadMode)}catch{setToast(ct('无法保存群聊设置'))}}

	const [room, setRoom] = useState<Room | null>(null);
	const [employees, setEmployees] = useState<Employee[]>([]);
	const [messages, setMessages] = useState<Message[]>([]);
	const [turns, setTurns] = useState<Turn[]>([]);
	const board = useRoomPlans(room?.id ?? null, turns);
	const [drafts, writeDrafts] = useAtom(roomDraftsAtom);
	const draft = roomId ? (drafts[roomId] ?? "") : "";
	const setDraft = (next: React.SetStateAction<string>) => {
		if (roomId) writeDrafts((prev) => ({ ...prev, [roomId]: typeof next === "function" ? next(prev[roomId] ?? "") : next }));
	};
	const answerAsk = useAnswerAsk();
	const selectEmployee = useSetAtom(selectedEmployeeAtom);

	const fileInput = useRef<HTMLInputElement>(null);
	const [picker, setPicker] = useState<{ open: boolean; index: number; query: string }>({ open: false, index: 0, query: "" });
	const [drawer, setDrawer] = useState<Panel | null>(() => (window.innerWidth >= 1120 ? "tasks" : null));
 // A previously docked panel must not cover an in-progress approval on resize.
 useEffect(()=>{
  const narrow=window.matchMedia("(max-width: 1100px)");
  const closeDocked=()=>{if(narrow.matches)setDrawer(null)};
  narrow.addEventListener("change",closeDocked);
  return ()=>narrow.removeEventListener("change",closeDocked);
 },[]);
	const [roomTitles, setRoomTitles] = useState<Record<string, string>>({});
	const [inviteOpen, setInviteOpen] = useState(false);
	const [sender, filter] = useState(""),
		[query, search] = useState(""),
		[searching, showSearch] = useState(false);
	const visible = useMemo(() => filterChat(messages, sender, query, turns), [messages, sender, query, turns]);
	const [settingsOpen, setSettingsOpen] = useState(false);
	const [renaming,rename]=useState<string|null>(null);
 const [editingCover, setEditingCover] = useState(false);
	const request = useRef(0);
	// 房间内审批：公司员工的会话 id 是 `company-<roomId>-<employeeId>`，
	// 据此把全局审批队列里属于本房间的挑出来，做成房内卡片（全局浮层仍然兜底）。
	const asks = useAtomValue(securityAsksAtom);
	const [expanded, setExpanded] = useState<Record<string, boolean>>({});
	const readRef = useRef<string | null>(null);
	/** 正在看这个房间时新消息进来 → 也要清未读，但别每条都打 IPC */
	const lastClearRef = useRef(0);
	/** 正在流式的回合文本：turnId → 快照（message_update 推的是全量，直接替换） */
	const [stream, setStream] = useState<Record<string, string>>({});
	/** 已加载的最早一条 seq（用于「加载更早」） */
	const [earliest, setEarliest] = useState<number | null>(null);
	const [loadingMore, setLoadingMore] = useState(false);
	const taRef = useRef<HTMLTextAreaElement | null>(null);
	const scrollRef = useRef<HTMLDivElement | null>(null);

	const roster: Roster = useMemo(() => Object.fromEntries(employees.map((e) => [e.id, e])), [employees]);
	const members = useMemo(
		() => (room?.employee_ids ?? []).map((id) => roster[id]).filter(Boolean) as Employee[],
		[room?.employee_ids, roster],
	);

	// 保留打开的房间，切换时不丢失各自的草稿。
	useEffect(() => {
		if (!roomId) return;
		setOpenRoomIds((prev) => (prev.includes(roomId) ? prev : [...prev, roomId]));
	}, [roomId, setOpenRoomIds]);

	const load = useCallback(async () => {
		if (!roomId) return;
		const ticket = ++request.current;
		try {
			const [rooms, emps, msgs, tns] = await Promise.all([
				companyApi.listRooms(true),
				companyApi.listEmployees(),
				companyApi.listMessages(roomId, null, 80),
				companyApi.listTurns(roomId),
			]);
			if (ticket !== request.current) return;
			setRoom(rooms.find((r) => r.id === roomId) ?? null);
			setRoomTitles(Object.fromEntries(rooms.map((r) => [r.id, r.title])));
			setEmployees(emps);
			setMessages((old) => mergeMessages(roomId, old, msgs));
			setEarliest((old) => (msgs.length ? Math.min(old ?? Infinity, msgs[0].seq) : old));
			setTurns(tns);
			// 每次进入房间只清一次未读；load 会被事件反复触发，不能每次清
			if (readRef.current !== roomId) {
				readRef.current = roomId;
				void companyApi.markRead(roomId).catch(() => undefined);
			}
		} catch (err) {
			setToast(`读取会话失败：${String(err)}`);
		}
	}, [roomId, setToast]);

	useEffect(() => {
		void load();
	}, [load]);

	// Filter before applying streamed snapshots; coalesce non-stream notifications for this room.
	useEffect(() => {
		let un: (() => void) | undefined;
		let disposed = false;
		let reloadTimer = 0;
		void listen<{ kind: string; roomId?: string; turnId?: string; text?: string }>("company://changed", (ev) => {
			const kind = ev.payload?.kind ?? "";
			if (disposed || (ev.payload?.roomId && ev.payload.roomId !== roomId)) return;
			// 流式事件只更新本地快照，绝不触发 IPC 重取（否则每个 token 打一轮 4 个 IPC）
			if (kind === "turn-text" && ev.payload.turnId) {
				const { turnId, text } = ev.payload;
				setStream((prev) => (prev[turnId] === text ? prev : { ...prev, [turnId]: text ?? "" }));
				return;
			}
			if (kind === "turn-tool" || kind === "turn-text") return;
			if (!reloadTimer)
				reloadTimer = window.setTimeout(() => {
					reloadTimer = 0;
					void load();
				}, 60);
			// 开着这个房间收到消息 = 已读；节流 1.5s，避免连发时刷 IPC
			if (kind === "messages" && roomId) {
				const now = Date.now();
				if (now - lastClearRef.current > 1500) {
					lastClearRef.current = now;
					const rid = roomId;
					void companyApi.markRead(rid).catch(() => undefined);
				}
			}
		})
			.then((fn) => {
				if (disposed) fn();
				else un = fn;
			})
			.catch((e) => setToast(String(e)));
		return () => {
			disposed = true;
			window.clearTimeout(reloadTimer);
			un?.();
		};
	}, [load, roomId]);

	// 贴底：新消息到达且原本就在底部才跟随
	const stickRef = useRef(true);
	useEffect(() => {
		const el = scrollRef.current;
		if (!el || !stickRef.current) return;
		el.scrollTop = el.scrollHeight;
	}, [messages.length, turns.filter((t) => t.status === "running").length]);

	const onScroll = () => {
		const el = scrollRef.current;
		if (!el) return;
		stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 140;
	};

	// 回合一旦结束，清掉它的流式快照（正文已经落到消息里）
	useEffect(() => {
		const live = new Set(turns.filter((t) => t.status === "running" || t.status === "queued").map((t) => t.id));
		setStream((prev) => {
			const next: Record<string, string> = {};
			let changed = false;
			for (const [k, v] of Object.entries(prev)) {
				if (live.has(k)) next[k] = v;
				else changed = true;
			}
			return changed ? next : prev;
		});
	}, [turns]);

	const roomAsks = useMemo(() => (roomId ? asks.filter((a) => a.sessionId.startsWith(`company-${roomId}-`)) : []), [asks, roomId]);

	const running = turns.filter((t) => t.status === "running");
	const queued = turns.filter((t) => t.status === "queued");
	const answeredTurnIds = new Set(messages.map((m) => m.turn_id).filter(Boolean) as string[]);
	const pendingTurns = [...running, ...queued].filter((t) => !answeredTurnIds.has(t.id));

	const attachment = useRoomImage(room, members);
	const draftImages = useMemo(
		() =>
			attachment.picture?.data
				? [{ id: attachment.picture.reader || "unassigned", data: attachment.picture.data, mimeType: "image/png", preview: "" }]
				: [],
		[attachment.picture],
	);
	const [bindings, setBindings] = useAtom(draftAudiencesAtom);
	const audience = room ? JSON.stringify([room.project_id, room.employee_ids]) : "";
	const occupied = !!(draft || attachment.picture);
	const changed = !!(occupied && room && bindings[room.id] && bindings[room.id] !== audience);
	useLayoutEffect(() => {
		if (!roomId || !audience) return;
		setBindings((prev) => {
			const next = bindAudience(prev[roomId], audience, occupied);
			if (next === prev[roomId]) return prev;
			const updated = { ...prev };
			if (next) updated[roomId] = next;
			else delete updated[roomId];
			return updated;
		});
	}, [roomId, occupied, audience, setBindings]);
 const eligible=!!room&&canCoordinate(room,members);
 const lead=leadMode&&room?.kind==='group'&&room.employee_ids.length>=2&&!room.employee_ids.includes('builtin-hr')&&!room.archived;
 const route=leadRoute(lead&&!chatOnce,!!attachment.picture,parseMentionsForDisplay(draft,members).length>0,board.plans,!eligible||!!board.error||!board.ready);
 function requestBrief(){
   if(!eligible||!board.ready||board.error){setToast(ct('项目负责人暂不可用，请核对群成员和任务状态。'));return}
   if(leadRoute(true,false,false,board.plans,false)==='review'){setDrawer('tasks');setToast(ct('已有主线任务，请先核对任务面板'));return}
   brief(draft);
 }
	const send = async () => {
		if (changed || room?.archived || attachment.sending || !room || (!draft.trim()&&!attachment.picture)) return;
  if(route!=='chat'){setPicker({open:false,index:0,query:''});requestBrief();return}
		setPicker({ open: false, index: 0, query: "" });
		if (await attachment.send(draft)) {
   regular(false);
			filter("");
			search("");
			showSearch(false);
			stickRef.current = true;
			await load();
		}
	};

	const insertMention = (name: string) => {
		setDraft((d) => d.replace(/@([^\s@]*)$/, `@${name} `));
		setPicker({ open: false, index: 0, query: "" });
		taRef.current?.focus();
	};

	const onComposerInput = (value: string) => {
		setDraft(value);
		const m = /(?:^|\s)@([^\s@]*)$/.exec(value);
		if (m) setPicker({ open: true, index: 0, query: m[1] });
		else setPicker((p) => (p.open ? { ...p, open: false } : p));
	};

	const candidates = useMemo(() => {
		const q = picker.query.toLowerCase();
		const all = [{ id: "__all", name: "所有人", role: "让群里每个被 @ 到的员工一起看" }];
		const list = [...all, ...members.map((e) => ({ id: e.id, name: e.name, role: e.role }))];
		return q ? list.filter((e) => e.name.toLowerCase().includes(q) || e.role.includes(q)) : list;
	}, [members, picker.query]);

	if (!roomId || !room) {
		return (
			<div className="co-root">
				<div className="co-empty" style={{ flex: 1 }}>
					<div className="t">{ct("没有打开的会话")}</div>
					<div className="s">{ct("从左侧「消息」里选一个群聊或私聊，或者在「数字员工」里发起。")}</div>
				</div>
			</div>
		);
	}

	const titleSlot = document.getElementById("room-title-slot");
	const duty = members.find((m) => m.id === room.duty_employee_id) ?? members[0];
	const hr = room.employee_ids.length === 1 && room.employee_ids[0] === "builtin-hr";
	const group = room.kind === "group" && !hr;
	const workingCount = new Set(running.map((t) => t.employee_id)).size;
	const manager = !group && members[0] && isLeader(members[0]);
 const canPlan = !changed && !room.archived && members.some((m) => !m.builtin && !isLeader(m));

	const closeTab = (id: string) => {
		const rest = openRoomIds.filter((x) => x !== id);
		setOpenRoomIds(rest);
		if (roomId === id) {
			const next = rest[rest.length - 1] ?? null;
			setRoomId(next);
			if (!next) setPage("company");
		}
	};

	return (
		<div className="co-room workbench-scope">
   {leadGoal!==null&&<ProjectLead room={room} members={members} initial={leadGoal} close={()=>brief(null)} review={value=>{brief(null);openPlan(value)}}/>}
			{newPlan && (
				<PlanEditor
					room={room}
					members={members}
					initial={newPlan}
					close={() => openPlan(null)}
					started={() => {
						setDrawer("tasks");
      if (!newPlan.previous) setDraft(current=>newPlan.goal===current?'':current);
      board.refresh(n=>n+1);
						void load();
					}}
				/>
			)}
			{titleSlot ? (
				createPortal(
					<div className="flex h-full items-center gap-1 px-1 text-caption text-secondary">
						<span>{ct("消息")}</span>
						<MIcon name="chevron_right" size={13} />
						<span>{ct(group ? "群聊" : hr ? "HR 会话" : "私聊")}</span>
						{openRoomIds.length > 1 && (
							<>
								<button className="ml-1 rounded-md px-1 hover:bg-muted" title={ct("打开的会话")} popoverTarget="work-room-tabs">
									<MIcon name="expand_more" />
								</button>
								<div
									id="work-room-tabs"
									popover="auto"
									className="fixed inset-auto top-10 m-0 max-h-[50vh] w-56 overflow-auto rounded-lg border border-solid border-edge bg-pop p-1 text-control text-ink shadow-lg"
									onBeforeToggle={(e) => {
										if (e.newState === "open") {
											e.currentTarget.style.left = e.currentTarget.parentElement?.getBoundingClientRect().left + "px";
										}
									}}
								>
									{openRoomIds.map((id) => (
										<div key={id} className="flex items-center rounded-md px-2 hover:bg-muted">
											<button
												className="min-w-0 flex-1 truncate py-2 text-left aria-pressed:font-semibold"
												aria-pressed={id === roomId}
												onClick={(e) => {
													e.currentTarget.closest<HTMLElement>("[popover]")?.hidePopover();
													setRoomId(id);
												}}
											>
												{roomTitles[id] ?? id.slice(0, 6)}
											</button>
											<button title={ct("关闭")} onClick={() => closeTab(id)}>
												<MIcon name="close" />
											</button>
										</div>
									))}
								</div>
							</>
						)}
					</div>,
					titleSlot,
				)
			) : null}
			<div className="relative flex min-h-0 flex-1 bg-[var(--room-surface)] [--fg-50:var(--room-dim)] [--fg-70:var(--room-sub)] [--bg-3:var(--room-muted)] [--line:var(--room-edge)] [--info:var(--room-mark)]">
				<section className="relative flex min-w-0 flex-1 flex-col">
					<RoomHeader
						room={room}
						people={members}
						working={workingCount}
						panel={drawer}
						select={setDrawer}
						settings={() => setSettingsOpen((v) => !v)}
						search={() => {
							showSearch(!searching);
							search("");
						}}
						group={group}
						hr={hr}
					/>
					<ChatFilter
						primary={board.primary}
						select={setDrawer}
						room={room}
						people={members}
						group={group}
						query={query}
						search={search}
						searching={searching}
						close={() => {
							showSearch(false);
							search("");
						}}
						sender={sender}
						filter={filter}
					/>
					{group&&renaming===room.id&&<RenameGroup key={room.id} room={room} close={()=>rename(null)}/>}
     {editingCover && room.kind === "group" && <RoomCoverSheet room={room} members={members} close={() => setEditingCover(false)} />}
					{settingsOpen && (
						<div className="co-room-settings">
							<div className="co-pop-head">{ct("房间设置")}</div>
       {group&&(eligible||lead)&&<div className="rounded-lg bg-muted p-2 text-caption">
        <button className="co-btn is-ghost w-full" aria-pressed={lead} onClick={toggleLead}><MIcon name={lead?'check_circle':'radio_button_unchecked'}/>{ct('负责人主导')}</button>
        <p className="mt-1 text-secondary">{ct('仅此群。未点名的文字先规划，确认前不派工。图片和 @ 仍按指定对象发送。')}</p>
       </div>}
       {group&&<button className="co-btn is-ghost" onClick={()=>{setSettingsOpen(false);rename(room.id)}}><MIcon name="edit"/>{ct('修改群聊名称')}</button>}
							{room.kind === "group" && (
								<button
									className="co-btn is-ghost"
									onClick={() => {
										setSettingsOpen(false);
										setEditingCover(true);
									}}
								>
									<MIcon name="edit" />
									{ct("编辑群聊封面")}
								</button>
							)}
							{room.kind === "group" && (
								<div className="co-opt flex-wrap gap-1">
									{ct("值班人")}
									{members.map((x) => (
										<button
											key={x.id}
											className={"co-btn is-sm " + (duty?.id === x.id ? "is-primary" : "is-ghost")}
											aria-pressed={duty?.id === x.id}
											onClick={() =>
												void companyApi
													.updateRoom(room.id, { dutyEmployeeId: x.id })
													.then(load)
													.catch((e) => setToast(String(e)))
											}
										>
											{x.name}
										</button>
									))}
								</div>
							)}
							<label className="co-opt" style={{ padding: "4px 8px" }}>
								<span style={{ fontSize: 11.5, color: "var(--fg-50)" }}>{ct("回复方式")}</span>
								<Choice
									label={ct("回复方式")}
									value={room.reply_mode}
									items={[
										{ value: "duty", label: ct("值班人") },
										{ value: "mentions", label: ct("仅被 @ 的人") },
										{ value: "all", label: ct("所有人") },
									]}
									onChange={(replyMode) =>
										void companyApi
											.updateRoom(room.id, { replyMode })
											.then(load)
											.catch((e) => setToast(String(e)))
									}
								/>
							</label>
							<label className="co-opt" style={{ padding: "4px 8px" }}>
								<span style={{ fontSize: 11.5, color: "var(--fg-50)" }}>
									{ct("接力上限")} {room.relay_depth_limit}
								</span>
								<Input
									type="range"
									min={1}
									max={5}
									value={room.relay_depth_limit}
									onChange={async (e) => {
										await companyApi.updateRoom(room.id, { relayDepthLimit: Number(e.target.value) }).catch(() => undefined);
										void load();
									}}
								/>
							</label>
							<label className="co-opt" style={{ padding: "4px 8px" }}>
								<span style={{ fontSize: 11.5, color: "var(--fg-50)" }}>
									{ct("并发上限")} {room.parallel_limit}
								</span>
								<Input
									type="range"
									min={1}
									max={6}
									value={room.parallel_limit}
									onChange={async (e) => {
										await companyApi.updateRoom(room.id, { parallelLimit: Number(e.target.value) }).catch(() => undefined);
										void load();
									}}
								/>
							</label>
							<button
								className="co-btn is-ghost is-sm"
								style={{ marginTop: 4 }}
								onClick={async () => {
									try {
										await companyApi.archiveRoom(room.id, true);
									} catch (e) {
										setToast(String(e));
										return;
									}
									setOpenRoomIds((ids) => ids.filter((id) => id !== room.id));
									setSettingsOpen(false);
									setRoomId(null);
									setPage("company");
								}}
							>
								{ct("归档会话")}
							</button>
						</div>
					)}
					<div className="co-chat-body">
						<div className="co-transcript" ref={scrollRef} onScroll={onScroll}>
							<div
								className={`co-tcol max-w-[900px] justify-start gap-[18px] px-[clamp(24px,3.5vw,60px)] pb-3 pt-5 [&_.co-day]:p-0 [&_.co-day]:text-caption [&_.co-day]:text-dim [&_.mention]:text-mark${messages.length === 0 && pendingTurns.length === 0 ? " is-empty" : ""}`}
							>
								{earliest !== null && earliest > 1 && (
									<div style={{ display: "flex", justifyContent: "center" }}>
										<button
											className="co-btn is-sm"
											disabled={loadingMore}
											onClick={async () => {
												if (!roomId || earliest === null) return;
												setLoadingMore(true);
												try {
													const older = await companyApi.listMessages(roomId, earliest, 60);
													if (older.length) {
														setMessages((prev) => mergeMessages(roomId, prev, older));
														setEarliest(older[0].seq);
													} else {
														setEarliest(1);
													}
												} finally {
													setLoadingMore(false);
												}
											}}
										>
											{loadingMore ? "…" : ct("加载更早的消息")}
										</button>
									</div>
								)}
								{messages.length === 0 && pendingTurns.length === 0 && (
									<>
										<div style={{ fontSize: 13, fontWeight: 550, color: "var(--fg-70)" }}>{ct("这个房间还没有消息")}</div>
										<div style={{ fontSize: 12, color: "var(--fg-50)" }}>
											{ct(manager ? !members[0].model_chain.length ? "请先在员工名册为项目负责人配置模型链" : members[0].staff_kind==="general-leader"?"告诉我项目目标，或让我帮你拟定一位专用负责人。":"说说项目目标和验收要求。" : hr ? "说说你需要什么样的同事？" : "说点什么，或者 @ 某位员工")}
										</div>
									</>
								)}
								{!visible.length && messages.length > 0 && <p className="text-center text-caption text-dim">{ct("没有匹配的消息")}</p>}
								{visible.map((m, i) => {
									const prev = visible[i - 1];
									const newDay = !prev || dayKey(prev.created_at) !== dayKey(m.created_at);
									return (
										<div key={m.id} style={{ display: "contents" }}>
											{newDay && <div className="co-day">{dayLabel(m.created_at)}</div>}
											<MessageRow
            canRegister={!!manager && !room.archived && !pendingTurns.length && m.id===messages.at(-1)?.id}
												hrDraft={
													hr && !occupied && !room.archived && !attachment.sending && !pendingTurns.length && m.id === messages.at(-1)?.id
														? (s) => {
																setDraft(s);
																taRef.current?.focus();
															}
														: undefined
												}
												group={group}
												message={m}
												turn={m.turn_id ? turns.find((t) => t.id === m.turn_id) : undefined}
												roster={roster}
												roomCwd={room.cwd}
												expanded={!!expanded[m.id]}
												onToggleProcess={() => setExpanded((x) => ({ ...x, [m.id]: !x[m.id] }))}
												onRetry={() => void load()}
											/>
										</div>
									);
								})}
								{pendingTurns.map((t) => (
									<div key={t.id}>
										<TypingRow turn={t} employee={roster[t.employee_id]} streamed={stream[t.id]} />
										<div style={{ paddingLeft: 38, marginTop: 2 }}>
											<button
												className="co-btn is-ghost is-sm"
												onClick={async () => {
													try {
														await companyApi.stop(room.id, t.id);
														setTimeout(() => void load(), 300);
													} catch {
														/* 失败会以系统消息回显 */
													}
												}}
											>
												{ct("只停这一个")}
											</button>
										</div>
									</div>
								))}
								{roomAsks.map((ask) => (
									<ApprovalCard
										key={ask.askId}
										tool={ask.tool}
										detail={ask.detail}
										level={ask.level}
										employee={members.find((e) => ownsApproval(ask.sessionId, roomId, e.id))}
										onAnswer={async (allowed) => {
											try {
												await answerAsk(ask.askId, allowed);
												await load();
											} catch (e) {
												setToast(String(e));
											}
										}}
									/>
								))}
							</div>
						</div>
					</div>

					{inviteOpen && (
						<InviteSheet
							room={room}
							employees={employees}
							onClose={() => setInviteOpen(false)}
							onDone={async () => {
								setInviteOpen(false);
								await load();
							}}
						/>
					)}
					<div className="co-composer-wrap mx-auto w-full max-w-[900px] px-[clamp(16px,2.2vw,32px)] pb-[10px] pt-3">
						{canPlan && !attachment.picture && (
							<QuickActions
        lead={eligible?requestBrief:undefined}
        primary={board.primary}
								group={group}
								draft={draft}
								openPlan={openPlan}
								select={setDrawer}
								insert={(s) => {
									setDraft((d) => d + s);
									taRef.current?.focus();
								}}
							/>
						)}
      {lead&&!attachment.picture&&<div className="mb-2 flex flex-wrap items-center gap-2 text-caption text-secondary">
       <MIcon name="account_tree"/><b>{ct('项目负责人')}</b><span>{ct(chatOnce?'下一条按普通消息发送':'仅本群 · 先确认计划')}</span>
       <button className="co-btn is-sm ml-auto" aria-pressed={chatOnce} onClick={()=>regular(!chatOnce)}>{ct(chatOnce?'先规划':'普通消息')}</button>
      </div>}
						{changed && (
							<div role="alert" className="mb-2 text-caption text-secondary">
								{ct("收件范围已变化，请核对后再发送。")}
								<span className="mx-2">{members.map((e) => e.name).join(", ")}</span>
								<button className="co-btn is-sm" onClick={() => setBindings((old) => ({ ...old, [room.id]: audience }))}>
									{ct("已核对当前成员")}
								</button>
							</div>
						)}
						{!changed && !room.archived && (
							<DraftRecovery
								address={{ scope: "room", session: room.id, binding: JSON.stringify([room.project_id, room.employee_ids]) }}
								text={draft}
								images={draftImages}
								blocked={attachment.sending || !!(attachment.picture && !attachment.picture.data)}
								apply={(item) => {
									const picture = item.images[0];
									if (draft || attachment.picture || !attachment.restorePicture(picture?.id ?? "", picture?.data ?? "")) return false;
									setDraft(item.text);
									return true;
								}}
							/>
						)}
						<div className="co-composer max-w-none rounded-[16px] border-edge bg-[var(--room-card)] px-3 pb-3 pt-2">
							{picker.open && (
								<div className="co-pop">
									<div className="co-pop-head">{ct("选择员工")}</div>
									{candidates.map((e, i) => (
										<button
											key={e.id}
											className={`co-mitem${i === picker.index ? " sel" : ""}`}
											onMouseDown={(ev) => {
												ev.preventDefault();
												insertMention(e.name);
											}}
										>
											{e.id === "__all" ? (
												<span className="co-av s24" style={{ "--hue": "#8e8e93" } as CSSProperties}>
													所
												</span>
											) : (
												<Avatar avatar={roster[e.id]?.avatar ?? null} name={e.name} size="s24" />
											)}
											<span className="mn">{e.name}</span>
											<span className="mr">{e.role}</span>
										</button>
									))}
								</div>
							)}
							<ComposerTools
								room={room}
								group={group}
        lead={lead&&!chatOnce}
        busy={pendingTurns.length > 0}
								stop={() =>
									void companyApi
										.stop(room.id)
										.then(load)
										.catch((e) => setToast(String(e)))
								}
								attach={() => manager ? setToast(ct("负责人私聊仅支持文字")) : fileInput.current?.click()}
								mention={() => {
									onComposerInput(draft + (draft && !/\s$/.test(draft) ? " " : "") + "@");
									taRef.current?.focus();
								}}
								insert={(s) => {
									const el = taRef.current;
									const start = el?.selectionStart ?? draft.length;
									onComposerInput(draft.slice(0, start) + s + draft.slice(el?.selectionEnd ?? start));
									el?.focus();
									el?.setSelectionRange(start + s.length, start + s.length);
								}}
								settings={() => setSettingsOpen((v) => !v)}
								disabled={attachment.sending || room.archived}
							/>
							<Input
								hidden
								type="file"
								ref={fileInput}
								accept=".txt,.csv,.md,image/png,image/jpeg,image/webp"
								onChange={async (e) => {
									const file = e.target.files?.[0];
									e.target.value = "";
									if (!file) return;
									if (file.type.startsWith("image/")) {
										await attachment.attach(file);
										return;
									}
									if (file.size > 16384 || !/[.](txt|csv|md)$/i.test(file.name)) {
										setToast(ct("请选择不超过 16 KB 的文本文件"));
										return;
									}
									try {
										const body = await file.text();
										setDraft((d) => d + "\n" + file.name + "\n" + body);
									} catch (err) {
										setToast(String(err));
									}
								}}
							/>
							{attachment.preview}
							<div className="flex items-end gap-3">
								<textarea
									className="min-w-0 flex-1 [field-sizing:content]"
									style={{ padding: "5px 8px", lineHeight: "22px", fontSize: "var(--font-size-body)", maxHeight: 120 }}
									ref={taRef}
									readOnly={attachment.sending}
									onPaste={(e) => {
										const file = Array.from(e.clipboardData.files).find((f) => f.type.startsWith("image/"));
										if (file) {
											e.preventDefault();
											if(manager){setToast(ct("负责人私聊仅支持文字"));return;}
            void attachment.attach(file);
										}
									}}
									rows={1}
									value={draft}
									placeholder={lead&&!chatOnce?ct('输入新需求，先由项目负责人规划；@ 可直接发给同事'):group ? ct("发消息，输入 @ 提及同事") : hr ? ct("描述你想招的同事…") : ct("发消息给") + room.title + "…"}
									onChange={(e) => onComposerInput(e.target.value)}
									onKeyDown={(e) => {
										if (e.nativeEvent.isComposing) return;
										if (picker.open) {
											if (e.key === "ArrowDown" || e.key === "ArrowUp") {
												e.preventDefault();
												setPicker((p) => ({
													...p,
													index: (p.index + (e.key === "ArrowDown" ? 1 : candidates.length - 1)) % Math.max(1, candidates.length),
												}));
												return;
											}
											if (e.key === "Enter" || e.key === "Tab") {
												const picked = candidates[picker.index];
												if (picked) {
													e.preventDefault();
													insertMention(picked.name);
													return;
												}
											}
											if (e.key === "Escape") {
												setPicker({ open: false, index: 0, query: "" });
												return;
											}
										}
										if (e.key === "Enter" && !e.shiftKey) {
											e.preventDefault();
											void send();
										}
									}}
								/>
								<button
									className="co-send h-[34px] w-[34px] shrink-0 bg-[var(--room-send)] text-white disabled:bg-muted disabled:text-dim"
									disabled={changed || room.archived || attachment.sending || !attachment.ready || (!draft.trim() && !attachment.picture)}
									onClick={() => void send()}
									title={ct(route==='chat'?'发送':route==='review'?'查看任务':'项目负责人')}
								>
									<MIcon name="send" size={19} />
								</button>
							</div>
						</div>
						<div className="co-hintline text-[11px] text-dim">{ct("Enter 发送　·　Shift + Enter 换行")}</div>
					</div>
				</section>
				{drawer && (
					<Workbench
						board={board}
						room={room}
						members={members}
						messages={messages}
						turns={turns}
						panel={drawer}
						select={setDrawer}
						openPlan={openPlan}
						files={<RoomFiles room={room} />}
						invite={() => setInviteOpen(true)}
						profile={(id) => {
							selectEmployee(id);
							setPage("company");
						}}
					/>
				)}
			</div>
		</div>
	);
}

/** 抽屉「文件」：房间工作目录的直接列表（点开交给系统默认程序）。
 *  状态放组件内：抽屉每次打开都会重新挂载 → 每次都是新鲜读取，
 *  不会像放在父组件里那样被一次 `[]` 结果永久缓存住。 */
function RoomFiles({ room }: { room: Room }) {
	const [files, setFiles] = useState<Array<{ name: string; path: string; isDir: boolean }> | null>(null);

	useEffect(() => {
		let live = true;
		setFiles(null);
		if (!room.cwd) {
			setFiles([]);
			return;
		}
		void bridge
			.filesList(room.cwd)
			.then((list) => {
				if (live) setFiles(list.map((f) => ({ name: f.name, path: f.path, isDir: !!f.is_dir })));
			})
			.catch(() => live && setFiles([]));
		return () => {
			live = false;
		};
	}, [room.cwd, room.id]);

	if (!room.cwd) return <div className="co-hint">{ct("这个房间还没有工作目录。")}</div>;
	return (
		<>
			<div className="co-hint" style={{ fontFamily: "var(--font-mono)", fontSize: 10.5, marginBottom: 8, wordBreak: "break-all" }}>
				{room.cwd}
			</div>
			{files === null && <div className="co-hint">{ct("读取中…")}</div>}
			{files?.length === 0 && <div className="co-hint">{ct("目录是空的 —— 员工还没在这里干活。")}</div>}
			{files?.map((f) => (
				<button
					key={f.path}
					className="co-fact"
					style={{ alignItems: "center", width: "100%", textAlign: "left", cursor: "pointer" }}
					onClick={() => void bridge.openPath(f.path).catch(() => undefined)}
				>
					<span style={{ color: "var(--fg-30)" }}>
						<MIcon name={f.isDir ? "folder" : "article"} size={12} />
					</span>
					<span className="txt" style={{ fontFamily: "var(--font-mono)", fontSize: 11.5 }}>
						{f.name}
					</span>
				</button>
			))}
		</>
	);
}

/** 拉人进群：勾选不在群里的员工 → update_room 追加（后端维持值班人合法）。 */
function InviteSheet({
	room,
	employees,
	onClose,
	onDone,
}: {
	room: Room;
	employees: Employee[];
	onClose: () => void;
	onDone: () => void | Promise<void>;
}) {
	const candidates = employees.filter((e) => !isLeader(e) && !room.employee_ids.includes(e.id));
	const [picked, setPicked] = useState<string[]>([]);
	const [busy, setBusy] = useState(false);

	const confirm = async () => {
		if (!picked.length) return;
		setBusy(true);
		try {
			await companyApi.updateRoom(room.id, { employeeIds: [...room.employee_ids, ...picked] });
			await onDone();
		} finally {
			setBusy(false);
		}
	};

	return (
		<div className="co-scrim" onClick={(ev) => ev.target === ev.currentTarget && onClose()}>
			<div className="co-sheet narrow">
				<div className="co-sheet-head">
					<div className="co-sheet-title">{ct("拉人进群")}</div>
					<div className="co-sheet-sub">{ct("勾选要加入这个房间的员工。")}</div>
				</div>
				<div className="co-sheet-body" style={{ overflowY: "auto", padding: "0 12px 10px" }}>
					{candidates.length === 0 && <div className="co-hint">{ct("所有员工都已经在这个房间里了。")}</div>}
					{candidates.map((e) => {
						const on = picked.includes(e.id);
						return (
							<button
								key={e.id}
								className="co-pick"
								onClick={() => setPicked((prev) => (on ? prev.filter((x) => x !== e.id) : [...prev, e.id]))}
							>
								<Avatar avatar={e.avatar} name={e.name} size="s28" />
								<span className="txt">
									<span className="n">{e.name}</span>
									<br />
									<span className="s">{e.role}</span>
								</span>
								<span className={`co-check${on ? " on" : ""}`}>
									<MIcon name="check" size={11} />
								</span>
							</button>
						);
					})}
				</div>
				<div className="co-sheet-foot">
					<button className="co-btn" onClick={onClose}>
						{ct("取消")}
					</button>
					<button className="co-btn is-primary" disabled={!picked.length || busy} onClick={() => void confirm()}>
						{ct("加入")}（{picked.length}）
					</button>
				</div>
			</div>
		</div>
	);
}

function useSetPage() {
	const [, setPage] = useAtom(pageAtom);
	return setPage;
}
