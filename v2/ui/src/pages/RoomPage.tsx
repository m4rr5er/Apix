// RoomPage — 群聊 / 私聊：消息流 + 员工回合 + @ 选择器 + 右抽屉。
// 与 demo 同构：老板气泡在右，员工回合在左（头像 + 名字 + 模型 + 过程折叠 + 正文）。
import { CSSProperties, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAtom, useAtomValue, useSetAtom } from "jotai";
import { listen } from "@tauri-apps/api/event";
import {useAnswerAsk} from './StaffInbox';
import {ChainConfig} from './StaffControls';
import {StaffMemory} from './StaffActivity';
import { MIcon } from "../components/MIcon";
import { bridge } from "../bridge";
import { ct } from "../companyCopy";
import { Avatar } from "./EmployeeAvatar";
import { roomDraftsAtom, selectedEmployeeAtom, currentRoomIdAtom, openRoomIdsAtom, pageAtom, securityAsksAtom, toastAtom } from "../atoms";
import {
	companyApi,
	companyRevisionAtom,
	Employee,
	Message,
	Mention,
	Room,
	Turn,
	parseMentionsForDisplay,
	statusDotClass,
} from "../company";

type Roster = Record<string, Employee>;

const STATUS_TEXT: Record<Employee["status"], string> = {
	idle: "空闲",
	working: "工作中",
	ask: "待你确认",
	paused: "已暂停",
};

export function RoomPage() {
 const id=useAtomValue(currentRoomIdAtom);
 return <RoomView key={id}/>;
}
function RoomView() {
	const [roomId, setRoomId] = useAtom(currentRoomIdAtom);
	const [openRoomIds, setOpenRoomIds] = useAtom(openRoomIdsAtom);
	const setPage = useSetPage();
	const setToast = useSetAtom(toastAtom);
	const revision = useAtomValue(companyRevisionAtom);

	const [room, setRoom] = useState<Room | null>(null);
	const [employees, setEmployees] = useState<Employee[]>([]);
	const [messages, setMessages] = useState<Message[]>([]);
	const [turns, setTurns] = useState<Turn[]>([]);
	const [drafts,writeDrafts]=useAtom(roomDraftsAtom);
 const draft=roomId?drafts[roomId]??'':'';
 const setDraft=(next:React.SetStateAction<string>)=>{if(roomId)writeDrafts(prev=>({...prev,[roomId]:typeof next==='function'?next(prev[roomId]??''):next}))};
 const answerAsk=useAnswerAsk();
 const selectEmployee=useSetAtom(selectedEmployeeAtom);
 const [chainOpen,setChainOpen]=useState(false),[memoryId,setMemoryId]=useState('');
 const fileInput=useRef<HTMLInputElement>(null);
	const [picker, setPicker] = useState<{ open: boolean; index: number; query: string }>({ open: false, index: 0, query: "" });
	const [drawer, setDrawer] = useState<null | "members" | "memory" | "files">(null);
	const [roomTitles, setRoomTitles] = useState<Record<string, string>>({});
	const [inviteOpen, setInviteOpen] = useState(false);
	const [settingsOpen, setSettingsOpen] = useState(false);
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

	// 进房间就补一条标签（demo 的 room-tabs：多房间并排、可关）
	useEffect(() => {
		if (!roomId) return;
		setOpenRoomIds((prev) => (prev.includes(roomId) ? prev : [...prev, roomId]));
	}, [roomId, setOpenRoomIds]);

	const load = useCallback(async () => {
		if (!roomId) return;
		try {
			const [rooms, emps, msgs, tns] = await Promise.all([
				companyApi.listRooms(true),
				companyApi.listEmployees(),
				companyApi.listMessages(roomId, null, 80),
				companyApi.listTurns(roomId),
			]);
			setRoom(rooms.find((r) => r.id === roomId) ?? null);
			setRoomTitles(Object.fromEntries(rooms.map((r) => [r.id, r.title])));
			setEmployees(emps);
			setMessages(msgs);
			setEarliest(msgs.length ? msgs[0].seq : null);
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
	}, [load, revision]);

	// 主进程推送：任何公司域变更都刷新本房间（音量小，直接重取）
	useEffect(() => {
		let un: (() => void) | undefined;
		let disposed = false;
		void listen<{ kind: string; roomId?: string; turnId?: string; text?: string }>("company://changed", (ev) => {
			const kind = ev.payload?.kind ?? "";
			// 流式事件只更新本地快照，绝不触发 IPC 重取（否则每个 token 打一轮 4 个 IPC）
			if (kind === "turn-text" && ev.payload.turnId) {
				const { turnId, text } = ev.payload;
				setStream((prev) => (prev[turnId] === text ? prev : { ...prev, [turnId]: text ?? "" }));
				return;
			}
			// The global revision already triggers a refresh for non-stream events.
			if (ev.payload?.roomId && ev.payload.roomId !== roomId) return;
			// 开着这个房间收到消息 = 已读；节流 1.5s，避免连发时刷 IPC
			if (kind === "messages" && roomId) {
				const now = Date.now();
				if (now - lastClearRef.current > 1500) {
					lastClearRef.current = now;
					const rid = roomId;
					void companyApi.markRead(rid).catch(() => undefined);
				}
			}
		}).then((fn) => {
			if (disposed) fn(); else un = fn;
		}).catch(e=>setToast(String(e)));
		return () => {disposed=true;un?.()};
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

	const roomAsks = useMemo(
		() => (roomId ? asks.filter((a) => a.sessionId.startsWith(`company-${roomId}-`)) : []),
		[asks, roomId],
	);

	const running = turns.filter((t) => t.status === "running");
	const queued = turns.filter((t) => t.status === "queued");
	const answeredTurnIds = new Set(messages.map((m) => m.turn_id).filter(Boolean) as string[]);
	const pendingTurns = [...running, ...queued].filter((t) => !answeredTurnIds.has(t.id));

	const send = async () => {
		if (!room || !draft.trim()) return;
		const text = draft;
		setDraft("");
		setPicker({ open: false, index: 0, query: "" });
		try {
			const mentions: Mention[] = parseMentionsForDisplay(text, members);
			await companyApi.send(room.id, text, mentions);
			await load();
		} catch (err) {
			setToast(`发送失败：${String(err)}`);
			setDraft(current=>current?`${text}\n${current}`:text);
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

	const duty=members.find(m=>m.id===room.duty_employee_id)??members[0];
 const memPerson=members.find(m=>m.id===memoryId)??duty;
 const workingCount = members.filter((m) => m.status === "working").length;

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
		<div className="co-room">
			{chainOpen&&duty&&<div className="staff"><ChainConfig p={duty} close={()=>setChainOpen(false)}/></div>}
 <div className="co-rtabs">
				{openRoomIds.length > 1 &&
					openRoomIds.map((id) => (
						<button
							key={id}
							className={`co-rtab${id === roomId ? " on" : ""}`}
							onClick={() => setRoomId(id)}
							title={roomTitles[id] ?? ""}
						>
							<span className="n">{roomTitles[id] ?? id.slice(0, 6)}</span>
							<span
								className="x"
								onClick={(ev) => {
									ev.stopPropagation();
									closeTab(id);
								}}
							>
								<MIcon name="close" size={10} />
							</span>
						</button>
					))}
			</div>
			<div className="co-room-head">
				{room.kind === "dm" ? (
					<Avatar avatar={members[0]?.avatar ?? null} name={members[0]?.name} size="s36" />
				) : (
					<Cluster employees={members} />
				)}
				<div style={{ minWidth: 0 }}>
					<div className="co-room-name">{room.title}</div>
					<div className="co-room-meta">
						<span>{members.length} 位员工</span>
						{workingCount > 0 && (
							<>
								<span style={{ color: "var(--fg-30)" }}>·</span>
								<span style={{ color: "var(--ok)" }}>{workingCount} 人在工作</span>
							</>
						)}
						{room.cwd && (
							<>
								<span style={{ color: "var(--fg-30)" }}>·</span>
								<span className="path">{room.cwd}</span>
							</>
						)}
					</div>
				</div>
				<div className="co-room-actions">
					<button className="co-btn is-ghost is-sm" title={ct("房间设置")} onClick={() => setSettingsOpen((v) => !v)}>
						<MIcon name="more_vert" size={13} />
					</button>
					<button
						className={`co-btn is-ghost is-sm${drawer === "members" ? " is-on" : ""}`}
						title={ct("成员")}
						onClick={() => setDrawer((d) => (d === "members" ? null : "members"))}
					>
						<MIcon name="group" size={13} />
					</button>
					<button
						className={`co-btn is-ghost is-sm${drawer === "memory" ? " is-on" : ""}`}
						title={ct("全局记忆")}
						onClick={() => setDrawer((d) => (d === "memory" ? null : "memory"))}
					>
						<MIcon name="psychology" size={13} />
					</button>
					<button
						className={`co-btn is-ghost is-sm${drawer === "files" ? " is-on" : ""}`}
						title={ct("文件")}
						onClick={() => setDrawer((d) => (d === "files" ? null : "files"))}
					>
						<MIcon name="folder" size={13} />
					</button>
					{workingCount > 0 && (
						<button
							className="co-btn is-sm"
							title={ct("停止整条接力链")}
							onClick={() => {
								void companyApi.stop(room.id).then(() => {
									setToast(ct("已停止"));
									void load();
								});
							}}
						>
							<MIcon name="stop" size={12} />
							停止
						</button>
					)}
				</div>
			</div>

			{settingsOpen && (
				<div className="co-room-settings">
					<div className="co-pop-head">{ct("房间设置")}</div>
 {room.kind==='group'&&<label className="co-opt">{ct('值班人')}<select value={duty?.id??''} onChange={e=>void companyApi.updateRoom(room.id,{dutyEmployeeId:e.target.value}).then(load).catch(e=>setToast(String(e)))}>{members.map(x=><option key={x.id} value={x.id}>{x.name}</option>)}</select></label>}
					<label className="co-opt" style={{ padding: "4px 8px" }}>
						<span style={{ fontSize: 11.5, color: "var(--fg-50)" }}>{ct("回复方式")}</span>
						<select
							value={room.reply_mode}
							onChange={async (e) => {
								await companyApi.updateRoom(room.id, { replyMode: e.target.value }).catch(() => undefined);
								void load();
							}}
						>
							<option value="duty">{ct("值班人")}</option>
							<option value="mentions">{ct("仅被 @ 的人")}</option>
							<option value="all">{ct("所有人")}</option>
						</select>
					</label>
					<label className="co-opt" style={{ padding: "4px 8px" }}>
						<span style={{ fontSize: 11.5, color: "var(--fg-50)" }}>
							{ct("接力上限")} {room.relay_depth_limit}
						</span>
						<input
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
						<input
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
							try {await companyApi.archiveRoom(room.id, true)}catch(e){setToast(String(e));return}
                            setOpenRoomIds(ids=>ids.filter(id=>id!==room.id));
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
					<div className={`co-tcol${messages.length === 0 && pendingTurns.length === 0 ? " is-empty" : ""}`}>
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
												setMessages((prev) => [...older, ...prev]);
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
								<div style={{ fontSize: 12, color: "var(--fg-50)" }}>{ct("说点什么，或者 @ 某位员工")}</div>
							</>
						)}
						{messages.map((m, i) => {
							const prev = messages[i - 1];
							const newDay = !prev || dayKey(prev.created_at) !== dayKey(m.created_at);
							return (
								<div key={m.id} style={{ display: "contents" }}>
									{newDay && <div className="co-day">{dayLabel(m.created_at)}</div>}
									<MessageRow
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
								employee={roster[ask.sessionId.slice(`company-${roomId}-`.length)]}
								onAnswer={async (allowed) => {
									try {
										await answerAsk(ask.askId,allowed);
										await load();
									} catch (e) {
										setToast(String(e));
									}
								}}
							/>
						))}
					</div>
				</div>

				{drawer && (
					<aside className="co-drawer">
						<div className="co-drawer-tabs">
							<button
								className={`co-itab${drawer === "members" ? " on" : ""}`}
								onClick={() => setDrawer("members")}
							>
								成员
							</button>
							<button className={`co-itab${drawer === "memory" ? " on" : ""}`} onClick={() => setDrawer("memory")}>
								记忆
							</button>
							<button className={`co-itab${drawer === "files" ? " on" : ""}`} onClick={() => setDrawer("files")}>
								{ct("文件")}
							</button>
							<span className="grow" />
							<button className="co-btn is-ghost is-sm" onClick={() => setDrawer(null)}>
								<MIcon name="close" size={12} />
							</button>
						</div>
						<div className="co-drawer-body">
							{drawer === "members" &&
								members.map((e) => (
									<div key={e.id} style={{ display: "flex", alignItems: "center", gap: 9, padding: "7px 0" }}>
										<Avatar avatar={e.avatar} name={e.name} size="s28" />
										<div style={{ flex: 1, minWidth: 0 }}>
											<button onClick={()=>{selectEmployee(e.id);setPage('company')}} style={{ fontSize: 12.5, fontWeight: 550 }}>{e.name}</button>
											<div style={{ fontSize: 11, color: "var(--fg-50)" }}>
												{e.role} · {STATUS_TEXT[e.status]}
											</div>
										</div>
										<span className={`co-dot ${statusDotClass(e.status)}`} />
									</div>
								))}
							{drawer === "members" && (
								<button className="co-btn" style={{ width: "100%", marginTop: 12 }} onClick={() => setInviteOpen(true)}>
									<MIcon name="person_add" size={13} />
									{ct("拉人进群")}
								</button>
							)}
							{drawer === "files" && <RoomFiles room={room} />}
							{drawer === 'memory' && memPerson && <div className="staff"><select value={memPerson.id} onChange={e=>setMemoryId(e.target.value)}>{members.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select><StaffMemory p={memPerson} key={memPerson.id}/></div>}
						</div>
					</aside>
				)}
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
			<div className="co-composer-wrap">
				<div className="co-composer">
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
					<textarea
						ref={taRef}
						rows={1}
						value={draft}
						placeholder={room.kind === "group" ? "发消息，@ 某位员工或 @所有人" : `发消息给 ${room.title}`}
						onChange={(e) => onComposerInput(e.target.value)}
						onKeyDown={(e) => {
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
					<div className="co-cbar">
						<input hidden type="file" ref={fileInput} accept=".txt,.csv,.md" onChange={async e=>{const file=e.target.files?.[0];e.target.value='';if(!file)return;if(file.size>16384||!/[.](txt|csv|md)$/i.test(file.name)){setToast(ct('请选择不超过 16 KB 的文本文件'));return}try{const body=await file.text();setDraft(d=>d+'\n'+file.name+'\n'+body)}catch(err){setToast(String(err))}}}/>
 <button className="co-cchip" title={ct("插入文本附件")} onClick={()=>fileInput.current?.click()}>
							<MIcon name="attach_file" size={13} />
						</button>
						<button className="co-cchip" disabled={!duty} onClick={()=>setChainOpen(true)} title={ct("模型链")}>
							<span style={{ fontFamily: "var(--font-mono)", fontSize: 10.5 }}>
								{duty?.model_chain[0] ?? ct("默认模型")}
							</span>
						</button>
						{room.kind === "group" && (
							<button
								className="co-cchip"
								title={ct("回复方式")}
								onClick={() => setSettingsOpen(true)}
							>
								<MIcon name="diversity_3" size={12} />
								{room.reply_mode === "all"
									? ct("所有人回复")
									: room.reply_mode === "mentions"
										? ct("仅被 @ 的人")
										: ct("值班人回复")}
								<MIcon name="expand_more" size={11} />
							</button>
						)}
						<span className="grow" />
						<button className="co-send" disabled={!draft.trim()} onClick={() => void send()} title={ct("发送")}>
							<MIcon name="arrow_upward" size={14} />
						</button>
					</div>
				</div>
				<div className="co-hintline">{ct("Enter 发送 · Shift + Enter 换行 · @ 唤起员工")}</div>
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
			<div
				className="co-hint"
				style={{ fontFamily: "var(--font-mono)", fontSize: 10.5, marginBottom: 8, wordBreak: "break-all" }}
			>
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
	const candidates = employees.filter((e) => !room.employee_ids.includes(e.id));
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

function Cluster({ employees }: { employees: Employee[] }) {
	const n = Math.min(employees.length, 4);
	return (
		<span className={`co-cluster lg${n <= 1 ? " solo" : n === 2 ? " pair" : ""}`}>
			{employees.slice(0, 4).map((e) => (
				<i key={e.id}>
					<MiniAvatar employee={e} />
				</i>
			))}
		</span>
	);
}

function MiniAvatar({ employee }: { employee: Employee }) {
	const [uri, setUri] = useState<string | null>(null);
	useEffect(() => {
		let live = true;
		void import("../company").then(({ buildAvatarUri }) =>
			void buildAvatarUri(employee.avatar ?? { style: "personas", seed: employee.id, options: {} }).then(
				(u) => live && setUri(u),
			),
		);
		return () => {
			live = false;
		};
	}, [employee.avatar, employee.id]);
	return uri ? <img src={uri} alt="" /> : null;
}

function MessageRow({
	message,
	turn,
	roster,
	roomCwd,
	expanded,
	onToggleProcess,
	onRetry,
}: {
	message: Message;
	turn?: Turn;
	roster: Roster;
	roomCwd: string | null;
	expanded: boolean;
	onToggleProcess: () => void;
	onRetry?: () => void;
}) {
	if (message.author_kind === "system") {
		return <div className="co-sys">{message.body}</div>;
	}
	if (message.author_kind === "owner") {
		return (
			<div className="co-me">
				<div style={{ maxWidth: "100%" }}>
					<div className="co-bubble-me">{renderMentions(message.body)}</div>
					<div className="co-time">{timeOf(message.created_at)}</div>
				</div>
			</div>
		);
	}
	const emp = message.author_id ? roster[message.author_id] : undefined;
	return (
		<div className="co-turn">
			<div style={{ paddingTop: 1 }}>
				<Avatar avatar={emp?.avatar ?? null} name={emp?.name} size="s28" />
			</div>
			<div className="co-turn-main">
				<div className="co-turn-head">
					<span className="co-turn-name">{emp?.name ?? "员工"}</span>
					<span className="co-turn-model">{emp?.model_chain[0] ?? ""}</span>
				</div>
				<div className="co-bubble-them">{message.body}</div>
				{/* 转交留痕：员工 @ 了谁，时间线就写一行（demo 的 peer 行） */}
				{message.mentions.length > 0 && (
					<div className="co-peer">
						<MIcon name="fork_right" size={11} />
						{ct("已交给")}
						{message.mentions.map((m, i) => (
							<span key={i} className="who">
								@{m.kind === "all" ? ct("所有人") : m.name}
							</span>
						))}
					</div>
				)}
				{/* 交付物：从正文里认出的文件路径，给一张可点的卡（demo 的 deliverable） */}
				{(() => {
					const files = extractDeliverables(message.body).slice(0, 3);
					if (!files.length) return null;
					return (
						<>
							{files.map((f) => (
								<div className="co-deliverable" key={f}>
									<span className="d-ico">
										<MIcon name="article" size={13} />
									</span>
									<span className="d-txt">
										<span className="d-name">{f}</span>
										<span className="d-meta">{ct("点开用默认程序打开")}</span>
									</span>
									<button
										className="co-btn is-sm"
										onClick={() => {
											const abs = roomCwd && !/^([A-Za-z]:|[\/])/.test(f) ? `${roomCwd}/${f}` : f;
											void bridge.openPath(abs).catch(() => undefined);
										}}
									>
										{ct("打开")}
									</button>
								</div>
							))}
						</>
					);
				})()}
				{emp && (
					<button className="co-capsule" onClick={onToggleProcess}>
						<MIcon name="unfold_more" size={11} />
						执行过程
						{turn && turn.tool_count > 0 ? ` · ${turn.tool_count} 个工具` : ""}
						{turn?.duration_ms ? ` · ${Math.round(turn.duration_ms / 1000)}s` : ""}
						<MIcon name={expanded ? "expand_less" : "expand_more"} size={11} />
					</button>
				)}
				{expanded && (
					<div className="co-process">
						{turn && turn.tools.length > 0 ? (
							turn.tools.map((tool, i) => (
								<div className="co-tool-row" key={`${tool.name}-${i}`}>
									<span style={{ color: "var(--fg-30)", width: 12 }}>·</span>
									<span
										className="t-name"
										style={{ minWidth: 64, color: tool.failed ? "var(--err)" : undefined }}
									>
										{tool.name}
										{tool.failed ? " ✗" : ""}
									</span>
									<span className="t-txt" title={tool.summary}>
										{tool.summary || "—"}
									</span>
									<span className="t-dur" style={{ color: "var(--fg-50)" }}>
										{tool.duration_ms >= 1000 ? `${(tool.duration_ms / 1000).toFixed(1)}s` : `${tool.duration_ms}ms`}
									</span>
								</div>
							))
						) : (
							<div className="co-tool-row">
								<span className="t-txt">{ct("这一回合没有工具调用")}</span>
							</div>
						)}
					</div>
				)}
				{/* 失败回合：就地重试（重开一条链，不要求用户重新打字） */}
				{turn && turn.status === "failed" && (
					<div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
						<span style={{ fontSize: 11.5, color: "var(--err)" }}>{turn.error?.slice(0, 90) || ct("本回合失败")}</span>
						<button
							className="co-btn is-sm"
							onClick={async () => {
								try {
									await companyApi.retryTurn(turn.id);
									setTimeout(() => void onRetry?.(), 400);
								} catch {
									/* 失败会以系统消息回显 */
								}
							}}
						>
							{ct("重试这一回合")}
						</button>
					</div>
				)}
			</div>
		</div>
	);
}

/** 房内审批卡：与 demo 一致（橙色警示 + 命令 + 允许/拒绝）。 */
function ApprovalCard({
	tool,
	detail,
	level,
	employee,
	onAnswer,
}: {
	tool: string;
	detail: string;
	level: string;
	employee?: Employee;
	onAnswer: (allowed: boolean) => Promise<void> | void;
}) {
	const [busy, setBusy] = useState(false);
	const answer = async (allowed: boolean) => {
		setBusy(true);
		try {
			await onAnswer(allowed);
		} finally {
			setBusy(false);
		}
	};
	return (
		<div className="co-turn">
			<div style={{ paddingTop: 1 }}>
				<Avatar avatar={employee?.avatar ?? null} name={employee?.name} size="s28" />
			</div>
			<div className="co-turn-main">
				<div className="co-turn-head">
					<span className="co-turn-name">{employee?.name ?? ct("员工")}</span>
					<span className="co-turn-model">{level}</span>
				</div>
				<div className="co-approval">
					<div className="co-approval-head">
						<MIcon name="shield_locked" size={13} />
						{ct("需要你确认：")}
						<span style={{ fontFamily: "var(--font-mono)", fontSize: 11.5 }}>{tool}</span>
					</div>
					<pre className="co-approval-detail">{detail || "(无详情)"}</pre>
					<div className="co-approval-actions">
						<button className="co-btn is-sm" disabled={busy} onClick={() => void answer(false)}>
							{ct("拒绝")}
						</button>
						<button className="co-btn is-primary is-sm" disabled={busy} onClick={() => void answer(true)}>
							{ct("允许执行")}
						</button>
					</div>
				</div>
			</div>
		</div>
	);
}

function TypingRow({ turn, employee, streamed }: { turn: Turn; employee?: Employee; streamed?: string }) {
	return (
		<div className="co-turn">
			<div style={{ paddingTop: 1 }}>
				<Avatar avatar={employee?.avatar ?? null} name={employee?.name} size="s28" />
			</div>
			<div className="co-turn-main">
				<div className="co-turn-head">
					<span className="co-turn-name">{employee?.name ?? "员工"}</span>
					<span className="co-turn-model">{turn.status === "queued" ? "排队中" : employee?.model_chain[0] ?? ""}</span>
				</div>
				{streamed && streamed.trim() ? (
					<div className="co-bubble-them" style={{ opacity: 0.92 }}>
						{streamed}
					</div>
				) : (
					<div className="co-typing">
						<i />
						<i />
						<i />
					</div>
				)}
				<div className="co-typing-note">
					{turn.status === "queued"
						? "等前面的人说完"
						: turn.depth > 0
							? `第 ${turn.depth} 跳接力 · 正在处理`
							: "正在处理"}
				</div>
			</div>
		</div>
	);
}

function renderMentions(text: string) {
	const parts = text.split(/(@[^\s@]+)/g);
	return parts.map((p, i) =>
		p.startsWith("@") ? (
			<span className="mention" key={i}>
				{p}
			</span>
		) : (
			<span key={i}>{p}</span>
		),
	);
}

const dayKey = (ms: number) => new Date(ms).toDateString();

function dayLabel(ms: number): string {
	const d = new Date(ms);
	const today = new Date();
	const sameDay = d.toDateString() === today.toDateString();
	const yesterday = new Date(today.getTime() - 86_400_000).toDateString() === d.toDateString();
	if (sameDay) return ct("今天");
	if (yesterday) return ct("昨天");
	return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/**
 * 从员工正文里认「像文件路径」的片段，做成交付物卡。
 * 只认带扩展名且 ≥2 段或有目录的写法，避免把 `tokens.md` 这类纯词误判成文件；
 * 代码块里的路径也算（那正是员工最常贴产出的地方）。
 */
const FILE_RE = /(?:^|[\s（(\]\[，,、:：`"'])([A-Za-z0-9_.@\-]+(?:\/[A-Za-z0-9_.@\-]+)*\.[A-Za-z][A-Za-z0-9]{1,7})(?=$|[\s）)\]\]，,、。;；:：`*"'])/g;
const NOT_FILES = new Set(["README.md"].filter(Boolean));

function extractDeliverables(body: string): string[] {
	const out = new Set<string>();
	for (const m of body.matchAll(FILE_RE)) {
		const path = m[1];
		if (path.length > 120) continue;
		if (NOT_FILES.has(path)) { /* README 仍算产出，保留 */ }
		if (!/[a-z]/i.test(path)) continue;
		// 至少两段（dir/file.ext）或带常见产物扩展名，才认为是文件
		if (!path.includes("/") && !/\.(md|ts|tsx|js|py|json|ya?ml|toml|txt|csv|log|sh|ps1|go|rs)$/i.test(path)) continue;
		out.add(path);
	}
	return [...out];
}

function timeOf(ms: number) {
	const d = new Date(ms);
	return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}
