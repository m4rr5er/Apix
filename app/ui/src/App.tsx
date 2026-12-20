import { useEffect , useRef} from "react";
import { useAtom, useAtomValue, useSetAtom } from "jotai";
import { currentRoomIdAtom, notebookOpenAtom, loadProjectsAtom, loadSessionsAtom, loadSettingsAtom, pageAtom, projectsAtom, settingsAtom, splashPhaseAtom, themeAtom, toastAtom, type PageId } from "./atoms";
import { Sidebar } from "./components/Sidebar";
import { WindowResizeHandles } from "./components/WindowResizeHandles";

// view-transition flip depth — overlapping theme flips must not
// strip the suppression class from under a running transition
let vtDepth = 0;
import { Splash } from "./components/Splash";
import { TitleBar } from "./components/TitleBar";
import { ExitGuard } from './components/ExitGuard';
import { SecurityApprovalLayer } from "./components/SecurityApprovalLayer";
import { TooltipLayer } from "./components/TooltipLayer";
import { lazy, Suspense } from "react";
import { StubPage } from "./pages/StubPage";
// 页面按需加载：首包只留壳（侧栏/标题栏/atoms），进哪页才拉哪页的代码。
// 会话详情（含 streamdown + shiki）单独成块，不再压在主包里。
const SessionsPage = lazy(() => import("./pages/SessionsPage").then((m) => ({ default: m.SessionsPage })));
const ArsenalPage = lazy(() => import("./pages/ArsenalPage").then((m) => ({ default: m.ArsenalPage })));
const UsagePage = lazy(() => import("./pages/UsagePage").then((m) => ({ default: m.UsagePage })));
const DocsPage = lazy(() => import("./pages/DocsPage").then((m) => ({ default: m.DocsPage })));
const TerminalPage = lazy(() => import("./pages/TerminalPage").then((m) => ({ default: m.TerminalPage })));
const GitPage = lazy(() => import("./pages/GitPage").then((m) => ({ default: m.GitPage })));
const CompanyPage = lazy(() => import("./pages/CompanyPage").then((m) => ({ default: m.CompanyPage })));
const RoomPage = lazy(() => import("./pages/RoomPage").then((m) => ({ default: m.RoomPage })));
import { SettingsModal } from "./components/SettingsModal";
import { SettingsPage } from './pages/SettingsPage';
import { AutoCheck } from "./components/settings/Runtime";
import { startQueuePump } from "./components/queuePump";
import { listen } from "@tauri-apps/api/event";
import { inboxRevisionAtom, pendingErrorAtom, pendingMemoriesAtom, companyRevisionAtom, employeesRevisionAtom, pruneEmployeeBindings, refreshEmployeeCache } from "./atoms";
import { companyApi } from "./company";
import { setCompanyLang } from "./companyCopy";
import "./company.css";

const PAGE_META: Record<string, { title: string; note: string }> = {
  company: { title: "数字员工", note: "员工名册 / 招纳 / 全局记忆。" },
  room: { title: "会话", note: "群聊与私聊。" },
  extensions: { title: "扩展中心", note: "skills / MCP / 扩展 / 提示词统一管理。" },
  terminal: { title: "终端", note: "PTY 终端面板——portable-pty 驱动。" },
  git: { title: "Git", note: "Git 面板 + GitHub 身份连接器。" },
  usage: { title: "用量", note: "今日 token 消耗与成本分布。" },
  settings: { title: "设置", note: "应用设置与偏好。" },
};

/** 页面路由表——新增页面只动这里，App 保持装配层。 */
function RoutePage({ page }: { page: PageId }) {
  switch (page) {
    case "company": case "recruit": case "approvals": return <CompanyPage key={page} />;
    case "room": return <RoomPage />;
    case "terminal": return <TerminalPage />;
    case "git": return <GitPage />;
    case "settings": return <SettingsPage/>;
    case "extensions": return <ArsenalPage />;
    case "usage": return <UsagePage />;
    default: return <StubPage {...(PAGE_META[page] ?? PAGE_META.settings)} />;
  }
}

export function App() {
  const page = useAtomValue(pageAtom);
  const currentRoomId = useAtomValue(currentRoomIdAtom);
  const [notebook, setNotebook] = useAtom(notebookOpenAtom);
  const splashPhase = useAtomValue(splashPhaseAtom);
  const shellReady = splashPhase === "exit" || splashPhase === "done";
  const [, loadProjects] = useAtom(loadProjectsAtom);
  const [, loadSessions] = useAtom(loadSessionsAtom);
  const [, loadSettings] = useAtom(loadSettingsAtom);

  // Sessions load at shell level — the sidebar tree is the session browser and
  // needs them regardless of which page is active (TTL-cached, cheap on repeat).

  // 数字员工：主进程任何变更都推进版本号，列表/房间/记忆据此重取。
  // 智能体页已整个删除：localStorage 里残留的 "agents" 必须归一到数字员工，
  // 否则 RoutePage 落进 StubPage，用户看到一张空白死页面。
  const setPage = useSetAtom(pageAtom);
  // 已删除页面（agents / fleet）的历史存档值只可能来自旧版 localStorage —— 落到数字员工
  useEffect(() => {
    const legacy = (page as string) === "agents" || (page as string) === "fleet";
    if (legacy) setPage("company");
    if (page === "docs") { setPage("sessions"); setNotebook(true); }
    if (page === "room" && !currentRoomId) setPage("company");
  }, [page, currentRoomId, setPage, setNotebook]);

  // 公司域用非 hook 翻译器（页面里 ct("文案")），语言变化从这里推一次
  const langSetting = useAtomValue(settingsAtom)?.language;
  useEffect(() => {
    setCompanyLang(langSetting);
  }, [langSetting]);

  const inboxRevision = useAtomValue(inboxRevisionAtom);
  const refreshInbox = useSetAtom(inboxRevisionAtom);
  const setPending = useSetAtom(pendingMemoriesAtom);
  const setPendingError = useSetAtom(pendingErrorAtom);
  useEffect(() => {
    if (!shellReady) return;
    let live = true;
    void companyApi.pendingMemories().then(rows => {
      if (live) { setPending(rows); setPendingError(""); }
    }).catch(error => { if (live) setPendingError(String(error)); });
    return () => { live = false; };
  }, [shellReady, inboxRevision, setPending, setPendingError]);
  const bumpCompany = useSetAtom(companyRevisionAtom);
  const bumpEmployees = useSetAtom(employeesRevisionAtom);
  useEffect(() => {
    if (!shellReady) return;
    let un: (() => void) | undefined;
    void listen<{ kind?: string }>("company://changed", (ev) => {
      const kind = ev.payload?.kind ?? "";
      // 流式/工具事件只服务于房间内的展示，不需要全局重取
      if (kind === "turn-text" || kind === "turn-tool") return;
      if (kind === "memory" || kind === "employees") refreshInbox(v => v + 1);
      bumpCompany((v) => v + 1);
      // 员工名单只在增删改员工时重取，别跟着每条消息走
      if (kind === "employees") bumpEmployees((v) => v + 1);
    }).then((fn) => {
      un = fn;
    });
    return () => un?.();
  }, [shellReady, bumpCompany, refreshInbox, bumpEmployees]);

  useEffect(() => {
    void loadSettings();
  }, [loadSettings]);
  useEffect(() => {
    if (!shellReady) return;
    void loadProjects();
    void loadSessions();
  }, [shellReady, loadProjects, loadSessions]);

  // 数字员工缓存预热：队列泵、草稿首次 spawn 都可能发生在会话页挂载之前，
  // 缓存空着会让已绑定的身份静默退化成通用助手。开机取一次，公司库变更再刷新。
  const employeesRev = useAtomValue(employeesRevisionAtom);
  useEffect(() => {
    if (!shellReady) return;
    void companyApi
      .listEmployees()
      .then((list) => {
        refreshEmployeeCache(list);
        pruneEmployeeBindings(list.map((e) => e.id));
      })
      .catch(() => undefined);
  }, [shellReady, employeesRev]);

  // The mid-turn queue must drain even when its session is not on screen — the
  // pump listens at module scope (idempotent; StrictMode-safe by that guard).
  useEffect(() => {
    if (!shellReady) return;
    startQueuePump();
  }, [shellReady]);

  // theme lives on <html data-theme> — every token override and the brand
  // crossfade key off it; settings.theme is the persisted source of truth.
  // theme-animating scopes the 400ms surface crossfade to the flip moment only
  // (permanent transitions would drag every hover to 400ms)
  const theme = useAtomValue(themeAtom);
  const prevTheme = useRef(theme);
  const themeSyncRef = useRef(false);
  useEffect(() => {
    const root = document.documentElement;
    if (!themeSyncRef.current) {
      themeSyncRef.current = true;
      prevTheme.current = theme;
      root.dataset.theme = theme;
      return;
    }
    if (prevTheme.current === theme) return;
    prevTheme.current = theme;
    // diagonal circular reveal (top-left → bottom-right) via view transitions:
    // the screenshots carry the metamorphosis so live colors must SNAP — the
    // 400ms crossfade class would double-expose the wipe, it stays off.
    // no support → fall back to the surface crossfade.
    const vt = document.startViewTransition?.bind(document);
    if (vt) {
      // theme-vt suppresses the switch's own transitions for the flip — the
      // capture must show the FINAL state (thumb slid, sun up) because the
      // live animation is invisible under the snapshot overlay anyway; the
      // observed transformation is the 640ms crossfade of the button's own
      // capture pair, synchronized to the wipe's clock. concurrent counter
      // guards rapid re-flips.
      vtDepth += 1;
      root.classList.add("theme-vt");
      const t = vt(() => {
        root.dataset.theme = theme;
        // The live liquid toggle snaps its thumb to the destination inside the
        // VT callback so the new snapshot is captured at the end position; the
        // UA view-transition group then glides old→new on the wipe's clock.
        window.dispatchEvent(new Event("apix-theme-vt-swap"));
      });
      t.finished.finally(() => {
        vtDepth -= 1;
        if (vtDepth === 0) root.classList.remove("theme-vt");
      });
      return;
    }
    root.classList.add("theme-animating");
    root.dataset.theme = theme;
    const t = setTimeout(() => root.classList.remove("theme-animating"), 520);
    return () => clearTimeout(t);
  }, [theme]);

  // font scale rides the same html element — token ladder overrides key off it
  const settings = useAtomValue(settingsAtom);
  useEffect(() => {
    const scale = settings?.font_scale;
    document.documentElement.dataset.fontScale = scale === "small" || scale === "large" ? scale : "medium";
  }, [settings?.font_scale]);

  useEffect(()=>{
    const update=()=>{try{document.documentElement.classList.toggle('compact-room-times',localStorage.getItem('apix.room.times')==='0')}catch{/* default to visible */}};
    update();window.addEventListener('apix-room-times',update);
    return ()=>window.removeEventListener('apix-room-times',update);
  },[]);

  return (
    <div className="app-root">
      <Splash />
      <TooltipLayer />
      {shellReady && (
      <div className="app-shell app-shell-visible" style={notebook ? {display:"none"} : undefined}>
        <Sidebar />
        <div className="app-col">
          {!notebook && <TitleBar />}
          <main className="app-main">
            {/* keep-alive: the session tree stays mounted once visited — jumping
                away and back flips visibility instead of teardown+rescan+rerender */}
            <div className={`page-keepalive${page === "sessions" ? "" : " is-hidden"}`}>
              <Suspense fallback={<div className="page-suspense" />}>
                <SessionsPage />
              </Suspense>
            </div>
            {page !== "sessions" && (
              <Suspense fallback={<div className="page-suspense" />}>
                <RoutePage page={page} />
              </Suspense>
            )}
            <SettingsModal />
            <ToastHost />
          </main>
        </div>
      </div>
      )}
      {shellReady && notebook && <Suspense fallback={<div className="page-suspense" />}><DocsPage /></Suspense>}
      {shellReady && <SecurityApprovalLayer />}
      {shellReady && <AutoCheck />}
      <ExitGuard />
      <WindowResizeHandles />
    </div>
  );
}

// ToastHost — renders the global transient toast (toastAtom), auto-dismiss after 2.4s.
function ToastHost() {
  const [toast, setToast] = useAtom(toastAtom);
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 2400);
    return () => clearTimeout(timer);
  }, [toast, setToast]);
  if (!toast) return null;
  return (
    <div className="toast-host">
      <div className="toast-item">
        <span className="toast-dot" />
        {toast}
      </div>
    </div>
  );
}
