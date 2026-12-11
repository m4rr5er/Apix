import { useEffect , useRef} from "react";
import { useAtom, useAtomValue, useSetAtom } from "jotai";
import { loadProjectsAtom, loadSessionsAtom, loadSettingsAtom, pageAtom, projectsAtom, settingsAtom, splashPhaseAtom, themeAtom, toastAtom, type PageId } from "./atoms";
import { bridge, onFleetChanged } from "./bridge";
import { Sidebar } from "./components/Sidebar";
import { WindowResizeHandles } from "./components/WindowResizeHandles";

// view-transition flip depth — overlapping theme flips must not
// strip the suppression class from under a running transition
let vtDepth = 0;
import { Splash } from "./components/Splash";
import { TitleBar } from "./components/TitleBar";
import { SessionTabs } from "./components/SessionTabs";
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
const FleetPage = lazy(() => import("./pages/FleetPage").then((m) => ({ default: m.FleetPage })));
const TerminalPage = lazy(() => import("./pages/TerminalPage").then((m) => ({ default: m.TerminalPage })));
const GitPage = lazy(() => import("./pages/GitPage").then((m) => ({ default: m.GitPage })));
const RosterPage = lazy(() => import("./pages/RosterPage").then((m) => ({ default: m.RosterPage })));
const CompanyPage = lazy(() => import("./pages/CompanyPage").then((m) => ({ default: m.CompanyPage })));
const RoomPage = lazy(() => import("./pages/RoomPage").then((m) => ({ default: m.RoomPage })));
import { SettingsModal } from "./components/SettingsModal";
import { SettingsPage } from "./pages/SettingsPage";
import { startQueuePump } from "./components/queuePump";
import { listen } from "@tauri-apps/api/event";
import { companyRevisionAtom, companyModeAtom } from "./atoms";
import { setCompanyLang } from "./companyCopy";
import "./company.css";

const PAGE_META: Record<string, { title: string; note: string }> = {
  company: { title: "数字员工", note: "员工名册 / 招纳 / 全局记忆。" },
  room: { title: "会话", note: "群聊与私聊。" },
  fleet: { title: "多智能体任务", note: "多 agent 编排控制台——任务卡 / DAG / 验收流水。" },
  agents: { title: "智能体", note: "智能体配置：角色 / 提示词 / 模型链。" },
  extensions: { title: "扩展中心", note: "skills / MCP / 扩展 / 提示词统一管理。" },
  terminal: { title: "终端", note: "PTY 终端面板——portable-pty 驱动。" },
  git: { title: "Git", note: "Git 面板 + GitHub 身份连接器。" },
  usage: { title: "用量", note: "今日 token 消耗与成本分布。" },
  docs: { title: "文档", note: "内置文档与指南。" },
  settings: { title: "设置", note: "应用设置与偏好。" },
};

/** 页面路由表——新增页面只动这里，App 保持装配层。 */
function RoutePage({ page }: { page: PageId }) {
  switch (page) {
    case "company": return <CompanyPage />;
    case "room": return <RoomPage />;
    case "fleet": return <FleetPage />;
    case "agents": return <RosterPage />;
    case "terminal": return <TerminalPage />;
    case "git": return <GitPage />;
    case "settings": return <SettingsPage />;
    case "extensions": return <ArsenalPage />;
    case "usage": return <UsagePage />;
    case "docs": return <DocsPage />;
    default: return <StubPage {...(PAGE_META[page] ?? PAGE_META.settings)} />;
  }
}

export function App() {
  const page = useAtomValue(pageAtom);
  const splashPhase = useAtomValue(splashPhaseAtom);
  const [, loadProjects] = useAtom(loadProjectsAtom);
  const [, loadSessions] = useAtom(loadSessionsAtom);
  const [, loadSettings] = useAtom(loadSettingsAtom);

  // Sessions load at shell level — the sidebar tree is the session browser and
  // needs them regardless of which page is active (TTL-cached, cheap on repeat).

  // 数字员工：主进程任何变更都推进版本号，列表/房间/记忆据此重取。
  // 公司模式下旧页面入口已从导航移除；localStorage 残留的 agents/fleet 会把用户丢进死页面。
  // 关掉开关时两个旧页面仍是合法落点，不能迁。
  const setPage = useSetAtom(pageAtom);
  const companyMode = useAtomValue(companyModeAtom);
  useEffect(() => {
    if (companyMode && (page === "agents" || page === "fleet")) setPage("company");
  }, [page, setPage, companyMode]);

  // 公司域用非 hook 翻译器（页面里 ct("文案")），语言变化从这里推一次
  const langSetting = useAtomValue(settingsAtom)?.language;
  useEffect(() => {
    setCompanyLang(langSetting);
  }, [langSetting]);

  const bumpCompany = useSetAtom(companyRevisionAtom);
  useEffect(() => {
    let un: (() => void) | undefined;
    void listen<{ kind?: string }>("company://changed", (ev) => {
      const kind = ev.payload?.kind ?? "";
      // 流式/工具事件只服务于房间内的展示，不需要全局重取
      if (kind === "turn-text" || kind === "turn-tool") return;
      bumpCompany((v) => v + 1);
    }).then((fn) => {
      un = fn;
    });
    return () => un?.();
  }, [bumpCompany]);

  useEffect(() => {
    void loadProjects();
    void loadSessions();
    void loadSettings();
  }, [loadProjects, loadSessions, loadSettings]);

  // The mid-turn queue must drain even when its session is not on screen — the
  // pump listens at module scope (idempotent; StrictMode-safe by that guard).
  useEffect(() => {
    startQueuePump();
  }, []);

  // theme lives on <html data-theme> — every token override and the brand
  // crossfade key off it; settings.theme is the persisted source of truth.
  // theme-animating scopes the 400ms surface crossfade to the flip moment only
  // (permanent transitions would drag every hover to 400ms)
  const theme = useAtomValue(themeAtom);
  const prevTheme = useRef(theme);
  useEffect(() => {
    const root = document.documentElement;
    const first = prevTheme.current === theme && root.dataset.theme !== theme;
    prevTheme.current = theme;
    // diagonal circular reveal (top-left → bottom-right) via view transitions:
    // the screenshots carry the metamorphosis so live colors must SNAP — the
    // 400ms crossfade class would double-expose the wipe, it stays off.
    // no support → fall back to the surface crossfade.
    const vt = document.startViewTransition?.bind(document);
    if (vt && !first) {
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

  const shellReady = splashPhase === "exit" || splashPhase === "done";

  return (
    <div className="app-root">
      <Splash />
      <TooltipLayer />
      <div className={`app-shell ${shellReady ? "app-shell-visible" : ""}`}>
        <Sidebar />
        <div className="app-col">
          <TitleBar>{page === "sessions" || page === "fleet" || page === "agents" ? <SessionTabs /> : null}</TitleBar>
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
      <SecurityApprovalLayer />
      <FleetToastNotifier />
      <WindowResizeHandles />
    </div>
  );
}

// FleetToastNotifier — a fleet task that finishes while the operator is elsewhere
// announces itself; without it the only way to learn a 20-minute run ended is
// to go looking.
function FleetToastNotifier() {
  const projects = useAtomValue(projectsAtom);
  const setToast = useSetAtom(toastAtom);
  const prev = useRef<Map<string, string>>(new Map());

  useEffect(() => {
    let cancelled = false;
    const refresh = async () => {
      try {
        const lists = await Promise.all(projects.map((p) => bridge.fleetListTasks(p.id).catch(() => [])));
        if (cancelled) return;
        for (const task of lists.flat()) {
          const before = prev.current.get(task.id);
          if (before && before !== task.status && (task.status === "done" || task.status === "failed")) {
            setToast(task.status === "done" ? `任务完成：${task.title}` : `任务失败：${task.title}`);
          }
          prev.current.set(task.id, task.status);
        }
      } catch {
        /* notification is best-effort */
      }
    };
    void refresh();
    const off = onFleetChanged(() => void refresh());
    return () => {
      cancelled = true;
      off();
    };
  }, [projects, setToast]);

  return null;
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
