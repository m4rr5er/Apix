// Sidebar — navigation + workspace session browser + bottom utility bar.
// Structure: brand / 4-item nav / workspace section with three switchable
// lists (active+history, folder tree) / icon-only bottom bar.
// Information-dense working surface: left-aligned, tight rows, linear icons only.
import type { CSSProperties, JSX } from "react";
import { invoke } from "@tauri-apps/api/core";
import brandLogoDark from "../assets/apix-white.png";
import brandLogoLight from "../assets/apix-blue.png";
import { useCallback, useEffect, useMemo, useState } from "react";
import {pinnedFirst,togglePin} from './settings/policy';
import { useAtom, useAtomValue, useSetAtom,useStore } from "jotai";
import { Input } from './ui-shadcn/input';
import { useT } from "../i18n";
import {
  notebookOpenAtom,
  activeProjectIdAtom,
  collapsedProjectsAtom,
  createDraftInActiveProjectAtom,
  createDraftSessionAtom,
  openSessionAtom,
  openSessionInTabsAtom,
  coreNavCollapsedAtom,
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
  pinnedRoomsAtom,openRoomIdsAtom,companyActionAtom, companyAsksAtom, pendingMemoriesAtom, companyRevisionAtom,
} from "../atoms";
import { bridge, type ScannedSession } from "../bridge";
import "../workbench/utilities.css";
import { ownerProjectId, visibleSessions } from "./navigationPolicy";
import {RenameGroup} from '../pages/RenameGroup';
import { RoomPortrait } from "./RoomPortrait";
import { forgetDraft } from './DraftRecovery';
import { retireOutbox } from './queuePersistence';
import { companyApi, relativeTime, type Employee, type Room } from "../company";
import { MIcon } from "./MIcon";
import { ContextMenu, useContextMenuState, type MenuItem } from "./ContextMenu";
import { ConfirmDialog } from "./ConfirmDialog";

const NAV_ITEMS: Array<{ id: PageId; label: string; icon: JSX.Element }> = [
  { id: "company", label: "员工名册", icon: <MIcon name="person_raised_hand" size={18} /> },
  { id: "recruit", label: "招聘中心", icon: <MIcon name="person_add" size={18} /> },
  { id: "approvals", label: "待我确认", icon: <MIcon name="check_circle" size={18} /> },
  { id: "extensions", label: "扩展中心", icon: <MIcon name="extension" size={18} /> },
  { id: "docs", label: "笔记本", icon: <MIcon name="book_2" size={18} /> },
];

export function Sidebar() {
  const t = useT();
  const pendingCount = useAtomValue(companyAsksAtom).length + useAtomValue(pendingMemoriesAtom).length;
  const [page, setPage] = useAtom(pageAtom);
  const openNotebook = useSetAtom(notebookOpenAtom);
  const createDraftHome = useSetAtom(createDraftInActiveProjectAtom);
  const [width, setWidth] = useAtom(sidebarWidthAtom);
  const [collapsed] = useAtom(sidebarCollapsedAtom);
  const [navCollapsed, collapseNav] = useAtom(coreNavCollapsedAtom);
  const label = t(navCollapsed ? "展开主菜单" : "收起主菜单");
  const inRoom = page === "room";
  const [query, search] = useState("");
  const setTab = useSetAtom(sidebarTabAtom);
  useEffect(() => {
    if (!inRoom) search("");
  }, [inRoom]);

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
      className={`sidebar workbench-scope${collapsed ? " is-collapsed" : ""}`}
      style={{ width: collapsed ? 0 : width, position: "relative" }}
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
      <button className="sidebar-brand" onClick={createDraftHome} data-tip={t("新建会话")} aria-label={"Apix — " + t("新建会话")}>
        {/* both wordmarks stacked in one grid cell — theme change crossfades
            them (white dims out as the blue inks in, and reverse) */}
        <span className="sidebar-brand-stack">
          <img className="sidebar-brand-logo brand-for-dark" src={brandLogoDark} alt="" draggable={false} />
          <img className="sidebar-brand-logo brand-for-light" src={brandLogoLight} alt="" draggable={false} />
        </span>
      </button>

      <button type="button" aria-label={label} data-tip={label} aria-controls="core-navigation" aria-expanded={!navCollapsed}
        onClick={() => collapseNav(!navCollapsed)} className="absolute right-3 top-5 flex h-7 w-7 items-center justify-center rounded-md text-secondary hover:bg-muted hover:text-ink">
        <MIcon name={navCollapsed ? "menu" : "menu_open"} size={18} />
      </button>
      <nav id="core-navigation" aria-label={t("主菜单")} className="sidebar-nav shrink-0">
        {NAV_ITEMS.filter(item => !navCollapsed || item.id === "approvals").map(item => (
          <button
            key={item.id}
            aria-current={page === item.id ? "page" : undefined}
            className={page === item.id ? "nav-item nav-item-active" : "nav-item"}
            onClick={() => item.id === "docs" ? openNotebook(true) : setPage(item.id)}
          >
            {item.icon}
            <span>{t(item.label)}</span>
            {item.id === "approvals" && pendingCount > 1 && (
              <span aria-live="polite" className="ml-auto rounded-full bg-ink px-1.5 text-[11px] text-paper">{pendingCount}</span>
            )}
          </button>
        ))}
      </nav>
      {inRoom && (
        <label className="mx-3 mt-2 flex h-[34px] shrink-0 items-center gap-2 rounded-md border border-solid border-edge bg-paper px-2.5 text-dim focus-within:border-mark"><MIcon name="search"/><Input type="search" className="min-w-0 flex-1 border-0 bg-transparent text-control text-ink outline-none" placeholder={t('搜索会话或成员')} value={query} onFocus={()=>setTab('messages')} onChange={e=>{setTab('messages');search(e.target.value)}}/></label>
      )}

      <WorkspaceSection query={inRoom?query:""} />
      <BottomBar />
    </aside>
  );
}


// ---- 消息段：群聊 + 私聊（company 域）----

function MessagesList({query}:{query:string}) {
 const [folded,fold]=useState<Record<string,boolean>>({});
	const [rooms, setRooms] = useState<Room[]>([]);
	const [people, setPeople] = useState<Array<{ id: string; name: string; avatar: Employee["avatar"] }>>([]);
	const [loaded, setLoaded] = useState(false);
	const setRoomId = useSetAtom(currentRoomIdAtom);
	const setPage = useSetAtom(pageAtom);
	const t = useT();
	const action = useSetAtom(companyActionAtom);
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

 const pins=useAtomValue(pinnedRoomsAtom);
 const needle = query.trim().toLowerCase();
 const matching = new Set(people.filter(p=>p.name.toLowerCase().includes(needle)).map(p=>p.id));
 const visible = needle ? rooms.filter(r=>r.title.toLowerCase().includes(needle)||r.employee_ids.some(id=>matching.has(id))) : rooms;
 const hr=(r:Room)=>r.employee_ids.length===1&&r.employee_ids[0]==='builtin-hr';
 const sections = [
 {label:t('群聊'),items:visible.filter(r=>r.kind==='group'&&!hr(r)),add:()=>{action('group');setPage('company')}},
 {label:t('私聊'),items:visible.filter(r=>r.kind==='dm'&&!hr(r)),add:()=>{action('dm');setPage('company')}},
 {label:t('HR 会话'),items:visible.filter(hr),add:()=>setPage('recruit')},
 ];
 return loaded ? <div className="px-1">
 {sections.map(({items,label,add})=>{
 const expanded=!!needle||!folded[label];
 return <div key={label}>
 <div className="co-group-head text-caption font-normal text-secondary">
 <button className="flex flex-1 items-center gap-1.5" aria-expanded={expanded} disabled={!!needle} onClick={()=>fold({...folded,[label]:expanded})}><MIcon name={expanded?'expand_more':'chevron_right'} size={14}/>{label}<span className="text-dim">{items.length}</span></button>
 <button className="co-group-add" title={label} onClick={add}><MIcon name="add" size={16}/></button></div>
 {expanded&&pinnedFirst(items,Array.isArray(pins)?pins:[]).map(r=><RoomRow key={r.id} room={r} people={people} onOpen={()=>open(r.id)}/>)}</div>})}
 </div> : null;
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
	const members = room.employee_ids
		.map((id) => people.find((p) => p.id === id))
		.filter(Boolean) as Array<{ id: string; name: string; avatar: Employee["avatar"] }>;

  const t=useT(),store=useStore(),[menu,pop]=useContextMenuState();
  const [pins,setPins]=useAtom(pinnedRoomsAtom),pinned=Array.isArray(pins)&&pins.includes(room.id);
  const [archiving,working]=useState(false),[renaming,rename]=useState(false);
  async function archive(){
    if(archiving)return;
    working(true);
    try{
      await companyApi.archiveRoom(room.id,true);
      store.set(openRoomIdsAtom,ids=>ids.filter(id=>id!==room.id));
      if(store.get(currentRoomIdAtom)===room.id){
        store.set(currentRoomIdAtom,null);
        if(store.get(pageAtom)==='room')store.set(pageAtom,'company');
      }
      store.set(companyRevisionAtom,v=>v+1);
      store.set(toastAtom,t('已归档，可在设置的归档管理中恢复。'));
    }catch{store.set(toastAtom,t('归档失败，请重试。'))}finally{working(false)}
  }
  const options=(e:React.MouseEvent)=>pop(e,[
    {label:t('打开会话'),icon:'arrow_forward',action:onOpen},
    ...(room.kind==='group'&&!(room.employee_ids.length===1&&room.employee_ids[0]==='builtin-hr')?[{label:t('修改群聊名称'),icon:'edit',action:()=>rename(true)}]:[]),
    {label:t(pinned?'取消置顶':'置顶'),icon:pinned?'keep_off':'keep',action:()=>setPins(prev=>togglePin(Array.isArray(prev)?prev:[],room.id))},
    {divider:true},{label:t('归档会话'),icon:'archive',disabled:archiving,action:()=>void archive()}
  ]);
	const current = useAtomValue(currentRoomIdAtom);
	const selected = useAtomValue(pageAtom) === "room" && current === room.id;
	return (
		<div className="pref-room-item" onContextMenu={options}>
        {renaming&&<RenameGroup room={room} close={()=>rename(false)}/>}
        <button aria-label={room.title} className="co-room-row min-h-[64px] gap-3 rounded-xl px-2.5 py-2 border border-solid border-transparent aria-[current=true]:border-edge aria-[current=true]:bg-paper [&_.row-sub]:mt-1 [&_.row-sub]:text-caption [&_.row-name]:text-control [&_.row-name]:font-semibold [&>.co-cluster]:h-10 [&>.co-cluster]:w-10 [&>.co-av]:h-10 [&>.co-av]:w-10" aria-current={selected?"true":undefined} onClick={onOpen}>
			<RoomPortrait room={room.employee_ids.length===1&&room.employee_ids[0]==='builtin-hr'?{...room,kind:'dm'}:room} people={members} />
			<span className="row-main">
				<span className="row-top">
					<span className="row-name">{room.title}</span>{pinned&&<MIcon name="keep" size={14}/>}
					<span className="row-time">{room.last_message_at && new Date(room.last_message_at).toDateString()===new Date().toDateString()?new Date(room.last_message_at).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit',hour12:false}):relativeTime(room.last_message_at, t)}</span>
				</span>
				<span className="row-sub">
					<span className="txt">{room.last_preview ?? t("还没有消息")}</span>
					{room.unread > 0 && <span className="unread-pill">{room.unread}</span>}
				</span>
			</span>
		</button>
        <button className="pref-room-more" title={t('更多操作')} aria-label={room.title+' · '+t('更多操作')} onClick={options}><MIcon name="more_vert"/></button>
        {menu&&<ContextMenu {...menu}/>}
    </div>
	);
}

// 侧栏会话树：每个项目先渲染这么多行，其余折叠成「还有 N 个」。
// 300+ 会话时一次性铺开 300 个 DOM 行，每次 rescan 全量重建，是本仓库最大的渲染热点。
const TREE_PAGE = 40;

// ---------- workspace section: three switchable lists ----------

type SidebarTab = "active" | "messages" | "projects" | "chats";
const SEGMENTS: Array<{ id: SidebarTab; label: string; title: string }> = [
  { id: "messages", label: "消息", title: "群聊与私聊" },
  { id: "active", label: "进行中", title: "正在进行的会话与历史" },
  { id: "projects", label: "项目", title: "工作区文件夹与会话" },
];

function WorkspaceSection({query}:{query:string}) {
  const [tab, setTab] = useAtom(sidebarTabAtom);
  const translate=useT();
  const TAB_LABELS = SEGMENTS;
  // 持久化的可能是旧 id（chats）——映射到「消息」段，否则渲染出空列表
  const legacyMap: Record<string, SidebarTab> = { chats: "messages" };
  const effectiveTab = legacyMap[tab] ?? tab;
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
            data-tip={translate(t.title)}
            onClick={() => setTab(t.id)}
          >
            {translate(t.label)}
          </button>
        ))}
      </div>
      <div className="sidebar-list">
        {effectiveTab === "active" && <ActiveList />}
        {effectiveTab === "messages" && <div className="workbench-scope"><MessagesList query={query}/></div>}
        {effectiveTab === "projects" && <ChatTree />}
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

  // Internal company/legacy sessions stay out of both lists; active is the
  // user's live sessions plus history (5 most recent).
  const userSessions = useMemo(() => visibleSessions(sessions), [sessions]);
  const { live, history } = useMemo(() => {
    const sorted = [...userSessions].sort((a, b) => b.modified_ms - a.modified_ms);
    const isLive = (s: ScannedSession) => activity[s.id] === true || asks.some((a) => a.sessionId === s.id);
    return { live: sorted.filter(isLive), history: sorted.filter((s) => !isLive(s)).slice(0, 5) };
  }, [userSessions, activity, asks]);

  const open = (s: ScannedSession) => {
    setOpenSession(s);
    setPage("sessions");
  };

  if (userSessions.length === 0) return <div className="sidebar-empty">无会话</div>;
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
        retireOutbox(session.id);
        forgetDraft(session.id);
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
  const t = useT();
  const raw = session.custom_title?.trim() || session.first_user_text?.trim() || "";
  const label = raw || t("(空会话)");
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
        {session.legacy_internal && <span className="tree-session-legacy" data-tip={t("历史编排会话（已下线）")}>⌘</span>}
        {editing ? renameInput : <span className="tree-session-title">{label}</span>}
        <span className="tree-session-time">{formatMs(session.modified_ms)}</span>
      </button>
      {menu && <ContextMenu {...menu} />}
      {confirmUI}
    </>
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

  // legacy machinery sessions are hidden in the folder tree
  const userSessions = useMemo(() => visibleSessions(sessions), [sessions]);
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
                data-tip={t("在此工作区新建会话")}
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
                      {t("还有")} {items.length - TREE_PAGE} {t("个会话")}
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
            data-tip={t("工作区之外的会话（迁移/遗留）")}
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
  const collapse=useSetAtom(sidebarCollapsedAtom),t=useT();
  const setPage = useSetAtom(pageAtom);
  const [theme, setTheme] = useAtom(themeAtom);
  const setSettingsOpen = useSetAtom(settingsOpenAtom);
  return (
    <div className="sidebar-bottom">
      <button className="sidebar-bottom-btn" data-tip={t("设置")} aria-label={t("设置")} onClick={() => setSettingsOpen(true)}>
        <MIcon name="apps" size={20} />
      </button>
      <button className="sidebar-bottom-btn" data-tip={t("今日用量")} aria-label={t("今日用量")} onClick={() => setPage("usage")}>
        <MIcon name="battery_bolt" size={18} />
      </button>
      <button
        className="theme-switch"
        role="switch"
        aria-checked={theme === "light"}
        data-tip={theme === "light" ? t("切换到深色主题") : t("切换到浅色主题")}
        onClick={() => setTheme(theme === "light" ? "dark" : "light")}
      >
        <span className="theme-switch-track" aria-hidden />
        <span className="theme-switch-thumb" aria-hidden />
      </button>
      <button className="sidebar-bottom-btn" data-tip={t('隐藏左侧栏')+' (Ctrl+B)'} aria-label={t('隐藏左侧栏')} onClick={()=>collapse(true)}><MIcon name="left_panel_close" size={18}/></button>
    </div>
  );
}

function SessionTreeRow({ session, isOpen, onOpen }: { session: ScannedSession; isOpen: boolean; onOpen: () => void }) {
  const raw = session.custom_title?.trim() || session.first_user_text?.trim() || "";
  const label = raw || "(空会话)";
  // living pulse: working sessions carry a streaming dot, pending approval a
  // warning dot — live session state without opening anything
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
