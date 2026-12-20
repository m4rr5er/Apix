import { ReplyBubbles } from "./ReplyBubbles";
import { LeaderProposal } from "./LeaderProposal";
import { useEffect, useState } from "react";
import { ct } from "../companyCopy";
import { Avatar } from "../components/RoomPortrait";
import { companyApi, type Employee, type Message, type Turn } from "../company";
import { bridge } from "../bridge";
import { SentPicture } from "./Pictures";
import { MIcon } from "../components/MIcon";
import { roleCard, samplePortrait } from "../roomAppearance";
import { readdress } from "../pages/groupPolicy";
type Roster = Record<string, Employee>;
export function MessageRow({
 intake,
 canRegister,
	hrDraft,
	group,
	message,
	turn,
	roster,
	roomCwd,
	currentAddress,
 live, latest, read,
	expanded,
	onToggleProcess,
	onRetry,
}: {
	intake?: React.ReactNode;
 canRegister?: boolean;
 hrDraft?: (draft: string) => void;
	group: boolean;
	message: Message;
	turn?: Turn;
	roster: Roster;
	roomCwd: string | null;
	currentAddress?: string;
 live:boolean; latest:boolean; read:()=>void;
	expanded: boolean;
	onToggleProcess: () => void;
	onRetry?: () => void;
}) {
	// Keep the entry animation alive across immediate turn/reaction re-renders,
	// then clear it so remounts (paging/search) never replay it.
	const [fresh, setFresh] = useState(live);
	useEffect(() => {
		if (!fresh) return;
		const timer = window.setTimeout(() => setFresh(false), 420);
		return () => window.clearTimeout(timer);
	}, [fresh]);
	if (message.author_kind === "system") {
		return <div className="co-sys">{message.body}</div>;
	}
	if (message.author_kind === "owner") {
		return (
			<div className={"co-me" + (fresh ? " is-fresh" : "")}>
				<div className="max-w-[82%]">
					{message.image_reader && <SentPicture message={message} name={roster[message.image_reader]?.name ?? ct("成员已离开")} />}
					<div className="co-bubble-me max-w-full rounded-[15px_4px_15px_15px] bg-[var(--room-mine)] px-[14px] py-2 text-body leading-[1.65] text-ink">
						{renderMentions(message.body)}
					</div>
					<div className="co-time mt-1 flex items-center justify-end gap-1 text-[11px] text-dim">
						<time>{timeOf(message.created_at)}</time>
						<span className="text-mark" title={ct("已发送")}>
							<MIcon name="check" size={13} />
						</span>
					</div>
				</div>
			</div>
		);
	}
	const emp = message.author_id ? roster[message.author_id] : undefined;
	const card = emp?.id === "builtin-hr" && !group ? roleCard(message.body) : null;
	return (
		<div className="co-turn gap-[10px]">
			<div style={{ paddingTop: 1 }}>
				<Avatar avatar={emp?.avatar ?? null} name={emp?.name} size="s36" />
			</div>
			<div className={"co-turn-main " + (message.proposal ? "max-w-full" : "max-w-[82%]")}>
				<div className="co-turn-head min-h-[18px] gap-2 pl-0 text-secondary">
					<span className="co-turn-name text-secondary">{emp ? ct(emp.name) : ct("员工")}</span>
					{group && <small className="text-[11px] text-dim">{ct(emp?.role ?? "")}</small>}
					<time className="text-[11px] text-dim">{timeOf(message.created_at)}</time>
					{emp && turn && (
						<button className="text-dim hover:text-ink" title={ct("执行过程")} aria-expanded={expanded} onClick={onToggleProcess}>
							<MIcon name={expanded ? "expand_less" : "expand_more"} size={13} />
						</button>
					)}
				</div>
				<ReplyBubbles
					latest={latest}
					id={message.id}
					enter={live}
					body={card ? card.intro ?? "" : group ? readdress(message.body, message.address, currentAddress) : message.body}
					address={group ? undefined : message.address}
					live={live && !card && !message.proposal && !message.leader_card && !turn?.error}
					read={read}
					input={message.reply_picture ? {room:message.room_id,message:message.reply_picture}:undefined}
				/>
				{!!message.reactions?.length && <MessageReactions reactions={message.reactions} roster={roster}/>}
                {intake}
                {message.leader_card && !group && emp?.id==="builtin-project-leader" && <LeaderProposal key={message.leader_card.revision+message.leader_card.state} card={message.leader_card} room={message.room_id} message={message.id} active={!!canRegister}/> }
                {card && (
					<article className="w-80 max-w-full break-words rounded-xl border border-solid border-edge bg-paper p-4 text-control">
						<div className="flex items-center gap-2">
							<Avatar avatar={{ ...samplePortrait("personas"), seed: card.name }} name={card.name} size="s36" />
							<div className="min-w-0 flex-1">
								<b>{card.name}</b>
								<small className="block text-caption text-dim">{card.role}</small>
							</div>
							<span className="rounded-md bg-muted px-2 py-1 text-caption text-mark">{ct("岗位卡")}</span>
						</div>
						<p className="my-3 text-secondary">{card.description}</p>
						<small className="block whitespace-pre-wrap text-caption text-dim">{card.skills}</small>
						<details className="mt-2 text-caption text-secondary">
							<summary className="cursor-pointer">{ct("查看原文")}</summary>
							<div className="whitespace-pre-wrap">{card.source}</div>
						</details>
						{card.extra && <p className="whitespace-pre-wrap text-caption">{card.extra}</p>}
						{hrDraft && !turn?.tools.some((t) => t.name.includes("hire_employee")) && (
							<div className="mt-3 flex gap-2">
								<button className="co-btn flex-1" onClick={() => hrDraft(ct("请调整这份岗位说明："))}>
									{ct("调整岗位")}
								</button>
								<button
									className="co-btn is-primary flex-1"
									onClick={() => hrDraft(ct("请确认按这份岗位卡办理入职：") + "\n" + card.source)}
								>
									{ct("确认入职")}
								</button>
							</div>
						)}
					</article>
				)}
				{(() => {
					if (/[|`[<]|~~~|data:image/i.test(message.body)) return null;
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
				{expanded && (
					<div className="co-process">
						{turn && turn.tools.length > 0 ? (
							turn.tools.map((tool, i) => (
								<div className="co-tool-row" key={`${tool.name}-${i}`}>
									<span style={{ color: "var(--fg-30)", width: 12 }}>·</span>
									<span className="t-name" style={{ minWidth: 64, color: tool.failed ? "var(--err)" : undefined }}>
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
				{turn && turn.reason!=="leader" && !emp?.builtin && turn.status === "failed" && (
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
export function ApprovalCard({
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
		<div className="co-turn gap-[10px]">
			<div style={{ paddingTop: 1 }}>
				<Avatar avatar={employee?.avatar ?? null} name={employee?.name} size="s36" />
			</div>
			<div className="co-turn-main max-w-[82%]">
				<div className="co-turn-head min-h-[18px] gap-2 pl-0 text-secondary">
					<span className="co-turn-name">{employee ? ct(employee.name) : ct("员工")}</span>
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

export function TypingRow({ turn, employee }: { turn: Turn; employee?: Employee }) {
	return (
		<div className="co-turn gap-[10px]">
			<div style={{ paddingTop: 1 }}>
				<Avatar avatar={employee?.avatar ?? null} name={employee?.name} size="s36" />
			</div>
			<div className="co-turn-main max-w-[82%]">
				<div className="co-turn-head min-h-[18px] gap-2 pl-0 text-secondary">
					<span className="co-turn-name">{employee ? ct(employee.name) : ct("员工")}</span>
					<span className="co-turn-model">{ct(turn.status === "queued" ? "排队中" : "工作中")}</span>
				</div>
				{turn.status === "running" && <div className="co-typing" aria-hidden="true"><i /><i /><i /></div>}
			</div>
		</div>
	);
}

function MessageReactions({ reactions, roster }: { reactions: NonNullable<Message["reactions"]>; roster: Roster }) {
	const plus = reactions.filter((reaction) => reaction.emoji === "+1");
	const grouped = new Map<string, string[]>();
	for (const reaction of reactions.filter((item) => item.emoji !== "+1")) {
		const list = grouped.get(reaction.emoji) ?? [];
		list.push(roster[reaction.employee_id]?.name ?? reaction.employee_id);
		grouped.set(reaction.emoji, list);
	}
	return (
		<>
			{!!grouped.size && (
				<div className="co-reactions" aria-label={ct("表情回应")}>
					{[...grouped].map(([emoji, names]) => (
						<span className="co-reaction" key={emoji} title={names.join("、")} aria-label={`${emoji} ${names.join(", ")}`}>
							<span className="co-reaction-emoji">{emoji}</span>
							{names.length > 1 && <span className="co-reaction-count">{names.length}</span>}
						</span>
					))}
				</div>
			)}
			{!!plus.length && (
				<div className="co-plusone" aria-label="+1">
					<span className="co-plusone-bubble">+1</span>
					<span className="co-plusone-avatars">
						{plus.map((reaction) => {
							const employee = roster[reaction.employee_id];
							const name = employee ? ct(employee.name) : reaction.employee_id;
							return (
								<span className="co-plusone-avatar" key={reaction.employee_id} title={name} aria-label={name}>
									<Avatar avatar={employee?.avatar ?? null} name={employee?.name ?? reaction.employee_id} size="s18" />
								</span>
							);
						})}
					</span>
				</div>
			)}
		</>
	);
}

function renderMentions(text: string) {
	const parts = text.split(/(@[^\s@]+)/g);
	return parts.map((p, i) =>
		p.startsWith("@") ? (
			<span className="mention text-mark" key={i}>
				{p}
			</span>
		) : (
			<span key={i}>{p}</span>
		),
	);
}

export const dayKey = (ms: number) => new Date(ms).toDateString();

export function dayLabel(ms: number): string {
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
const FILE_RE =
	/(?:^|[\s（(\]\[，,、:：`"'])([A-Za-z0-9_.@\-]+(?:\/[A-Za-z0-9_.@\-]+)*\.[A-Za-z][A-Za-z0-9]{1,7})(?=$|[\s）)\]\]，,、。;；:：`*"'])/g;
const NOT_FILES = new Set(["README.md"].filter(Boolean));

function extractDeliverables(body: string): string[] {
	const out = new Set<string>();
	for (const m of body.matchAll(FILE_RE)) {
		const path = m[1];
		if (path.length > 120) continue;
		if (NOT_FILES.has(path)) {
			/* README 仍算产出，保留 */
		}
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
