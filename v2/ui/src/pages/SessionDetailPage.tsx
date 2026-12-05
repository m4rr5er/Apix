// SessionDetailPage — the pi interaction surface. Highest-risk integration in v2:
// pi-host event stream rendered live for the first time.
//
// Design discipline: this is a developer console, not a consumer chat app —
// document-style timeline (left-aligned, full-width), role labels small and quiet,
// accent color only on the user marker + working pulse. No bubbles, no avatars.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Streamdown, defaultUrlTransform } from "streamdown";
import { code } from "@streamdown/code";
import { useAtom, useAtomValue, useSetAtom } from "jotai";
import { loadSessionsAtom, messageQueueFamily, openSessionAtom, openSessionInTabsAtom, patchOpenSessionAtom, projectsAtom, sessionAgentBindings, setDraftCwdAtom, settingsAtom, themeAtom, toastAtom, type QueuedMessage, type TimelineEntry } from "../atoms";
import { bridge, onPiHostEvent, type AgentProfile, type FetchedModel, type SessionModelState } from "../bridge";
import { MIcon } from "../components/MIcon";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { ComposerImageDeck, type DeckImage } from "../components/ComposerImageDeck";
import { PasteChips, type PasteChipData } from "../components/PasteChips";
import { ThinkingControl } from "../components/ThinkingControl";
import { composerThinkingLevels } from "../components/settings/lib/thinkingLevels";
import { FileDrawer } from "./FileDrawer";
import { FileChip, linkAsFilePath, textAsFilePath, fileBaseName, fileChipMenuItems } from "../components/FileChip";
import { getToolPhrase } from "./toolPhrase";
import { toolDiffTarget } from "./toolDiff";
import { toolIcon, skillIcon } from "./toolIcons";
import { NewChatBackdrop } from "../components/backdrops";
import { ContextMenu, useContextMenuState } from "../components/ContextMenu";
import apixWhitePng from "../assets/apix-white.png";
import apixBluePng from "../assets/apix-blue.png";
import { SessionRail, type RailTurn } from "../components/SessionRail";
import { QueueStrip } from "../components/QueueStrip";

let keyCounter = 0;
const nextKey = () => ++keyCounter;

// Per-session composer drafts — switching tabs must not destroy half-written
// thoughts (v1 law). Module-level map keyed by session id; the component
// restores on mount and persists on unmount/session-change.
const sessionDrafts = new Map<string, string>();

const MODEL_STORAGE_KEY = "apix.model";
const THINKING_STORAGE_KEY = "apix.thinking";

function readModelPref(): string {
  try {
    return localStorage.getItem(MODEL_STORAGE_KEY) ?? "";
  } catch {
    return "";
  }
}

function readThinkingPref(): string {
  try {
    return localStorage.getItem(THINKING_STORAGE_KEY) ?? "";
  } catch {
    return "";
  }
}

interface PoolEntry {
  /** full reference `provider/model-id` — what pi resolves */
  key: string;
  provider: string;
  /** bare model id without the provider prefix — display inside the cascade */
  id: string;
  /** thinking levels this model accepts; empty = not a reasoning model */
  levels: string[];
  /** qoder enterprise billing multiplier — shown in the cascade meta line */
  priceFactor?: number;
  contextWindow?: number;
}

export function SessionDetailPage() {
  const [openSession, setOpenSession] = useAtom(openSessionAtom);
  const theme = useAtomValue(themeAtom);
  const projects = useAtomValue(projectsAtom);
  const setProjects = useSetAtom(projectsAtom);
  const settings = useAtomValue(settingsAtom);
  const setDraftCwd = useSetAtom(setDraftCwdAtom);
  const patchOpenSession = useSetAtom(patchOpenSessionAtom);
  const rescanSessions = useSetAtom(loadSessionsAtom);
  // composer controls: model pref is localStorage-backed but reactive here so
  // the picker label repaints instantly; workspace retargets the virtual draft
  const [modelPref, setModelPref] = useState(readModelPref);
  const [thinkingPref, setThinkingPref] = useState(readThinkingPref);
  const [runtime, setRuntime] = useState<SessionModelState | null>(null);
  const [switchingTo, setSwitchingTo] = useState<string | null>(null);
  const notify = useSetAtom(toastAtom);
  const modelRevision = useRef(0);
  const [openMenu, setOpenMenu] = useState<"workspace" | "model" | "thinking" | "plus" | "mode" | "phrases" | null>(null);
  // security mode — the gate resolves defaultLevelId from the shared policy
  // snapshot and hot-reloads it within 2s, so switching here is live for every
  // session without restart
  const [secLevel, setSecLevel] = useState<string>("standard");
  const [secLevels, setSecLevels] = useState<{ id: string; name: string; description: string }[]>([]);
  // + menu payloads: skills insert as /tokens, an agent persona becomes the
  // spawn-time system prompt (pi_spawn_session already carries the channel)
  const [arsenalSkills, setArsenalSkills] = useState<{ name: string; description?: string }[]>([]);
  const [agentList, setAgentList] = useState<AgentProfile[]>([]);
  const [activeAgentId, setActiveAgentId] = useState<string>(() => localStorage.getItem("apix.agent") ?? "");
  // quick phrases — operator-authored snippets inserted at the caret
  const [phrases, setPhrases] = useState<string[]>(() => {
    try { return JSON.parse(localStorage.getItem("apix.phrases") ?? "[]"); } catch { return []; }
  });
  const [phraseDraft, setPhraseDraft] = useState("");
  const [phraseConfirmIdx, setPhraseConfirmIdx] = useState<number | null>(null);
  // workspace creation inline form inside the workspace menu
  const [plusSection, setPlusSection] = useState<null | "skills" | "agents">(null);
  // model pool — flattened provider/id entries from pi's own config files
  // (qoder cache fast path + models.json), hidden entries filtered out.
  // Cheap backend file reads, so refresh on every menu open: what you see
  // in the picker is what settings last wrote, no stale hardcoded list.
  const [poolEntries, setPoolEntries] = useState<PoolEntry[]>([]);
  const [modelPoolLoaded, setModelPoolLoaded] = useState(false);
  const [cascadeProvider, setCascadeProvider] = useState<string | null>(null);
  const hiddenModelsRef = useRef<string[]>([]);
  hiddenModelsRef.current = settings?.hidden_models ?? [];
  const refreshModelPool = useCallback(() => {
    bridge.providersList().then((snap) => {
      const hidden = new Set(hiddenModelsRef.current);
      const out: PoolEntry[] = [];
      const push = (provider: string, m: FetchedModel, override?: Record<string, unknown>) => {
        const key = `${provider}/${m.id}`;
        if (hidden.has(key) || out.some((e) => e.key === key)) return;
        out.push({ key, provider, id: m.id, levels: composerThinkingLevels(m, override),
          priceFactor: m.priceFactor, contextWindow: m.contextWindow });
      };
      if (snap.qoder.configured) for (const m of snap.qoder.models) push("qoder", m);
      for (const p of snap.providers) {
        for (const m of p.models) push(p.name, m, p.modelOverrides?.[m.id]);
      }
      setPoolEntries(out);
      setModelPoolLoaded(true);
    }).catch(() => {});
  }, []);
  useEffect(() => {
    refreshModelPool();
  }, [refreshModelPool]);

  // security mode + arsenal payloads — lazy-loaded on first menu use; cheap
  // file reads behind both commands, but no reason to pay them at page mount
  useEffect(() => {
    bridge.securityGetLevel().then((r) => { setSecLevel(r.level); setSecLevels(r.levels); }).catch(() => {});
  }, []);

  useEffect(() => {
    if (openMenu === "mode") {
      bridge.securityGetLevel().then((r) => { setSecLevel(r.level); setSecLevels(r.levels); }).catch(() => {});
    }
    if (openMenu === "plus") {
      bridge.arsenalScan().then((r) => setArsenalSkills(r.skills as never)).catch(() => {});
      bridge.agentProfilesList().then((r) => setAgentList(r.agents)).catch(() => {});
    }
  }, [openMenu]);

  const persistPhrases = useCallback((next: string[]) => {
    setPhrases(next);
    localStorage.setItem("apix.phrases", JSON.stringify(next));
  }, []);

  const createWorkspace = useCallback(async () => {
    try {
      const picked = await bridge.pickFolder();
      if (!picked) return;
      await bridge.projectsAdd(picked);
      const projs = await bridge.projectsList();
      setProjects(projs);
      void retargetWorkspace(picked);
    } catch {
      /* picker cancel and add failures both land silent */
    }
  }, []);

  useEffect(() => {
    if (!openMenu) return;
    const onDown = (e: MouseEvent) => {
      const el = e.target as HTMLElement;
      if (el.closest(".composer-menu") || el.closest(".composer-picker")) return;
      setOpenMenu(null);
    };
    document.addEventListener("mousedown", onDown, true);
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpenMenu(null); };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown, true);
      document.removeEventListener("keydown", onKey);
    };
  }, [openMenu]);
  const [entries, setEntries] = useState<TimelineEntry[]>([]);
  // process-group open-state overrides, keyed by the group's first entry key.
  // absent = follow the default lifecycle (live rows open, settled rows fold);
  // present = the user's explicit tap wins over the lifecycle
  const [groupOverrides, setGroupOverrides] = useState<Record<number, boolean>>({});
  const [working, setWorking] = useState(false);
  // ---- send-retry status (pi-host timeout state machine, #11) -------------
  // phases ride the pihost://event channel as payload.type "send_status" from
  // the Rust retry loop in ipc.rs pi_prompt. the strip is inline above the
  // composer — a session-scoped critical state, too important for a toast.
  const [sendStatus, setSendStatus] = useState<{
    phase: "timeout_detected" | "retrying" | "reconciled" | "success" | "failed" | "cancelled";
    attempt?: number;
    maxAttempts?: number;
    since: number;
  } | null>(null);
  const [sendTick, setSendTick] = useState(0);
  useEffect(() => {
    if (!sendStatus || (sendStatus.phase !== "timeout_detected" && sendStatus.phase !== "retrying")) return;
    const t = setInterval(() => setSendTick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [sendStatus]);
  const [enhancing, setEnhancing] = useState(false);
  const [draft, setDraft] = useState("");

  /// Programmatic edits must go through the browser's native edit pipeline
  /// (execCommand "insertText") so they land on the undo stack — Ctrl+Z has
  /// to undo a phrase insertion just like typed text. The API is deprecated
  /// on paper but is the only one that registers undoable textarea edits;
  /// Chromium/WebView2 supports it. The input event it fires flows through
  /// React onChange, keeping state in sync without clobbering. Manual string
  /// surgery remains as the fallback for environments that refuse.
  const nativeInsert = useCallback((text: string, start: number, end: number): boolean => {
    const ta = composerRef.current;
    if (!ta) return false;
    ta.focus();
    ta.setSelectionRange(start, end);
    try {
      return document.execCommand("insertText", false, text);
    } catch {
      return false;
    }
  }, []);

  /// insert text at the caret — undoable, caret lands right after the snippet
  const insertAtCaret = useCallback((snippet: string) => {
    const ta = composerRef.current;
    if (!ta) { setDraft((d) => d + snippet); return; }
    const start = ta.selectionStart ?? draft.length;
    const end = ta.selectionEnd ?? draft.length;
    if (nativeInsert(snippet, start, end)) return;
    const next = draft.slice(0, start) + snippet + draft.slice(end);
    setDraft(next);
    requestAnimationFrame(() => {
      ta.focus();
      const pos = start + snippet.length;
      ta.setSelectionRange(pos, pos);
    });
  }, [draft, nativeInsert]);

  const [loadState, setLoadState] = useState<"loading" | "ready" | "error">("loading");
  const [errorText, setErrorText] = useState("");
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [images, setImages] = useState<DeckImage[]>([]);
  // transcribed long pastes — the composer's second attachment species.
  // content travels in memory (we wrote the file, no re-read needed); the
  // file on disk is the >100KB fallback target + crash insurance.
  const [pasteChips, setPasteChips] = useState<PasteChipData[]>([]);
  const [stats, setStats] = useState<{ tokens?: { input: number; output: number; cacheRead: number; cacheWrite?: number; total: number }; cost?: number; userMessages?: number; assistantMessages?: number; contextUsage?: { tokens: number | null; contextWindow: number };
    composition?: { system: number; tools: number; conversation: number; at: number };
    hitRateSnapshots?: number; latestHitRate?: number | null; avgHitRate?: number } | null>(null);
  const [slashItems, setSlashItems] = useState<{ label: string; detail: string; insert: string }[] | null>(null);
  const [slashIndex, setSlashIndex] = useState(0);
  // @ file mention: token-boundary autocomplete anywhere in the draft. The wire
  // format IS the display format (@path plain text) — pi and the model both
  // understand the convention, so insertion needs nothing beyond correct tokens.
  const [mentionItems, setMentionItems] = useState<{ label: string; insert: string; isDir: boolean }[] | null>(null);
  const [mentionIndex, setMentionIndex] = useState(0);
  const [fileIndex, setFileIndex] = useState<string[] | null>(null);
  const mentionTokenRef = useRef<{ start: number; end: number } | null>(null);
  const backdropRef = useRef<HTMLDivElement>(null);
const [tlMenu, openTlMenu] = useContextMenuState();
    const timelineEndRef = useRef<HTMLDivElement>(null);
  const timelineRef = useRef<HTMLDivElement>(null);
  const fabRef = useRef<HTMLButtonElement>(null);
  // scroll telemetry as pure DOM mutation: the fab's visibility is a class
  // toggle, never react state — the state-driven version re-rendered the
  // entire markdown timeline on the first scroll-up frame, a fixed hitch
  // baked into every scroll gesture
  const measureScroll = useCallback(() => {
    const el = timelineRef.current;
    const fab = fabRef.current;
    if (!el || !fab) return;
    const down = el.scrollHeight - el.scrollTop - el.clientHeight > 48;
    fab.classList.toggle("is-visible", down);
  }, []);
  useEffect(() => {
    measureScroll();
  }, [entries.length, measureScroll]);

  const scrollToEndSmooth = useCallback(() => {
    timelineRef.current?.scrollTo({ top: timelineRef.current.scrollHeight, behavior: "smooth" });
  }, []);
  const spawnedRef = useRef(false);
  const modelUpdates = useRef<Promise<void>>(Promise.resolve());
  const composerRef = useRef<HTMLTextAreaElement>(null);
  /// per-turn wall clock: thinking time measured by content-part transition
  /// (first thinking part -> first text part), total by turn_start -> end
  const turnClockRef = useRef({ start: 0, thinkingStart: 0, thinkingMs: 0 });
  const abortPendingRef = useRef(false);
  const displayModelRef = useRef("");
  const levelRef = useRef("");
  const session = openSession;

  // Retarget the draft's workspace. The runtime was eagerly spawned with the
  // ORIGINAL cwd and its planned session file is baked into the adopted path —
  // a bare cwd write would be a lie: the first message would land in the old
  // workspace regardless. Virgin drafts hold zero conversation, so the honest
  // move is cheap: destroy the runtime, re-provisional the identity (fresh
  // client uuid, cleared path), and let the load effect respawn+adopt under
  // the new cwd. Composer text travels to the new identity by hand.
  const retargetWorkspace = useCallback(
    async (cwd: string) => {
      if (!session) return;
      if (session.cwd === cwd) { setOpenMenu(null); return; }
      const newId = crypto.randomUUID();
      const text = draftRef.current;
      try {
        await bridge.piDestroySession(session.id);
      } catch {
        /* never spawned or already gone — both fine for a virgin draft */
      }
      if (text) sessionDrafts.set(newId, text);
      patchOpenSession({ id: newId, path: "", cwd, virgin: true });
      setOpenMenu(null);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [session, patchOpenSession],
  );
  const sessionId = session?.id;

  // mid-turn intent queue — see atoms.ts messageQueueFamily. keyed by session
  // so parallel sessions never cross-talk and tab switches lose nothing.
  const [queue, setQueue] = useAtom(messageQueueFamily(sessionId ?? "∅"));

  // prompt-history recall (pi cli parity) — the history source is the session's
  // own user entries: what you said HERE is what you want to re-say here, the
  // data is already alive in state (reload-complete, restart-immortal), and it
  // grows by itself with every send — no ledger anywhere. newest first,
  // consecutive dupes folded, cap 100 — pi's own discipline.
  const userHistory = useMemo(() => {
    const texts: string[] = [];
    for (let i = entries.length - 1; i >= 0 && texts.length < 100; i--) {
      const e = entries[i];
      if (e.role !== "user" || !e.text) continue;
      // the echo suffix was never typed by the user — recalling it would put
      // a dead "[N 张图片]" string in the composer where images cannot follow
      const clean = e.text.replace(/\n\[\d+ 张图片\]$/, "");
      if (!clean || texts[texts.length - 1] === clean) continue;
      texts.push(clean);
    }
    return texts;
  }, [entries]);
  // browse state: -1 = not browsing. the stash makes recall lossless — the
  // draft you were writing comes back exactly as you left it when you arrow
  // back down past the newest entry.
  const [historyIndex, setHistoryIndex] = useState(-1);
  const savedDraftRef = useRef<{ text: string; pos: number } | null>(null);
  // editing any recalled text exits browse mode (pi/v1 same) — otherwise the
  // next arrow would silently replace your edit with another history entry
  useEffect(() => {
    if (historyIndex >= 0 && draft !== userHistory[historyIndex]) setHistoryIndex(-1);
  }, [draft, historyIndex, userHistory]);

  // draft preservation: restore the draft this session was carrying when the
  // operator last switched away; persist on departure. draftRef mirrors state
  // so the cleanup closure never writes a stale value.
  const draftRef = useRef(draft);
  draftRef.current = draft;
  useEffect(() => {
    if (!sessionId) return;
    const saved = sessionDrafts.get(sessionId);
    if (saved) setDraft(saved);
    return () => {
      if (draftRef.current) {
        sessionDrafts.set(sessionId, draftRef.current);
      } else {
        sessionDrafts.delete(sessionId);
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId]);

  // shift-enter-send: Enter newlines, Shift+Enter sends. enter-send: inverse.
  // ctrl/meta participate in neither — the domain collapsed to shift after
  // ctrl's IME composing hazards retired it. reads off the LIVE settings atom
  // (mount-once bridge reads left the composer permanently deaf to changes
  // made in the settings modal — spec assumed linkage that never existed).
  const sendShortcut = settings?.send_shortcut ?? "enter-send";
  const shiftSends = sendShortcut === "shift-enter-send";

  // slash-command discovery: skills and prompt templates pi expands natively —
  // the composer only needs the name list; pi does the expansion at prompt time
  const [arsenal, setArsenal] = useState<{ skills: { dirName: string; name: string; description: string; enabled: boolean }[]; prompts: { name: string }[] } | null>(null);
  useEffect(() => {
    if (!draft.startsWith("/") || arsenal) return;
    let cancelled = false;
    void bridge.arsenalScan().then((scan) => {
      if (!cancelled) setArsenal(scan as never);
    }).catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [draft, arsenal]);

  useEffect(() => {
    if (!draft.startsWith("/") || draft.includes("\n") || draft.includes(" ")) {
      setSlashItems(null);
      return;
    }
    if (!arsenal) return;
    const query = draft.slice(1).toLowerCase();
    const items: { label: string; detail: string; insert: string }[] = [];
    for (const sk of arsenal.skills) {
      if (!sk.enabled) continue;
      const token = "skill:" + sk.dirName;
      if (token.toLowerCase().includes(query) || sk.name.toLowerCase().includes(query)) {
        items.push({ label: "/" + token, detail: sk.description || sk.name, insert: "/" + token + " " });
      }
    }
    for (const pr of arsenal.prompts) {
      if (pr.name.toLowerCase().includes(query)) {
        items.push({ label: "/" + pr.name, detail: "提示词模板", insert: "/" + pr.name + " " });
      }
    }
    const capped = items.slice(0, 8);
    setSlashItems(capped.length ? capped : null);
    setSlashIndex(0);
  }, [draft, arsenal]);

  // @ mention: lazy-load the project file index once the first @ appears.
  // Workspace retargets invalidate the index — the picker can rehome the
  // draft mid-composition and the mention index must follow the new root.
  useEffect(() => {
    setFileIndex(null);
  }, [session?.cwd]);
  useEffect(() => {
    if (!draft.includes("@") || fileIndex || !session?.cwd) return;
    let cancelled = false;
    void bridge.filesMentionIndex(session.cwd).then((paths) => {
      if (!cancelled) setFileIndex(paths);
    }).catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [draft, fileIndex, session?.cwd]);

  // token extraction: scan backwards from the cursor for the @ boundary —
  // the mention query is everything after @ up to the caret, whitespace-free
  useEffect(() => {
    const el = composerRef.current;
    if (!el || !fileIndex) {
      setMentionItems(null);
      return;
    }
    const caret = el.selectionStart ?? draft.length;
    if (caret !== el.selectionEnd) {
      setMentionItems(null);
      return;
    }
    let start = caret;
    while (start > 0 && !/\s/.test(draft[start - 1])) start -= 1;
    const token = draft.slice(start, caret);
    if (!token.startsWith("@") || token.length < 1 || token.includes("\n")) {
      mentionTokenRef.current = null;
      setMentionItems(null);
      return;
    }
    // slash popup owns the draft when the whole input is a command token
    if (start === 0 && draft.startsWith("/")) {
      mentionTokenRef.current = null;
      setMentionItems(null);
      return;
    }
    const query = token.slice(1).toLowerCase();
    mentionTokenRef.current = { start, end: caret };
    const scored: { path: string; score: number }[] = [];
    for (const p of fileIndex) {
      const lower = p.toLowerCase();
      if (!query || lower.includes(query)) {
        // shallow paths and prefix matches rank first — the operator reaches
        // for what they can see, not deep dependency trees
        const depth = p.split("/").length;
        const pos = lower.indexOf(query);
        scored.push({ path: p, score: depth * 10 + (pos < 0 ? 0 : pos) });
      }
    }
    scored.sort((a, b) => a.score - b.score);
    const items = scored.slice(0, 8).map(({ path }) => {
      const isDir = path.endsWith("/");
      const needsQuote = /[\s"]/.test(path);
      const body = needsQuote ? `@"${path.replace(/"/g, '\\"')}"` : `@${path}`;
      return { label: "@" + path, insert: body + (isDir ? "" : " "), isDir };
    });
    setMentionItems(items.length ? items : null);
    setMentionIndex(0);
  }, [draft, fileIndex]);

  const applyMention = (item: { insert: string }) => {
    const range = mentionTokenRef.current;
    if (!range) {
      setMentionItems(null);
      return;
    }
    setMentionItems(null);
    mentionTokenRef.current = null;
    if (nativeInsert(item.insert, range.start, range.end)) return;
    const next = draft.slice(0, range.start) + item.insert + draft.slice(range.end);
    setDraft(next);
    requestAnimationFrame(() => {
      const el = composerRef.current;
      if (el) {
        const pos = range.start + item.insert.length;
        el.focus();
        el.setSelectionRange(pos, pos);
      }
    });
  };



  const scrollToEnd = useCallback(() => {
    timelineEndRef.current?.scrollIntoView({ block: "end" });
  }, []);

  // pin semantics: the timeline auto-scrolls on new content ONLY while the user
  // is pinned to the bottom. scrolling up unpins — the stream must never yank
  // them away from what they are reading — scrolling back down re-pins. The
  // threshold matches the scroll-end fab's 48px so the two never disagree.
  const pinnedRef = useRef(true);
  useEffect(() => {
    const el = timelineRef.current;
    if (!el) return;
    const onScroll = () => {
      pinnedRef.current = el.scrollHeight - el.scrollTop - el.clientHeight <= 48;
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => el.removeEventListener("scroll", onScroll);
  }, []);
  const scrollToEndIfPinned = useCallback(() => {
    if (pinnedRef.current) timelineEndRef.current?.scrollIntoView({ block: "end" });
  }, []);

// sidecar persistence: thinking durations are OUR annotation, captured once
  // at settle time and written through — reloaded sessions read them back from
  // the sidecar instead of guessing. keyed by content hash, immune to ordering
  const persistedThinkRef = useRef<Set<number>>(new Set());
  useEffect(() => {
    if (!session?.path) return;
    const batch: [string, number][] = [];
    for (const e of entries) {
      if (e.role !== "thinking" || e.streaming || !e.thinkMs || persistedThinkRef.current.has(e.key)) continue;
      persistedThinkRef.current.add(e.key);
      batch.push([fnv1aHex(e.text), e.thinkMs]);
    }
    if (batch.length > 0) {
      void bridge.thinkingDurationsWrite(session.path, batch).catch(() => {});
    }
  }, [entries, session]);

  useEffect(() => {
    if (!session) return;
    let cancelled = false;
    spawnedRef.current = false;
    setSwitchingTo(null);
    setRuntime(null);
    setOpenMenu(null);
    setGroupOverrides({});
    void (async () => {
      try {
        // Draft sessions have no file yet — empty path means spawn fresh, no history.
        const history = await (session.path ? bridge.sessionsReadHistory(session.path, 2000) : []);
        if (cancelled) return;
        setEntries(
          history.flatMap((h): import("../atoms").TimelineEntry[] => {
            if (h.kind === "message") {
              // assistant rows carry the file's own turn record — the meta strip
              // renders identically for live and reloaded sessions, which is the
              // persistence requirement: the jsonl IS the clock.
              const meta =
                h.role === "assistant" && (h.model || h.provider)
                  ? {
                      model: [h.provider, h.model].filter(Boolean).join("/"),
                      level: h.level,
                      durationMs: h.duration_ms,
                      endedAt: h.timestamp ? new Date(h.timestamp).getTime() : undefined,
                    }
                  : undefined;
              return [{ key: nextKey(), role: h.role as "user" | "assistant", text: h.text, entryId: h.entry_id, ts: h.timestamp, meta }];
            }
            if (h.kind === "aborted") {
              return [{ key: nextKey(), role: "aborted", text: "" }];
            }
            if (h.kind === "thinking") {
              return [{ key: nextKey(), role: "thinking", text: h.text, thinkMs: h.duration_ms }];
            }
            return [
              {
                key: nextKey(),
                role: "tool",
                text: "",
                tool: {
                  id: h.id,
                  name: h.name,
                  summary: h.summary,
                  args: h.args as Record<string, unknown> | undefined,
                  result_text: h.result_text,
                  is_error: h.is_error,
                  duration_ms: h.duration_ms,
                  has_image: (h as { has_image?: boolean }).has_image,
                },
              },
            ];
          }),
        );
        setLoadState("ready");
        // Resume the live session in pi-host so prompts continue its memory;
        // drafts (empty path) spawn fresh — pi creates the file on first turn.
        // Failure here degrades to read-only history — honest, not fatal.
        try {
          const model = readModelPref();
          const level = readThinkingPref();
          let state = await bridge.piSpawnSession(session.id, session.cwd, session.path || undefined, model || undefined, sessionAgentBindings.get(session.id)?.systemPrompt, level || undefined).catch((err: unknown) => {
            // A tab can outlive its view. Read the existing runtime instead of
            // replacing its model with another tab's last-used preference.
            if (String(err).includes("session already exists:")) return bridge.piGetState(session.id);
            throw err;
          });
          if (cancelled) return;
          // identity adoption: a draft spawns under a provisional client uuid,
          // but pi assigns the file's real uuid at creation. adopt it now —
          // before the first turn — so scan identity == runtime identity and
          // the sidebar entry IS this tab (no duplicates, no split brain).
          const piId = (state as { piSessionId?: string }).piSessionId;
          const piFile = (state as { sessionFile?: string }).sessionFile;
          if (!session.path && piId && piId !== session.id) {
            try {
              await bridge.piRekeySession(session.id, piId);
              if (!cancelled) patchOpenSession({ id: piId, path: piFile || session.path });
            } catch {
              /* adoption failure is cosmetic — the provisional identity still works */
            }
          }
          // The operator may pick a model while pi is still starting.
          const latest = readModelPref();
          const revision = modelRevision.current;
          spawnedRef.current = true;
          if (latest && (latest !== model || readThinkingPref() !== level)) {
            const update = bridge.piSetModel(session.id, latest, readThinkingPref() || undefined);
            modelUpdates.current = update.then(() => {}, () => {});
            state = await update;
          }
          if (!cancelled && revision === modelRevision.current) setRuntime(state);
        } catch {
          /* read-only degrade */
        }
      } catch (e) {
        if (!cancelled) {
          setLoadState("error");
          setErrorText(String(e));
        }
      }
    })();
    return () => {
      cancelled = true;
      modelRevision.current++;
    };
  }, [session]);

  // Live event stream — the heart of the page.
  useEffect(() => {
    if (!session) return;
    return onPiHostEvent((event) => {
      if (event.sessionId !== session.id || !event.payload) return;
      const p = event.payload as Record<string, unknown>;
      const type = p.type as string;
      if (type === "send_status") {
        // rust retry loop lifecycle — see ipc.rs pi_prompt. success/reconciled
        // fade on a timer (recovery needs no monument); failed persists until
        // the user acts on it.
        const phase = p.phase as "timeout_detected" | "retrying" | "reconciled" | "success" | "failed" | "cancelled";
        if (phase === "cancelled") {
          // user's stop intent reached the retry loop — clear quietly, the
          // abort itself is already visible in the timeline. no strip needed.
          setSendStatus(null);
          return;
        }
        setSendStatus((prev) => ({
          phase,
          attempt: typeof p.attempt === "number" ? p.attempt : undefined,
          maxAttempts: typeof p.maxAttempts === "number" ? p.maxAttempts : undefined,
          since: prev?.since ?? Date.now(),
        }));
        if (phase === "success" || phase === "reconciled") {
          setTimeout(() => setSendStatus((cur) => (cur && (cur.phase === "success" || cur.phase === "reconciled") ? null : cur)), 2400);
        }
        return;
      }
      if (type === "turn_start") {
        setWorking(true);
        turnClockRef.current = { start: Date.now(), thinkingStart: 0, thinkingMs: 0 };
      } else if (type === "message_start" || type === "message_update") {
        // pi emits message events for ALL roles — only assistant text streams.
        const role = (p.message as Record<string, unknown> | undefined)?.role;
        if (role !== "assistant") return;
        // thinking clock: first thinking part opens the stopwatch, the first
        // real text part closes it — the model has started speaking prose
        const clock = turnClockRef.current;
        const parts = ((p.message as Record<string, unknown> | undefined)?.content ?? []) as Record<string, unknown>[];
        if (Array.isArray(parts)) {
          const hasThinking = parts.some((pt) => pt.type === "thinking");
          const hasText = parts.some((pt) => pt.type === "text" && typeof pt.text === "string" && (pt.text as string).length > 0);
          if (hasThinking && !clock.thinkingStart) clock.thinkingStart = Date.now();
          if (hasText && clock.thinkingStart && !clock.thinkingMs) clock.thinkingMs = Date.now() - clock.thinkingStart;
        }
        const thinking = extractThinkingText(p);
        if (thinking) {
          setEntries((prev) => upsertStreamingThinking(prev, thinking));
          scrollToEndIfPinned();
        }
        const text = extractMessageText(p);
        if (text) {
          setEntries((prev) => upsertStreaming(prev, text));
          scrollToEndIfPinned();
        }
      } else if (type === "message_end") {
        const role = (p.message as Record<string, unknown> | undefined)?.role;
        if (role !== "assistant") return;
        // non-streaming providers deliver zero deltas — the message_end frame
        // is the first time ANY content exists. upsert the final thinking
        // before settling so such turns still leave a visible narrative.
        const finalThinking = extractThinkingText(p);
        if (finalThinking) setEntries((prev) => upsertStreamingThinking(prev, finalThinking));
        setEntries((prev) => finalizeThinkingRows(prev));
        const text = extractMessageText(p);
        const clock = turnClockRef.current;
        // provenance must survive a missed turn_start — model/level/timestamp
        // are still facts; only the durations are honestly absent
        // duration authority order: pi's own durationMs rides the message
        // payload and is the ground truth; the local wall clock is only a
        // fallback — and consuming it ZEROES it, so a missed turn_start on
        // the next turn yields honest absence instead of a stale-start lie
        // inflated by the idle gap between turns
        const piMs = (p.message as Record<string, unknown> | undefined)?.durationMs;
        turnClockRef.current = { start: 0, thinkingStart: 0, thinkingMs: 0 };
        setEntries((prev) => finalizeStreaming(prev, text, undefined));
      } else if (type === "turn_end") {
        // turn_end.message is the terminal assistant message — authoritative
        // turn result. stopReason "error" means the model call failed
        // (e.g. 402 insufficient balance): surface honestly, never fake success.
        setWorking(false);
        void rescanSessions();
        const msg = p.message as Record<string, unknown> | undefined;
        const stopReason = msg?.stopReason as string | undefined;
        const errorMessage = msg?.errorMessage as string | undefined;
        // abort detection — the client flag is the primary witness (the abort
        // button is the only in-app trigger); the event's structured fields
        // confirm it AND catch version-drifted error-form aborts. copy alone
        // never convicts: "aborted" inside errorMessage only counts when
        // stopReason structurally agrees, so genuine errors stay errors.
        const isAbort =
          abortPendingRef.current || stopReason === "aborted" || (stopReason === "error" && (errorMessage ?? "").includes("aborted"));
        abortPendingRef.current = false;
        if (!isAbort && stopReason === "error") {
          const errText = errorMessage ?? "模型调用失败";
          setEntries((prev) => [...finalizeStreaming(finalizeThinkingRows(prev), null), { key: nextKey(), role: "error", text: errText }]);
        } else {
          // aborted turns carry partial content — the thinking that already
          // streamed stays visible (settled, not pulsing); only empty husks drop
          const finalThinking = extractThinkingText(p);
          if (finalThinking) setEntries((prev) => upsertStreamingThinking(prev, finalThinking));
          const text = extractMessageText(p);
          // the meta strip is the turn's signature, not a per-step receipt —
          // it exists exactly once, here, on the final reply. piMs rides the
          // turn's terminal message; the wall clock is the fallback and both
          // honestly die if neither exists
          const piMs2 = (p.message as Record<string, unknown> | undefined)?.durationMs;
          const clock2 = turnClockRef.current;
          const meta: TimelineEntry["meta"] = {
            model: displayModelRef.current,
            level: levelRef.current,
            durationMs: clock2.start ? Date.now() - clock2.start : typeof piMs2 === "number" ? piMs2 : undefined,
            endedAt: Date.now(),
          };
          setEntries((prev) => {
            const finalized = attachMeta(finalizeStreaming(finalizeThinkingRows(prev), text, meta), meta);
            // the pill is the turn's full stop — partial content above stays
            // exactly as far as it streamed; the marker only states who ended it
            return isAbort ? [...finalized, { key: nextKey(), role: "aborted" as const, text: "" }] : finalized;
          });
          // queue auto-drain — clean completion only. an abort freezes the
          // strip: those intents were written for a turn the user just
          // corrected by force; silently firing them now would compound it.
          if (!isAbort) drainQueueRef.current();
        }
      } else if (type === "tool_execution_start") {
        // live process layer: tool rows appear in real time during the turn
        const toolCallId = p.toolCallId as string | undefined;
        const toolName = (p.toolName as string) ?? "tool";
        const args = (p.args as Record<string, unknown>) ?? {};
        const summary = summarizeToolArgs(toolName, args);
        setEntries((prev) => [
          ...prev,
          {
            key: nextKey(),
            role: "tool",
            text: "",
            tool: { id: toolCallId ?? `live-${nextKey()}`, name: toolName, summary, args, is_error: false, running: true, startMs: Date.now() },
          },
        ]);
        scrollToEndIfPinned();
      } else if (type === "tool_execution_end") {
        const toolCallId = p.toolCallId as string | undefined;
        const isError = (p.isError as boolean) ?? false;
        const resultText = extractToolResultText(p);
        const hasImage = extractToolHasImage(p);
        setEntries((prev) =>
          prev.map((entry) =>
            entry.role === "tool" && entry.tool && entry.tool.id === toolCallId
              ? {
                  ...entry,
                  tool: {
                    ...entry.tool,
                    is_error: isError,
                    has_image: hasImage || entry.tool.has_image,
                    result_text: resultText ?? entry.tool.result_text,
                    running: false,
                    duration_ms:
                      entry.tool.duration_ms ??
                      (typeof p.durationMs === "number" ? (p.durationMs as number) : undefined) ??
                      (entry.tool.startMs ? Date.now() - entry.tool.startMs : undefined),
                    startMs: undefined,
                  },
                }
              : entry,
          ),
        );
      } else if (type === "agent_end") {
        setWorking(false);
      }
    });
  }, [session, scrollToEndIfPinned]);

  useEffect(() => {
    scrollToEndIfPinned();
  }, [entries.length, scrollToEndIfPinned]);

  if (!session) return null;

  const liveModel = runtime?.model && `${runtime.model.provider}/${runtime.model.id}`;
  const displayModel = switchingTo || liveModel || modelPref;
  displayModelRef.current = displayModel || "";
  const currentModel = poolEntries.find((e) => e.key === displayModel);
  const levels = (liveModel === displayModel ? runtime?.levels : undefined) ?? currentModel?.levels ?? [];
  const preferred = (!switchingTo && liveModel === displayModel ? runtime?.thinkingLevel : undefined) ?? thinkingPref;
  const selectedLevel = levels.includes(preferred) ? preferred : levels[0];
  levelRef.current = selectedLevel || "";

  function switchLiveModel(model: string, level?: string) {
    if (!spawnedRef.current || !sessionId) return;
    const revision = ++modelRevision.current;
    setSwitchingTo(model);
    modelUpdates.current = modelUpdates.current.then(async () => {
      if (revision !== modelRevision.current) return;
      try {
        const state = await bridge.piSetModel(sessionId, model, level);
        if (revision === modelRevision.current) setRuntime(state);
      } catch (err) {
        if (revision === modelRevision.current) notify(String(err));
      } finally {
        if (revision === modelRevision.current) setSwitchingTo(null);
      }
    });
  }

  // model pref: persist + repaint + hot-switch a live session in one motion.
  // Without a live session the value simply applies at next spawn (piSpawnSession
  // reads the same localStorage key).
  const applyModelPref = (value: string) => {
    setModelPref(value);
    try {
      localStorage.setItem(MODEL_STORAGE_KEY, value);
    } catch {
      /* private mode — non-fatal */
    }
    const allowed = poolEntries.find((m) => m.key === value)?.levels ?? [];
    const level = allowed.includes(thinkingPref) ? thinkingPref : allowed[0];
    switchLiveModel(value, level);
  };

  // thinking intensity — an operator preference independent of the model choice:
  // switching models keeps the level, switching levels hot-applies on live sessions
  // by re-asserting the current model with the level attached.
  const applyThinkingPref = (level: string) => {
    if (!displayModel || !levels.includes(level)) return;
    setThinkingPref(level);
    try {
      localStorage.setItem(THINKING_STORAGE_KEY, level);
    } catch {
      /* private mode — non-fatal */
    }
    switchLiveModel(displayModel, level);
  };

  // prompt enhance — one-shot completion through pi-host; the rough draft
  // leaves, a sharper one returns. Failure whispers in the error line, the
  // original draft is never destroyed.
  const runEnhance = async () => {
    const text = draftRef.current.trim();
    if (!text || enhancing) return;
    setEnhancing(true);
    try {
      const res = await bridge.piEnhance(text, readModelPref() || undefined);
      if (res?.text?.trim()) {
        const replacement = res.text.trim();
        if (!nativeInsert(replacement, 0, draftRef.current.length)) setDraft(replacement);
      }
      else if (res?.error) setErrorText(`优化失败：${res.error}`);
    } catch (e) {
      setErrorText(`优化失败：${String(e).slice(0, 80)}`);
    } finally {
      setEnhancing(false);
    }
  };

  const sendPinned = () => {
    pinnedRef.current = true;
    timelineEndRef.current?.scrollIntoView({ block: "end" });
  };
  // dispatchNow — the wire path for exactly one message: optimistic echo,
  // working latch, retry-clad prompt. Shared by the composer send and the
  // queue auto-drain; both mean "this text goes NOW".
  // wire/display split for paste transcription: the wire carries the full
  // composed truth (draft + transcribed content), the echo stays compact —
  // draft text + annotation lines, same family as the [N 张图片] note.
  const INLINE_CAP = 100 * 1024;
  const composeWire = (text: string, pastes: PasteChipData[]): string => {
    if (pastes.length === 0) return text;
    const parts = [text];
    for (const p of pastes) {
      if (p.bytes <= INLINE_CAP) parts.push(p.content);
      else parts.push(`[用户粘贴的长文本已存为文件：${p.path} — 请先用 read 工具读取完整内容再回应]`);
    }
    return parts.filter(Boolean).join("\n");
  };
  const pasteNoteLines = (pastes: PasteChipData[]): string =>
    pastes.map((p) => `[📄 粘贴文本 · ${p.chars.toLocaleString()} 字]`).join("\n");

  const buildAttachments = (outgoing: DeckImage[], pastes: PasteChipData[]) => {
    const atts: import("../atoms").BubbleAttachment[] = [];
    for (const img of outgoing) atts.push({ kind: "image", data: img.data, mimeType: img.mimeType });
    for (const p of pastes) atts.push({ kind: "paste", chars: p.chars, lines: p.lines, preview: p.preview, content: p.content });
    return atts.length > 0 ? atts : undefined;
  };

  const dispatchNow = async (text: string, outgoing: DeckImage[], echoNote?: string, attachments?: import("../atoms").BubbleAttachment[]) => {
    // a draft's first send baptizes it: the header stops reading 新会话
    // immediately, the sidebar scan catches up on turn_end
    if (isDraft && text && session && !session.first_user_text) {
      patchOpenSession({ first_user_text: text.slice(0, 120), virgin: false });
    }
    const note = echoNote ?? (outgoing.length > 0 ? `${text}${text ? "\n" : ""}[${outgoing.length} 张图片]` : text);
    setEntries((prev) => [...prev, { key: nextKey(), role: "user", text: note, ts: new Date().toISOString(), attachments }]);
    try {
      setWorking(true);
      const imgs = outgoing.map((img) => ({ data: img.data, mimeType: img.mimeType }));
      try {
        await bridge.piPrompt(session.id, text, imgs);
      } catch (e) {
        // runtime registry is volatile by nature — a host restart forgets every
        // session, and the open-time spawn can lose the race or silently degrade.
        // unknown-session is therefore a RETRYABLE condition, not a failure:
        // re-spawn from the session file (memory survives in the jsonl) and send
        // once more. anything else is a real error and surfaces honestly.
        if (!String(e).includes("unknown session")) throw e;
        await bridge.piSpawnSession(session.id, session.cwd, session.path || undefined, readModelPref() || undefined, undefined, readThinkingPref() || undefined);
        await bridge.piPrompt(session.id, text, imgs);
      }
    } catch (e) {
      setWorking(false);
      setEntries((prev) => [...prev, { key: nextKey(), role: "error", text: `发送失败：${String(e)}` }]);
    }
  };

  const send = async (overrideText?: string) => {
    sendPinned();
    const text = (overrideText ?? draft).trim();
    if (!text && images.length === 0 && pasteChips.length === 0) return;
    // mid-turn sends no longer die silently at the door — the draft packs
    // itself into the intent queue (text + images, order preserved) and the
    // composer is immediately reusable. the strip above the composer carries
    // steer/edit/cancel; clean turn_ends auto-drain the head.
    if (working) {
      setQueue((prev) => [...prev, { id: crypto.randomUUID(), text, images, pastes: pasteChips, createdAt: Date.now() }]);
      if (overrideText === undefined) {
        setDraft("");
        if (composerRef.current) composerRef.current.style.height = "";
      }
      setImages([]);
      setPasteChips([]);
      return;
    }
    if (overrideText === undefined) {
      setDraft("");
      if (composerRef.current) composerRef.current.style.height = "";
    }
    const outgoing = images;
    const pastes = pasteChips;
    setImages([]);
    setPasteChips([]);
    const wire = composeWire(text, pastes);
    const atts = buildAttachments(outgoing, pastes);
    void dispatchNow(wire, outgoing, text, atts);
  };

  // queue auto-drain: a CLEAN turn end releases the head of the queue through
  // the normal send path. aborts and model errors deliberately do NOT drain —
  // after either, whatever was queued no longer means what it meant when
  // written; the strip stays put until the user's next deliberate action.
  // the ref indirection follows this file's event-closure discipline: the
  // listener registered once per session reads only refs, never stale state.
  const queueMirrorRef = useRef(queue);
  queueMirrorRef.current = queue;
  const drainQueueRef = useRef<() => void>(() => {});
  drainQueueRef.current = () => {
    const q = queueMirrorRef.current;
    if (q.length === 0) return;
    const [head, ...rest] = q;
    setQueue(rest);
    const pastes = (head.pastes ?? []) as PasteChipData[];
    const wire = composeWire(head.text, pastes);
    void dispatchNow(wire, head.images, head.text, buildAttachments(head.images, pastes));
  };

  // direct insert — pi steer(): delivered after the current tool execution,
  // before the next LLM call. the host degrades atomically to a plain prompt
  // when the turn already ended, so the click can never lose the message.
  // the echo is optimistic and safe: live message events for user roles are
  // filtered out upstream, so pi's own delivery never double-renders.
  const queueInsert = async (item: QueuedMessage) => {
    if (!session) return;
    setQueue((prev) => prev.filter((q) => q.id !== item.id));
    const pastes = (item.pastes ?? []) as PasteChipData[];
    const wire = composeWire(item.text, pastes);
    setEntries((prev) => [...prev, { key: nextKey(), role: "user", text: item.text, ts: new Date().toISOString(), attachments: buildAttachments(item.images, pastes) }]);
    try {
      const imgs = item.images.map((img) => ({ data: img.data, mimeType: img.mimeType }));
      await bridge.piSteer(session.id, wire, imgs);
    } catch (e) {
      setEntries((prev) => [...prev, { key: nextKey(), role: "error", text: `插入失败：${String(e)}` }]);
    }
  };

  // edit = refund the draft: content returns to the composer (text + images),
  // the queue forgets it. no inline editor — the composer IS the editor.
  const queueEdit = (item: QueuedMessage) => {
    setQueue((prev) => prev.filter((q) => q.id !== item.id));
    setDraft(item.text);
    setImages(item.images);
    if (item.pastes) setPasteChips(item.pastes as PasteChipData[]);
    composerRef.current?.focus();
  };

  const queueRemove = (item: QueuedMessage) => {
    setQueue((prev) => prev.filter((q) => q.id !== item.id));
  };

  // ---- bubble mutations: revert / fork / delete (v1 action bar parity) ----
  // all three anchor at a user message's tree entry. history rows carry the
  // entryId from the branch-aware scan; freshly-sent rows resolve by text
  // match against the live runtime — v1's own fallback discipline.
  const [bubbleBusy, setBubbleBusy] = useState(false);
  const openInTabs = useSetAtom(openSessionInTabsAtom);

  const resolveAnchor = async (entry: TimelineEntry): Promise<string | null> => {
    if (!session) return null;
    if (entry.entryId) return entry.entryId;
    try {
      // client annotation lines ([N 张图片] / [📄 …]) are echo chrome, not wire
      // truth — strip down to the draft before text-matching, or resolution
      // silently dies for every attachment message (the delete-no-op report)
      const want = entry.text.split("\n").filter((l) => !/^\[(\d+ 张图片|📄)/.test(l.trim())).join("\n").trim();
      const found = await bridge.piResolveUserEntry(session.id, want || entry.text);
      return found.id;
    } catch {
      return null;
    }
  };

  const revertAtEntry = async (entry: TimelineEntry) => {
    if (!session || bubbleBusy || working) return;
    setBubbleBusy(true);
    try {
      const anchorId = await resolveAnchor(entry);
      if (!anchorId) return;
      await bridge.piNavigateTree(session.id, anchorId);
      // plain navigation is in-memory — nothing is appended until the next
      // prompt — so the timeline trim happens client-side: entries from the
      // anchor onward leave immediately. the next send forks the tree at the
      // navigated leaf and the branch-aware scan stays correct from then on.
      setEntries((prev) => {
        const idx = prev.findIndex((x) => x.key === entry.key);
        return idx >= 0 ? prev.slice(0, idx) : prev;
      });
    } catch (e) {
      setEntries((prev) => [...prev, { key: nextKey(), role: "error", text: `回退失败：${String(e)}` }]);
    } finally {
      setBubbleBusy(false);
    }
  };

  // delete shares revert's mechanism — in an append-only tree, removing a
  // message's visible consequences IS navigating before it. the destructive
  // framing earns a confirm the instant-revert doesn't need — an in-app one:
  // native confirm leaks browser chrome and blocks the thread unstyled.
  const [pendingDelete, setPendingDelete] = useState<TimelineEntry | null>(null);
  const deleteAtEntry = (entry: TimelineEntry) => setPendingDelete(entry);

  const forkAtEntry = async (entry: TimelineEntry) => {
    if (!session || bubbleBusy) return;
    setBubbleBusy(true);
    try {
      const anchorId = await resolveAnchor(entry);
      if (!anchorId) return;
      const result = await bridge.piForkSession(session.id, anchorId);
      // open the forked session in a new tab — v1 fork-before semantics: the
      // anchor text lands in the composer for editing, original untouched.
      const now = Date.now();
      openInTabs({
        id: result.forkedSessionId,
        path: result.path,
        cwd: session.cwd,
        created_ms: now,
        modified_ms: now,
        size_bytes: 0,
        has_header: true,
      });
      void rescanSessions();
      if (result.text) {
        setDraft(result.text);
        setTimeout(() => composerRef.current?.focus(), 120);
      }
    } catch (e) {
      setEntries((prev) => [...prev, { key: nextKey(), role: "error", text: `分叉失败：${String(e)}` }]);
    } finally {
      setBubbleBusy(false);
    }
  };

  // clipboard images paste straight into the composer — screenshots are the
  // highest-frequency attachment in developer workflows
  // long-paste transcription thresholds — tunable constants per the spec:
  // ~1.5 screens of Chinese or ~2 screens of log lines is where the composer
  // stops being editable and the text earns file citizenship
  const PASTE_TRANSCRIBE_CHARS = 1500;
  const PASTE_TRANSCRIBE_LINES = 30;

  const handlePaste = (e: React.ClipboardEvent) => {
    const items = Array.from(e.clipboardData.items).filter((item) => item.type.startsWith("image/"));
    if (items.length === 0) {
      // plain-text branch: transcribe oversized pastes into vault files so
      // the composer keeps one line of intent instead of a wall of log
      const text = e.clipboardData.getData("text/plain");
      if (text && (text.length >= PASTE_TRANSCRIBE_CHARS || text.split("\n").length >= PASTE_TRANSCRIBE_LINES)) {
        e.preventDefault();
        const lines = text.split("\n").length;
        const preview = (text.split("\n").find((l) => l.trim()) || "").trim().slice(0, 60);
        void bridge.pasteFileWrite(text).then((res) => {
          setPasteChips((prev) => [...prev, {
            id: crypto.randomUUID(), path: res.path, chars: text.length, lines,
            bytes: res.bytes, preview, content: text,
          }]);
        }).catch((err) => {
          // over the 25MiB guard or disk trouble — fall back to honest inline
          // insertion so nothing is lost; the composer survives, the user decides
          setDraft((prev) => prev + text);
          setEntries((prevE) => [...prevE, { key: nextKey(), role: "error", text: `转录失败已回退为原文插入：${String(err)}` }]);
        });
      }
      return;
    }
    e.preventDefault();
    for (const item of items) {
      const file = item.getAsFile();
      if (!file) continue;
      const reader = new FileReader();
      reader.onload = () => {
        const result = String(reader.result || "");
        const base64 = result.includes(",") ? result.split(",")[1] : result;
        setImages((prev) => [...prev, { id: crypto.randomUUID(), data: base64, mimeType: item.type, preview: result }]);
      };
      reader.readAsDataURL(file);
    }
  };

  const abort = async () => {
    // the primary witness: the operator's own click. the turn_end event's
    // structured stopReason confirms it — but if that payload is ever
    // misshapen, intent alone still earns the pill.
    abortPendingRef.current = true;
    try {
      await bridge.piAbort(session.id);
    } catch {
      /* best effort */
    }
  };

  // adoption fills path at spawn — draftness is the virgin flag, not path absence
  const isDraft = session.virgin === true || !session.path;
  // token accounting — patient retry, never self-respawn: stats mean nothing
  // unless they come from the properly-resumed process, and the open-path
  // spawn is the single producer of that process. unknown-session just means
  // the spawn is still booting — wait and ask again (cold start is ~8s)
  useEffect(() => {
    if (!session) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let interval: ReturnType<typeof setInterval> | undefined;
    const pull = async (retries: number) => {
      try {
        const res = await bridge.piGetStats(session.id);
        if (!cancelled && res?.stats) setStats(res.stats);
      } catch (e) {
        if (!cancelled && String(e).includes("unknown session") && retries > 0) {
          timer = setTimeout(() => void pull(retries - 1), 3000);
        }
      }
    };
    void pull(5);
    if (working) interval = setInterval(() => void pull(0), 2000);
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      if (interval) clearInterval(interval);
    };
  }, [working, session]);

  // live execution clock — the hud shows the current turn ticking while the
  // ai works, and hides the duration entirely when idle
  const [, setWorkTick] = useState(0);
  const workStartRef = useRef(0);
  useEffect(() => {
    if (!working) return;
    if (!workStartRef.current) workStartRef.current = Date.now();
    const id = setInterval(() => setWorkTick((t) => t + 1), 500);
    return () => clearInterval(id);
  }, [working]);
  useEffect(() => {
    if (!working) workStartRef.current = 0;
  }, [working]);

  // cumulative execution time — summed pi-authoritative turn durations
  const totalWorkMs = entries.reduce((acc, e) => acc + (e.meta?.durationMs ?? 0), 0);

  // ---- session rail — the tick-map of operator prompts ----
  // data is memory-native (entries already in state): zero DOM walking for
  // content; DOM is consulted only for scroll-truthful pixel positions
  const railTurns = useMemo<RailTurn[]>(() => {
    const turns: RailTurn[] = [];
    entries.forEach((e) => {
      if (e.role === "user") {
        // tick length truth: the OPERATOR's prompt size, not the turn's whole
        // volume — a one-line question that triggered an hour of tools is still
        // a short prompt, and its tick should say so
        turns.push({ key: e.key, text: e.text, ts: e.ts, volume: (e.text?.length ?? 0) + (e.text ? 0 : 12), index: turns.length });
      }
    });
    return turns;
  }, [entries]);

  const [tickPos, setTickPos] = useState<number[]>([]);
  const [railHeight, setRailHeight] = useState(0);
  const [activeTick, setActiveTick] = useState(-1);

  useLayoutEffect(() => {
    const el = timelineRef.current;
    if (!el || railTurns.length < 2) { setTickPos([]); return; }
    // debounced: streaming growth re-measures in 150ms batches, not per frame
    const id = setTimeout(() => {
      const sh = el.scrollHeight;
      const elRect = el.getBoundingClientRect();
      const pos = railTurns.map((t) => {
        const row = el.querySelector(`[data-turn-key="${t.key}"]`) as HTMLElement | null;
        if (!row) return -1;
        return (row.getBoundingClientRect().top - elRect.top + el.scrollTop) / sh;
      });
      // hidden turns hold no DOM — estimate their ratios linearly inside the
      // spacer region so the rail still maps the whole session
      if (hiddenTurns > 0) {
        const spH = hiddenTurns * avgTurnHRef.current;
        const spRatio = spH / sh;
        for (let i = 0; i < pos.length; i++) {
          if (pos[i] < 0 && i < hiddenTurns) pos[i] = ((i + 0.5) / hiddenTurns) * spRatio;
        }
      }
      setTickPos(pos);
      setRailHeight(el.clientHeight);
    }, 150);
    return () => clearTimeout(id);
  }, [railTurns, entries.length]);

  // scroll-proximity highlight — piggyback the existing scroll channel; state
  // only writes when the nearest tick actually changes
  useEffect(() => {
    const el = timelineRef.current;
    if (!el) return;
    const onScroll = () => {
      if (!tickPos.length) return;
      const ratio = el.scrollTop / Math.max(el.scrollHeight, 1);
      let best = -1;
      let bestDist = Infinity;
      tickPos.forEach((y, i) => {
        if (y < 0) return;
        const d = Math.abs(y - ratio);
        if (d < bestDist) { bestDist = d; best = i; }
      });
      setActiveTick((cur) => (cur === best ? cur : best));
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => el.removeEventListener("scroll", onScroll);
  }, [tickPos]);

  const pendingJumpRef = useRef<number | null>(null);
  const jumpToTurn = (key: number) => {
    const el = timelineRef.current;
    const row = el?.querySelector(`[data-turn-key="${key}"]`) as HTMLElement | null;
    if (!row) {
      // target hidden behind the lazy window — materialize enough batches to
      // reach it, then the layout effect retries the jump once rows exist
      const tIdx = railTurns.findIndex((t) => t.key === key);
      if (tIdx >= 0 && typeof hiddenTurns !== "undefined" && hiddenTurns > 0) {
        const needTurns = totalTurns - tIdx;
        const deficit = needTurns - visibleTurns;
        if (deficit > 0) {
          pendingJumpRef.current = key;
          materializeMore(Math.ceil(deficit / LAZY_BATCH));
        }
      }
      return;
    }
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (el) {
      const elRect = el.getBoundingClientRect();
      const contentY = row.getBoundingClientRect().top - elRect.top + el.scrollTop;
      el.scrollTo({ top: Math.max(0, contentY - 12), behavior: reduced ? "auto" : "smooth" });
    } else {
      row.scrollIntoView({ behavior: reduced ? "auto" : "smooth", block: "start" });
    }
    // the flash answers the eye's question after the jump lands: which one
    const bubble = row.querySelector(".tl-user-bubble");
    bubble?.classList.add("rail-flash");
    setTimeout(() => bubble?.classList.remove("rail-flash"), 1000);
  };

  const label = session.custom_title?.trim() || session.first_user_text?.trim() || (isDraft ? "新会话" : session.cwd);

  // the meta strip is a TURN signature — exactly one per turn, on the final
  // assistant message. multi-message turns (narration interleaved with tool
  // calls) would otherwise repeat the strip after every message, and a
  // signature repeated five times stops meaning anything. backward pass:
  // the first assistant met after each user boundary owns the turn's meta.
  const turnFinalAssistantKeys = new Set<number>();
  {
    let open = true;
    for (let i = entries.length - 1; i >= 0; i--) {
      const e = entries[i];
      if (e.role === "user") {
        open = true;
      } else if (e.role === "assistant") {
        if (open) {
          turnFinalAssistantKeys.add(e.key);
          open = false;
        }
      }
      // thinking/tool/error rows pass through — they never close a turn's run
    }
  }

  // turn-segmented process architecture — live flat / settled folded. the
  // classification is POSITIONAL: the turn's final assistant text is the
  // reply, everything before it is process. nothing reclassifies mid-turn,
  // so the migration jitter dies with the lookahead that caused it. while
  // the turn breathes its process rows stand full-size in the open — the
  // user is supervising, not decoding a small-print ledger; at turn_end the
  // whole run folds into ONE archive box anchored where the turn began.
  type RenderItem =
    | { kind: "entry"; entry: TimelineEntry }
    | { kind: "group"; key: number; entries: TimelineEntry[]; aborted: boolean; durationMs?: number };
  const renderList: RenderItem[] = [];
  // duration authority: wall clock — user-send timestamp to reply-end. pi's
  // durationMs measures only the final generation call (the 9s lie on a
  // 3-hour flashing turn); the timestamps bracket the whole truth
  const turnDurationByFinalKey = new Map<number, number>();
  const lastUserKey = entries.reduce((acc, e) => (e.role === "user" ? Math.max(acc, e.key) : acc), -1);
  {
    const visible = entries.filter((entry) => !(entry.role === "tool" && entry.tool?.name === "todo"));
    let run: TimelineEntry[] = [];
    let turnUserTs: number | undefined;
    let lastGroupThisTurn: { kind: "group"; key: number; entries: TimelineEntry[]; aborted: boolean; durationMs?: number } | null = null;
    const wallMs = (finalEntry?: TimelineEntry): number | undefined => {
      const endMs = finalEntry?.meta?.endedAt;
      if (endMs && turnUserTs && endMs > turnUserTs) return endMs - turnUserTs;
      return finalEntry?.meta?.durationMs;
    };
    const flush = (aborted = false, finalEntry?: TimelineEntry) => {
      if (run.length === 0) return;
      const live = working && run[run.length - 1].key > lastUserKey;
      if (live) {
        for (const e of run) renderList.push({ kind: "entry", entry: e });
      } else {
        const g = { kind: "group" as const, key: run[0].key, entries: run, aborted, durationMs: wallMs(finalEntry) };
        renderList.push(g);
        lastGroupThisTurn = g;
      }
      run = [];
    };
    for (const entry of visible) {
      if (entry.role === "user") {
        flush();
        renderList.push({ kind: "entry", entry });
        turnUserTs = entry.ts ? new Date(entry.ts).getTime() : undefined;
        lastGroupThisTurn = null;
        continue;
      }
      if (entry.role === "aborted") {
        // the pill arrives after the final reply — if the run already folded
        // this turn, retrofit the interruption mark onto its archive box
        if (run.length > 0) flush(true);
        else {
          const prior = lastGroupThisTurn as { aborted: boolean } | null;
          if (prior) prior.aborted = true;
        }
        renderList.push({ kind: "entry", entry });
        continue;
      }
      if (entry.role === "error") {
        flush();
        renderList.push({ kind: "entry", entry });
        continue;
      }
      const isFinal = entry.role === "assistant" && !entry.streaming && turnFinalAssistantKeys.has(entry.key);
      if (isFinal) {
        flush(false, entry);
        const dur = wallMs(entry);
        if (dur) turnDurationByFinalKey.set(entry.key, dur);
        renderList.push({ kind: "entry", entry });
      } else {
        run.push(entry);
      }
    }
    flush();
  }
  // ---- render lazification — long sessions mount tail-first ----
  // gated hard: sessions under the threshold render exactly as before, so
  // the lazy path can never regress a normal conversation. turn boundaries
  // are the user rows; the window counts backwards from the tail
  const LAZY_TURN_THRESHOLD = 60;
  const LAZY_WINDOW = 30;
  const LAZY_BATCH = 15;
  const [lazyExtra, setLazyExtra] = useState(0);
  const sessionIdentity = session.id || session.path || "";
  const lazyResetRef = useRef(sessionIdentity);
  if (lazyResetRef.current !== sessionIdentity) {
    lazyResetRef.current = sessionIdentity;
    if (lazyExtra !== 0) setLazyExtra(0);
    // switching sessions re-pins: a fresh conversation opens at its tail,
    // never mid-stream wherever the previous session left the scroll
    pinnedRef.current = true;
  }
  const turnStartIdxs: number[] = [];
  renderList.forEach((item, i) => {
    if (item.kind === "entry" && item.entry.role === "user") turnStartIdxs.push(i);
  });
  const totalTurns = turnStartIdxs.length;
  const lazyActive = totalTurns > LAZY_TURN_THRESHOLD;
  const visibleTurns = Math.min(totalTurns, LAZY_WINDOW + lazyExtra);
  const hiddenTurns = lazyActive ? totalTurns - visibleTurns : 0;
  const lazyCutoff = hiddenTurns > 0 ? turnStartIdxs[hiddenTurns] : 0;
  const visibleList = lazyActive ? renderList.slice(lazyCutoff) : renderList;
  // spacer estimate: average height of visible turns times hidden count —
  // self-refining as real content mounts; seeded with a conservative guess
  const avgTurnHRef = useRef(420);
  const spacerH = hiddenTurns * avgTurnHRef.current;
  // scroll anchoring: materializing above the viewport must not visually
  // jump — capture scroll metrics before the state write, compensate after
  const scrollAnchorRef = useRef<{ sh: number; st: number } | null>(null);
  const materializeMore = (batches = 1) => {
    const el = timelineRef.current;
    if (el && !scrollAnchorRef.current) scrollAnchorRef.current = { sh: el.scrollHeight, st: el.scrollTop };
    setLazyExtra((x) => x + LAZY_BATCH * batches);
  };
  useLayoutEffect(() => {
    const el = timelineRef.current;
    const anchor = scrollAnchorRef.current;
    if (!el || !anchor) return;
    scrollAnchorRef.current = null;
    const delta = el.scrollHeight - anchor.sh;
    if (delta !== 0) el.scrollTop = anchor.st + delta;
    // refine the height estimate from reality
    const sp = el.querySelector(".lazy-spacer");
    const spH = sp ? sp.getBoundingClientRect().height : 0;
    const realH = el.scrollHeight - spH;
    if (visibleTurns > 0 && realH > 0) avgTurnHRef.current = Math.max(120, realH / visibleTurns);
    // pending rail jump — the row exists now if materialization covered it
    const pending = pendingJumpRef.current;
    if (pending != null) {
      pendingJumpRef.current = null;
      jumpToTurn(pending);
    }
  }, [lazyExtra, entries.length]);
  // scroll-up proximity trigger — nearing the spacer materializes the past
  useEffect(() => {
    const el = timelineRef.current;
    if (!el || !lazyActive) return;
    const onScroll = () => {
      if (hiddenTurns > 0 && el.scrollTop < spacerH + 300) materializeMore();
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => el.removeEventListener("scroll", onScroll);
  }, [lazyActive, hiddenTurns, spacerH]);

  // artifact open-state: settled folds by default — the archive box is space
  // management, not information demotion; the operator's manual toggle is
  // remembered per artifact key. live turns produce no artifacts at all, so
  // the entire latch/auto-open machinery of the group era retires here
  const resolveGroupOpen = (item: { key: number }) => groupOverrides[item.key] ?? false;
  const toggleGroup = (item: { key: number }) =>
    setGroupOverrides((prev) => ({ ...prev, [item.key]: !resolveGroupOpen(item) }));

  // models imitate the conversation's own precedents — bare C:/-style links
  // keep appearing no matter what the doctrine says. instead of depending on
  // compliance, rewrite every path-shaped markdown link into the gateway form
  // before the markdown pipeline sees it: sanitize passes https unmolested,
  // and the chip layer reverses the gateway back into the real path
  const preprocessFileLinks = (text: string) =>
    text.replace(/\[([^\]]*)\]\(((?:[a-zA-Z]:[\\/]|file:\/\/\/|\/)[^)\s]+)\)/g, (_m: string, label: string, p: string) => {
      const bare = p.startsWith('file:///') ? p.slice('file://'.length) : p;
      return '[' + label + '](https://local-file/' + bare + ')';
    });

  // file references in assistant prose render as tactile chips: markdown links
  // whose href is a path, and inline code that is strictly path-shaped. the
  // deliverables doctrine has the model emit absolute-path markdown links;
  // the inline-code net catches what habit still writes in backticks.
  const streamdownComponents = useMemo(
    () => ({
      a: ({ href, children }: { href?: string; children?: React.ReactNode }) => {
        const fp = linkAsFilePath(typeof href === "string" ? href : undefined);
        if (fp) {
          const label = typeof children === "string" && children.trim() ? children : fileBaseName(fp);
          return <FileChip path={fp} label={label} onMenu={(e, path) => openTlMenu(e, fileChipMenuItems(path))} />;
        }
        return (
          <a href={href} target="_blank" rel="noreferrer">
            {children}
          </a>
        );
      },
      code: ({ className, children }: { className?: string; children?: React.ReactNode }) => {
        // block code carries a language class — never touch it; bare inline
        // code only becomes a chip when the whole text is strictly path-shaped
        const text = typeof children === "string" ? children : "";
        const fp = !className ? textAsFilePath(text) : null;
        if (fp) {
          return <FileChip path={fp} label={fileBaseName(fp)} onMenu={(e, path) => openTlMenu(e, fileChipMenuItems(path))} />;
        }
        return <code className={className}>{children}</code>;
      },
    }),
    [openTlMenu],
  );

  return (
    /* is-draft inverts the layout v1-style: the timeline collapses to a
       flex:none stage holding the wordmark, and the composer flows up right
       beneath it — the input box is the hero of the new-session moment */
    <div className={`page session-detail${isDraft && entries.length === 0 ? " is-draft" : ""}`}>
      <header className="page-header detail-header">
        <div className="detail-title-block">
          <h1 className="page-title detail-title" data-tip={label}>
            {label}
          </h1>
          {sessionAgentBindings.get(session.id) && (
            <span className="agent-binding-chip" data-tip="智能体注入：本会话以该智能体的 system prompt 启动">
              {sessionAgentBindings.get(session.id)?.icon} {sessionAgentBindings.get(session.id)?.name}
            </span>
          )}
        </div>
        {(stats?.tokens || working) && (
          <div className="detail-hud">
            <div className="detail-hud-items">
              {stats?.tokens && <span className="detail-hud-item">{formatTokens(stats.tokens.total ?? 0)} tok</span>}
              {working && workStartRef.current > 0 && <span className="detail-hud-item">{formatDuration(Date.now() - workStartRef.current)}</span>}
            </div>
          </div>
        )}
            </header>

      <div className="timeline-wrap">
        <div ref={timelineRef} onScroll={measureScroll} className="timeline">

          {loadState === "loading" && (
          <div className="state-block">
            <div className="state-spinner" />
            <div className="state-title">正在读取会话…</div>
          </div>
        )}
        {loadState === "error" && (
          <div className="state-block state-error">
            <div className="state-title">读取失败</div>
            <div className="state-detail">{errorText}</div>
          </div>
        )}
        {loadState === "ready" && entries.length === 0 && isDraft && (
          /* draft welcome — v1 parity: the animated shader backdrop fills the
             surface, the Apix wordmark stands alone above the composer, no
             explanatory text — the centered composer itself is the invitation.
             The variant re-rolls per session (key on session id), exactly as v1. */
          <div className="draft-welcome">
            <NewChatBackdrop theme={theme} variant={(localStorage.getItem("apix-backdrop-pin") as never) || undefined} />
            <img className="draft-wordmark brand-for-dark" src={apixWhitePng} alt="" draggable={false} />
            <img className="draft-wordmark brand-for-light" src={apixBluePng} alt="" draggable={false} />
          </div>
        )}
        {loadState === "ready" && entries.length === 0 && !isDraft && (
          <div className="state-block">
            <div className="state-title">空会话</div>
            <div className="state-detail">发送一条消息开始对话。</div>
          </div>
        )}
        {hiddenTurns > 0 && (
          <div className="lazy-spacer" style={{ height: spacerH }}>
            <span>更早的 {hiddenTurns} 轮 · 向上滚动加载</span>
          </div>
        )}
        {visibleList.map((item) => {
          if (item.kind === "group") {
            return (
              <ProcessGroup
                key={"g" + item.key}
                entries={item.entries}
                open={resolveGroupOpen(item)}
                onToggle={() => toggleGroup(item)}
                aborted={item.aborted}
                durationMs={item.durationMs}
                sessionPath={session.path || undefined}
              />
            );
          }
          const entry = item.entry;
          return entry.role === "user" ? (
            /* user: right-aligned narrow bubble — composition itself carries role identity (v1 language) */
            <div
              key={entry.key}
              data-turn-key={entry.key}
              className="tl-user-row"
              onContextMenu={(e) =>
                openTlMenu(e, [
                  { label: "复制", action: () => void navigator.clipboard.writeText(entry.text) },
                  {
                    label: "编辑重发",
                    action: () => {
                      setDraft(entry.text);
                      composerRef.current?.focus();
                    },
                  },
                ])
              }
            >
              <UserBubble
                text={entry.text}
                ts={entry.ts}
                attachments={entry.attachments}
                actions={{
                  busy: bubbleBusy,
                  onCopy: () => void navigator.clipboard.writeText(entry.text),
                  onEditResend: () => {
                    setDraft(entry.text);
                    composerRef.current?.focus();
                  },
                  onFork: () => void forkAtEntry(entry),
                  onDelete: () => void deleteAtEntry(entry),
                }}
              />
            </div>
          ) : entry.role === "thinking" ? (
            <ThinkingRow key={entry.key} text={entry.text} streaming={entry.streaming} thinkMs={entry.thinkMs} thinkStartMs={entry.thinkStartMs} />
          ) : entry.role === "tool" && entry.tool ? (
            <ToolRow key={entry.key} tool={entry.tool} sessionPath={session.path || undefined} />
          ) : entry.role === "aborted" ? (
            <div key={entry.key} className="tl-abort-row">
              <span className="tl-abort-pill">
                <MIcon name="pause" size={11} />
                已被您手动停止
              </span>
            </div>
          ) : entry.role === "error" ? (
            <div
              key={entry.key}
              className="tl-error-card"
              onContextMenu={(e) =>
                openTlMenu(e, [
                  { label: "复制错误信息", action: () => void navigator.clipboard.writeText(entry.text) },
                ])
              }
            >
              <span className="tl-error-label">错误</span>
              {entry.text}
            </div>
          ) : (
            /* assistant: flat full-width typography, no bubble, no label */
            <div
              key={entry.key}
              className={`tl-assistant${entry.streaming ? " is-streaming" : ""}`}
              onContextMenu={(e) =>
                openTlMenu(e, [
                  { label: "复制 Markdown 源文", action: () => void navigator.clipboard.writeText(entry.text) },
                  {
                    label: "重新生成",
                    disabled: working,
                    action: () => {
                      const idx = entries.findIndex((x) => x.key === entry.key);
                      const lastUser = [...entries.slice(0, idx)].reverse().find((x) => x.role === "user");
                      if (lastUser) void send(lastUser.text);
                    },
                  },
                ])
              }
            >
              <div className={`tl-markdown${entry.streaming ? " is-streaming" : ""}`}>
                <Streamdown isAnimating={entry.streaming ?? false} plugins={{ code }} components={streamdownComponents} linkSafety={{ enabled: false }} urlTransform={(url, key, node) => linkAsFilePath(url) ? url : defaultUrlTransform(url, key, node)}>{preprocessFileLinks(entry.text)}</Streamdown>
                {entry.streaming && <span className="stream-cursor" aria-hidden="true" />}
              </div>
              {entry.meta && !entry.streaming && turnFinalAssistantKeys.has(entry.key) && (
                <div className="tl-turn-meta">
                  {entry.meta.model && <span>{entry.meta.model}{entry.meta.level ? ` · ${entry.meta.level}` : ""}</span>}
                  {/* clock inversion clamp: cross-message stopwatch edges can
                      report thinking longer than the turn that contains it —
                      a duration may never exceed its container */}

                  {(turnDurationByFinalKey.get(entry.key) ?? entry.meta.durationMs) ? <span>共 {formatDuration(turnDurationByFinalKey.get(entry.key) ?? entry.meta.durationMs ?? 0)}</span> : null}
                  {entry.meta.endedAt ? <span>{formatEndedAt(entry.meta.endedAt)}</span> : null}
                </div>
              )}
            </div>
          );
        })}
        <div ref={timelineEndRef} />
        {tlMenu && <ContextMenu {...tlMenu} />}
        {pendingDelete && (
          <ConfirmDialog
            title="删除这条消息？"
            body="这条消息及其之后的所有内容将从会话中移除，此操作不可撤销。"
            confirmLabel="删除"
            danger
            onCancel={() => setPendingDelete(null)}
            onConfirm={() => {
              const entry = pendingDelete;
              setPendingDelete(null);
              void revertAtEntry(entry);
            }}
          />
        )}
        </div>
      </div>

      {/* deck gap — pasted images lift the conversation: the spacer inflates
          between timeline and composer, so the floating poker hand gets clean
          page background instead of overlapping the chat */}
      <div className={images.length > 0 ? "deck-gap is-open" : "deck-gap"} />
      {sendStatus && (() => {
        const elapsedSec = Math.max(0, Math.floor((Date.now() - sendStatus.since) / 1000));
        void sendTick; // tick state exists purely to re-render the clock each second
        const active = sendStatus.phase === "timeout_detected" || sendStatus.phase === "retrying";
        const ok = sendStatus.phase === "success" || sendStatus.phase === "reconciled";
        const failed = sendStatus.phase === "failed";
        const palette = failed
          ? { bg: "rgba(220, 80, 80, 0.08)", border: "rgba(220, 80, 80, 0.32)", fg: "#e88" }
          : ok
            ? { bg: "rgba(90, 180, 110, 0.08)", border: "rgba(90, 180, 110, 0.3)", fg: "#7cc98f" }
            : { bg: "rgba(212, 165, 60, 0.08)", border: "rgba(212, 165, 60, 0.3)", fg: "#d4a53c" };
        return (
          <div
            style={{
              display: "flex", alignItems: "center", gap: 8,
              margin: "0 0 6px", padding: "6px 12px",
              borderRadius: 8, fontSize: 12, lineHeight: "18px",
              background: palette.bg, border: "1px solid " + palette.border, color: palette.fg,
              transition: "opacity 180ms ease, background 180ms ease",
            }}
          >
            {active && (
              <span
                style={{
                  width: 12, height: 12, flex: "0 0 auto",
                  border: "2px solid transparent", borderTopColor: palette.fg, borderRightColor: palette.fg,
                  borderRadius: "50%",
                  animation: "spin 0.9s linear infinite",
                }}
              />
            )}
            {ok && <span style={{ flex: "0 0 auto" }}>✓</span>}
            {failed && <span style={{ flex: "0 0 auto" }}>✕</span>}
            <span style={{ flex: "1 1 auto", minWidth: 0 }}>
              {sendStatus.phase === "timeout_detected" && "检测到 pi 响应超时，正在诊断…"}
              {sendStatus.phase === "retrying" &&
                "正在重试 " + (sendStatus.attempt ?? 1) + "/" + (sendStatus.maxAttempts ?? 3) + " · 已等待 " + elapsedSec + "s"}
              {ok && "已恢复——消息确认送达"}
              {failed && "发送失败：pi 宿主无响应（重试 3 次均失败，本轮已终止）"}
            </span>
            {failed && (
              <span style={{ flex: "0 0 auto", display: "flex", gap: 6 }}>
                <button
                  style={{
                    fontSize: 12, padding: "2px 10px", borderRadius: 6, cursor: "pointer",
                    background: "rgba(220, 80, 80, 0.15)", border: "1px solid rgba(220, 80, 80, 0.4)", color: "#e88",
                  }}
                  onClick={() => {
                    void (async () => {
                      try {
                        await bridge.piSpawnSession(session.id, session.cwd, session.path || undefined, readModelPref() || undefined, undefined, readThinkingPref() || undefined);
                      } catch {
                        // respawn failure surfaces through normal error paths
                      }
                      setSendStatus(null);
                    })();
                  }}
                >
                  重连宿主
                </button>
                <button
                  style={{
                    fontSize: 12, padding: "2px 10px", borderRadius: 6, cursor: "pointer",
                    background: "transparent", border: "1px solid rgba(255,255,255,0.15)", color: "inherit",
                  }}
                  onClick={() => setSendStatus(null)}
                >
                  放弃
                </button>
              </span>
            )}
          </div>
        );
      })()}
      <div className="composer">
        {/* scroll-to-bottom fab: anchored to the composer's own top edge so it
            floats over the timeline regardless of how tall the input grows.
            it appears only when unseen content exists below — a button that
            scrolls to where you already are is decoration */}
        <button type="button" ref={fabRef} className="scroll-end-fab" data-tip="回到底部" onClick={scrollToEndSmooth}>
          <MIcon name="swipe_down" size={17} />
        </button>
        {/* workspace picker rides ABOVE the card — it's a property of the
            session-to-be, not of the text being typed; centered under the
            wordmark in the draft layout. Draft-only: a live session's cwd is
            fixed at spawn, so the picker has no business inside the composer. */}
        {isDraft && (() => {
          const currentProject = projects.find((p) => p.path === session.cwd);
          const wsLabel = currentProject?.name ?? session.cwd.split(/[\\/]/).filter(Boolean).pop() ?? session.cwd;
          return (
            <div className="composer-above">
              <div className="composer-picker">
                <button
                  className="composer-ctl ws-chip"
                  data-tip="选择工作区——会话的第一条消息将在此落地"
                  onClick={() => setOpenMenu(openMenu === "workspace" ? null : "workspace")}
                >
                  <svg className="composer-ctl-icon" width="18" height="18" viewBox="0 -960 960 960" fill="currentColor"><path d="M145.09-145.87q-32.51 0-55.87-23.85-23.35-23.86-23.35-55.37v-509.82q0-31.74 23.35-55.76 23.36-24.03 55.87-24.03h269.69L481-747.91h333.91q31.74 0 55.76 23.85 24.03 23.86 24.03 55.36v443.61q0 31.51-24.03 55.37-24.02 23.85-55.76 23.85H145.09Zm0-79.22h669.82V-668.7H448.09l-66.22-66.21H145.09v509.82Zm0 0v-509.82 509.82Z"/></svg>
                  <span className="composer-ctl-label">{wsLabel}</span>
                  <svg className="composer-ctl-caret" width="15" height="15" viewBox="0 -960 960 960" fill="currentColor"><path d="M480-331.999 226.434-585.565 283-642.131l197 198 197-197 56.566 56.566L480-331.999Z"/></svg>
                </button>
                {openMenu === "workspace" && (
                  <div className="composer-menu composer-menu-down ws-menu">
                    <div className="composer-menu-title">工作区——会话落地目录</div>
                    <div className="composer-menu-scroll">
                      {projects.map((p) => (
                        <button
                          key={p.id}
                          className={`composer-menu-item${p.path === session.cwd ? " active" : ""}`}
                          data-tip={p.path}
                          onClick={() => void retargetWorkspace(p.path)}
                        >
                          <span className="composer-menu-item-label">{p.name}</span>
                          <span className="composer-menu-item-detail fleet-mono">{p.path}</span>
                        </button>
                      ))}
                    </div>
                    <button className="composer-menu-item ws-create-entry" onClick={() => void createWorkspace()}>
                      <span className="composer-menu-item-label">+ 新建工作区…</span>
                    </button>
                  </div>
                )}
              </div>
            </div>
          );
        })()}
        <div className="composer-card">
          {slashItems && (
            <div className="slash-popup">
              {slashItems.map((item, i) => (
                <button
                  key={item.label}
                  className={`slash-item${i === slashIndex ? " active" : ""}`}
                  onMouseEnter={() => setSlashIndex(i)}
                  onClick={() => {
                    if (!nativeInsert(item.insert, 0, draft.length)) setDraft(item.insert);
                    setSlashItems(null);
                    composerRef.current?.focus();
                  }}
                >
                  <span className="slash-item-label fleet-mono">{item.label}</span>
                  <span className="slash-item-detail">{item.detail.length > 60 ? item.detail.slice(0, 60) + "…" : item.detail}</span>
                </button>
              ))}
            </div>
          )}
          {mentionItems && (
            <div className="slash-popup">
              {mentionItems.map((item, i) => (
                <button
                  key={item.label}
                  className={`slash-item${i === mentionIndex ? " active" : ""}`}
                  onMouseEnter={() => setMentionIndex(i)}
                  onClick={() => applyMention(item)}
                >
                  <span className="slash-item-label fleet-mono">{item.label}</span>
                  <span className="slash-item-detail">{item.isDir ? "目录" : "文件"}</span>
                </button>
              ))}
            </div>
          )}
          {/* the poker hand rides the card's own top-left — tight against the
              input in every mode. the picker strip can't hit-block it anymore:
              that container is hit-transparent now, only its real controls click */}
          <QueueStrip items={queue} working={working} onInsert={(item) => void queueInsert(item)} onEdit={queueEdit} onRemove={queueRemove} />
          <ComposerImageDeck images={images} onRemove={(id) => setImages((prev) => prev.filter((img) => img.id !== id))} />
          <PasteChips
            chips={pasteChips}
            onRestore={(chip) => {
              setPasteChips((prev) => prev.filter((c) => c.id !== chip.id));
              setDraft((prev) => (prev ? prev + "\n" : "") + chip.content);
              void bridge.pasteFileDelete(chip.path).catch(() => {});
              composerRef.current?.focus();
            }}
            onRemove={(chip) => {
              setPasteChips((prev) => prev.filter((c) => c.id !== chip.id));
              void bridge.pasteFileDelete(chip.path).catch(() => {});
            }}
          />
          <div className="composer-editor">
            {/* chip backdrop — textarea text is transparent; this layer renders
                the visible text with @mention tokens as entity chips. Width is
                preserved exactly (chip padding compensated by negative margin)
                so the caret always lands where the eye expects. */}
            <div className="composer-backdrop" ref={backdropRef} aria-hidden="true">
              {renderChipLayer(draft)}
              {draft.endsWith("\n") ? "\u200b" : ""}
            </div>
            <textarea
              ref={composerRef}
              onContextMenu={(e) => {
                const items = [
                  {
                    label: "粘贴",
                    action: () => {
                      void navigator.clipboard.readText().then((text) => {
                        if (text) insertAtCaret(text);
                      });
                    },
                  },
                  {
                    label: "全选",
                    action: () => {
                      composerRef.current?.focus();
                      composerRef.current?.select();
                    },
                  },
                  {
                    label: "清空",
                    disabled: !draft,
                    action: () => {
                      const el = composerRef.current;
                      if (!el) return;
                      el.focus();
                      el.setSelectionRange(0, el.value.length);
                      document.execCommand("insertText", false, "");
                      if (el.value !== "") setDraft("");
                    },
                  },
                ];
                if (phrases.length > 0) {
                  items.push({ divider: true } as never);
                  for (const p of phrases.slice(0, 6)) {
                    items.push({
                      label: `常用语：${p.length > 18 ? p.slice(0, 18) + "…" : p}`,
                      action: () => insertAtCaret(p),
                    } as never);
                  }
                }
                openTlMenu(e, items);
              }}
              onPaste={handlePaste}
              onScroll={(e) => {
                // scroll sync — the backdrop must track the textarea's internal
                // scroll exactly or chips drift off the real text. scrollLeft
                // rides along: wrapping should pin it at zero, but a zero-cost
                // copy beats a silent divergence if that ever changes.
                if (backdropRef.current) {
                  backdropRef.current.scrollTop = (e.target as HTMLTextAreaElement).scrollTop;
                  backdropRef.current.scrollLeft = (e.target as HTMLTextAreaElement).scrollLeft;
                }
              }}
              className="composer-input"
            placeholder={
              working
                ? "pi 正在工作…"
                : shiftSends
                  ? "输入消息，Shift+Enter 发送，Enter 换行"
                  : "输入消息，Enter 发送，Shift+Enter 换行"
            }
            value={draft}
            onChange={(e) => {
              setDraft(e.target.value);
              // auto-grow: collapse then expand to content, capped by CSS max-height
              const el = e.target;
              el.style.height = "0px";
              el.style.height = `${el.scrollHeight}px`;
            }}
            onKeyDown={(e) => {
              // slash-command popup owns navigation keys while open — Enter/Tab
              // accept the selection, arrows move, Escape dismisses; send keys
              // only reach the send path when the popup is closed
              if (slashItems && !e.nativeEvent.isComposing) {
                if (e.key === "ArrowDown") {
                  e.preventDefault();
                  setSlashIndex((i) => (i + 1) % slashItems.length);
                  return;
                }
                if (e.key === "ArrowUp") {
                  e.preventDefault();
                  setSlashIndex((i) => (i - 1 + slashItems.length) % slashItems.length);
                  return;
                }
                if (e.key === "Escape") {
                  e.preventDefault();
                  setSlashItems(null);
                  return;
                }
                if (e.key === "Enter" || e.key === "Tab") {
                  e.preventDefault();
                  const chosen = slashItems[slashIndex] ?? slashItems[0];
                  if (chosen) {
                    if (!nativeInsert(chosen.insert, 0, draft.length)) setDraft(chosen.insert);
                    setSlashItems(null);
                  }
                  return;
                }
              }
              if (mentionItems && !e.nativeEvent.isComposing) {
                if (e.key === "ArrowDown") {
                  e.preventDefault();
                  setMentionIndex((i) => (i + 1) % mentionItems.length);
                  return;
                }
                if (e.key === "ArrowUp") {
                  e.preventDefault();
                  setMentionIndex((i) => (i - 1 + mentionItems.length) % mentionItems.length);
                  return;
                }
                if (e.key === "Escape") {
                  e.preventDefault();
                  setMentionItems(null);
                  return;
                }
                if (e.key === "Enter" || e.key === "Tab") {
                  e.preventDefault();
                  const chosen = mentionItems[mentionIndex] ?? mentionItems[0];
                  if (chosen) applyMention(chosen);
                  return;
                }
              }
              // ↑↓ prompt-history recall — pi cli parity. arrows serve the cursor
              // first: recall only fires at the document edges (first line for ↑,
              // last for ↓), never mid-text; modifiers yield to selection/compose
              // keys; popups above already took precedence. line position uses
              // logical lines (\n) — textarea wrap lines are unmeasurable, and
              // long single-line drafts don't need vertical cursor travel anyway.
              if ((e.key === "ArrowUp" || e.key === "ArrowDown") && !e.nativeEvent.isComposing && !e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey) {
                const ta = e.currentTarget;
                const pos = ta.selectionStart ?? 0;
                const beforeCursor = ta.value.slice(0, pos);
                const afterCursor = ta.value.slice(pos);
                const onFirstLine = !beforeCursor.includes("\n");
                const onLastLine = !afterCursor.includes("\n");
                const col = pos - (beforeCursor.lastIndexOf("\n") + 1);
                if (e.key === "ArrowUp" && onFirstLine && userHistory.length > 0) {
                  const browsing = historyIndex >= 0;
                  if (ta.value === "" || browsing || col === 0) {
                    e.preventDefault();
                    if (!browsing) savedDraftRef.current = { text: ta.value, pos };
                    const nextIndex = browsing ? Math.min(historyIndex + 1, userHistory.length - 1) : 0;
                    const target = userHistory[nextIndex];
                    setHistoryIndex(nextIndex);
                    setDraft(target);
                    // older recalls land the cursor at the START — pi's intent
                    // reading: arrowing up is reviewing what you said
                    requestAnimationFrame(() => ta.setSelectionRange(0, 0));
                    return;
                  }
                }
                if (e.key === "ArrowDown" && historyIndex >= 0 && onLastLine) {
                  e.preventDefault();
                  const nextIndex = historyIndex - 1;
                  if (nextIndex < 0) {
                    // back past the newest — the stashed draft returns exactly
                    const stash = savedDraftRef.current;
                    setHistoryIndex(-1);
                    setDraft(stash?.text ?? "");
                    const restorePos = stash?.pos ?? 0;
                    savedDraftRef.current = null;
                    requestAnimationFrame(() => ta.setSelectionRange(restorePos, restorePos));
                  } else {
                    const target = userHistory[nextIndex];
                    setHistoryIndex(nextIndex);
                    setDraft(target);
                    // newer recalls land at the END — arrowing down is getting
                    // ready to re-send
                    requestAnimationFrame(() => ta.setSelectionRange(target.length, target.length));
                  }
                  return;
                }
              }
              if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
              const wantsSend = shiftSends ? e.shiftKey && !e.ctrlKey && !e.metaKey : !e.shiftKey && !e.ctrlKey && !e.metaKey;
              if (wantsSend) {
                e.preventDefault();
                void send();
              }
            }}
            rows={2}
            />
          </div>
          <div className="composer-controls">
            {/* + menu — skills insert as /tokens at the caret; an agent persona
                binds to the draft and becomes the spawn-time system prompt */}
            <div className="composer-picker">
              <button
                className="composer-ctl composer-ctl-icononly"
                data-tip="添加——技能 / 智能体"
                onClick={() => { const n = openMenu === "plus" ? null : "plus"; setOpenMenu(n); if (n === "plus") setPlusSection(null); }}
              >
                <MIcon name="add_heavy" size={20} />
              </button>
              {openMenu === "plus" && (
                <div className="composer-menu composer-menu-up">
                  {plusSection === null && (
                    <>
                      {/* root: two entries only — drilling in keeps the popup
                          compact; the list belongs one level down, mirroring
                          the model picker's provider-first cascade */}
                      <button className="composer-menu-item plus-entry" onClick={() => setPlusSection("skills")}>
                        <span className="composer-menu-item-label">skills</span>
                        <span className="composer-menu-item-detail">插入 / 命令到光标处</span>
                      </button>
                      <button className="composer-menu-item plus-entry" onClick={() => setPlusSection("agents")}>
                        <span className="composer-menu-item-label">智能体</span>
                        <span className="composer-menu-item-detail">AI 将用身份工作和回答</span>
                      </button>
                    </>
                  )}
                  {plusSection === "skills" && (
                    <>
                      <button className="composer-menu-item plus-back" onClick={() => setPlusSection(null)}>
                        <span className="composer-menu-item-label">← 返回</span>
                      </button>
                      {arsenalSkills.length === 0 && <div className="composer-menu-empty">暂无技能</div>}
                      <div className="composer-menu-scroll">
                        {arsenalSkills.map((s) => (
                          <button key={s.name} className="composer-menu-item" data-tip={s.description || s.name}
                            onClick={() => { insertAtCaret("/" + s.name + " "); setOpenMenu(null); }}>
                            <span className="composer-menu-item-label">/{s.name}</span>
                          </button>
                        ))}
                      </div>
                    </>
                  )}
                  {plusSection === "agents" && (
                    <>
                      <button className="composer-menu-item plus-back" onClick={() => setPlusSection(null)}>
                        <span className="composer-menu-item-label">← 返回</span>
                      </button>
                      {agentList.length === 0 && <div className="composer-menu-empty">暂无智能体——去智能体页创建</div>}
                      <div className="composer-menu-scroll">
                        {agentList.map((a) => {
                          const bound = sessionAgentBindings.get(session.id)?.agentId === a.id;
                          return (
                            <button key={a.id} className={"composer-menu-item" + (bound ? " active" : "")} data-tip={a.description || a.name}
                              onClick={() => {
                                if (bound) sessionAgentBindings.delete(session.id);
                                else sessionAgentBindings.set(session.id, { agentId: a.id, name: a.name, icon: a.icon, systemPrompt: a.systemPrompt });
                                setActiveAgentId(bound ? "" : a.id);
                                setOpenMenu(null);
                              }}>
                              <span className="composer-menu-item-label">{a.icon ? a.icon + " " : ""}{a.name}</span>
                              {bound && <span className="composer-menu-item-detail">已启用</span>}
                            </button>
                          );
                        })}
                      </div>
                    </>
                  )}
                </div>
              )}
            </div>

            {/* security mode — writes the shared policy snapshot, the gate
                hot-reloads within 2s; live for every session without restart */}
            <div className="composer-picker">
              <button
                className="composer-ctl composer-ctl-icononly"
                data-tip={"安全模式：" + (secLevels.find((l) => l.id === secLevel)?.name ?? secLevel) + "——点击切换"}
                onClick={() => setOpenMenu(openMenu === "mode" ? null : "mode")}
              >
                {/* genuine google originals: shield_locked / verified_user /
                    remove_moderator — the shield itself carries the mode, no
                    menu-open needed to know which level is live */}
                <MIcon name={secLevel === "strict" ? "shield_locked" : secLevel === "off" ? "remove_moderator" : "verified_user"} size={18} />
              </button>
              {openMenu === "mode" && (
                <div className="composer-menu composer-menu-up">
                  {[...secLevels].sort((a, b) => ({ strict: 0, standard: 1, off: 2 }[a.id] ?? 9) - ({ strict: 0, standard: 1, off: 2 }[b.id] ?? 9)).map((l) => (
                    <button key={l.id} className={`composer-menu-item${secLevel === l.id ? " active" : ""}`}
                      onClick={() => {
                        setSecLevel(l.id);
                        void bridge.securitySetLevel(l.id).catch(() => {});
                        setOpenMenu(null);
                      }}>
                      <span className="composer-menu-item-label sec-item-label"><MIcon name={l.id === "strict" ? "shield_locked" : l.id === "off" ? "remove_moderator" : "verified_user"} size={15} />{l.name}</span>
                      <span className="composer-menu-item-detail">{l.description}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* quick phrases — operator-authored snippets, inserted at caret */}
            <div className="composer-picker">
              <button
                className="composer-ctl composer-ctl-icononly"
                data-tip="常用语——点击插入到光标处"
                onClick={() => setOpenMenu(openMenu === "phrases" ? null : "phrases")}
              >
                <MIcon name="docs_add_on" size={18} />
              </button>
              {openMenu === "phrases" && (
                <div className="composer-menu composer-menu-up">
                  <div className="composer-menu-title">常用语——点击插入到光标处</div>
                  {phrases.length === 0 && <div className="composer-menu-empty">还没有常用语——在下方添加</div>}
                  <div className="composer-menu-scroll">
                    {phrases.map((p, i) => (
                      <div key={i} className="composer-menu-item phrase-row">
                        <button className="phrase-insert" data-tip={p}
                          onClick={() => { insertAtCaret(p); setOpenMenu(null); }}>
                          {/* one line always — ellipsis carries the overflow,
                              the full text rides the tooltip */}
                          <span className="composer-menu-item-label phrase-label">{p}</span>
                        </button>
                        {phraseConfirmIdx === i ? (
                          <span className="phrase-confirm">
                            <button className="phrase-confirm-yes" data-tip="确认删除"
                              onClick={() => { persistPhrases(phrases.filter((_, j) => j !== i)); setPhraseConfirmIdx(null); }}>删</button>
                            <button className="phrase-confirm-no" data-tip="取消"
                              onClick={() => setPhraseConfirmIdx(null)}>留</button>
                          </span>
                        ) : (
                          <button className="phrase-delete" data-tip="删除"
                            onClick={() => setPhraseConfirmIdx(i)}>×</button>
                        )}
                      </div>
                    ))}
                  </div>
                  <div className="phrase-add">
                    <input
                      className="composer-menu-input"
                      placeholder="输入新的常用语，Enter 保存"
                      value={phraseDraft}
                      onChange={(e) => setPhraseDraft(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && phraseDraft.trim()) {
                          persistPhrases([...phrases, phraseDraft.trim()]);
                          setPhraseDraft("");
                        }
                      }}
                    />
                  </div>
                </div>
              )}
            </div>

            <span className="composer-controls-spacer" />

            {/* model picker — pref applies at spawn; on a live session the same
                choice hot-switches via pi_set_model, no restart needed */}
            <div className="composer-model-tools">
            <div className="composer-picker model-trigger">
              <button
                className="composer-ctl composer-text-ctl"
                aria-expanded={openMenu === "model"}
                data-tip="选择模型——新会话在 spawn 时生效，活会话立即热切换"
                onClick={() => {
                  const next = openMenu === "model" ? null : "model";
                  setOpenMenu(next);
                  if (next === "model") {
                    setCascadeProvider(null);
                    refreshModelPool();
                  }
                }}
              >
                <MIcon name="model" size={18} />
                <span className="composer-ctl-label">{displayModel || "默认模型"}</span>
              </button>
              {openMenu === "model" && (
                <>
                  <div className="composer-menu composer-cascade">
                    {(() => {
                      // two-level cascade: providers on the left rail, the chosen
                      // provider's models on the right — a flat 18+ row list forces
                      // scanning past foreign providers; grouping compresses the decision.
                      const groups: { provider: string; entries: PoolEntry[] }[] = [];
                      for (const e of poolEntries) {
                        let g = groups.find((x) => x.provider === e.provider);
                        if (!g) {
                          g = { provider: e.provider, entries: [] };
                          groups.push(g);
                        }
                        g.entries.push(e);
                      }
                      if (groups.length === 0) {
                        return (
                          <div className="composer-menu-empty">
                            {modelPoolLoaded ? "模型池为空——先去 设置 → 模型 配置供应商" : "加载中…"}
                          </div>
                        );
                      }
                      const activeGroup = cascadeProvider ? groups.find((g) => g.provider === cascadeProvider) : undefined;
                      return (
                        <div className={`cascade-cols${activeGroup ? " is-open" : ""}`}>
                          <div className="cascade-providers">
                            {groups.map((g) => (
                              <button
                                key={g.provider}
                                className={`cascade-provider${activeGroup?.provider === g.provider ? " active" : ""}`}
                                onClick={() => setCascadeProvider(g.provider)}
                              >
                                <span className="cascade-provider-name">{g.provider}</span>
                                <span className="cascade-provider-count">{g.entries.length}</span>
                                <svg className="cascade-provider-caret" width="12" height="12" viewBox="0 -960 960 960" fill="currentColor"><path d="M504-480 348-636q-11-11-11-28t11-28q11-11 28-11t28 11l184 184q6 6 8.5 13t2.5 15q0 8-2.5 15t-8.5 13L404-268q-11 11-28 11t-28-11q-11-11-11-28t11-28l156-156Z"/></svg>
                              </button>
                            ))}
                          </div>
                          {activeGroup && (
                            <div className="cascade-models">
                              {activeGroup.entries.map((e) => (
                                <button
                                  key={e.key}
                                  className={`composer-menu-item cascade-model${e.key === displayModel ? " active" : ""}`}
                                  data-tip={e.key}
                                  onClick={() => {
                                    applyModelPref(e.key);
                                    setOpenMenu(null);
                                  }}
                                >
                                  <span className="composer-menu-item-label">{e.id}</span>
                                  {(e.priceFactor != null || e.contextWindow) && (
                                    <span className="cascade-model-meta">
                                      {e.priceFactor != null ? `${e.priceFactor}×` : ""}
                                      {e.priceFactor != null && e.contextWindow ? " · " : ""}
                                      {e.contextWindow ? (e.contextWindow >= 1000000 ? `${e.contextWindow / 1000000}M`.replace(/\.0?M$/, "M") : `${Math.round(e.contextWindow / 1000)}K`) : ""}
                                    </span>
                                  )}
                                </button>
                              ))}
                            </div>
                          )}
                        </div>
                      );
                    })()}
                  </div>
                </>
              )}
            </div>

            {selectedLevel && !(levels.length === 1 && selectedLevel === "off") && (
              <ThinkingControl key={displayModel} levels={levels} selected={selectedLevel}
                open={openMenu === "thinking"} onToggle={() => setOpenMenu(openMenu === "thinking" ? null : "thinking")}
                onCommit={applyThinkingPref} />
            )}
            </div>

            <span className="composer-controls-spacer" />

            {/* prompt enhance — the rough draft leaves, a sharper one returns.
                Backend: pi-host one-shot completion through the same SDK */}
            <button
              className={`composer-ctl composer-enhance composer-ctl-icononly${enhancing ? " is-busy" : ""}`}
              disabled={!draft.trim() || enhancing}
              data-tip={enhancing ? "优化中…" : "提示词优化——把粗糙的草稿改写成更清晰的指令"}
              onClick={() => void runEnhance()}
            >
              <svg className={`composer-ctl-icon${enhancing ? " composer-enhance-spin" : ""}`} width="18" height="18" viewBox="0 -960 960 960" fill="currentColor"><path d="m375-120 13-82h93l89-556H439l-33 200h-85l46-282h518l-46 282h-85l32-200H655l-89 556h93l-13 82H375ZM154-700l10-60h129l-10 60H154Zm-26 165 10-60h129l-10 60H128ZM75-205l10-60h229l-9 60H75Zm27-165 10-60h229l-10 60H102Z"/></svg>
                          </button>

            {working ? (
              <button className="btn btn-danger" onClick={() => void abort()}>
                中断
              </button>
            ) : (
              <button className="composer-send" onClick={() => void send()} disabled={!draft.trim() && images.length === 0} data-tip="发送" aria-label="发送">
                <svg width="17" height="17" viewBox="0 -960 960 960" fill="currentColor"><path d="M433-135v-510L201-413l-66-67 345-346 346 346-67 67-232-232v510h-94Z"/></svg>
              </button>
            )}
          </div>
        </div>
              {stats?.tokens && (stats.userMessages ?? 0) > 0 && (
          <div className="composer-stats fleet-mono">
            <span>{stats.userMessages ?? 0} 轮</span>
            <span className="composer-stats-sep">|</span>
            <span>缓存命中 {Math.round(((stats.tokens.cacheRead ?? 0) / Math.max((stats.tokens.input ?? 0) + (stats.tokens.cacheRead ?? 0), 1)) * 100)}%</span>
            <span className="composer-stats-sep">|</span>
            <span>输入 {formatTokens(stats.tokens.input ?? 0)} tok · 输出 {formatTokens(stats.tokens.output ?? 0)} tok</span>
            {typeof stats.cost === "number" && stats.cost > 0 && (
              <>
                <span className="composer-stats-sep">|</span>
                <span>${stats.cost.toFixed(3)}</span>
              </>
            )}
            {(() => {
              const cu = stats.contextUsage;
              const pct = cu && typeof cu.tokens === "number" && cu.contextWindow > 0 ? cu.tokens / cu.contextWindow : null;
              const ringCls = pct === null ? "" : pct >= 0.85 ? " is-hot" : pct >= 0.6 ? " is-mid" : "";
              const C = 2 * Math.PI * 5.5;
              return (
                <span className="composer-stats-ringwrap">
                  <svg className={`composer-stats-ring${ringCls}`} width="14" height="14" viewBox="0 0 14 14">
                    <circle cx="7" cy="7" r="5.5" fill="none" className="ring-track" />
                    {pct !== null && (
                      <circle cx="7" cy="7" r="5.5" fill="none" className="ring-fill"
                        strokeDasharray={`${(pct * C).toFixed(2)} ${C.toFixed(2)}`}
                        transform="rotate(-90 7 7)" strokeLinecap="round" />
                    )}
                  </svg>
                  <span className="composer-stats-pop">
                    <span className="csp-row csp-head">
                      <span>上下文占用</span>
                      <span>{pct === null ? "未知" : `${pct < 0.1 ? (pct * 100).toFixed(1) : Math.round(pct * 100)}% · ${formatTokens(cu!.tokens!)} / ${formatTokens(cu!.contextWindow)}`}</span>
                    </span>
                    <span className="csp-bar"><span className={`csp-bar-fill${ringCls}`} style={{ width: `${Math.round((pct ?? 0) * 100)}%` }} /></span>
                    <span className="csp-row"><span>输入 / 输出</span><span>{formatTokens(stats.tokens.input ?? 0)} / {formatTokens(stats.tokens.output ?? 0)}</span></span>
                    <span className="csp-row"><span>缓存读 / 写</span><span>{formatTokens(stats.tokens.cacheRead ?? 0)} / {formatTokens(stats.tokens.cacheWrite ?? 0)}</span></span>
                    <span className="csp-row"><span>缓存命中率</span><span>{Math.round(((stats.tokens.cacheRead ?? 0) / Math.max((stats.tokens.input ?? 0) + (stats.tokens.cacheRead ?? 0), 1)) * 100)}%</span></span>
                    {stats.composition && (() => {
                      const c = stats.composition;
                      const sum = Math.max(c.system + c.tools + c.conversation, 1);
                      return (
                        <>
                          <span className="csp-divider" />
                          <span className="csp-row csp-head"><span>上下文构成</span><span>{formatTokens(c.system + c.tools + c.conversation)}</span></span>
                          <span className="csp-compose">
                            <span className="csp-seg csp-seg-sys" style={{ width: `${(c.system / sum) * 100}%` }} />
                            <span className="csp-seg csp-seg-tool" style={{ width: `${(c.tools / sum) * 100}%` }} />
                            <span className="csp-seg csp-seg-conv" style={{ width: `${(c.conversation / sum) * 100}%` }} />
                          </span>
                          <span className="csp-row csp-sub"><span><i className="csp-dot csp-dot-sys" />系统</span><span>{formatTokens(c.system)}</span></span>
                          <span className="csp-row csp-sub"><span><i className="csp-dot csp-dot-tool" />工具</span><span>{formatTokens(c.tools)}</span></span>
                          <span className="csp-row csp-sub"><span><i className="csp-dot csp-dot-conv" />对话</span><span>{formatTokens(c.conversation)}</span></span>
                        </>
                      );
                    })()}
                    {(stats.hitRateSnapshots ?? 0) > 0 && (
                      <>
                        <span className="csp-row"><span>最新命中率</span><span>{Math.round((stats.latestHitRate ?? 0) * 100)}%</span></span>
                        <span className="csp-row"><span>会话平均命中率</span><span>{Math.round((stats.avgHitRate ?? 0) * 100)}%（{stats.hitRateSnapshots} 次快照）</span></span>
                      </>
                    )}
                    <span className="csp-row"><span>轮次</span><span>{stats.userMessages ?? 0}</span></span>
                  </span>
                </span>
              );
            })()}
          </div>
        )}
              </div>
      {railTurns.length >= 2 && tickPos.some((y) => y >= 0) && (
        <SessionRail
          turns={railTurns}
          positions={tickPos}
          activeIndex={activeTick}
          height={railHeight}
          onJump={jumpToTurn}
        />
      )}
      {drawerOpen && session.cwd && <FileDrawer root={session.cwd} onClose={() => setDrawerOpen(false)} />}
    </div>
  );
}

/// Chip layer tokenizer — mirrors the wire token convention exactly:
/// `@"quoted path"` and `@bare-path` are file mentions (info blue), a leading
/// `/token` is a command (skill purple). Everything else renders as plain text.
/// Width preservation is the hard requirement: chips carry no width-altering
/// padding (compensated by negative margins in CSS).
function renderChipLayer(text: string): React.ReactNode {
  if (!text) return null;
  const TOKEN_RE = /@\"[^\"\n]*\"|@[^\s@]+/g;
  const out: React.ReactNode[] = [];
  let last = 0;
  let m: RegExpExecArray | null;
  let i = 0;
  while ((m = TOKEN_RE.exec(text)) !== null) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const token = m[0];
    // leading slash command at position 0 reads as command chip; @ tokens read
    // as file chips — the color semantics match v1 (file #60a5fa, skill #a78bfa)
    out.push(
      <span key={i++} className="composer-chip composer-chip-file">
        {token}
      </span>,
    );
    last = m.index + token.length;
  }
  if (last < text.length) out.push(text.slice(last));
  // leading slash-command token — command chip overlay (position-0 only)
  if (text.startsWith("/") && out.length > 0 && typeof out[0] === "string") {
    const head = out[0] as string;
    const sp = head.search(/[\s]/);
    const cmd = sp < 0 ? head : head.slice(0, sp);
    if (/^\/\S+$/.test(cmd)) {
      out[0] = (
        <>
          <span className="composer-chip composer-chip-command">{cmd}</span>
          {sp < 0 ? "" : head.slice(sp)}
        </>
      );
    }
  }
  return out;
}

/// Tolerant text extraction — pi event payload shapes vary by event type;
/// read whatever message object is present and concatenate its text parts.
function extractMessageText(payload: Record<string, unknown>): string | null {
  const candidates = [payload.message, (payload.assistantMessageEvent as Record<string, unknown>)?.message];
  for (const candidate of candidates) {
    const msg = candidate as Record<string, unknown> | undefined;
    if (!msg) continue;
    const content = msg.content;
    if (!Array.isArray(content)) continue;
    let text = "";
    for (const part of content as Record<string, unknown>[]) {
      if (part.type === "text" && typeof part.text === "string") {
        if (text) text += "\n";
        text += part.text;
      }
    }
    if (text) return text;
  }
  return null;
}

/// thinking parts stream inside the same content array as text — but they are
/// a separate timeline species (collapsible process row, not prose). extracting
/// them is what makes long reasoning VISIBLE while it generates; before this
/// existed, a thinking-heavy turn rendered as a dead screen for minutes.
function extractThinkingText(payload: Record<string, unknown>): string | null {
  const candidates = [payload.message, (payload.assistantMessageEvent as Record<string, unknown>)?.message];
  for (const candidate of candidates) {
    const msg = candidate as Record<string, unknown> | undefined;
    if (!msg) continue;
    const content = msg.content;
    if (!Array.isArray(content)) continue;
    let text = "";
    for (const part of content as Record<string, unknown>[]) {
      if (part.type === "thinking" && typeof part.thinking === "string") {
        if (text) text += "\n";
        text += part.thinking;
      }
    }
    if (text) return text;
  }
  return null;
}

/// compact duration: 8.4s below a minute, 2m 05s beyond
function formatEndedAt(ts: number): string {
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/// rhythm-cue formatting: sub-second costs read in ms like v1, beyond that
/// tenths of a second — precision matching the magnitude, never noise digits
/// fnv1a-64 over utf-8 — must agree byte-for-byte with the rust scanner's
/// implementation; the sidecar keys are only meaningful if both sides hash
/// the same text into the same hex
function fnv1aHex(text: string): string {
  let h = 0xcbf29ce484222325n;
  const bytes = new TextEncoder().encode(text);
  for (const b of bytes) {
    h ^= BigInt(b);
    h = BigInt.asUintN(64, h * 0x100000001b3n);
  }
  return h.toString(16).padStart(16, "0");
}

function fmtMs(ms: number): string {
  return ms < 1000 ? `${Math.round(ms)}ms` : `${(ms / 1000).toFixed(1)}s`;
}

function formatDuration(ms: number): string {
  const s = ms / 1000;
  if (s < 60) return `${s.toFixed(1)}s`;
  const m = Math.floor(s / 60);
  return `${m}m ${Math.round(s % 60)}s`;
}

/// Live thinking rows: at most one streams at a time. update it wherever it
/// sits (tool rows may already trail it); otherwise append — a fresh message's
/// reasoning correctly lands AFTER the previous message's tool rows.
/// idempotent against terminal re-upserts: message_end and turn_end carry the
/// SAME final frame — without the identity check the second arrival appends a
/// phantom duplicate after the settled original.
function upsertStreamingThinking(prev: TimelineEntry[], text: string): TimelineEntry[] {
  for (let i = prev.length - 1; i >= 0; i--) {
    if (prev[i].role !== "thinking") continue;
    if (prev[i].text === text) return prev;
    if (prev[i].streaming) {
      const next = [...prev];
      next[i] = { ...next[i], text };
      return next;
    }
    break;
  }
  return [...prev, { key: nextKey(), role: "thinking", text, streaming: true, thinkStartMs: Date.now() }];
}

/// message end / turn end / abort: every streaming thinking row settles.
/// rows that never received content (abort mid-arguments) leave no husk.
function finalizeThinkingRows(prev: TimelineEntry[]): TimelineEntry[] {
  let changed = false;
  const next: TimelineEntry[] = [];
  for (const entry of prev) {
    if (entry.role === "thinking" && entry.streaming) {
      changed = true;
      if (entry.text.trim()) {
        const thinkMs = entry.thinkStartMs ? Date.now() - entry.thinkStartMs : entry.thinkMs;
        next.push({ ...entry, streaming: false, thinkMs, thinkStartMs: undefined });
      }
    } else {
      next.push(entry);
    }
  }
  return changed ? next : prev;
}

/// Streaming entries update in place: one streaming slot per turn.
/// role-aware — a streaming THINKING row sitting on top must never absorb
/// prose text: text always forms its own assistant row beneath the reasoning.
function upsertStreaming(prev: TimelineEntry[], text: string): TimelineEntry[] {
  const last = prev[prev.length - 1];
  if (last?.streaming && last.role === "assistant") {
    return [...prev.slice(0, -1), { ...last, text }];
  }
  return [...prev, { key: nextKey(), role: "assistant", text, streaming: true }];
}

/// Provenance attaches to the last assistant entry wherever it sits — trailing
/// tool rows or a turn_end that beat message_end must not silently drop it.
function attachMeta(prev: TimelineEntry[], meta: TimelineEntry["meta"]): TimelineEntry[] {
  if (!meta) return prev;
  for (let i = prev.length - 1; i >= 0; i--) {
    if (prev[i].role === "assistant") {
      const entry = prev[i];
      const next = { ...entry, streaming: false, meta: entry.meta ?? meta };
      return [...prev.slice(0, i), next, ...prev.slice(i + 1)];
    }
  }
  return prev;
}

function finalizeStreaming(prev: TimelineEntry[], finalText: string | null, meta?: TimelineEntry["meta"]): TimelineEntry[] {
  // position-independent settlement. the streaming entry is NOT always the
  // last row: a steered mid-turn insertion lands its optimistic user echo
  // after the still-streaming assistant entry (and tool rows can trail too) —
  // the old last-row check then bailed out and the entry streamed forever,
  // cursor and all. every streaming entry is definitionally complete once
  // message_end/turn_end arrives, so settle them all wherever they sit.
  if (!prev.some((e) => e.streaming && e.role === "assistant")) return prev;
  let terminalSeen = false;
  const next: TimelineEntry[] = [];
  for (let i = prev.length - 1; i >= 0; i--) {
    const entry = prev[i];
    if (!entry.streaming || entry.role !== "assistant") {
      next.unshift(entry);
      continue;
    }
    // finalText/meta describe the turn's TERMINAL message — the last streaming
    // entry — never the stranded earlier ones, which keep their own text bare
    const isTerminal = !terminalSeen;
    terminalSeen = true;
    const text = isTerminal && finalText != null ? finalText : entry.text;
    if (!text) continue; // empty husk (interrupted before the first token) drops
    // later finalize calls (turn_end after message_end) must not strip the
    // provenance already attached — meta only ever accumulates
    next.unshift({ ...entry, text, streaming: false, meta: isTerminal ? meta ?? entry.meta : entry.meta });
  }
  return next;
}


/// Process group — a consecutive run of thinking/tool rows folded behind one
/// quiet bar once its work settles. the turn's end state is a clean narrative:
/// prose carries the story, evidence folds into these bars, expandable on tap.
/// open-state resolution lives in the parent (live rows force open, user
/// toggle overrides) — the group itself is a pure presentation unit.
/// TurnProcessArtifact — the settled turn's archive box. one per turn, never
/// the group era's scattered shards: every thought, tool call and narration
/// of the turn folds behind a single summary band. the band must let the
/// operator recall what the turn DID without opening it — stats, wall-clock
/// cost, the last action taken — and failure/interruption visibility may
/// never demote behind the fold. expanded content renders at the same full
/// size as the live rows: folding is space management, not information
/// demotion.
function ProcessGroup({
  entries,
  open,
  onToggle,
  aborted,
  durationMs,
  sessionPath,
}: {
  entries: TimelineEntry[];
  open: boolean;
  onToggle: () => void;
  aborted?: boolean;
  durationMs?: number;
  sessionPath?: string;
}) {
  const thinkCount = entries.filter((e) => e.role === "thinking").length;
  const toolCount = entries.filter((e) => e.role === "tool").length;
  const failCount = entries.filter((e) => e.role === "tool" && e.tool?.is_error).length;
  const stats: string[] = [];
  if (thinkCount > 0) stats.push(`${thinkCount} 思考`);
  if (toolCount > 0) stats.push(`${toolCount} 工具`);
  if (durationMs) stats.push(fmtMs(durationMs));
  // the band's memory anchor: the last thing the turn actually DID — a tool
  // action if there was one, else the tail of the final narration
  const lastTool = [...entries].reverse().find((e) => e.role === "tool" && e.tool);
  const lastNarration = [...entries].reverse().find((e) => e.role === "assistant" && e.text.trim());
  const lastAction = lastTool?.tool
    ? `${getToolPhrase(lastTool.tool.name, lastTool.tool.args ?? {}).verb} ${lastTool.tool.summary ?? ""}`.trim()
    : (lastNarration?.text.trim().split("\n").find((l) => l.trim()) ?? "").slice(0, 80);
  return (
    <div className={`tp-artifact${open ? " is-open" : ""}`}>
      <button type="button" className="tp-band" onClick={onToggle}>
        <span className="proc-chevron"><MIcon name={open ? "keyboard_double_arrow_down" : "keyboard_arrow_right"} size={14} /></span>
        <span className="tp-gear"><MIcon name="settings" size={13} /></span>
        <span className="tp-title">执行过程</span>
        <span className="tp-stats">{stats.join(" · ")}</span>
        
        {aborted && <span className="tp-aborted"><MIcon name="pause" size={10} />已中断</span>}
      </button>
      {!open && lastAction && (
        <div className="tp-last" onClick={onToggle}>
          <span className="tp-last-label">最后</span>
          <span className="tp-last-text">{lastAction}</span>
        </div>
      )}
      {open && (
        <div className="tp-body">
          {entries.map((e) =>
            e.role === "thinking" ? (
              <ThinkingRow key={e.key} text={e.text} streaming={e.streaming} thinkMs={e.thinkMs} thinkStartMs={e.thinkStartMs} />
            ) : e.role === "tool" && e.tool ? (
              <ToolRow key={e.key} tool={e.tool} sessionPath={sessionPath} />
            ) : e.role === "assistant" ? (
              <div key={e.key} className="tp-narration">{e.text}</div>
            ) : null,
          )}
        </div>
      )}
    </div>
  );
}

/// Thinking process — lightweight collapsible row, collapsed by default.
/// Quiet typography: the work narrative, dimmed but readable on demand.
function ThinkingRow({ text, streaming, thinkMs, thinkStartMs }: { text: string; streaming?: boolean; thinkMs?: number; thinkStartMs?: number }) {
  const [open, setOpen] = useState(false);
  // streaming rows carry a live clock: the label ticks elapsed tenths so the
  // user watches reasoning cost accumulate instead of wondering whether the
  // machine is alive. interval scope is this row only — cheap by construction
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!streaming) return;
    const id = setInterval(() => setTick((t) => t + 1), 150);
    return () => clearInterval(id);
  }, [streaming]);
  const liveMs = streaming && thinkStartMs ? Date.now() - thinkStartMs : undefined;
  // first meaningful line as the collapsed preview — thinking rows stop being
  // dead chrome and start carrying the reasoning's actual thread
  const preview = text.split("\n").map((l) => l.trim()).find((l) => l.length > 0) ?? "";
  const clipped = preview.length > 72 ? preview.slice(0, 72) + "…" : preview;
  return (
    <div className={`thinking-row${open ? " is-open" : ""}${streaming ? " is-streaming" : ""}`}>
      <button className="thinking-trigger" onClick={() => setOpen(!open)}>
        <span className="proc-chevron"><MIcon name={open ? "keyboard_double_arrow_down" : "keyboard_arrow_right"} size={14} /></span>
        <span className="thinking-label">
          {streaming ? `正在思考 ${fmtMs(liveMs ?? 0)}` : thinkMs ? `思考了 ${fmtMs(thinkMs)}` : "思考过程"}
        </span>
        {!open && clipped && <span className="thinking-preview">{clipped}</span>}
      </button>
      {open && <div className="thinking-body">{text}</div>}
    </div>
  );
}

// ---- lazy image pipeline (#10) — thumbnails fetch only when scrolled into
// view (an expanded flashing turn can hold 60+ image rows; eager burst would
// be 60 full jsonl scans at once), four at a time through the gate, each
// bytes payload cached by toolCallId for the rest of the session. a fetch
// that comes back empty removes the badge entirely — no dead-image chrome,
// ever.
const imgThumbCache = new Map<string, string | null>();
const imgInflight = new Map<string, Promise<unknown>>();
let imgActive = 0;
const imgWaiters: (() => void)[] = [];
async function fetchToolImage(sessionPath: string, toolCallId: string): Promise<string | null> {
  const key = sessionPath + "|" + toolCallId;
  if (imgThumbCache.has(key)) return imgThumbCache.get(key) ?? null;
  if (imgInflight.has(key)) {
    await imgInflight.get(key);
    return imgThumbCache.get(key) ?? null;
  }
  const task = (async () => {
    if (imgActive >= 4) await new Promise<void>((res) => imgWaiters.push(res));
    imgActive++;
    try {
      const img = await bridge.sessionsReadToolImage(sessionPath, toolCallId);
      imgThumbCache.set(key, img?.data ? `data:${img.mimeType || "image/png"};base64,${img.data}` : null);
    } catch {
      imgThumbCache.set(key, null);
    } finally {
      imgActive--;
      imgWaiters.shift()?.();
    }
  })();
  imgInflight.set(key, task);
  await task;
  imgInflight.delete(key);
  return imgThumbCache.get(key) ?? null;
}

/// The thumbnail IS the information — a generic icon says nothing, the actual
/// frame the model saw says everything. sits next to the path it belongs to
/// (proximity, not exile at the row's far edge). loading is a quiet pulse in
/// the frame; failure removes the chip entirely.
function ToolImgThumb({ sessionPath, toolCallId, caption }: { sessionPath?: string; toolCallId: string; caption: string }) {
  const [url, setUrl] = useState<string | null | undefined>(undefined);
  const [lightbox, setLightbox] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || !sessionPath) return;
    let cancelled = false;
    const load = () => void fetchToolImage(sessionPath, toolCallId).then((u) => { if (!cancelled) setUrl(u); });
    if (typeof IntersectionObserver === "undefined") { load(); return; }
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) { io.disconnect(); load(); }
    }, { rootMargin: "240px" });
    io.observe(el);
    return () => { cancelled = true; io.disconnect(); };
  }, [sessionPath, toolCallId]);
  useEffect(() => {
    if (!lightbox) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setLightbox(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [lightbox]);
  if (url === null) return null;
  return (
    <>
      <span
        ref={ref}
        role="button"
        className={`tool-img-thumb${url ? " is-loaded" : ""}`}
        data-tip="查看 AI 当时看到的图"
        onClick={(e) => { e.stopPropagation(); if (url) setLightbox(true); }}
      >
        {url ? <img src={url} alt="" draggable={false} /> : <span className="tool-img-thumb-pulse" />}
      </span>
      {lightbox && url && (
        <div className="img-lightbox" onClick={() => setLightbox(false)}>
          <img src={url} alt="" onClick={(e) => e.stopPropagation()} />
          <div className="img-lightbox-caption">{caption}</div>
        </div>
      )}
    </>
  );
}

/// Tool call — v1's quiet process-row anatomy (ZCode language): borderless row,
/// semantic verb as the main label, mono object as scan anchor, NO badge on
/// success ("无状态即成功" — quiet rows read as the work narrative, not machine
/// logs). Raw tool name + full summary + duration retreat to the row tooltip.
/// Expanded detail hangs off a left rail; bash renders terminal-style, file
/// tools render inline diffs reconstructed from args.
function ToolRow({ tool, sessionPath }: { tool: NonNullable<import("../atoms").TimelineEntry["tool"]>; sessionPath?: string }) {
  const [open, setOpen] = useState(false);
  const running = tool.running === true;
  // running rows tick elapsed time where the settled duration will land —
  // the cost of the work is visible while it happens, not just after
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!running) return;
    const id = setInterval(() => setTick((t) => t + 1), 150);
    return () => clearInterval(id);
  }, [running]);
  const liveMs = running && tool.startMs ? Date.now() - tool.startMs : undefined;
  const phrase = getToolPhrase(tool.name, tool.args ?? {});
  // Model-initiated skill load: read tool on a SKILL.md reads as cognition
  const skillName = readSkillName(tool);
  const diff = toolDiffTarget(tool.name, tool.args);
  const isShell = ["bash", "shell", "cmd", "powershell", "run"].includes(tool.name.toLowerCase());
  const titleParts = [skillName ? `skill:${skillName}` : tool.name, tool.summary];
  if (!running && tool.duration_ms !== undefined) titleParts.push(`耗时 ${(tool.duration_ms / 1000).toFixed(1)}s`);
  return (
    <div className={`tool-row${open ? " is-open" : ""}${tool.is_error ? " is-error" : ""}${running ? " is-running" : ""}`}>
      <button className="tool-trigger" onClick={() => setOpen(!open)} data-tip={titleParts.filter(Boolean).join("\n")} aria-expanded={open}>
        <span className="proc-chevron"><MIcon name={open ? "keyboard_double_arrow_down" : "keyboard_arrow_right"} size={14} /></span>
        <span className="tool-verb">{skillName ? `skill:${skillName}` : phrase.verb}</span>
        {tool.is_error && <span className="tool-badge-error">失败</span>}
        {(phrase.object || tool.summary) && !skillName && (
          <span className="tool-object" data-tip={phrase.object || tool.summary}>
            {phrase.object || tool.summary}
          </span>
        )}
        {tool.has_image && <ToolImgThumb sessionPath={sessionPath} toolCallId={tool.id} caption={tool.summary || tool.name} />}
        {running && liveMs !== undefined && <span className="tool-duration is-live">{fmtMs(liveMs)}</span>}
        {!running && tool.duration_ms !== undefined && (
          <span className="tool-duration">{fmtMs(tool.duration_ms)}</span>
        )}
      </button>
      {open && (
        <div className="tool-detail">
          {diff && (
            <div className="tool-diff">
              {diff.path && <div className="tool-diff-path">{diff.path}</div>}
              <pre className="tool-diff-body">
                {diff.lines.map((line, i) => (
                  <div key={i} className={`tool-diff-line is-${line.kind}`}>
                    <span className="tool-diff-sign">{line.kind === "add" ? "+" : line.kind === "del" ? "−" : " "}</span>
                    {line.text || " "}
                  </div>
                ))}
              </pre>
            </div>
          )}
          {tool.result_text && (
            isShell ? (
              <pre className="tool-result tool-result-terminal">{tool.result_text}</pre>
            ) : (
              !diff && <pre className="tool-result">{tool.result_text}</pre>
            )
          )}
          {!tool.result_text && !diff && <div className="tool-result-empty">{running ? "执行中…" : "（无输出文本）"}</div>}
        </div>
      )}
    </div>
  );
}

/// Model-triggered skill detection: pi instructs the LLM to read SKILL.md to
/// load a skill — a read whose path ends in SKILL.md is a skill invocation,
/// labeled by its parent directory name.
function readSkillName(tool: NonNullable<import("../atoms").TimelineEntry["tool"]>): string | undefined {
  if (tool.name.toLowerCase() !== "read") return;
  const raw = String(tool.args?.path ?? tool.args?.filePath ?? tool.args?.file_path ?? "");
  if (!raw) return;
  const segs = raw.split(/[\\/]/).filter(Boolean);
  const fileName = segs[segs.length - 1] ?? "";
  if (fileName.toUpperCase() !== "SKILL.MD") return;
  return segs[segs.length - 2] ?? fileName;
}


/// User bubble actions — copy / edit-resend / fork / delete. file-level
/// rewind was deliberately rejected: git+AI covers it better (arbitrary
/// commit precision vs checkpoint granularity), and delete already owns
/// conversation-level rollback.
export interface UserBubbleActions {
  onCopy: () => void;
  onEditResend: () => void;
  onFork: () => void;
  onDelete: () => void;
  /// mutation in flight — action row stays visible but inert
  busy: boolean;
}

/// Timestamp in v1's `MM/DD HH:mm` — the bubble's provenance line.
function formatBubbleTime(iso?: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  const hh = String(d.getHours()).padStart(2, "0");
  const mi = String(d.getMinutes()).padStart(2, "0");
  return `${mm}/${dd} ${hh}:${mi}`;
}

/// User bubble with 8-line clamp for long messages — long instructions
/// must not dominate the timeline (v1 proven pattern). below the body:
/// timestamp right-aligned + hover-revealed action bar (v1 layout).
/// attachment zone — the bubble's second layer. images are real thumbnails
/// (the byte itself is the recognition cue), pastes are document cards with
/// size meta + first-line preview. both open their own viewing stage;
/// neither ever degenerates into bracket-litter inside the prose.
function AttachmentZone({ attachments }: { attachments: import("../atoms").BubbleAttachment[] }) {
  const [zoomImg, setZoomImg] = useState<import("../atoms").BubbleAttachment | null>(null);
  const [viewPaste, setViewPaste] = useState<import("../atoms").BubbleAttachment | null>(null);
  useEffect(() => {
    if (!zoomImg && !viewPaste) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { setZoomImg(null); setViewPaste(null); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [zoomImg, viewPaste]);
  return (
    <>
      <div className="att-zone">
        {attachments.map((att, i) => att.kind === "image" ? (
          <button key={i} className="att-img" onClick={(e) => { e.stopPropagation(); setZoomImg(att); }}>
            <img src={`data:${att.mimeType};base64,${att.data}`} alt="粘贴的图片" />
          </button>
        ) : (
          <button key={i} className="att-paste" onClick={(e) => { e.stopPropagation(); setViewPaste(att); }}>
            <span className="att-paste-tile"><MIcon name="article" size={16} /></span>
            <span className="att-paste-meta">
              <span className="att-paste-title">粘贴文本 · {(att.chars ?? 0).toLocaleString()} 字</span>
              <span className="att-paste-preview">{att.preview}</span>
            </span>
          </button>
        ))}
      </div>
      {zoomImg && createPortal(
        <div className="img-lightbox" onClick={() => setZoomImg(null)}>
          <img className="img-lightbox-img" src={`data:${zoomImg.mimeType};base64,${zoomImg.data}`} alt="粘贴的图片" />
        </div>,
        document.body,
      )}
      {viewPaste && createPortal(
        <div className="paste-preview-stage" onClick={() => setViewPaste(null)}>
          <div className="paste-preview-panel" onClick={(e) => e.stopPropagation()}>
            <div className="paste-preview-head">
              <span className="paste-preview-title">
                粘贴文本 · {(viewPaste.chars ?? 0).toLocaleString()} 字 · {(viewPaste.lines ?? 0).toLocaleString()} 行
              </span>
              <button className="paste-preview-close" onClick={() => setViewPaste(null)}>
                <MIcon name="close" size={15} />
              </button>
            </div>
            <pre className="paste-preview-body">{viewPaste.content}</pre>
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}

function UserBubble({ text, ts, actions, attachments }: { text: string; ts?: string; actions?: UserBubbleActions; attachments?: import("../atoms").BubbleAttachment[] }) {
  const [expanded, setExpanded] = useState(false);
  const [copied, setCopied] = useState(false);
  const lines = text.split("\n").length;
  const long = lines > 8 || text.length > 400;
  const time = formatBubbleTime(ts);
  return (
    <div className="tl-user-wrap">
      <div className="tl-user-anchor">
        <div className={`tl-user-bubble${expanded ? " is-expanded" : ""}`}>

        {text}
        {attachments && attachments.length > 0 && <AttachmentZone attachments={attachments} />}
        {long && (
          <button className="tl-user-expand" onClick={() => setExpanded(!expanded)}>
            {expanded ? "收起" : "展开"}
          </button>
        )}
      </div>

      {actions && (
          <div className={`tl-user-actions${actions.busy ? " is-busy" : ""}`}>
              <button
                className="tl-user-action"
                data-tip="复制"
                onClick={() => {
                  actions.onCopy();
                  setCopied(true);
                  setTimeout(() => setCopied(false), 1200);
                }}
              >
                <MIcon name={copied ? "check" : "content_copy"} size={15} />
              </button>
              <button className="tl-user-action" data-tip="修改提示词重新发送" onClick={actions.onEditResend} disabled={actions.busy}>
                <MIcon name="edit" size={15} />
              </button>
              <button className="tl-user-action" data-tip="从此处分叉新会话" onClick={actions.onFork} disabled={actions.busy}>
                <MIcon name="fork_right" size={15} />
              </button>
              <button className="tl-user-action is-danger" data-tip="删除这条及之后" onClick={actions.onDelete} disabled={actions.busy}>
                <MIcon name="delete" size={15} />
              </button>
          </div>
        )}
      </div>
        {time && (
          <div className="tl-user-foot">
            <time className="tl-user-time">{time}</time>
          </div>
        )}
    </div>
  );
}


/// Key-argument summary mirroring the Rust extractor — the trigger row's intent.
function formatTokens(n: number): string {
  if (n >= 1e9) return (n / 1e9).toFixed(2) + "B";
  if (n >= 1e6) return (n / 1e6).toFixed(2) + "M";
  if (n >= 1e3) return (n / 1e3).toFixed(1) + "K";
  return String(n);
}

function summarizeToolArgs(name: string, args: Record<string, unknown>): string {
  const picker = ["bash", "shell", "cmd", "powershell"].includes(name)
    ? args.command
    : ["read", "write", "edit", "ls", "glob", "grep"].includes(name)
      ? (args.path ?? args.file_path)
      : undefined;
  const raw = typeof picker === "string" ? picker : (Object.values(args).find((v) => typeof v === "string") as string) ?? "";
  const oneLine = raw.replace(/\n/g, " ⏎ ");
  return oneLine.length > 120 ? oneLine.slice(0, 120) + "…" : oneLine;
}

/// tool_execution_end carries result content in a few possible shapes — tolerant extraction.
/// image bytes in a tool result are the authority for the lightbox badge —
/// extensions lie (a .png path may hold text), the content array never does
function extractToolHasImage(payload: Record<string, unknown>): boolean {
  const result = payload.result as Record<string, unknown> | undefined;
  const content = result?.content ?? payload.content;
  return Array.isArray(content) && content.some((part) => typeof part === "object" && part !== null && (part as Record<string, unknown>).type === "image");
}

function extractToolResultText(payload: Record<string, unknown>): string | undefined {
  const result = payload.result as Record<string, unknown> | undefined;
  const content = result?.content ?? payload.content;
  if (Array.isArray(content)) {
    const text = content
      .filter((part): part is Record<string, unknown> => typeof part === "object" && part !== null)
      .filter((part) => part.type === "text" && typeof part.text === "string")
      .map((part) => part.text as string)
      .join("\n");
    if (text) return text.length > 4000 ? text.slice(0, 4000) + "…" : text;
  }
  return undefined;
}
