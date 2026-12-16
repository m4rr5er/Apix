// atoms — jotai state layer, one file per domain grouping convention.
import { atom } from "jotai";
import { sessionActivity } from "./workbench/exitPolicy";
import { atomWithStorage } from "jotai/utils";
import { bridge, type AppSettings, type Project, type ScannedSession } from "./bridge";
import { readCurrentRoomId, readSidebarTab, writeCurrentRoomId, writeSidebarTab, type SidebarTabId } from "./uiState";
import {
  cacheEmployee as cacheEmployeePure,
  employeeSpawnPrompt as spawnPromptFor,
  pruneEmployeeBindingsIn as pruneBindingsIn,
  refreshEmployeeCache as refreshEmployeeCachePure,
  type EmployeeLite,
} from "./employeeIdentity";

export type PageId = "sessions" | "company" | "recruit" | "approvals" | "room" | "extensions" | "settings" | "docs" | "usage" | "terminal" | "git";

export const pageAtom = atomWithStorage<PageId>("apix.ui.page", "sessions", undefined, { getOnInit: true });

/// Settings is a modal overlay, not a page — the sidebar gear toggles this.
export const settingsOpenAtom = atom(false);
export const settingsRiskAtom=atom<{busy:boolean; dirty:boolean; volatile:boolean}|null>(null);
// Overlay, not a navigation replacement: keep the previous route and unsent drafts mounted.
export const notebookOpenAtom = atomWithStorage<boolean>("apix.ui.notebookOpen", false, undefined, { getOnInit: true });

// Transient global toast (e.g. "设置更新已保存") — ToastHost in App.tsx renders
// and auto-dismisses it; null means idle.
export const toastAtom = atom<string | null>(null);

// ---- projects ----

export const projectsAtom = atom<Project[]>([]);
export const projectsLoadingAtom = atom(false);

export const loadProjectsAtom = atom(null, async (_get, set) => {
  set(projectsLoadingAtom, true);
  try {
    const list = await bridge.projectsList();
    set(projectsAtom, list);
  } finally {
    set(projectsLoadingAtom, false);
  }
});

export const activeProjectIdAtom = atom<string | null>(null);

// ---- settings ----
// Shell-level so the sidebar tree (default-workspace grouping) and session
// creation both read the same source of truth as the settings page writes.

export const settingsAtom = atom<AppSettings | null>(null);

/** 「数字员工」模式：缺省视为开（老配置里没有这个键）。 */

export const loadSettingsAtom = atom(null, async (_get, set) => {
  try {
    const result=await bridge.settingsGet();
    set(settingsAtom, current=>current??result);
  } catch {
    // settings read failure leaves null — pages render their own error states
  }
});

// Serialize complete snapshots. A rejected write leaves the last confirmed
// settings visible and must not poison the next unrelated save.
let writes = Promise.resolve();
export const updateSettingsAtom = atom(null, (get, set, patch: Partial<AppSettings>) => {
  const request = writes.then(async () => {
    const current = get(settingsAtom);
    if (!current) throw Error("Settings are not available");
    await bridge.settingsSet({ ...current, ...patch });
    set(settingsAtom, latest => latest ? { ...latest,...patch } : latest);
  });
  writes = request.catch(() => undefined);
  return request;
});

// ---- sessions ----

export const sessionsAtom = atom<ScannedSession[]>([]);
export const sessionsLoadingAtom = atom(false);
export const sessionsErrorAtom = atom<string | null>(null);

export const loadSessionsAtom = atom(null, async (get, set) => {
  set(sessionsLoadingAtom, true);
  set(sessionsErrorAtom, null);
  try {
    const list = await bridge.sessionsScan();
    // Most recently active first.
    set(sessionsAtom, [...list].sort((a, b) => b.modified_ms - a.modified_ms));
    // scan is truth — renames persisted in the store must flow back into the
    // view snapshots (tab strip + open view), or a rename done anywhere but
    // the propagation path leaves the UI showing stale titles forever
    const truth = new Map<string, string | undefined>();
    for (const item of list) {
      truth.set(item.id, item.custom_title);
      if (item.path) truth.set(item.path, item.custom_title);
    }
    const syncTitle = <T extends ScannedSession>(obj: T): T => {
      const t = truth.get(obj.id) ?? (obj.path ? truth.get(obj.path) : undefined);
      return t !== undefined && t !== obj.custom_title ? { ...obj, custom_title: t } : obj;
    };
    set(openTabsAtom, (prev) => prev.map(syncTitle));
    const active = get(openSessionAtom);
    if (active && active.path) set(openSessionAtom, syncTitle(active));
  } catch (e) {
    set(sessionsErrorAtom, String(e));
  } finally {
    set(sessionsLoadingAtom, false);
  }
});

// ---- session detail ----

export interface BubbleAttachment {
  kind: "image" | "paste";
  /// image: raw base64 + mime for the thumbnail/lightbox
  data?: string;
  mimeType?: string;
  /// paste: size meta + first-line preview + full content for the overlay
  chars?: number;
  lines?: number;
  preview?: string;
  content?: string;
}

export interface TimelineEntry {
  key: number;
  /// structured attachments — images/pastes render in the bubble's attachment
  /// zone, never as bracket-litter inside the text. live echoes carry them;
  /// history rows can't reconstruct bytes and stay annotation-free plain text.
  attachments?: BubbleAttachment[];
  role: "user" | "assistant" | "error" | "thinking" | "tool" | "aborted";
  text: string;
  streaming?: boolean;
  /// pi tree-entry id — the revert/fork/delete anchor. present on history-
  /// scanned messages; absent on freshly-sent ones (resolved by text match).
  entryId?: string;
  /// ISO write time — the bubble timestamp. history rows carry the file's
  /// own; freshly-sent rows stamp at send time.
  ts?: string;
  /// turn provenance — which model spoke and what the turn cost in time.
  /// only live-completed turns carry it; history backfill has no clock.
  meta?: { model?: string; level?: string; durationMs?: number; thinkingMs?: number; endedAt?: number };
  /// thinking-row clock: stamped at birth, settled into thinkMs at finalize —
  /// live turns carry real durations; history rows simply don't (the jsonl
  /// keeps no per-part clock, and approximate numbers are worse than none)
  thinkStartMs?: number;
  thinkMs?: number;
  tool?: {
    id: string;
    name: string;
    summary: string;
    /// Tool arguments (long strings capped at 8000 chars) — semantic verbs and
    /// inline diffs are reconstructed from these, not from the summary string.
    args?: Record<string, unknown>;
    result_text?: string;
    is_error: boolean;
    /// the tool result carried image bytes — lazy-fetched on click, never
    /// riding bulk history. the badge's promise that a lightbox exists
    has_image?: boolean;
    duration_ms?: number;
    /// local birth clock — the end event settles duration_ms from it when
    /// the payload carries none; never survives into display
    startMs?: number;
    /// true while tool_execution_end has not arrived — drives the running state.
    running?: boolean;
  };
}

/// The session open in the detail view; null = list view.
export const openSessionAtom = atomWithStorage<ScannedSession | null>("apix.ui.active", null, undefined, { getOnInit: true });

// ---- sidebar chrome: width + collapse, localStorage-persisted ---------------
// same write-through pattern as apix-tab-colors: read once at module init,
// persist inside the write atom so every mutation path saves automatically.
export const SIDEBAR_W_MIN = 160;
export const SIDEBAR_W_MAX = 420;
export const SIDEBAR_W_DEFAULT = 208;

const sidebarWidthBase = atom<number>((() => {
  try {
    const v = Number(localStorage.getItem("apix.sidebarWidth"));
    return Number.isFinite(v) && v >= SIDEBAR_W_MIN && v <= SIDEBAR_W_MAX ? v : SIDEBAR_W_DEFAULT;
  } catch {
    return SIDEBAR_W_DEFAULT;
  }
})());
export const sidebarWidthAtom = atom(
  (get) => get(sidebarWidthBase),
  (_get, set, w: number) => {
    const clamped = Math.round(Math.min(SIDEBAR_W_MAX, Math.max(SIDEBAR_W_MIN, w)));
    set(sidebarWidthBase, clamped);
    try {
      localStorage.setItem("apix.sidebarWidth", String(clamped));
    } catch {
      /* private mode — cosmetic state, fine to lose */
    }
  },
);

const sidebarCollapsedBase = atom<boolean>((() => {
  try {
    return localStorage.getItem("apix.sidebarCollapsed") === "1";
  } catch {
    return false;
  }
})());
export const sidebarCollapsedAtom = atom(
  (get) => get(sidebarCollapsedBase),
  (_get, set, v: boolean) => {
    set(sidebarCollapsedBase, v);
    try {
      localStorage.setItem("apix.sidebarCollapsed", v ? "1" : "0");
    } catch {
      /* same */
    }
  },
);

// ---- session tabs — multiple sessions open at once, the strip is the switcher ----
// openSessionAtom stays the ACTIVE session (consumers unchanged); the tab list
// is additive state. Opening a session always goes through openSessionInTabsAtom
// so the strip never misses a session.

export const openTabsAtom = atomWithStorage<ScannedSession[]>("apix.ui.tabs", [], undefined, { getOnInit: true });

/// Open a session: add to the tab strip if new, then activate. Dedup by id —
/// clicking a session already open just switches to its tab.
export const openSessionInTabsAtom = atom(null, (_get, set, session: ScannedSession | null) => {
  if (!session) {
    set(openSessionAtom, null);
    return;
  }
  set(openTabsAtom, (prev) => (prev.some((t) => t.id === session.id) ? prev : [...prev, session]));
  set(openSessionAtom, session);
});

/// Merge a patch into the open session object AND its tab-strip entry —
/// the two must never diverge (title changes, identity adoption).
export const patchOpenSessionAtom = atom(null, (get, set, patch: Partial<ScannedSession>) => {
  const active = get(openSessionAtom);
  if (!active) return;
  const next = { ...active, ...patch };
  set(openSessionAtom, next);
  set(openTabsAtom, (prev) => prev.map((t) => (t.id === active.id ? { ...t, ...patch } : t)));
});

/// Push a rename into every view snapshot — the tab strip AND the open view,
/// matched by id or path because identity in this system is plural. rename is
/// a write, and writes must reach every reader or the UI shows three different
/// truths for one session
export const propagateSessionRenameAtom = atom(null, (get, set, sessionId: string, path: string, title: string) => {
  const hit = (t: ScannedSession) => t.id === sessionId || (!!path && t.path === path);
  set(openTabsAtom, (prev) => prev.map((t) => (hit(t) ? { ...t, custom_title: title } : t)));
  const active = get(openSessionAtom);
  if (active && hit(active)) set(openSessionAtom, { ...active, custom_title: title });
});

/// Close a tab: remove from the strip. Closing the active tab drops to the list
/// view (honest — no neighbor guessing); closing a background tab keeps the
/// active session untouched.
/// Per-tab tint chosen from the strip's right-click palette. Keyed by session
/// id, localStorage-backed — the operator's color arrangement survives restarts.
export const tabColorsAtom = atom(
  (() => {
    try {
      return JSON.parse(localStorage.getItem("apix-tab-colors") ?? "{}") as Record<string, string>;
    } catch {
      return {} as Record<string, string>;
    }
  })(),
);
/// write-through persistence — the read atom stays dumb, all mutations funnel here
const baseTabColorsAtom = tabColorsAtom;
export const tabColorsPersistAtom = atom(
  (get) => get(baseTabColorsAtom),
  (get, set, update: Record<string, string> | ((prev: Record<string, string>) => Record<string, string>)) => {
    const next = typeof update === "function" ? update(get(baseTabColorsAtom)) : update;
    set(baseTabColorsAtom, next);
    try {
      localStorage.setItem("apix-tab-colors", JSON.stringify(next));
    } catch {
      /* private mode — colors are a nicety, not data */
    }
  },
);

/// Explicitly closing the last tab must not respawn a draft — the operator
/// asked for quiet. The brand click clears this and mints on demand.
export const autoHomeSuppressedAtom = atom(false);

export const closeSessionTabAtom = atom(null, (get, set, sessionId: string) => {
  const tabs = get(openTabsAtom);
  // identity is plural in this system — the scan id, the adopted pi uuid, and
  // the file path all mean the same session to the operator. match them all
  // or deletion closes nothing when the identities diverged mid-adoption
  const hit = (t: ScannedSession) => t.id === sessionId || t.path === sessionId;
  const index = tabs.findIndex(hit);
  const next = tabs.filter((t) => !hit(t));
  set(openTabsAtom, next);
  const active = get(openSessionAtom);
  if (active && hit(active)) {
    // left neighbor first (spatial continuity — the strip collapses leftward),
    // right neighbor when closing the leftmost; nothing when the strip empties
    const neighbor = next[Math.min(Math.max(index - 1, 0), next.length - 1)] ?? null;
    set(openSessionAtom, neighbor);
    if (!neighbor) set(autoHomeSuppressedAtom, true);
  }
});

// ---- sidebar workspace tree ----

/// Collapsed project ids — absence means collapsed (default closed); presence with
/// a true value means explicitly collapsed, false means explicitly expanded. Persisted
/// so a user's manual expand/collapse choices survive restarts.
export const collapsedProjectsAtom = atomWithStorage<Record<string, boolean>>("apix.ui.collapsed", {});

/// New-session draft shared by the sidebar tree and the sessions dashboard:
/// a virtual session object — empty path signals the detail page to spawn fresh.
export const createDraftSessionAtom = atom(null, (_get, set, projectPath: string) => {
  const draft: ScannedSession = {
    id: crypto.randomUUID(),
    path: "",
    cwd: projectPath,
    created_ms: Date.now(),
    modified_ms: Date.now(),
    size_bytes: 0,
    has_header: false,
    virgin: true,
  };
  set(openTabsAtom, (prev) => (prev.some((t) => t.id === draft.id) ? prev : [...prev, draft]));
  set(openSessionAtom, draft);
  set(pageAtom, "sessions");
});

/// The single new-session entry — sidebar brand click and the session host's
/// auto-home both funnel through here. cwd resolution order: sidebar's active
/// project → default workspace (the catch-all) → first project as last resort.
/// Re-rolling the draft backdrop bumps this — NewChatBackdrop re-rolls its
/// variant off it (only one draft tab exists at a time, so a global epoch is safe).
export const backdropEpochAtom = atom(0);

/// A fresh session must never land invisibly inside an archived workspace —
/// creating one resurrects the workspace. The projects atom updates optimistically
/// (the tree reacts this frame) while the backend write trails behind fire-and-forget.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function resurrectIfArchived(project: { id: string; archived?: boolean }, set: any) {
  if (!project.archived) return;
  set(projectsAtom, (prev: Array<{ id: string; archived?: boolean }>) =>
    prev.map((p) => (p.id === project.id ? { ...p, archived: false } : p)),
  );
  void bridge.projectsSetArchived(project.id, false).catch(() => {});
}

/// Archived workspaces are invisible, so the operator can never deliberately
/// target one — the resurrection above only ever fired through the automatic
/// fallback chain, which made archived workspaces spring back to life on
/// every draft-home render. Redirect instead: drafts land in the first living
/// workspace, and resurrection survives only for the edge case where every
/// workspace is archived.
function redirectIfArchived<T extends { id: string; archived?: boolean }>(project: T | undefined, projects: T[]): T | undefined {
  if (!project?.archived) return project;
  return projects.find((p) => !p.archived) ?? project;
}

export const createDraftInActiveProjectAtom = atom(null, (get, set) => {
  set(autoHomeSuppressedAtom, false);
  // dedupe: an existing virtual draft IS the new-session surface — reuse it
  // and just re-roll the backdrop instead of piling up identical tabs.
  const existing = get(openTabsAtom).find((t) => t.virgin === true || !t.path);
  if (existing) {
    set(openSessionAtom, existing);
    set(pageAtom, "sessions");
    // no backdrop re-roll here — the user reads the reshuffle as a flicker
    // bug, and they are right: reuse should be invisible, not a lottery
    return;
  }
  const projects = get(projectsAtom);
  const activeProjectId = get(activeProjectIdAtom);
  const settings = get(settingsAtom);
  const project = redirectIfArchived(
    projects.find((p) => p.id === activeProjectId) ??
      projects.find((p) => p.id === (settings?.default_workspace_id ?? "builtin-chat")) ??
      projects[0],
    projects,
  );
  if (!project) return;
  resurrectIfArchived(project, set);
  set(createDraftSessionAtom, project.path);
});

/// Home is the start surface: reuse an existing draft tab when one is open
/// (never pile up virtual drafts), otherwise mint a fresh one. The session
/// host calls this whenever it renders with no session open — the list page
/// is dead, the new-session surface IS the home.
export const ensureDraftHomeAtom = atom(null, (get, set) => {
  if (get(openSessionAtom)) return;
  const existing = get(openTabsAtom).find((t) => t.virgin === true || !t.path);
  if (existing) {
    set(openSessionAtom, existing);
    return;
  }
  set(createDraftInActiveProjectAtom);
});

/// Retarget a draft's workspace — drafts are virtual until the first message,
/// so the cwd is still negotiable; once spawned (path non-empty) the workspace
/// is fixed forever and this atom refuses the write.
export const setDraftCwdAtom = atom(null, (get, set, cwd: string) => {
  const cur = get(openSessionAtom);
  if (!cur || (cur.virgin !== true && cur.path)) return;
  const next = { ...cur, cwd };
  set(openSessionAtom, next);
  set(openTabsAtom, (prev) => prev.map((t) => (t.id === next.id ? next : t)));
});

// ---- 数字员工身份绑定（会话 → 员工） ----
// 绑定只存 employeeId + 展示名；人格永远现取（纯策略在 employeeIdentity.ts，
// 那边可以脱离 jotai 单测）。改员工人格后，已绑定的会话下一次 spawn 就用新的。
export interface EmployeeBinding {
  employeeId: string;
  name: string;
}

export const sessionEmployeeBindings = new Map<string, EmployeeBinding>();

export function cacheEmployee(e: EmployeeLite): void {
  cacheEmployeePure(e);
}

export function refreshEmployeeCache(list: readonly EmployeeLite[]): void {
  refreshEmployeeCachePure(list);
}

/// 身份注入的人格层入口：spawn 时调用，缓存未就绪也会兜底成「你是「名字」。」
export function employeeSpawnPrompt(binding: EmployeeBinding | undefined): string {
  return spawnPromptFor(binding);
}

/// 剪掉指向已删除员工的绑定（纯逻辑在 employeeIdentity，这里只负责落盘）
export function pruneEmployeeBindings(validIds: readonly string[]): number {
  const dropped = pruneBindingsIn(sessionEmployeeBindings, validIds);
  if (dropped) persistEmployeeBindings();
  return dropped;
}

const BINDINGS_STORAGE_KEY = "apix.employeeBindings";

// 智能体时代的两把旧键已经没有读者了 —— 清掉，别让它们一直躺在用户 localStorage 里
try {
  localStorage.removeItem("apix.agentBindings");
  localStorage.removeItem("apix.agent");
} catch { /* private mode — non-fatal */ }

try {
  const raw = localStorage.getItem(BINDINGS_STORAGE_KEY);
  if (raw) {
    for (const [sid, b] of Object.entries(JSON.parse(raw) as Record<string, EmployeeBinding>)) {
      // 只认形状完整的条目：缺 employeeId 的记录绑不出人格，留着只会显示一个空身份
      if (b && typeof b.employeeId === "string" && b.employeeId && typeof b.name === "string") {
        sessionEmployeeBindings.set(sid, b);
      }
    }
  }
} catch { /* corrupt payload degrades to no bindings */ }

function persistEmployeeBindings() {
  try {
    localStorage.setItem(BINDINGS_STORAGE_KEY, JSON.stringify(Object.fromEntries(sessionEmployeeBindings)));
  } catch { /* private mode — non-fatal */ }
}

export function bindSessionEmployee(sessionId: string, binding: EmployeeBinding) {
  sessionEmployeeBindings.set(sessionId, binding);
  persistEmployeeBindings();
}

export function unbindSessionEmployee(sessionId: string) {
  sessionEmployeeBindings.delete(sessionId);
  persistEmployeeBindings();
}

/// drafts spawn under a provisional client uuid, then adopt pi's real uuid at
/// first turn — the binding must travel with the adoption or the persona is
/// silently orphaned on the dead key (chip vanishes, respawns lose the prompt)
export function rekeySessionEmployeeBinding(oldId: string, newId: string) {
  const b = sessionEmployeeBindings.get(oldId);
  if (!b || oldId === newId) return;
  sessionEmployeeBindings.delete(oldId);
  sessionEmployeeBindings.set(newId, b);
  persistEmployeeBindings();
}

// ---- splash ----

export const splashPhaseAtom = atom<"enter" | "brand" | "exit" | "done">("enter");

// ---- sidebar workspace tabs ----
// active = living sessions + history below a divider
// grouped by expert team; chats = the workspace folder tree.

export type { SidebarTabId } from "./uiState";
function localStore() {
	try {
		return typeof localStorage === "undefined" ? null : localStorage;
	} catch {
		return null;
	}
}
const sidebarTabBase = atom<SidebarTabId>(readSidebarTab(localStore()));
/** Last selected sidebar segment survives restarts; never resets to messages by default. */
export const sidebarTabAtom = atom(
	(get) => get(sidebarTabBase),
	(_get, set, next: SidebarTabId) => set(sidebarTabBase, writeSidebarTab(localStore(), next)),
);


// ---- theme ----
// settings.theme already exists in the backend store ("dark" default) — the
// atom layer derives + persists, App syncs document.documentElement.dataset.theme.

export const pinnedRoomsAtom = atomWithStorage<string[]>("apix.ui.pinnedRooms", [], undefined, {getOnInit:true});
const systemLight = atom(typeof matchMedia !== 'undefined' && matchMedia('(prefers-color-scheme: light)').matches);
systemLight.onMount = set => {
  const query=matchMedia('(prefers-color-scheme: light)');
  const update=()=>set(query.matches);
  update();query.addEventListener('change',update);
  return ()=>query.removeEventListener('change',update);
};
export const themeAtom = atom(
  (get) => (get(settingsAtom)?.theme === "light" || (get(settingsAtom)?.theme==='system' && get(systemLight)) ? "light" : "dark"),
  (get, set, next: "dark" | "light") => {
    const cur = get(settingsAtom);
    if (!cur) return;
    void set(updateSettingsAtom, { theme: next }).catch(() => set(toastAtom, "Theme update failed"));
  },
);

// ---- security approval queue ----
// Listener registration lives at module scope, NOT in React lifecycle — StrictMode
// double-mount races (mount→cleanup→remount) silently killed the effect-bound
// listener while the raw mechanism was fine all along (proven live 2026-11-30).
// The atom is the single source of truth; components only render and answer.

export interface SecurityAsk {
  sessionId: string;
  askId: string;
  tool: string;
  detail: string;
  level: string;
}

export const securityAsksAtom = atom<SecurityAsk[]>([]);

// registration guard: vite HMR re-evaluates modules — without the global key the
// listener would duplicate on every hot swap
const REG_KEY = "__apixSecurityListenerRegistered";
if (!(globalThis as Record<string, unknown>)[REG_KEY]) {
  (globalThis as Record<string, unknown>)[REG_KEY] = true;
  void import("@tauri-apps/api/event").then(({ listen }) => {
    void listen<SecurityAsk>("pihost://security-ask", (e) => {
      securityStoreSet((prev) => (prev.some((a) => a.askId === e.payload.askId) ? prev : [...prev, e.payload]));
    });
    void listen<{ askId: string }>("pihost://security-ask-expired", (e) => {
      securityStoreSet((prev) => prev.filter((a) => a.askId !== e.payload.askId));
    });
  });
}

// jotai's default store — atoms write through here outside React rendering
import { getDefaultStore } from "jotai";
const securityStoreSet = (fn: (prev: SecurityAsk[]) => SecurityAsk[]) => {
  const store = getDefaultStore();
  store.set(securityAsksAtom, fn(store.get(securityAsksAtom)));
};

// ---- session activity — the tree's living pulse ----
// Per-session working state derived from the pi-host event stream, registered
// at module scope (same StrictMode-immune pattern as the security queue).
// The sidebar tree reads this to show which sessions are streaming RIGHT NOW —
// 活动状态沉进会话树，操作者不打开会话也能看到谁在干活
// without opening each session.

export const sessionActivityAtom = atom<Record<string, true>>({});

const ACTIVITY_REG_KEY = "__apixActivityListenerRegistered";
if (!(globalThis as Record<string, unknown>)[ACTIVITY_REG_KEY]) {
  (globalThis as Record<string, unknown>)[ACTIVITY_REG_KEY] = true;
  void import("@tauri-apps/api/event").then(({ listen }) => {
    void listen<{ type?: string; sessionId?: string; payload?: { type?: string } }>("pihost://event", (e) => {
      if (e.payload?.type === "host_exited") {
        getDefaultStore().set(sessionActivityAtom, {});
        getDefaultStore().set(securityAsksAtom, []);
        // Never let an old idle probe drain the next item into a replacement runtime.
        for (const queue of queueAtoms.values()) {
          if (getDefaultStore().get(queue).length) getDefaultStore().set(queue, items => items.map(item => ({ ...item, held: true })));
        }
        return;
      }
      const sessionId = e.payload?.sessionId;
      const type = e.payload?.payload?.type;
      if (!sessionId || !type) return;
      const store = getDefaultStore();
      const previous = !!store.get(sessionActivityAtom)[sessionId];
      if (sessionActivity(previous, type)) {
        if (!previous) store.set(sessionActivityAtom, (prev) => ({ ...prev, [sessionId]: true }));
      } else if (previous) {
        store.set(sessionActivityAtom, (prev) => {
          if (!prev[sessionId]) return prev;
          const next = { ...prev };
          delete next[sessionId];
          return next;
        });
      }
    });
  });
}

// ---- mid-turn message queue ----
// Client-side intent queue (NOT pi's native queue — pi's clearQueue is
// batch-only and its queue_update events carry no images, so per-item
// edit/cancel/insert would all be impossible). queuePersistence subscribes
// per ordinary session. Restored entries require explicit manual review.

export interface QueuedMessage {
  held?: boolean;
  sending?: boolean;
  id: string;
  text: string;
  images: { id: string; data: string; mimeType: string; preview: string }[];
  pastes?: { id: string; path: string; chars: number; lines: number; bytes: number; preview: string; content: string }[];
  createdAt: number;
}

// atomFamily is gone from jotai v3's utils — the pattern is six lines anyway:
// one atom per key, memoized.
const queueAtoms = new Map<string, ReturnType<typeof atom<QueuedMessage[]>>>();
/** Exit confirmation must include queues belonging to closed/background tabs. */
export function queuedMessageCounts(){
  const store=getDefaultStore();
  return Array.from(queueAtoms.values(),queue=>store.get(queue).length);
}
export function messageQueueFamily(sessionId: string) {
  let a = queueAtoms.get(sessionId);
  if (!a) {
    a = atom<QueuedMessage[]>([]);
    queueAtoms.set(sessionId, a);
  }
  return a;
}

/** 数字员工数据版本号：主进程 company://changed 事件到达即自增，页面据此重取 */
export const companyRevisionAtom = atom(0);
export const arsenalRevisionAtom = atom(0);
export const pendingMemoriesAtom = atom<import("./company").PendingMemory[]>([]);
export const pendingErrorAtom = atom("");
export const inboxRevisionAtom = atom(0);
export type EmployeeTodo = { id:string; title:string; done:boolean };
export const employeeTodosAtom = atomWithStorage<Record<string, EmployeeTodo[]>>("apix.staff.todos.v1", {});
export const selectedEmployeeAtom = atom<string | null>(null);
export const draftAudiencesAtom = atom<Record<string, string>>({});
export const roomDraftsAtom = atom<Record<string, string>>({});
export const pictureDraftsAtom = atom<Record<string, {reader:string;data:string}>>({});
/** Exit guard needs draft presence, never the contents of ordinary conversations. */
export const ordinaryDraftsAtom = atom<Record<string, true>>({});
export const companyActionAtom = atom<"group" | "dm" | null>(null);
export const companyAsksAtom = atom(get => get(securityAsksAtom).filter(a => a.sessionId.startsWith("company-")));

/// 员工名单版本 —— 只随「员工变更」推进。
/// 复用 companyRevisionAtom 会让每条消息/每轮对话都触发一次员工重取（IPC 风暴），
/// 而员工缓存只在增删改员工时才需要刷新。
export const employeesRevisionAtom = atom(0);
/** 当前打开的房间（null = 没进房间） */
const currentRoomBase = atom<string | null>(readCurrentRoomId(localStore()));
/** 当前打开的房间持久化，重启后回到同一会话而不是空白页。 */
export const currentRoomIdAtom = atom(
	(get) => get(currentRoomBase),
	(_get, set, next: string | null) => set(currentRoomBase, writeCurrentRoomId(localStore(), next)),
);
/** 最近打开的员工会话，供标题栏下拉菜单切换。 */
export const openRoomIdsAtom = atomWithStorage<string[]>("apix.ui.openRoomIds", [], undefined, { getOnInit: true });
