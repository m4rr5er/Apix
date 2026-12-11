// RoomPage — 群聊 / 私聊：消息流 + 员工回合 + @ 选择器 + 右抽屉。
// 与 demo 同构：老板气泡在右，员工回合在左（头像 + 名字 + 模型 + 过程折叠 + 正文）。
import { CSSProperties, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAtom, useAtomValue, useSetAtom } from "jotai";
import { listen } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";
import { MIcon } from "../components/MIcon";
import { ct } from "../companyCopy";
import { Avatar } from "./CompanyPage";
import { currentRoomIdAtom, pageAtom, securityAsksAtom, toastAtom } from "../atoms";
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
	const [roomId, setRoomId] = useAtom(currentRoomIdAtom);
	const setPage = useSetPage();
	const setToast = useSetAtom(toastAtom);
	const revision = useAtomValue(companyRevisionAtom);

	const [room, setRoom] = useState<Room | null>(null);
	const [employees, setEmployees] = useState<Employee[]>([]);
	const [messages, setMessages] = useState<Message[]>([]);
	const [turns, setTurns] = useState<Turn[]>([]);
	const [draft, setDraft] = useState("");
	const [picker, setPicker] = useState<{ open: boolean; index: number; query: string }>({ open: false, index: 0, query: "" });
	const [drawer, setDrawer] = useState<null | "members" | "memory">(null);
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
		void listen<{ kind: string; roomId?: string; turnId?: string; text?: string }>("company://changed", (ev) => {
			const kind = ev.payload?.kind ?? "";
			// 流式事件只更新本地快照，绝不触发 IPC 重取（否则每个 token 打一轮 4 个 IPC）
			if (kind === "turn-text" && ev.payload.turnId) {
				const { turnId, text } = ev.payload;
				setStream((prev) => (prev[turnId] === text ? prev : { ...prev, [turnId]: text ?? "" }));
				return;
			}
			if (kind === "turn-tool") return;
			if (ev.payload?.roomId && ev.payload.roomId !== roomId) return;
			void load();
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
			un = fn;
		});
		return () => un?.();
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
			setDraft(text);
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

	const workingCount = members.filter((m) => m.status === "working").length;

	return (
		<div className="co-room">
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
							await companyApi.archiveRoom(room.id, true).catch(() => undefined);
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
						{messages.map((m) => (
							<MessageRow
								key={m.id}
								message={m}
								turn={m.turn_id ? turns.find((t) => t.id === m.turn_id) : undefined}
								roster={roster}
								expanded={!!expanded[m.id]}
								onToggleProcess={() => setExpanded((x) => ({ ...x, [m.id]: !x[m.id] }))}
							/>
						))}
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
										await invoke("pi_security_answer", { askId: ask.askId, allowed });
										await load();
									} catch {
										/* 全局浮层仍会兜住 */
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
											<div style={{ fontSize: 12.5, fontWeight: 550 }}>{e.name}</div>
											<div style={{ fontSize: 11, color: "var(--fg-50)" }}>
												{e.role} · {STATUS_TEXT[e.status]}
											</div>
										</div>
										<span className={`co-dot ${statusDotClass(e.status)}`} />
									</div>
								))}
							{drawer === "memory" && (
								<div className="co-hint" style={{ lineHeight: 1.6 }}>
									记忆是员工属性，不随会话走。到「数字员工 → 全局记忆」里查看和编辑。
								</div>
							)}
						</div>
					</aside>
				)}
			</div>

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
						<button className="co-cchip" title={ct("附件")}>
							<MIcon name="attach_file" size={13} />
						</button>
						<button className="co-cchip">
							<span style={{ fontFamily: "var(--font-mono)", fontSize: 10.5 }}>
								{members[0]?.model_chain[0] ?? "opus-4.6"}
							</span>
							<MIcon name="expand_more" size={11} />
						</button>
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
	expanded,
	onToggleProcess,
}: {
	message: Message;
	turn?: Turn;
	roster: Roster;
	expanded: boolean;
	onToggleProcess: () => void;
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
						<div className="co-tool-row">
							<span>{ct("工具过程随 P1 接「回合事件」后展开（本回合已落库，字段在 turns.tool_count）")}</span>
						</div>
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

function timeOf(ms: number) {
	const d = new Date(ms);
	return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}
