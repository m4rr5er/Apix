import { useAtomValue } from "jotai";
import { useEffect, useState } from "react";
import { projectsAtom } from "../atoms";
import { bridge } from "../bridge";
import type { Room, Employee } from "../company";
import { ct } from "../companyCopy";
import { MIcon } from "../components/MIcon";
import { Input } from "../components/ui-shadcn/input";
import { Choice } from "../components/ui-shadcn/choice";
import type { Panel, BoardPlan } from "./policy";
import type { NewPlan } from "./Tasks";

const icon = "inline-flex h-[30px] w-8 shrink-0 items-center justify-center rounded-md text-secondary hover:bg-muted hover:text-ink aria-pressed:bg-muted";
const pop =
	"absolute bottom-full left-0 z-30 mb-2 max-h-[36vh] max-w-full overflow-auto rounded-lg border border-solid border-edge bg-pop p-2 text-control text-ink shadow-lg";

/** Only show the current branch returned by Git, including for rooms outside managed worktrees. */
export function RoomHeader({
	room,
	people,
	working,
	group,
	hr,
	panel,
	select,
	search,
	settings,
}: {
	room: Room;
	people: Employee[];
	working: number;
	group: boolean;
	hr: boolean;
	panel: Panel | null;
	select: (p: Panel | null) => void;
	search: () => void;
	settings: () => void;
}) {
	const project = useAtomValue(projectsAtom).find((p) => p.id === room.project_id);
	const [branch, set] = useState("");
	const cwd = room.cwd;
	useEffect(() => {
		let live = true;
		set("");
		if (cwd)
			void bridge
				.gitBranches(cwd)
				.then((b) => {
					if (live) set(b.current || ct("分离的 HEAD"));
				})
				.catch(() => {});
		return () => {
			live = false;
		};
	}, [cwd, panel === "versions"]);
	return (
		<header className="co-room-head h-[72px] justify-between gap-2 border-edge px-6 max-[1250px]:px-3">
			<div className="min-w-0 flex-1">
				<div className="flex items-center gap-2">
					<span className="co-room-name truncate" title={room.title}>
						{room.title}
					</span>
					{group && <small className="text-caption text-dim">({room.employee_ids.length + 1})</small>}
				</div>
				<div className="mt-1 flex h-[18px] items-center gap-2 overflow-hidden whitespace-nowrap text-caption text-secondary">
					<span className={"h-1.5 w-1.5 shrink-0 rounded-full " + (working ? "bg-[var(--ok)]" : "bg-dim")} />
					<span className="shrink-0">{group ? working + " " + ct("人工作中") : hr ? ct("HR · 招聘助手") : people[0]?.role}</span>
					{project && (
						<button
							className="flex min-w-0 items-center gap-1 border-0 border-l border-solid border-edge pl-2 hover:text-ink"
							onClick={() => select("project")}
							title={ct("项目记忆")}
						>
							<span className="truncate">{project.name}</span>
							<MIcon name="expand_more" size={12} />
						</button>
					)}
					{cwd && (
						<button
							className="flex min-w-0 items-center gap-1 border-0 border-l border-solid border-edge pl-2 hover:text-ink"
							title={cwd}
							onClick={() => select("versions")}
						>
							<MIcon name="account_tree" size={14} />
							<span className="max-w-[164px] truncate font-mono text-[11px]">{branch || ct("工作目录")}</span>
							<MIcon name="expand_more" size={12} />
						</button>
					)}
				</div>
			</div>
			<div className="flex shrink-0 items-center gap-1 max-[1200px]:gap-0">
				<button className={icon} title={ct("查看版本记录")} onClick={() => select("versions")}>
					<MIcon name="history" size={20} />
				</button>
				<button className={icon} title={ct("搜索聊天记录")} onClick={search}>
					<MIcon name="search" size={20} />
				</button>
				<button className={icon} title={ct("成员")} onClick={() => select("members")}>
					<MIcon name={group ? "group" : "person_outline"} size={19} />
				</button>
				<button className={icon} title={ct("房间设置")} onClick={settings}>
					<MIcon name="more_horiz" size={20} />
				</button>
				<span className="mx-1 h-3.5 w-px bg-edge" />
				<button
					className={icon}
					title={ct(panel ? "收起工作台" : "展开工作台")}
					aria-pressed={!!panel}
					aria-expanded={!!panel}
					onClick={() => select(panel ? null : "tasks")}
				>
					<MIcon name={panel ? "right_panel_close" : "right_panel_open"} size={20} />
				</button>
			</div>
		</header>
	);
}

/** Filters apply only to loaded rows. Keep approvals and live work independently visible. */
export function ChatFilter({
	room,
	people,
	group,
	sender,
	filter,
	searching,
	query,
	search,
	close,
	primary,
	select,
}: {
	room: Room;
	people: Employee[];
	group: boolean;
	sender: string;
	filter: (s: string) => void;
	searching: boolean;
	query: string;
	search: (s: string) => void;
	close: () => void;
	primary?: BoardPlan;
	select: (p: Panel) => void;
}) {
	const [summary, toggle] = useState(false);
	if (!group && !searching) return null;
	return (
		<div className="relative flex min-h-10 shrink-0 items-center gap-2 px-6 text-caption text-secondary max-[1250px]:px-3">
			{group && (
				<div className="flex min-w-0 items-center gap-1">
					<MIcon name="filter_list" />
					<div className="w-[108px] [&_button[data-slot=choice]]:border-0 [&_button[data-slot=choice]]:bg-transparent [&_button[data-slot=choice]]:px-0 [&_button[data-slot=choice]]:text-caption [&_button[data-slot=choice]]:text-secondary">
						<Choice
							label={ct("按成员筛选")}
							value={sender}
							onChange={filter}
							items={[
								{ value: "", label: ct("全部消息") },
								{ value: ":mine", label: ct("与我有关") },
								{ value: ":delivery", label: ct("成果") },
								{ value: ":team", label: ct("员工协作") },
								{ value: ":files", label: ct("图片与文件") },
								...people.map((p) => ({ value: p.id, label: p.name })),
							]}
						/>
					</div>
				</div>
			)}
			{searching ? (
				<>
					<Input
						autoFocus
						className="h-7 min-w-0 flex-1 rounded-md border-0 bg-muted px-2 text-ink"
						placeholder={ct("搜索已加载的消息")}
						value={query}
						onChange={(e) => search(e.target.value)}
						onKeyDown={(e) => {
							if (e.key === "Escape") close();
						}}
					/>
					<button className={icon} title={ct("关闭")} onClick={close}>
						<MIcon name="close" />
					</button>
				</>
			) : (
				<>
					<span className="flex-1" />
					{primary && (
						<button className="flex min-w-0 items-center gap-1" onClick={() => select("tasks")}>
							<MIcon name="account_tree" />
							<span className="truncate">
								{primary.plan.goal} · v{primary.rev}
							</span>
						</button>
					)}
					<button className="flex shrink-0 items-center gap-1" onClick={() => toggle(!summary)} aria-expanded={summary}>
						<MIcon name="history" />
						{ct("摘要")}
					</button>
				</>
			)}
			{summary && !searching && (
				<div className="absolute right-4 top-full z-20 max-h-[32vh] w-72 max-w-full overflow-auto whitespace-pre-wrap break-words rounded-lg border border-solid border-edge bg-pop p-3 shadow-lg">
					<button className="float-right" title={ct("关闭")} onClick={() => toggle(false)}>
						<MIcon name="close" />
					</button>
					{room.digest || ct("暂无会话摘要")}
				</div>
			)}
		</div>
	);
}

/** Shortcuts edit a draft or open a review surface, never dispatch directly. */
export function QuickActions({
	lead,
	group,
	draft,
	openPlan,
	insert,
	select,
	primary,
}: {
	group: boolean;
	lead?: () => void;
	draft: string;
	openPlan: (p: NewPlan) => void;
	insert: (s: string) => void;
	select: (p: Panel) => void;
	primary?: BoardPlan;
}) {
	const chip = "h-7 rounded-full border border-solid border-edge px-2.5 text-caption text-secondary hover:bg-muted hover:text-ink";
	if (!group) return null;
	const current = primary && ["active", "paused"].includes(primary.state) && primary.plan.kind === "main";
	return (
		<div className="mb-2 flex items-center gap-2 overflow-x-auto whitespace-nowrap">
			{lead && (
				<button className={chip + " inline-flex items-center gap-1"} onClick={lead}>
					<MIcon name="account_tree" />
					{ct("项目负责人")}
				</button>
			)}
			<button className={chip} onClick={() => openPlan({ kind: "quick", goal: draft })}>
				{ct("插一项短单")}
			</button>
			<button
				className={chip}
				onClick={() =>
					current && (primary.knowledge_stale || !primary.turns.some((t) => t && !["queued", "done", "running"].includes(t.status)))
						? openPlan({ kind: "main", goal: primary.plan.goal, previous: primary })
						: current
							? select("tasks")
							: openPlan({ kind: "main", goal: draft })
				}
			>
				{ct(current ? "修改要求" : "新建任务")}
			</button>
			<button className={chip} onClick={() => insert(ct("现在进度怎么样？"))}>
				{ct("问进度")}
			</button>
			<button className={icon} title={ct("时间线")} onClick={() => select("timeline")}>
				<MIcon name="more_horiz" />
			</button>
		</div>
	);
}

/** Common toolbar for group, direct and recruiting chats. */
export function ComposerTools({
	lead,
	room,
	group,
	busy,
	disabled,
	stop,
	mention,
	attach,
	insert,
	settings,
}: {
	room: Room;
	group: boolean;
	lead?: boolean;
	busy: boolean;
	disabled: boolean;
	stop: () => void;
	mention: () => void;
	attach: () => void;
	insert: (s: string) => void;
	settings: () => void;
}) {
	const [open, toggle] = useState<"emoji" | "phrase" | null>(null);
	return (
		<div
			className="mb-1.5 flex items-center gap-[3px] text-caption text-secondary"
			onBlur={(e) => {
				if (!e.currentTarget.contains(e.relatedTarget)) toggle(null);
			}}
			onKeyDown={(e) => {
				if (e.key === "Escape") toggle(null);
			}}
		>
			<button className={icon} disabled={disabled} title={ct("表情")} onClick={() => toggle(open === "emoji" ? null : "emoji")}>
				<MIcon name="sentiment_satisfied" size={21} />
			</button>
			<button className={icon} disabled={disabled} title={ct("提及成员")} onClick={mention}>
				<MIcon name="alternate_email" size={20} />
			</button>
			<button className={icon} disabled={disabled} title={ct("插入图片或文本附件")} onClick={attach}>
				<MIcon name="attach_file" size={21} />
			</button>
			<button className={icon} disabled={disabled} title={ct("常用语")} onClick={() => toggle(open === "phrase" ? null : "phrase")}>
				<MIcon name="chat_bubble_outline" size={19} />
			</button>
			<span className="flex-1" />
			{group && (
				<button className="flex items-center gap-1 px-1" title={ct("回复方式")} onClick={settings}>
					{ct(lead ? "负责人主导" : room.reply_mode === "all" ? "所有人回复" : room.reply_mode === "mentions" ? "仅被 @ 的人" : "值班人回复")}
					<MIcon name="expand_more" size={14} />
				</button>
			)}
			{busy && (
				<button className={icon + " text-danger"} title={ct("停止整条接力链")} onClick={stop}>
					<MIcon name="stop" size={18} />
				</button>
			)}
			{open && (
				<div className={pop + (open === "emoji" ? " grid grid-cols-6" : " flex flex-col")}>
					{(open === "emoji"
						? ["👍", "👌", "✅", "🙌", "👀", "🤔", "💡", "🎉", "😊", "🥲", "👏", "❤️", "🫡", "🚀", "📝", "☕", "🔥", "🤝", "💪", "😄", "🙏", "🌱", "🛠️", "📎"]
						: [ct("现在进度怎么样？"), ct("你现在上下文还剩多少？"), ct("请把工作接力给下一位同事。")]
					).map((s) => (
						<button
							key={s}
							disabled={disabled}
							className="rounded-md p-2 text-left hover:bg-muted"
							onClick={() => {
								insert(s);
								toggle(null);
							}}
						>
							{s}
						</button>
					))}
				</div>
			)}
		</div>
	);
}
