// Sidebar — navigation + workspace session browser + bottom utility bar.
// Structure: brand / 4-item nav / workspace section with three switchable
// lists (active+history, fleet-by-team, folder tree) / icon-only bottom bar.
// Information-dense working surface: left-aligned, tight rows, linear icons only.
import type { CSSProperties, JSX } from "react";
import { invoke } from "@tauri-apps/api/core";
import brandLogoDark from "../assets/apix-white.png";
import brandLogoLight from "../assets/apix-blue.png";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useAtom, useAtomValue, useSetAtom } from "jotai";
import { useT } from "../i18n";
import {
  activeProjectIdAtom,
  collapsedProjectsAtom,
  createDraftInActiveProjectAtom,
  createDraftSessionAtom,
  fleetOpenTaskIdAtom,
  openSessionAtom,
  openSessionInTabsAtom,
  sidebarCollapsedAtom,
  sidebarWidthAtom,
  loadSessionsAtom,
  loadProjectsAtom,
  closeSessionTabAtom,
  pageAtom,
  projectsAtom,
  securityAsksAtom,
  sessionActivityAtom,
  sessionsAtom,
  settingsAtom,
  sidebarTabAtom,
  themeAtom,
  settingsOpenAtom,
  toastAtom,
  type PageId,
  propagateSessionRenameAtom,
  currentRoomIdAtom,
  companyRevisionAtom,
  companyModeAtom,
} from "../atoms";
import { bridge, onFleetChanged, type FleetTask, type Project, type ScannedSession } from "../bridge";
import { buildAvatarUri, companyApi, relativeTime, type Employee, type Room } from "../company";
import { MIcon } from "./MIcon";
import { ContextMenu, useContextMenuState, type MenuItem } from "./ContextMenu";
import { ConfirmDialog } from "./ConfirmDialog";

// 公司模式：合并入口；关掉开关就回到旧的两项（一键回退，不用回滚二进制）
const NAV_COMPANY: Array<{ id: PageId; label: string; icon: JSX.Element }> = [
  { id: "company", label: "数字员工", icon: <MIcon name="person_raised_hand" size={18} /> },
  { id: "extensions", label: "扩展中心", icon: <MIcon name="extension" size={18} /> },
  { id: "docs", label: "笔记文档", icon: <MIcon name="book_2" size={18} /> },
];
const NAV_LEGACY: Array<{ id: PageId; label: string; icon: JSX.Element }> = [
  { id: "agents", label: "智能体", icon: <MIcon name="token" size={18} /> },
  { id: "fleet", label: "多智能体任务", icon: <MIcon name="automation" size={18} /> },
  { id: "extensions", label: "扩展中心", icon: <MIcon name="extension" size={18} /> },
  { id: "docs", label: "笔记文档", icon: <MIcon name="book_2" size={18} /> },
];

// Session → workspace ownership: longest normalized path prefix wins.
const normalizePath = (p: string) => p.replace(/\\/g, "/").toLowerCase().replace(/\/+$/, "");

function ownerProjectId(sessionCwd: string, projects: Project[]): string | null {
  const cwd = normalizePath(sessionCwd);
  let best: { id: string; len: number } | null = null;
  for (const p of projects) {
    const root = normalizePath(p.path);
    if (!root) continue;
    if (cwd === root || cwd.startsWith(root + "/")) {
      if (!best || root.length > best.len) best = { id: p.id, len: root.length };
    }
  }
  return best?.id ?? null;
}

export function Sidebar() {
  const [page, setPage] = useAtom(pageAtom);
  const companyMode = useAtomValue(companyModeAtom);
  const createDraftHome = useSetAtom(createDraftInActiveProjectAtom);
  const [width, setWidth] = useAtom(sidebarWidthAtom);
  const [collapsed] = useAtom(sidebarCollapsedAtom);

  // drag-to-resize: pointer capture on the edge strip, width follows the
  // cursor live. the body class suspends the collapse transition during the
  // drag so it doesn't fight the cursor, and kills text selection app-wide.
  const onResizeStart = useCallback((e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const startX = e.clientX;
    const startW = width;
    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture(e.pointerId);
    document.body.classList.add("sidebar-resizing");
    const onMove = (ev: PointerEvent) => {
      setWidth(startW + (ev.clientX - startX));
    };
    const onUp = () => {
      document.body.classList.remove("sidebar-resizing");
      el.removeEventListener("pointermove", onMove);
      el.removeEventListener("pointerup", onUp);
      el.removeEventListener("pointercancel", onUp);
    };
    el.addEventListener("pointermove", onMove);
    el.addEventListener("pointerup", onUp);
    el.addEventListener("pointercancel", onUp);
  }, [width, setWidth]);

  return (
    <aside
      className={`sidebar${collapsed ? " is-collapsed" : ""}`}
      style={{ width: collapsed ? 0 : width }}
    >
      {!collapsed && (
        <div
          className="sidebar-resizer"
          style={{ left: width - 3 }}
          onPointerDown={onResizeStart}
          aria-hidden
        />
      )}
      {/* the brand is the new-session trigger — home IS the start surface now */}
      <button className="sidebar-brand" onClick={createDraftHome} data-tip="新建会话" aria-label="Apix — 新建会话">
        {/* both wordmarks stacked in one grid cell — theme change crossfades
            them (white dims out as the blue inks in, and reverse) */}
        <span className="sidebar-brand-stack">
          <img className="sidebar-brand-logo brand-for-dark" src={brandLogoDark} alt="" draggable={false} />
          <img className="sidebar-brand-logo brand-for-light" src={brandLogoLight} alt="" draggable={false} />
        </span>
      </button>

      <nav className="sidebar-nav">
        {(companyMode ? NAV_COMPANY : NAV_LEGACY).map((item) => (
          <button
            key={item.id}
            className={`nav-item ${page === item.id ? "nav-item-active" : ""}`}
            onClick={() => setPage(item.id)}
          >
            {item.icon}
            <span>{item.label}</span>
          </button>
        ))}
      </nav>

      <WorkspaceSection />
      <BottomBar />
    </aside>
  );
}


// ---- 消息段：群聊 + 私聊（company 域）----

function MessagesList() {
	const [rooms, setRooms] = useState<Room[]>([]);
	const [people, setPeople] = useState<Array<{ id: string; name: string; avatar: Employee["avatar"] }>>([]);
	const [loaded, setLoaded] = useState(false);
	const setRoomId = useSetAtom(currentRoomIdAtom);
	const setPage = useSetAtom(pageAtom);
	const setToast = useSetAtom(toastAtom);
	const revision = useAtomValue(companyRevisionAtom);

	useEffect(() => {
		let live = true;
		void Promise.all([companyApi.listRooms(), companyApi.listEmployees()])
			.then(([list, emps]) => {
				if (live) {
					setRooms(list);
					// 员工只取一次：房间行不再各自打一遍 IPC（消息到达会推 revision）
					setPeople(emps.map((e) => ({ id: e.id, name: e.name, avatar: e.avatar })));
					setLoaded(true);
				}
			})
			.catch(() => {
				if (live) {
					setRooms([]);
					setLoaded(true);
				}
			});
		return () => {
			live = false;
		};
	}, [revision]);

	const open = (id: string) => {
		setRoomId(id);
		setPage("room");
	};

	const groups = rooms.filter((r) => r.kind === "group");
	const dms = rooms.filter((r) => r.kind === "dm");

	if (loaded && rooms.length === 0) {
		return (
			<div className="sidebar-empty" style={{ lineHeight: 1.6 }}>
				还没有会话 —— 到「数字员工」里发起群聊或私聊。
			</div>
		);
	}

	const row = (r: Room) => <RoomRow key={r.id} room={r} people={people} onOpen={() => open(r.id)} />;

	return (
		<>
			<div className="co-group-head">
				<span>群聊</span>
				<span className="n">{groups.length}</span>
				<button
					className="co-group-add"
					title="发起群聊"
					onClick={() => {
						setPage("company");
						setToast("在「数字员工 → 发起群聊」里建群");
					}}
				>
					<MIcon name="add" size={12} />
				</button>
			</div>
			{groups.map(row)}
			<div className="co-group-head">
				<span>私聊</span>
				<span className="n">{dms.length}</span>
			</div>
			{dms.map(row)}
		</>
	);
}

function RoomRow({
	room,
	people,
	onOpen,
}: {
	room: Room;
	people: Array<{ id: string; name: string; avatar: Employee["avatar"] }>;
	onOpen: () => void;
}) {
	const [avatars, setAvatars] = useState<string[]>([]);
	const members = room.employee_ids
		.map((id) => people.find((p) => p.id === id))
		.filter(Boolean) as Array<{ id: string; name: string; avatar: Employee["avatar"] }>;
	const first = members[0] ?? null;

	useEffect(() => {
		let live = true;
		void Promise.all(
			members.slice(0, 4).map((m) => buildAvatarUri(m.avatar ?? { style: "personas", seed: m.id, options: {} })),
		).then((uris) => {
			if (live) setAvatars(uris.filter(Boolean) as string[]);
		});
		return () => {
			live = false;
		};
		// members 由 people 派生，依赖 id 列表 + 头像引用即可
	}, [room.employee_ids.join("|"), people]);

	const working = room.last_preview?.includes("正在") ?? false;
	return (
		<button className="co-room-row" onClick={onOpen}>
			{room.kind === "dm" ? (
				<span className="co-av s32">
					{avatars[0] ? <img src={avatars[0]} alt="" /> : (first?.name ?? "?").slice(0, 1)}
				</span>
			) : (
				<span className={`co-cluster${avatars.length <= 1 ? " solo" : avatars.length === 2 ? " pair" : ""}`}>
					{avatars.slice(0, 4).map((u, i) => (
						<i key={i}>
							<img src={u} alt="" />
						</i>
					))}
				</span>
			)}
			<span className="row-main">
				<span className="row-top">
					<span className="row-name">{room.title}</span>
					{working && <span className="co-dot is-work" />}
					<span className="row-time">{relativeTime(room.last_message_at)}</span>
				</span>
				<span className="row-sub">
					<span className="txt">{room.last_preview ?? (first ? `和 ${first.name}` : "还没有消息")}</span>
					{room.unread > 0 && <span className="unread-pill">{room.unread}</span>}
				</span>
			</span>
		</button>
	);
}

// 侧栏会话树：每个项目先渲染这么多行，其余折叠成「还有 N 个」。
// 300+ 会话时一次性铺开 300 个 DOM 行，每次 rescan 全量重建，是本仓库最大的渲染热点。
const TREE_PAGE = 40;

// ---------- workspace section: three switchable lists ----------

type SidebarTab = "active" | "messages" | "projects" | "teams" | "chats";
const SEG_COMPANY: Array<{ id: SidebarTab; label: string; title: string }> = [
  { id: "active", label: "活跃", title: "正在进行的会话与历史" },
  { id: "messages", label: "消息", title: "群聊与私聊" },
  { id: "projects", label: "项目", title: "工作区文件夹与会话" },
];
// 旧模式：团队段保留（fleet 任务按团队分组），与新模式的「消息」互斥
const SEG_LEGACY: Array<{ id: SidebarTab; label: string; title: string }> = [
  { id: "active", label: "活跃", title: "正在进行的会话与历史" },
  { id: "teams", label: "团队", title: "多智能体任务（按团队分组）" },
  { id: "chats", label: "聊天", title: "工作区文件夹与会话" },
];

function WorkspaceSection() {
  const [tab, setTab] = useAtom(sidebarTabAtom);
  const companyMode = useAtomValue(companyModeAtom);
  const TAB_LABELS = companyMode ? SEG_COMPANY : SEG_LEGACY;
  // 持久化的是 id：切模式后旧 id 可能不在当前表里（messages↔chats、projects↔chats），
  // 不映射就会渲染出空列表。
  const legacyMap: Record<string, SidebarTab> = { messages: "chats", projects: "chats" };
  const companyMap: Record<string, SidebarTab> = { chats: "messages", teams: "active" };
  const effectiveTab = (companyMode ? companyMap[tab] : legacyMap[tab]) ?? tab;
  useEffect(() => {
    if (effectiveTab !== tab) setTab(effectiveTab);
  }, [effectiveTab, tab, setTab]);
  return (
    <div className="sidebar-workspace">
      <div className="sidebar-segment" role="tablist" data-active={TAB_LABELS.findIndex((t) => t.id === effectiveTab)}>
        <span className="sidebar-segment-pill" aria-hidden />
        {TAB_LABELS.map((t) => (
          <button
            key={t.id}
            role="tab"
            aria-selected={effectiveTab === t.id}
            className={`sidebar-segment-btn ${effectiveTab === t.id ? "sidebar-segment-btn-active" : ""}`}
            data-tip={t.title}
            onClick={() => setTab(t.id)}
          >
            {t.label}
          </button>
        ))}
      </div>
      <div className="sidebar-list">
        {effectiveTab === "active" && <ActiveList />}
        {effectiveTab === "messages" && <MessagesList />}
        {effectiveTab === "projects" && <ChatTree />}
        {effectiveTab === "teams" && <TeamsList />}
        {effectiveTab === "chats" && <ChatTree />}
      </div>
    </div>
  );
}

// ---- list A: living sessions, then a divider, then history ----

function ActiveList() {
  const t = useT();
  const sessions = useAtomValue(sessionsAtom);
  const activity = useAtomValue(sessionActivityAtom);
  const asks = useAtomValue(securityAsksAtom);
  const openSession = useAtomValue(openSessionAtom);
  const setOpenSession = useSetAtom(openSessionInTabsAtom);
  const setPage = useSetAtom(pageAtom);

  // the active list is the full picture — fleet machinery sessions INCLUDED,
  // unlike the folder tree (user's words: 包括多智能体任务和普通对话类型).
  // history is capped at the 5 most recent — the full archive lives in 聊天
  const { live, history } = useMemo(() => {
    const sorted = [...sessions].sort((a, b) => b.modified_ms - a.modified_ms);
    const isLive = (s: ScannedSession) => activity[s.id] === true || asks.some((a) => a.sessionId === s.id);
    return { live: sorted.filter(isLive), history: sorted.filter((s) => !isLive(s)).slice(0, 5) };
  }, [sessions, activity, asks]);

  const open = (s: ScannedSession) => {
    setOpenSession(s);
    setPage("sessions");
  };

  if (sessions.length === 0) return <div className="sidebar-empty">无会话</div>;
  return (
    <div className="sidebar-flat-list">
      {live.length === 0 && <div className="sidebar-empty sidebar-empty-quiet">{t("暂无活跃会话")}</div>}
      {live.map((s, i) => (
        <ActiveRow key={s.id} session={s} isOpen={openSession?.id === s.id} onOpen={() => open(s)} live index={i} />
      ))}
      {history.length > 0 && (
        <div className="sidebar-history">
          <div className="sidebar-divider" aria-hidden />
          {history.map((s, i) => (
            <ActiveRow key={s.id} session={s} isOpen={openSession?.id === s.id} onOpen={() => open(s)} live={false} index={live.length + i} />
          ))}
        </div>
      )}
    </div>
  );
}

/// shared session-row menu machinery — tree rows and active rows serve the
/// same five verbs; duplication here would drift within weeks
function useSessionRowMenu(session: ScannedSession, onOpen: () => void) {
  const t = useT();
  const [menu, openMenu] = useContextMenuState();
  const loadSessions = useSetAtom(loadSessionsAtom);
  const closeTab = useSetAtom(closeSessionTabAtom);
  const setToast = useSetAtom(toastAtom);
  const activity = useAtomValue(sessionActivityAtom);
  const working = activity[session.id] === true;
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [askStage, setAskStage] = useState<0 | 1 | 2>(0);
  const raw = session.custom_title?.trim() || session.first_user_text?.trim() || "";

  const propagateRename = useSetAtom(propagateSessionRenameAtom);
  const submitRename = async () => {
    const title = draft.trim();
    setEditing(false);
    if (!title || title === raw) return;
    try {
      await bridge.sessionsRename(session.id, title);
      propagateRename(session.id, session.path, title);
      await loadSessions();
    } catch {
      /* rename is best-effort — the scan will show truth */
    }
  };

  const handleContextMenu = (e: React.MouseEvent) =>
    openMenu(e, [
      { label: t("在标签中打开"), action: onOpen },
      ...(working
        ? [{ label: t("中断当前回合"), action: () => void bridge.piAbort(session.id).catch(() => {}) }]
        : []),
      {
        label: t("重命名"),
        action: () => {
          setDraft(raw);
          setEditing(true);
        },
      },
      { label: t("复制工作区路径"), action: () => void navigator.clipboard.writeText(session.cwd) },
      { divider: true },
      {
        label: t("归档会话"),
        action: () => {
          void (async () => {
            try {
              await bridge.sessionsArchive(session.path);
              closeTab(session.id);
              await loadSessions();
              setToast(t("已归档——可在 设置 → 归档 中恢复"));
            } catch {
              /* archive failures surface as the entry staying put */
            }
          })();
        },
      },
      {
        label: t("删除会话"),
        danger: true,
        action: () => setAskStage(1),
      },
    ]);

  const renameInput = editing ? (
    <input
      className="tree-session-rename"
      value={draft}
      autoFocus
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => void submitRename()}
      onKeyDown={(e) => {
        if (e.key === "Enter") void submitRename();
        if (e.key === "Escape") setEditing(false);
      }}
      onClick={(e) => e.stopPropagation()}
    />
  ) : null;

  const executeDelete = () => {
    void (async () => {
      try {
        await bridge.sessionsDelete(session.path, session.id);
        closeTab(session.id);
        await loadSessions();
      } catch {
        /* deletion failures surface as the entry staying put */
      }
    })();
  };

  const confirmUI =
    askStage === 1 ? (
      <ConfirmDialog
        title={t("删除会话")}
        body={t("这是对 pi 会话库级别的删除——文件直接移除、不进回收站。会话库是共享的，任何使用它的应用里这个会话都会一并消失。")}
        confirmLabel={t("继续")}
        danger
        onConfirm={() => setAskStage(2)}
        onCancel={() => setAskStage(0)}
      />
    ) : askStage === 2 ? (
      <ConfirmDialog
        title={t("最后确认")}
        body={t("这是最后一步——删除立即永久生效，无法撤回。")}
        confirmLabel={t("永久删除")}
        danger
        onConfirm={() => {
          setAskStage(0);
          executeDelete();
        }}
        onCancel={() => setAskStage(0)}
      />
    ) : null;

  return { menu, handleContextMenu, editing, renameInput, confirmUI };
}

function ActiveRow({ session, isOpen, onOpen, live, index }: { session: ScannedSession; isOpen: boolean; onOpen: () => void; live: boolean; index: number }) {
  const raw = session.custom_title?.trim() || session.first_user_text?.trim() || "";
  const label = raw || "(空会话)";
  const asks = useAtomValue(securityAsksAtom);
  const pendingAsk = asks.some((a) => a.sessionId === session.id);
  const { menu, handleContextMenu, editing, renameInput, confirmUI } = useSessionRowMenu(session, onOpen);
  return (
    <>
      <button
        className={`tree-session sidebar-row-enter ${isOpen ? "tree-session-active" : ""} ${live ? "" : "tree-session-dim"}`}
        style={{ "--row-i": index } as CSSProperties}
        onClick={onOpen}
        onContextMenu={handleContextMenu}
        data-tip={`${label}\n${session.cwd}\n${formatMs(session.modified_ms)}`}
      >
        {live && <span className={`tree-session-dot${pendingAsk ? " is-ask" : ""}`} aria-hidden="true" />}
        {session.fleet_internal && <span className="tree-session-fleet" data-tip="多智能体任务会话">⌘</span>}
        {editing ? renameInput : <span className="tree-session-title">{label}</span>}
        <span className="tree-session-time">{formatMs(session.modified_ms)}</span>
      </button>
      {menu && <ContextMenu {...menu} />}
      {confirmUI}
    </>
  );
}

// ---- list B: fleet missions grouped by expert team ----

interface TeamInfo {
  id: string;
  name: string;
  roles: string[];
}

function TeamsList() {
  const projects = useAtomValue(projectsAtom);
  const setPage = useSetAtom(pageAtom);
  const setFleetOpenTask = useSetAtom(fleetOpenTaskIdAtom);
  const [tasks, setTasks] = useState<FleetTask[]>([]);
  const [teams, setTeams] = useState<TeamInfo[]>([]);
  const [agents, setAgents] = useState<{ id: string; role: string }[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [menu, setMenu] = useState<{ x: number; y: number; task: FleetTask } | null>(null);
  const [confirm, setConfirm] = useState<{ title: string; body: string; label: string; run: () => void } | null>(null);

  const reload = useCallback(async () => {
    try {
      const [teamList, agentList, perProject] = await Promise.all([
        invoke<TeamInfo[]>("fleet_list_teams"),
        invoke<{ id: string; role: string }[]>("fleet_list_agents").catch(() => []),
        Promise.all(projects.map((p) => bridge.fleetListTasks(p.id).catch(() => [] as FleetTask[]))),
      ]);
      setTeams(teamList);
      setAgents(agentList.map((a) => ({ id: a.id, role: a.role })));
      setTasks(perProject.flat().sort((a, b) => b.updatedAt - a.updatedAt));
    } finally {
      setLoaded(true);
    }
  }, [projects]);

  useEffect(() => {
    void reload();
  }, [reload]);

  // fleet mutations are pushed, not polled — a task must appear in 团队 the
  // moment it is created, and its status dot must follow every transition
  useEffect(() => onFleetChanged(() => void reload()), [reload]);

  // team attribution: a task's agent_ids constraint matched against team role
  // sets (exact match); unconstrained tasks fall to the free-formations group
  const groups = useMemo(() => {
    const byTeam = new Map<string, FleetTask[]>();
    const free: FleetTask[] = [];
    const roleOf = new Map(agents.map((a) => [a.id, a.role]));
    for (const t of tasks) {
      const ids = t.agentIds ?? [];
      // tasks are scoped by agent id; teams are scoped by role — translate
      // before matching, otherwise every task falls into 未分组
      const roles = ids.map((id) => roleOf.get(id)).filter((r): r is string => Boolean(r));
      const team = roles.length > 0 ? teams.find((tm) => tm.roles.length === roles.length && tm.roles.every((r) => roles.includes(r))) : undefined;
      if (team) {
        const list = byTeam.get(team.id) ?? [];
        list.push(t);
        byTeam.set(team.id, list);
      } else {
        free.push(t);
      }
    }
    return { byTeam, free };
  }, [tasks, teams]);

  const openTask = (t: FleetTask) => {
    setFleetOpenTask(t.id);
    setPage("fleet");
  };

  if (!loaded) return <div className="sidebar-empty">加载中…</div>;
  if (tasks.length === 0) return <div className="sidebar-empty">暂无多智能体任务</div>;

  const renderTask = (t: FleetTask) => (
    <button
      key={t.id}
      className="tree-session"
      onClick={() => openTask(t)}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
        setMenu({ x: e.clientX, y: e.clientY, task: t });
      }}
      data-tip={`${t.title}\n状态：${t.status}`}
    >
      <span className={`fleet-status-dot fleet-status-${t.status}`} aria-hidden />
      <span className="tree-session-title">{t.title}</span>
    </button>
  );

  const terminal = (t: FleetTask) => ["done", "failed", "canceled"].includes(t.status);
  const menuItems = (t: FleetTask): MenuItem[] => [
    { label: "打开任务", icon: "chevron_right", action: () => openTask(t) },
    {
      label: "复制任务 ID",
      icon: "content_copy",
      action: () => {
        void navigator.clipboard?.writeText(t.id);
      },
    },
    { divider: true },
    ...(t.status === "paused"
      ? [{ label: "恢复执行", icon: "play_arrow", action: () => void bridge.fleetResumeTask(t.id).then(() => void reload()) }]
      : terminal(t)
        ? []
        : [{ label: "暂停任务", icon: "pause", action: () => void bridge.fleetPauseTask(t.id).then(() => void reload()) }]),
    ...(terminal(t)
      ? [{ label: "归档任务", icon: "unfold_less", action: () => void bridge.fleetArchiveTask(t.id, true).then(() => void reload()) }]
      : []),
    { divider: true },
    {
      label: "删除任务",
      icon: "delete",
      danger: true,
      action: () => {
        setConfirm({
          title: `删除任务「${t.title}」？`,
          body: "只删除任务台账，工作区目录会保留在项目 .fleet 下，可手动取回产物。",
          label: "删除任务",
          run: () => void bridge.fleetDeleteTask(t.id).then(() => void reload()),
        });
      },
    },
  ];

  return (
    <div className="sidebar-flat-list">
      {menu && <ContextMenu x={menu.x} y={menu.y} items={menuItems(menu.task)} onClose={() => setMenu(null)} />}
      {confirm && (
        <ConfirmDialog
          title={confirm.title}
          body={confirm.body}
          confirmLabel={confirm.label}
          danger
          onConfirm={() => {
            confirm.run();
            setConfirm(null);
          }}
          onCancel={() => setConfirm(null)}
        />
      )}
      {teams.map((tm) => {
        const list = groups.byTeam.get(tm.id);
        if (!list || list.length === 0) return null;
        return (
          <div key={tm.id} className="sidebar-group">
            <div className="sidebar-group-label">{tm.name}</div>
            {list.map(renderTask)}
          </div>
        );
      })}
      {groups.free.length > 0 && (
        <div className="sidebar-group">
          <div className="sidebar-group-label">未分组</div>
          {groups.free.map(renderTask)}
        </div>
      )}
    </div>
  );
}

// ---- list C: the workspace folder tree (existing structure, unchanged) ----

function ChatTree() {
  const [expandedProjects, setExpandedProjects] = useState<Record<string, boolean>>({});
  const t = useT();
  const projects = useAtomValue(projectsAtom);
  const sessions = useAtomValue(sessionsAtom);
  const [activeProject, setActiveProject] = useAtom(activeProjectIdAtom);
  const [collapsed, setCollapsed] = useAtom(collapsedProjectsAtom);
  // collapse semantics: absence means expanded — "any expanded" reads the
  // union of project rows and the orphans bucket
  const anyExpanded = useMemo(
    () => projects.some((p) => collapsed[p.id] === false) || collapsed["__orphans__"] === false,
    [projects, collapsed],
  );
  const openSession = useAtomValue(openSessionAtom);
  const setOpenSession = useSetAtom(openSessionInTabsAtom);
  const createDraft = useSetAtom(createDraftSessionAtom);
  const setPage = useSetAtom(pageAtom);
  const loadProjects = useSetAtom(loadProjectsAtom);
  const setToast = useSetAtom(toastAtom);
  const [projMenu, openProjMenu] = useContextMenuState();
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");

  // fleet machinery sessions belong to the war room — hidden in the folder tree
  const userSessions = useMemo(() => sessions.filter((s) => !s.fleet_internal), [sessions]);
  const settings = useAtomValue(settingsAtom);

  const tree = useMemo(() => {
    const defaultId = settings?.default_workspace_id ?? "builtin-chat";
    const defaultExists = projects.some((p) => p.id === defaultId);
    const archivedIds = new Set(projects.filter((p) => p.archived).map((p) => p.id));
    const byProject = new Map<string, ScannedSession[]>();
    const orphans: ScannedSession[] = [];
    const hiddenCount = new Map<string, number>();
    for (const s of userSessions) {
      const owner = ownerProjectId(s.cwd, projects) ?? (defaultExists ? defaultId : null);
      if (!owner) {
        orphans.push(s);
        continue;
      }
      if (archivedIds.has(owner)) {
        // archived workspace sessions hide with their workspace — falling into
        // the orphans bucket instead would make archive pointless
        hiddenCount.set(owner, (hiddenCount.get(owner) ?? 0) + 1);
        continue;
      }
      const list = byProject.get(owner) ?? [];
      list.push(s);
      byProject.set(owner, list);
    }
    for (const list of byProject.values()) list.sort((a, b) => b.modified_ms - a.modified_ms);
    orphans.sort((a, b) => b.modified_ms - a.modified_ms);
    return { byProject, orphans, hiddenCount };
  }, [userSessions, projects, settings]);

  const openInMain = (s: ScannedSession) => {
    setOpenSession(s);
    setPage("sessions");
  };

  return (
    <div className="sidebar-tree">
      <div className="tree-section-head">
        <span className="tree-section-label">{t("工作区")}</span>
        <span className="tree-section-actions">
          <button
            className="tree-section-btn"
            data-tip={t("添加工作区——打开文件夹选择器")}
            aria-label={t("添加工作区")}
            onClick={(e) => {
              e.stopPropagation();
              void (async () => {
                try {
                  const picked = await bridge.pickFolder();
                  if (!picked) return;
                  await bridge.projectsAdd(picked);
                  await loadProjects();
                } catch {
                  /* picker cancel and add failures both land silent */
                }
              })();
            }}
          >
            <MIcon name="add" size={15} />
          </button>
          <button
            className="tree-section-btn"
            data-tip={anyExpanded ? t("折叠全部工作区") : t("展开全部工作区")}
            aria-label={anyExpanded ? t("折叠全部") : t("展开全部")}
            onClick={(e) => {
              e.stopPropagation();
              // one-button toggle: expanded anywhere → collapse all; fully
              // collapsed anywhere → expand all. the icon follows the state
              setCollapsed((c) => {
                const next = { ...c };
                for (const p of projects) next[p.id] = anyExpanded;
                next["__orphans__"] = anyExpanded;
                return next;
              });
            }}
          >
            <MIcon name={anyExpanded ? "unfold_less" : "unfold_more"} size={15} />
          </button>
        </span>
      </div>
      {projects.filter((p) => !p.archived).map((p) => {
        const items = tree.byProject.get(p.id) ?? [];
        const isCollapsed = collapsed[p.id] !== false;
        const isActiveProject = activeProject === p.id;
        const isEmpty = items.length === 0;
        return (
          <div key={p.id} className="tree-project">
            <button
              className={`tree-project-row ${isActiveProject ? "tree-project-row-active" : ""} ${isEmpty ? "tree-project-row-empty" : ""}`}
              data-tip={p.path}
              onClick={() => {
                setActiveProject(p.id);
                setCollapsed((c) => ({ ...c, [p.id]: !isCollapsed }));
              }}
              onContextMenu={(e) =>
                openProjMenu(e, [
                  { label: t("新建会话"), action: () => createDraft(p.path) },
                  {
                    label: t("重命名工作区"),
                    action: () => {
                      setRenameDraft(p.name);
                      setRenamingId(p.id);
                    },
                  },
                  { label: t("在文件管理器打开"), action: () => void bridge.revealPath(p.path).catch(() => {}) },
                  { label: t("复制路径"), action: () => void navigator.clipboard.writeText(p.path) },
                  { divider: true },
                  {
                    label: t("归档工作区"),
                    action: () => {
                      void (async () => {
                        try {
                          await bridge.projectsSetArchived(p.id, true);
                          await loadProjects();
                          setToast(t("已归档——可在 设置 → 归档 中恢复"));
                        } catch {
                          /* archive failures surface as the node staying put */
                        }
                      })();
                    },
                  },
                ])
              }
            >
              <svg
                className={`tree-chevron ${isCollapsed ? "" : "tree-chevron-open"}`}
                width="10"
                height="10"
                viewBox="0 0 10 10"
                aria-hidden
              >
                <path d="M3 1.5 L7 5 L3 8.5" stroke="currentColor" strokeWidth="1.5" fill="none" strokeLinecap="round" />
              </svg>
              <span className="tree-folder-icon" aria-hidden>
                {isCollapsed ? <MIcon name="folder" size={14} /> : <MIcon name="folder_open" size={14} />}
              </span>
              {renamingId === p.id ? (
                <input
                  className="tree-session-rename"
                  value={renameDraft}
                  autoFocus
                  onChange={(e) => setRenameDraft(e.target.value)}
                  onBlur={() => {
                    void (async () => {
                      const name = renameDraft.trim();
                      setRenamingId(null);
                      if (!name || name === p.name) return;
                      try {
                        await bridge.projectsRename(p.id, name);
                        await loadProjects();
                      } catch {
                        /* scan shows truth */
                      }
                    })();
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                    if (e.key === "Escape") setRenamingId(null);
                  }}
                  onClick={(e) => e.stopPropagation()}
                />
              ) : (
                <span className="tree-project-name">{p.name}</span>
              )}
              {items.length > 0 && <span className="tree-project-count">{items.length}</span>}
              <span
                className="tree-project-add"
                data-tip="在此工作区新建会话"
                onClick={(e) => {
                  e.stopPropagation();
                  createDraft(p.path);
                }}
              >
                +
              </span>
            </button>
            {items.length > 0 && (
              <div className={`tree-children-shell${isCollapsed ? " is-collapsed" : ""}`}>
                <div className="tree-children">
                  {items.slice(0, expandedProjects[p.id] ? items.length : TREE_PAGE).map((s) => (
                    <SessionTreeRow key={s.id} session={s} isOpen={openSession?.id === s.id} onOpen={() => openInMain(s)} />
                  ))}
                  {items.length > TREE_PAGE && !expandedProjects[p.id] && (
                    <button
                      className="tree-row"
                      style={{ color: "var(--fg-50)", fontSize: 11.5 }}
                      onClick={(e) => {
                        e.stopPropagation();
                        setExpandedProjects((prev) => ({ ...prev, [p.id]: true }));
                      }}
                    >
                      还有 {items.length - TREE_PAGE} 个会话
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        );
      })}

      {tree.orphans.length > 0 && (
        <div className="tree-project">
          <button
            className="tree-project-row"
            data-tip="工作区之外的会话（迁移/遗留）"
            onClick={() => setCollapsed((c) => ({ ...c, "__orphans__": c["__orphans__"] === false ? true : false }))}
          >
            <svg
              className={`tree-chevron ${collapsed["__orphans__"] === false ? "tree-chevron-open" : ""}`}
              width="10"
              height="10"
              viewBox="0 0 10 10"
              aria-hidden
            >
              <path d="M3 1.5 L7 5 L3 8.5" stroke="currentColor" strokeWidth="1.5" fill="none" strokeLinecap="round" />
            </svg>
            <span className="tree-project-name">其他</span>
            <span className="tree-project-count">{tree.orphans.length}</span>
          </button>
          <div className={`tree-children-shell${collapsed["__orphans__"] !== false ? " is-collapsed" : ""}`}>
            <div className="tree-children">
              {tree.orphans.map((s) => (
                <SessionTreeRow key={s.id} session={s} isOpen={openSession?.id === s.id} onOpen={() => openInMain(s)} />
              ))}
            </div>
          </div>
        </div>
      )}

      {projects.length === 0 && <div className="sidebar-empty">无工作区</div>}
      {projMenu && <ContextMenu {...projMenu} />}
    </div>
  );
}

// ---------- bottom utility bar: icons only, tooltip carries the words ----------

function BottomBar() {
  const setPage = useSetAtom(pageAtom);
  const [theme, setTheme] = useAtom(themeAtom);
  const setSettingsOpen = useSetAtom(settingsOpenAtom);
  return (
    <div className="sidebar-bottom">
      <button className="sidebar-bottom-btn" data-tip="设置" aria-label="设置" onClick={() => setSettingsOpen(true)}>
        <MIcon name="apps" size={20} />
      </button>
      <button className="sidebar-bottom-btn" data-tip="今日用量" aria-label="今日用量" onClick={() => setPage("usage")}>
        <MIcon name="battery_bolt" size={18} />
      </button>
      <button
        className="theme-switch"
        role="switch"
        aria-checked={theme === "light"}
        data-tip={theme === "light" ? "切换到深色主题" : "切换到浅色主题"}
        onClick={() => setTheme(theme === "light" ? "dark" : "light")}
      >
        <span className="theme-switch-track" aria-hidden />
        <span className="theme-switch-thumb" aria-hidden />
      </button>
    </div>
  );
}

function SessionTreeRow({ session, isOpen, onOpen }: { session: ScannedSession; isOpen: boolean; onOpen: () => void }) {
  const raw = session.custom_title?.trim() || session.first_user_text?.trim() || "";
  const label = raw || "(空会话)";
  // living pulse: working sessions carry a streaming dot, pending approval a
  // warning dot — the operator reads fleet state without opening anything
  const activity = useAtomValue(sessionActivityAtom);
  const asks = useAtomValue(securityAsksAtom);
  const working = activity[session.id] === true;
  const pendingAsk = asks.some((a) => a.sessionId === session.id);
  const { menu, handleContextMenu, editing, renameInput, confirmUI } = useSessionRowMenu(session, onOpen);
  return (
    <>
      <button
        className={`tree-session ${isOpen ? "tree-session-active" : ""}`}
        onClick={onOpen}
        onContextMenu={handleContextMenu}
        data-tip={`${label}\n${session.cwd}\n${formatMs(session.modified_ms)}`}
      >
        {(working || pendingAsk) && <span className={`tree-session-dot${pendingAsk ? " is-ask" : ""}`} aria-hidden="true" />}
        {editing ? renameInput : <span className="tree-session-title">{label}</span>}
        <span className="tree-session-time">{formatMs(session.modified_ms)}</span>
      </button>
      {menu && <ContextMenu {...menu} />}
      {confirmUI}
    </>
  );
}

function formatMs(ms: number): string {
  if (!ms) return "";
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getMonth() + 1}-${pad(d.getDate())}`;
}
