// SessionDetailPage — the pi interaction surface. Highest-risk integration in v2:
// pi-host event stream rendered live for the first time.
//
// Design discipline: this is a developer console, not a consumer chat app —
// document-style timeline (left-aligned, full-width), role labels small and quiet,
// accent color only on the user marker + working pulse. No bubbles, no avatars.
import { Fragment, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Streamdown, defaultUrlTransform } from "streamdown";
import { code } from "@streamdown/code";
import { useAtom, useAtomValue, useSetAtom } from "jotai";
import { isLeader } from "./staffPolicy";
import { resolveReplyIdentity } from "../employeeIdentity";
import { freshEmployeeSpawnPrompt, isHrBinding } from "../employeeContext";
import { alignTurnIdentities, appendTurnIdentity, readTurnIdentities, rekeyTurnIdentities, stripTurnMessageIdentity, wrapTurnMessage, type TurnIdentitySnapshot } from "../turnIdentity";
import { ordinaryDraftsAtom, arsenalRevisionAtom, bindSessionEmployee, cacheEmployee, employeeSpawnPrompt, employeesRevisionAtom, pruneEmployeeBindings, refreshEmployeeCache, loadSessionsAtom, messageQueueFamily, openSessionAtom, patchOpenSessionAtom, projectsAtom, rekeySessionEmployeeBinding, sessionEmployeeBindings, setDraftCwdAtom, settingsAtom, themeAtom, toastAtom, unbindSessionEmployee, type QueuedMessage, type TimelineEntry } from "../atoms";
import { bridge, onPiHostEvent, type FetchedModel, type HistoryEntry, type SessionModelState } from "../bridge";
import { companyApi, type Employee } from "../company";
import { PortraitImage } from "../components/RoomPortrait";
import { MIcon } from "../components/MIcon";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { UserBubble } from "../components/UserBubble";
import { ComposerImageDeck, MAX_DECK_IMAGES, type DeckImage } from "../components/ComposerImageDeck";
import { ContextMeter } from "../components/ContextMeter";
import { buildContextKinds, type ContextExtraRow } from "../components/contextMeterModel";
import { EnhanceIcon, PromptEnhanceStage } from "../components/PromptEnhanceStage";
import { burstEnhanceParticles } from "../components/promptEnhance";
import { PasteChips, type PasteChipData } from "../components/PasteChips";
import { WorkingIndicator } from "../components/WorkingIndicator";
import { AgentIdentityHead } from "../components/AgentIdentityHead";
import { ThoughtChainPanel } from "../components/ThoughtChain";
import { FileChangeCard } from "../components/FileChangeCard";
import { ThoughtStream } from "../components/ThoughtStream";
import { buildTurnFileChanges } from "./sessionFileChanges";
import { deriveWorkingPhase } from "./workingPhase";
import { invalidateSessionHistory, loadSessionHistory, peekSessionHistory } from "./sessionHistoryCache";
import { ThinkingControl } from "../components/ThinkingControl";
import { composerThinkingLevels } from "../components/settings/lib/thinkingLevels";
import { useT } from "../i18n";
import { FileDrawer } from "./FileDrawer";
import { FileChip, linkAsFilePath, textAsFilePath, fileBaseName, fileChipMenuItems } from "../components/FileChip";
import { MermaidBlock, MermaidStreamingContext } from "../components/MermaidBlock";
import { DiagramBlock } from "../components/DiagramBlock";
import { MarkdownCodeBlock } from "../components/MarkdownCodeBlock";
import { codeLanguageFromClass, isCopyableTextBlock } from "../components/markdownCodeRule";
import { applyAssistantFrame, applyToolFrame, assistantMessage, finalizeStreamingRows, maySettle, reopenRun, settleTimelineRun, terminalAssistant, type AssistantRows, type SessionEvent } from "./sessionDetailEvents";
import { composeQueueWire } from "../components/queueWire";
import { MODEL_STORAGE_KEY, THINKING_STORAGE_KEY, readModelPref, readThinkingPref } from "../components/modelPref";
import { kickQueue, pump, registerQueueSender } from "../components/queuePump";
import { getToolPhrase } from "./toolPhrase";
import { toolDiffTarget } from "./toolDiff";
import { toolIcon, skillIcon } from "./toolIcons";
import { NewChatBackdrop } from "../components/backdrops";
import { ContextMenu, useContextMenuState, anyContextMenuOpen } from "../components/ContextMenu";
import apixWhitePng from "../assets/apix-white.png";
import apixBluePng from "../assets/apix-blue.png";
import type { RailTurn } from "../components/SessionRail";
import { SessionDial } from "../components/SessionDial";
import { InterruptedSend } from "../components/InterruptedSend";
import { DraftRecovery } from "../components/DraftRecovery";
import { openOutbox, releaseQueued, canEditQueued } from '../components/queuePersistence';
import { QueueStrip } from "../components/QueueStrip";
import { moveQueueItem } from "../components/queueOrder";
import { composerFor, makeComposerStash, type ComposerStash } from "../components/composerStash";

let keyCounter = 0;
const nextKey = () => ++keyCounter;

function mapHistoryEntries(history: HistoryEntry[]): TimelineEntry[] {
  return history.flatMap((h): TimelineEntry[] => {
    if (h.kind === "message") {
      // assistant rows carry the file's own turn record — the meta strip
      // renders identically for live and reloaded sessions, which is the
      // persistence requirement: the jsonl IS the clock. A toolUse
      // message (interim narration with a toolCall) never owns the strip.
      const meta =
        h.role === "assistant" && h.stop_reason !== "toolUse" && (h.model || h.provider)
          ? {
              model: [h.provider, h.model].filter(Boolean).join("/"),
              level: h.level,
              durationMs: h.duration_ms,
              endedAt: h.timestamp ? new Date(h.timestamp).getTime() : undefined,
            }
          : undefined;
      const visibleText = h.role === "user" ? stripTurnMessageIdentity(h.text) : h.text;
      return [{ key: nextKey(), role: h.role as "user" | "assistant", text: visibleText, entryId: h.entry_id, ts: h.timestamp, meta, hasToolCall: h.has_tool_call === true }];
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
  });
}

/** Attach persisted per-turn reply identities after mapping history rows. */
function attachStoredIdentities(entries: TimelineEntry[], key: string): TimelineEntry[] {
  const records = readTurnIdentities(key);
  if (!records.length) return entries;
  const aligned = alignTurnIdentities(entries, records);
  let turn = 0;
  return entries.map((entry) => {
    if (entry.role !== "user") return entry;
    const identity = aligned[turn++];
    return identity === undefined ? entry : { ...entry, replyIdentity: identity };
  });
}

type LiveRun = {
  firstKey: number;
  startedAt: number;
  rows?: AssistantRows;
  lastAssistant?: Record<string, unknown>;
};

type EnhanceState =
  | { phase: "loading"; sessionId: string }
  | { phase: "streaming"; text: string; runId: number; sessionId: string }
  | null;

// Per-session composer state — switching tabs must not destroy half-written
// thoughts (v1 law), and must never show them in ANOTHER session's box. The
// composer is per-session property, attachments included: an image deck or a
// paste chip belongs to the message being written, so it travels with the text
// instead of bleeding into whoever is opened next. Module-level map keyed by
// session id; restored on entry, stashed on departure.
const sessionDrafts = new Map<string, ComposerStash<DeckImage, PasteChipData>>();

// model/thinking preferences live in components/modelPref.ts — one copy of the
// storage keys, shared with the background queue pump (a runtime spawned outside
// the composer must inherit the same model)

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

// provider ids are lowercase config keys; the display layer owes the operator
// canonical vendor casing. extend the table as new vendors appear — unknown
// ids fall back to first-letter capitalization
const PROVIDER_DISPLAY: Record<string, string> = {
  qoder: "Qoder", openai: "OpenAI", anthropic: "Anthropic", google: "Google",
  deepseek: "DeepSeek", zhipu: "Zhipu", moonshot: "Moonshot", openrouter: "OpenRouter",
  azure: "Azure", groq: "Groq", mistral: "Mistral", xai: "xAI", ollama: "Ollama",
};
const prettyProvider = (id: string) => PROVIDER_DISPLAY[id.toLowerCase()] ?? id.charAt(0).toUpperCase() + id.slice(1);
// a model key is "provider/id" — prettify only the provider segment for display
const prettyModelKey = (key: string) => {
  const i = key.indexOf("/");
  return i < 0 ? key : `${prettyProvider(key.slice(0, i))}/${key.slice(i + 1)}`;
};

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
  useEffect(()=>{
    const refresh=()=>{setModelPref(readModelPref());setThinkingPref(readThinkingPref())};
    window.addEventListener('apix-model-preferences',refresh);
    return ()=>window.removeEventListener('apix-model-preferences',refresh);
  },[]);
  const [runtime, setRuntime] = useState<SessionModelState | null>(null);
  const [switchingTo, setSwitchingTo] = useState<string | null>(null);
  const notify = useSetAtom(toastAtom);
  const queueT = useT();
  const modelRevision = useRef(0);
  const [openMenu, setOpenMenu] = useState<"workspace" | "model" | "thinking" | "plus" | "mode" | "phrases" | "identity" | null>(null);
  // security mode — the gate resolves defaultLevelId from the shared policy
  // snapshot and hot-reloads it within 2s, so switching here is live for every
  // session without restart
  const [secLevel, setSecLevel] = useState<string>("standard");
  const [secLevels, setSecLevels] = useState<{ id: string; name: string; description: string }[]>([]);
  // + menu payloads: skills insert as /tokens, an agent persona becomes the
  // spawn-time system prompt (pi_spawn_session already carries the channel)
  const [arsenalSkills, setArsenalSkills] = useState<{ name: string; description?: string }[]>([]);
  const [employeeList, setEmployeeList] = useState<Employee[]>([]);
  const [identityDirectory, setIdentityDirectory] = useState<Employee[]>([]);
  const [employeesLoaded, setEmployeesLoaded] = useState(false);
  const [identityRespawning, setAgentRespawning] = useState(false);
  // quick phrases — operator-authored snippets inserted at the caret
  const [phrases, setPhrases] = useState<string[]>(() => {
    try { return JSON.parse(localStorage.getItem("apix.phrases") ?? "[]"); } catch { return []; }
  });
  const [phraseDraft, setPhraseDraft] = useState("");
  const [phraseConfirmIdx, setPhraseConfirmIdx] = useState<number | null>(null);
  // workspace creation inline form inside the workspace menu
  const [plusSection, setPlusSection] = useState<null | "skills" | "employees">(null);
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
    if (openMenu === "plus") bridge.arsenalScan().then((r) => setArsenalSkills(r.skills.filter(s => s.enabled))).catch(() => {});
    if (openMenu === "plus" || openMenu === "identity") {
      // Management identities must never enter a tool-enabled session.
      companyApi.listEmployees().then((rows) => {
        const list=rows.filter(e=>!isLeader(e));
        refreshEmployeeCache(list);
        pruneEmployeeBindings(list.map((e) => e.id));
        setEmployeeList(list);
        setEmployeesLoaded(true);
      }).catch(() => {});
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
  const [runStartKey, setRunStartKey] = useState<number | null>(null);
  const [compactingActive, setCompactingActive] = useState(false);
  const working = runStartKey !== null;
  const liveRun = useRef<LiveRun | null>(null);
  // the last settled run, kept only to recognise a CONTINUATION of it. pi
  // legally resumes a turn after agent_end/agent_settled (compaction recovery,
  // goal-mode continuation, a queued followUp) — sometimes a minute later on a
  // long task. Resuming must fold back into the same visual run, or one turn
  // renders as two 执行过程 bands with the turn signature stranded between them.
  const settledRunRef = useRef<{ firstKey: number; startedAt: number } | null>(null);
  const pendingAssistantFrame = useRef<{ rows: AssistantRows; frame: SessionEvent; now: number } | null>(null);
  const assistantFrameFlush = useRef<number | undefined>(undefined);
  // turn telemetry — decisive evidence for the live-row investigation: what
  // the webview processed, when, and whether the main thread was saturated.
  // flushed to disk at settle; zero cost beyond a few array pushes per event.
  const telemetry = useRef<{ t0: number; lines: string[]; longtasks: number; maxTask: number; flushed: number } | null>(null);
  const beginRun = useCallback(() => {
    if (liveRun.current) return liveRun.current;
    const prior = settledRunRef.current;
    if (prior) {
      // continuation: same turn, new segment. reuse the original key range so
      // the band, the wall clock and the turn signature all stay singular.
      settledRunRef.current = null;
      const run: LiveRun = { firstKey: prior.firstKey, startedAt: prior.startedAt };
      liveRun.current = run;
      setRunStartKey(run.firstKey);
      setEntries((prev) => reopenRun(prev, prior.firstKey));
      return run;
    }
    const run: LiveRun = { firstKey: nextKey(), startedAt: Date.now() };
    liveRun.current = run;
    setRunStartKey(run.firstKey);
    return run;
  }, []);
  const clearRun = useCallback(() => {
    liveRun.current = null;
    setRunStartKey(null);
  }, []);
  // Re-entering a session that is STILL running: adopt its active turn instead
  // of starting a fresh key range. The last user turn's persisted rows then
  // share runStartKey with the new live frames, so reloading mid-turn keeps ONE
  // continuable execution process rather than a settled history group plus a
  // second live group below it.
  const resumeLiveRun = useCallback((firstKey: number, startedAt: number) => {
    if (liveRun.current) return liveRun.current;
    settledRunRef.current = null;
    const run: LiveRun = { firstKey, startedAt };
    liveRun.current = run;
    setRunStartKey(firstKey);
    return run;
  }, []);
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
  const [enhanceState, setEnhanceState] = useState<EnhanceState>(null);
  const [beamPhase, setBeamPhase] = useState<"idle" | "active" | "fading">("idle");
  const enhanceRunRef = useRef(0);
  const enhanceBtnRef = useRef<HTMLButtonElement | null>(null);
  const beamFadeTimerRef = useRef<number | undefined>(undefined);
  const [draft, setDraft] = useState("");
  const markDraft=useSetAtom(ordinaryDraftsAtom);
  const moveDraft=(from:string,to:string,hasDraft:boolean)=>markDraft(prev=>{
    const next={...prev};delete next[from];if(hasDraft)next[to]=true;return next;
  });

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
  const [stats, setStats] = useState<{ tokens?: { input: number; output: number; cacheRead: number; cacheWrite?: number; total: number }; cost?: number; userMessages?: number; assistantMessages?: number; contextUsage?: { tokens: number | null; contextWindow: number } | null;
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
  const spawnedPromptRef = useRef<{ sessionId: string; prompt: string; hrTool: boolean } | null>(null);
  const respawnPromiseRef = useRef<Promise<void>>(Promise.resolve());
  const modelUpdates = useRef<Promise<void>>(Promise.resolve());
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const abortPendingRef = useRef(false);
  // the settle probe lives inside the event effect but the abort button needs
  // to arm it too — a wedged host can swallow the abort's end frames entirely,
  // and without the probe the run would zombie in its working state forever.
  const armSettleProbeRef = useRef<(() => void) | null>(null);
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
      const deck = imagesRef.current;
      const pastes = pastesRef.current;
      try {
        await bridge.piDestroySession(session.id);
      } catch {
        /* never spawned or already gone — both fine for a virgin draft */
      }
      // the same half-written message follows the draft to its new identity
      const carried = makeComposerStash(text, deck, pastes);
      if (carried) sessionDrafts.set(newId, carried);
      moveDraft(session.id,newId,!!carried);
      patchOpenSession({ id: newId, path: "", cwd, virgin: true });
      setOpenMenu(null);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [session, patchOpenSession],
  );
  const sessionId = session?.id;
  const activeEnhance = enhanceState && enhanceState.sessionId === sessionId ? enhanceState : null;
  const enhancing = activeEnhance !== null;
  const [reviewedSession, setReviewedSession] = useState<string | null>(null);
  const sessionPath = session?.path;
  const sessionCwd = session?.cwd;

  // mid-turn intent queue — see atoms.ts messageQueueFamily. keyed by session
  // so parallel sessions never cross-talk and tab switches lose nothing.
  const [queue, setQueue] = useAtom(messageQueueFamily(sessionId ?? "∅"));
  const activeQueueId = useRef(sessionId);
  useLayoutEffect(()=>{
    activeQueueId.current=sessionId;
    if(sessionId)void openOutbox(sessionId,queueT('队列未保存，请检查本地存储后重试。'));
    return ()=>{activeQueueId.current=undefined};
  },[sessionId,queueT]);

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

  // composer preservation: restore what THIS session was carrying when the
  // operator last switched away; stash it again on departure. refs mirror state
  // so the cleanup closure never writes a stale value.
  //
  // the restore is unconditional — the old code only restored non-empty drafts,
  // so switching into a fresh session left the previous session's text sitting
  // in the box (operator report: "每个会话好像共用一个输入框"). Clearing is part
  // of the same contract as restoring.
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const imagesRef = useRef(images);
  imagesRef.current = images;
  const pastesRef = useRef(pasteChips);
  pastesRef.current = pasteChips;
  // Keep the presence marker across navigation. Only a cleared composer removes it.
  const [composerOwner, setComposerOwner]=useState<string>();
  const hasUnsent = !!(draft.trim() || images.length || pasteChips.length);
  useLayoutEffect(()=>{
    if(!sessionId || composerOwner!==sessionId)return;
    markDraft(prev=>{
      if(!!prev[sessionId]===hasUnsent)return prev;
      const next={...prev};if(hasUnsent)next[sessionId]=true;else delete next[sessionId];return next;
    });
  },[sessionId,hasUnsent,markDraft,composerOwner]);
  useEffect(() => {
    if (!sessionId) return;
    const restored = composerFor(sessionDrafts.get(sessionId));
    setComposerOwner(sessionId);
    setDraft(restored.text);
    setImages(restored.images);
    setPasteChips(restored.pastes);
    setHistoryIndex(-1);
    savedDraftRef.current = null;
    return () => {
      const stash = makeComposerStash(draftRef.current, imagesRef.current, pastesRef.current);
      if (stash) sessionDrafts.set(sessionId, stash);
      else sessionDrafts.delete(sessionId);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId]);

  // Auto-grow after the committed DOM value matches the current session draft.
  // Measuring on the session-change frame could read the previous session's
  // long text before React commits the restored value and leave the box tall.
  useLayoutEffect(() => {
    if (!sessionId || composerOwner !== sessionId) return;
    const el = composerRef.current;
    if (!el) return;
    el.style.height = "0px";
    el.style.height = `${el.scrollHeight}px`;
  }, [sessionId, composerOwner, draft]);

  // shift-enter-send: Enter newlines, Shift+Enter sends. enter-send: inverse.
  // ctrl/meta participate in neither — the domain collapsed to shift after
  // ctrl's IME composing hazards retired it. reads off the LIVE settings atom
  // (mount-once bridge reads left the composer permanently deaf to changes
  // made in the settings modal — spec assumed linkage that never existed).
  const sendShortcut = settings?.send_shortcut ?? "enter-send";
  const shiftSends = sendShortcut === "shift-enter-send";

  const arsenalRevision = useAtomValue(arsenalRevisionAtom);
  useEffect(() => { setArsenal(null); }, [arsenalRevision]);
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
      const token = "skill:" + (sk.name || sk.dirName);
      if (token.toLowerCase().includes(query) || sk.name.toLowerCase().includes(query)) {
        items.push({ label: "/" + token, detail: sk.description || sk.name, insert: "/" + token + " " });
      }
    }
    for (const pr of arsenal.prompts) {
      if (pr.name.toLowerCase().includes(query)) {
        items.push({ label: "/" + pr.name, detail: queueT("提示词模板"), insert: "/" + pr.name + " " });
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
    // an open context menu outranks pinning: the stream's programmatic scrolls
    // would otherwise instantly dismiss it (ctx-menu closes on any scroll),
    // and yanking the view is wrong while the operator is mid-interaction.
    if (anyContextMenuOpen()) return;
    if (pinnedRef.current) timelineEndRef.current?.scrollIntoView({ block: "end" });
  }, []);

  // sidecar persistence: thinking durations are OUR annotation, captured once
  // at settle time and written through — reloaded sessions read them back from
  // the sidecar instead of guessing. keyed by content hash, immune to ordering
  const persistedThinkRef = useRef<Set<number>>(new Set());
  useEffect(() => {
    if (!sessionPath) return;
    const batch: [string, number][] = [];
    for (const e of entries) {
      if (runStartKey !== null && e.key >= runStartKey) continue;
      if (e.role !== "thinking" || e.streaming || !e.thinkMs || persistedThinkRef.current.has(e.key)) continue;
      persistedThinkRef.current.add(e.key);
      batch.push([fnv1aHex(e.text), e.thinkMs]);
    }
    if (batch.length > 0) {
      void bridge.thinkingDurationsWrite(sessionPath, batch).catch(() => {});
    }
  }, [entries, runStartKey, sessionPath]);

  useEffect(() => {
    if (!sessionId || sessionCwd === undefined) return;
    let cancelled = false;
    // load-effect telemetry: if this line ever lands mid-turn (after a
    // turn_start in the same buffer), the wipe theory is proven — the effect
    // re-ran and the setEntries([]) below erased the live rows.
    {
      const tel = (telemetry.current ??= { t0: Date.now(), lines: [], longtasks: 0, maxTask: 0, flushed: 0 });
      tel.lines.push(`${Date.now() - tel.t0} load-effect-run entriesAtRun=${entriesRef.current.length}`);
    }
    spawnedRef.current = false;
    clearRun();
    settledRunRef.current = null;
    abortPendingRef.current = false;
    // A virgin draft adopts a real path/id right after its background spawn,
    // but it still has no history to read. Treating that adoption as a disk
    // load briefly unmounted the welcome backdrop and re-rolled a second one.
    const virginDraft = session?.virgin === true;
    setEntries([]);
    const cachedHistory = sessionPath ? peekSessionHistory(sessionPath) : undefined;
    if (cachedHistory) {
      setEntries(attachStoredIdentities(mapHistoryEntries(cachedHistory), sessionPath || sessionId));
      setLoadState("ready");
    } else if (virginDraft) {
      setLoadState("ready");
    } else {
      setLoadState("loading");
    }
    setSendStatus(null);
    setErrorText("");
    setSwitchingTo(null);
    setRuntime(null);
    setOpenMenu(null);
    setGroupOverrides({});
    setCompactingActive(false);
    void (async () => {
      try {
        // Draft sessions have no file yet — empty path means spawn fresh, no history.
        let mapped: TimelineEntry[];
        if (cachedHistory) {
          mapped = attachStoredIdentities(mapHistoryEntries(cachedHistory), sessionPath || sessionId);
        } else if (sessionPath && !virginDraft) {
          const history = await loadSessionHistory(sessionPath);
          if (cancelled) return;
          mapped = attachStoredIdentities(mapHistoryEntries(history), sessionPath || sessionId);
          setEntries(mapped);
          setLoadState("ready");
        } else {
          mapped = [];
          setEntries(mapped);
          setLoadState("ready");
        }
        // Resume the live session in pi-host so prompts continue its memory;
        // drafts (empty path) spawn fresh — pi creates the file on first turn.
        // Failure here degrades to read-only history — honest, not fatal.
        try {
          const model = readModelPref();
          const level = readThinkingPref();
          const spawnBinding = sessionEmployeeBindings.get(sessionId);
          const spawnPrompt = await freshEmployeeSpawnPrompt(spawnBinding);
          const spawnHrTool = isHrBinding(spawnBinding);
          if (cancelled) return;
          let reusedExisting = false;
          let state = await bridge.piSpawnSession(sessionId, sessionCwd, sessionPath || undefined, model || undefined, spawnPrompt || undefined, level || undefined, spawnHrTool).catch((err: unknown) => {
            // A tab can outlive its view. Read the existing runtime instead of
            // replacing its model with another tab's last-used preference.
            if (String(err).includes("session already exists:")) {
              reusedExisting = true;
              return bridge.piGetState(sessionId);
            }
            throw err;
          });
          if (cancelled) return;
          const priorRuntime = spawnedPromptRef.current?.sessionId === sessionId ? spawnedPromptRef.current : null;
          spawnedPromptRef.current = reusedExisting
            ? priorRuntime
            : { sessionId, prompt: spawnPrompt, hrTool: spawnHrTool };
          // identity adoption: a draft spawns under a provisional client uuid,
          // but pi assigns the file's real uuid at creation. adopt it now —
          // before the first turn — so scan identity == runtime identity and
          // the sidebar entry IS this tab (no duplicates, no split brain).
          const piId = state.piSessionId;
          const piFile = state.sessionFile;
          if (!sessionPath && piId && piId !== sessionId) {
            try {
              await bridge.piRekeySession(sessionId, piId);
              rekeySessionEmployeeBinding(sessionId, piId);
              rekeyTurnIdentities(sessionPath || sessionId, piFile || piId);
              if (spawnedPromptRef.current?.sessionId === sessionId) {
                spawnedPromptRef.current = { ...spawnedPromptRef.current, sessionId: piId };
              }
              // The composer is keyed by session id, and adoption CHANGES the
              // id: without carrying the stash the operator loses whatever they
              // typed while pi was booting (the restore is unconditional now, so
              // the new id starts empty). Same discipline as retargetWorkspace.
              const carried = makeComposerStash(draftRef.current, imagesRef.current, pastesRef.current);
              if (carried) sessionDrafts.set(piId, carried);
              if (!cancelled) {
                moveDraft(sessionId,piId,!!carried);
                patchOpenSession({ id: piId, path: piFile || sessionPath || "" });
              }
              return;
            } catch {
              /* adoption failure is cosmetic — the provisional identity still works */
            }
          }
          // The operator may pick a model while pi is still starting.
          const latest = readModelPref();
          const revision = modelRevision.current;
          spawnedRef.current = true;
          // …or bind a persona: pi boot takes seconds, the + menu pick takes one.
          // the spawn captured whatever binding existed at launch — if it drifted
          // since (identity, skills, or global memory), destroy + respawn once so
          // the identity genuinely governs the next reply.
          const desiredBinding = sessionEmployeeBindings.get(sessionId);
          const desiredPrompt = await freshEmployeeSpawnPrompt(desiredBinding);
          const desiredHrTool = isHrBinding(desiredBinding);
          if (!cancelled && (desiredPrompt !== spawnPrompt || desiredHrTool !== spawnHrTool)) {
            spawnedRef.current = false;
            try { await bridge.piDestroySession(sessionId); } catch { /* host may have lost it already */ }
            if (cancelled) return;
            try {
              state = await bridge.piSpawnSession(sessionId, sessionCwd, sessionPath || undefined, latest || undefined, desiredPrompt || undefined, readThinkingPref() || undefined, desiredHrTool);
              spawnedRef.current = true;
              spawnedPromptRef.current = { sessionId, prompt: desiredPrompt, hrTool: desiredHrTool };
            } catch { spawnedPromptRef.current = null; /* degraded: next respawn retries */ }
          }
          if (latest && (latest !== model || readThinkingPref() !== level)) {
            const update = bridge.piSetModel(sessionId, latest, readThinkingPref() || undefined);
            modelUpdates.current = update.then(() => {}, () => {});
            state = await update;
          }
          if (!cancelled && revision === modelRevision.current) setRuntime(state);
          // Re-opening a session that is ALREADY mid-turn: the event stream only
          // starts a run on the next event, and a long tool leaves minutes of
          // silence — the composer would offer "send" (and the timeline would
          // look finished) while the agent is plainly working. Ask the runtime
          // once and adopt its verdict instead of guessing from the wire.
          if (!cancelled) {
            const live = await bridge.piGetState(sessionId).catch(() => null);
            // strictly "provably working": an idle verdict must never latch the
            // composer into stop with no event left to settle it
            if (!cancelled && live && (live.isStreaming === true || live.isCompacting === true)) {
              invalidateSessionHistory(sessionPath);
              const lastUser = [...mapped].reverse().find((e) => e.role === "user");
              if (lastUser) {
                const ts = lastUser.ts ? new Date(lastUser.ts).getTime() : NaN;
                resumeLiveRun(lastUser.key, Number.isFinite(ts) ? ts : Date.now());
              } else {
                beginRun();
              }
              if (live.isCompacting === true) setCompactingActive(true);
            }
          }
          // A queue can be stranded here from an earlier foreign turn end (the
          // old page-bound drain) or from a failed send. Coming back to the
          // session is the operator's signal that it should go out now.
          if (!cancelled) void kickQueue(sessionId);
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
    // Title changes and other catalog metadata must not replace a live timeline.
  }, [sessionId, sessionPath, sessionCwd, patchOpenSession, clearRun, beginRun, resumeLiveRun]);

  // Live event stream — the heart of the page.
  useEffect(() => {
    if (!sessionId) return;
    let active = true;
    let idleTimer: ReturnType<typeof setTimeout> | undefined;
    // pi segments long tasks into consecutive SDK runs — each agent_settled is
    // protocol-legitimate, yet work continues in a fresh run moments (or, after
    // a compaction, minutes) later. settlement therefore never fires on a
    // countdown; see probeSettlement below.
    // monotonic pi-event counter — any session event (continuation rows, tool
    // calls, retries) bumps it, so a settle probe armed earlier can tell true
    // silence from a gap inside an ongoing run.
    let piEventSeq = 0;
    // silent work that proves the turn is not over: pi's queued followUp /
    // steering count (goal mode, compaction recovery) and an in-flight
    // compaction. Both are readable from the wire and both suppress settlement.
    let queuedContinuations = 0;
    let compacting = false;
    // A pi-initiated abort at turn_end (ctx.compact) emits agent_settled aborted=true
    // BEFORE compaction_start. Remember that compaction happened during this run so
    // finishRun never paints it as the operator's manual stop.
    let compactionDuringRun = false;
    // longtask probe: direct evidence of main-thread saturation during a turn.
    // if rows go missing while this stays silent, rendering is exonerated and
    // the pipe is the suspect; if it screams, the inverse.
    let longtaskObs: PerformanceObserver | undefined;
    try {
      longtaskObs = new PerformanceObserver((list) => {
        const tel = telemetry.current;
        if (!tel) return;
        for (const entry of list.getEntries()) {
          tel.longtasks += 1;
          if (entry.duration > tel.maxTask) tel.maxTask = Math.round(entry.duration);
        }
      });
      longtaskObs.observe({ entryTypes: ["longtask"] });
    } catch { /* probe optional — never break the timeline over telemetry */ }
    // Coalesced rescan: several frames can announce the same prompt (steer,
    // multi-message turns), and a full scan walks every session directory.
    let rescanTimer: number | undefined;
    const requestSessionRescan = () => {
      if (rescanTimer !== undefined) return;
      rescanTimer = window.setTimeout(() => {
        rescanTimer = undefined;
        void rescanSessions();
      }, 200);
    };
    const flushPendingAssistant = () => {
      if (assistantFrameFlush.current !== undefined) {
        window.clearTimeout(assistantFrameFlush.current);
        assistantFrameFlush.current = undefined;
      }
      const pending = pendingAssistantFrame.current;
      pendingAssistantFrame.current = null;
      if (pending) setEntries((prev) => applyAssistantFrame(prev, pending.rows, pending.frame, pending.now));
    };
    const telMark = (label: string) => {
      const tel = (telemetry.current ??= { t0: Date.now(), lines: [], longtasks: 0, maxTask: 0, flushed: 0 });
      tel.lines.push(`${Date.now() - tel.t0} ${label}`);
    };
    // immediate-flush telemetry: settle-time-only flushing proved useless when
    // the settle path itself is the suspect. ship the buffer every 500ms so the
    // evidence lands even if finishRun never runs.
    const telFlush = () => {
      const tel = telemetry.current;
      if (!tel || tel.lines.length === tel.flushed) return;
      const fresh = tel.lines.slice(tel.flushed);
      tel.flushed = tel.lines.length;
      void bridge.debugAppendUiLog(sessionId, fresh).catch(() => {});
    };
    const telTimer = window.setInterval(telFlush, 500);
    // DOM-level probe: the event pipeline is fully exonerated — the remaining
    // question is whether streaming rows reach the DOM at all. once per second
    // during a live run, record existence/size/viewport position of the
    // streaming thinking row. row=yes + sized + in viewport while invisible
    // means compositor; row=no means the commit never landed.
    let domProbeLast = "";
    const domProbeTimer = window.setInterval(() => {
      if (!liveRun.current) return;
      // measure EVERY streaming row, not just the first in DOM order: a stale
      // row that never cleared its streaming flag would shadow the live one in
      // a first-match query and misreport the whole picture. ancestor chain
      // names the exact zero-height container instead of guessing at it.
      const rows = Array.from(document.querySelectorAll(".thinking-row.is-streaming")) as HTMLElement[];
      const total = document.querySelectorAll(".thinking-row").length;
      let line: string;
      if (rows.length > 0) {
        const parts = rows.slice(0, 4).map((row) => {
          const r = row.getBoundingClientRect();
          const chain: string[] = [];
          let p = row.parentElement;
          for (let d = 0; d < 4 && p; d++, p = p.parentElement) {
            chain.push(`${p.tagName.toLowerCase()}.${(p.className || "").toString().split(" ")[0] || "?"}`);
          }
          return `h=${Math.round(r.height)}@top${Math.round(r.top)}<${chain.join("<")}`;
        });
        line = `dom streaming=${rows.length}/${total} ${parts.join(" | ")}`;
      } else {
        line = `dom row=no rows=${total} entries=${entriesRef.current.length}`;
      }
      if (line !== domProbeLast) {
        domProbeLast = line;
        telMark(line);
      }
    }, 1000);
    const finishRun = (aborted: boolean, source: "settled" | "idle-probe") => {
      clearTimeout(idleTimer);
      const run = liveRun.current;
      if (!run) return;
      flushPendingAssistant();
      telMark(`settle-fired src=${source} longtasks=${telemetry.current?.longtasks ?? -1} maxTaskMs=${telemetry.current?.maxTask ?? -1}`);
      telFlush();
      telemetry.current = null;
      const last = run.lastAssistant;
      const stopReason = last?.stopReason;
      const errorMessage = typeof last?.errorMessage === "string" ? last.errorMessage : undefined;
      const operatorStop = abortPendingRef.current === true;
      // Internal pi aborts (compaction takes an abort to run) are not operator stops.
      const internalAbort = !operatorStop && compactionDuringRun;
      const isAbort = operatorStop || (!internalAbort && (aborted || stopReason === "aborted" || (stopReason === "error" && errorMessage?.includes("aborted"))));
      const failed = !isAbort && stopReason === "error";
      const now = Date.now();
      const model = [last?.provider, last?.model].filter((part) => typeof part === "string" && part).join("/");
      const meta: TimelineEntry["meta"] = failed ? undefined : {
        model: model || displayModelRef.current,
        level: typeof last?.thinkingLevel === "string" ? last.thinkingLevel : levelRef.current,
        durationMs: now - run.startedAt,
        endedAt: now,
      };
      const marker: TimelineEntry | undefined = isAbort ? { key: nextKey(), role: "aborted", text: "" }
        : failed ? { key: nextKey(), role: "error", text: errorMessage ?? queueT("模型调用失败") } : undefined;
      // remember what settled: a later segment of the same turn folds into it.
      // Terminal verdicts never fold — a failure is the end, and so is an
      // OPERATOR stop. A pi-initiated abort (compaction takes an abort to run)
      // is not the operator's decision: its pill lives on until the continuation
      // disproves it, which is exactly what folding does.
      settledRunRef.current = failed || operatorStop ? null : { firstKey: run.firstKey, startedAt: run.startedAt };
      queuedContinuations = 0;
      compacting = false;
      compactionDuringRun = false;
      setCompactingActive(false);
      clearRun();
      abortPendingRef.current = false;
      setEntries((prev) => {
        const finalized = settleTimelineRun(prev, run.firstKey, now, meta);
        return marker ? [...finalized, marker] : finalized;
      });
      void rescanSessions();
      // release the head of the queue through the pump — the single owner of the
      // pop. this page runs it only after the timeline has settled this turn, so
      // the release (echo + fresh run) can never race the settle; sessions that
      // are not on screen are released by the pump's own boundary probe.
      if (last && !isAbort && !failed) void pump(sessionId);
    };
    // Settlement is a CLAIM about the future ("nothing more is coming"), so it
    // needs proof, never a countdown. Evidence available between events:
    //  - queued followUp/steering (goal mode, compaction recovery) — a promise
    //    of more events, reported by pi's queue_update;
    //  - compaction in flight — minutes of legitimate silence on a big context;
    //  - the runtime's own state (streaming / compacting / idle).
    // Any event in the window voids the probe outright (piEventSeq).
    const SETTLE_FIRST_MS = 1200;      // boundary → first verification
    const SETTLE_RECHECK_MS = 2500;    // re-check cadence while still working
    const SETTLE_RETRY_MS = 45000;     // agent_end announced an in-flight retry
    const SETTLE_GIVE_UP_RECHECKS = 120; // ~5min of "busy forever" → settle anyway
    const probeSettlement = (run: LiveRun, source: "settled" | "idle-probe", delay: number, rechecks = 0) => {
      clearTimeout(idleTimer);
      const last = run.lastAssistant;
      const seqAtArm = piEventSeq;
      idleTimer = setTimeout(() => {
        void bridge.piGetState(sessionId).then((state) => {
          if (!active || liveRun.current !== run || run.lastAssistant !== last) return;
          if (piEventSeq !== seqAtArm) {
            telMark("settle-probe-voided");
            return;
          }
          const busy = !maySettle({ state, queued: queuedContinuations, compacting });
          if (busy && rechecks < SETTLE_GIVE_UP_RECHECKS) {
            // not finished — keep the run alive and look again. The events that
            // end the wait (continuation rows, compaction_end, queue drain)
            // void this probe anyway; the timer only covers the silent gaps.
            telMark(`settle-probe-wait queue=${queuedContinuations} compacting=${compacting || state.isCompacting === true} streaming=${state.isStreaming === true} recheck=${rechecks}`);
            probeSettlement(run, source, SETTLE_RECHECK_MS, rechecks + 1);
            return;
          }
          if (busy) telMark("settle-probe-gave-up");
          finishRun(false, source);
        }).catch(() => {
          // host unreachable: cannot verify, do not invent an ending
          telMark("settle-probe-unreachable");
        });
      }, delay);
    };
    const checkMissingSettlement = (run: LiveRun, willRetry: boolean) => {
      // pi announced an in-flight retry after this agent_end — the run is
      // provably not finished, and a momentary probe between attempts would
      // settle falsely. the retry's events cancel and re-arm the normal
      // probe when they land; the long backstop exists only for a host that
      // wedges mid-retry, where nothing would ever settle the run otherwise.
      probeSettlement(run, "idle-probe", willRetry ? SETTLE_RETRY_MS : 8000);
    };
    armSettleProbeRef.current = () => {
      const run = liveRun.current;
      if (run) checkMissingSettlement(run, false);
    };
    const unsubscribe = onPiHostEvent((event) => {
      const p = event.payload;
      if (!active || event.sessionId !== sessionId || !p) return;
      const { type } = p;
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
      // every lifecycle event is proof the run is alive — invalidate any
      // pending settle probe, whether it is a continuation after agent_end or
      // ordinary mid-turn traffic.
      piEventSeq += 1;
      clearTimeout(idleTimer);
      if (type === "queue_update") {
        // pi reports the whole pending queue on every change. A queued followUp
        // (goal mode, compaction recovery) or steering message IS a promise of
        // more events: settling under it releases the composer mid-turn and
        // splits the turn at the boundary that delivered it.
        const queued = (p.followUp as unknown[] | undefined)?.length ?? 0;
        const steering = (p.steering as unknown[] | undefined)?.length ?? 0;
        queuedContinuations = queued + steering;
        return;
      }
      if (type === "compaction_start") {
        // compaction is minutes of legitimate silence on a large context, and
        // this app's context-budget extension always follows it with a
        // recovery turn — never a turn end.
        compacting = true;
        compactionDuringRun = true;
        setCompactingActive(true);
        if (!liveRun.current) beginRun();
        return;
      }
      if (type === "compaction_end") {
        compacting = false;
        setCompactingActive(false);
        const run = liveRun.current;
        if (run) probeSettlement(run, "settled", SETTLE_FIRST_MS);
        return;
      }
      if (type === "agent_start" || type === "turn_start") {
        telMark(type);
        beginRun().rows = undefined;
      } else if (type === "message_start" || type === "message_update" || type === "message_end" || type === "turn_end" || type === "agent_end") {
        const message = type === "agent_end" ? terminalAssistant(p) : assistantMessage(p);
        if (!message) {
          telMark(type + ":skip-nonassistant");
          // The session FILE is created by pi at the first persisted user
          // message, not at spawn (SessionManager._persist waits for a
          // conversation). That instant is this frame — and it is the earliest
          // moment the workspace tree can list the session, because the tree is
          // disk truth (sessionsAtom from a scan). Without this the row only
          // appeared when the turn settled, i.e. "the new session shows up in
          // the folder only after the AI answers".
          if (type === "message_end" && (p.message as { role?: unknown } | undefined)?.role === "user") requestSessionRescan();
          // end frames without a message payload still mark the round-trip
          // boundary — streaming rows of this message are definitionally done,
          // payload or no payload.
          if ((type === "turn_end" || type === "agent_end") && liveRun.current) {
            const boundaryNow = Date.now();
            const fk = liveRun.current.firstKey;
            flushPendingAssistant();
            setEntries((prev) => finalizeStreamingRows(prev, fk, boundaryNow));
          }
          if (type === "agent_end" && liveRun.current) checkMissingSettlement(liveRun.current, p.willRetry === true);
          return;
        }
        telMark(type === "message_update" ? `mu:${String((p.assistantMessageEvent as { type?: string } | undefined)?.type ?? "?")}` : type);
        const run = beginRun();
        const rows = run.rows ??= { thinkingKey: nextKey(), textKey: nextKey() };
        const ended = type === "message_end" || type === "turn_end" || type === "agent_end";
        if (ended) run.lastAssistant = message;
        if (type === "agent_end") checkMissingSettlement(run, p.willRetry === true);
        const now = Date.now();
        const frame = type === "agent_end" ? { type: "message_end", message } : p;
        // qoder can stream hundreds of cumulative-snapshot deltas per second;
        // each one carries the full message-so-far, so intermediate frames are
        // display-redundant. coalesce message_update at frame cadence — every
        // boundary event flushes first, so ordering semantics stay exact.
        if (type === "message_update" && !ended) {
          pendingAssistantFrame.current = { rows, frame, now };
          if (assistantFrameFlush.current === undefined) {
            assistantFrameFlush.current = window.setTimeout(() => {
              assistantFrameFlush.current = undefined;
              const pending = pendingAssistantFrame.current;
              pendingAssistantFrame.current = null;
              if (pending) setEntries((prev) => applyAssistantFrame(prev, pending.rows, pending.frame, pending.now));
            }, 33);
          }
        } else {
          flushPendingAssistant();
          setEntries((prev) => {
            const applied = applyAssistantFrame(prev, rows, frame, now);
            // belt and braces at round-trip boundaries: even if the end frame's
            // snapshot misses the rows (key reset races, partial payloads), no
            // frame of this message can arrive after the boundary — streaming
            // is over by definition.
            return ended ? finalizeStreamingRows(applied, run.firstKey, now) : applied;
          });
        }
      } else if (type === "tool_execution_start" || type === "tool_execution_update" || type === "tool_execution_end") {
        telMark(type);
        beginRun();
        const key = nextKey();
        const now = Date.now();
        setEntries((prev) => applyToolFrame(prev, key, p, now));
      } else if (type === "agent_settled") {
        // agent_end can be followed by compaction, retries, or extension-driven
        // continuations — and pi segments long tasks into consecutive runs, so
        // even this boundary is not proof the logical turn is over. aborted
        // turns never continue and settle at once; anything else is a CLAIM
        // that gets verified against the runtime instead of trusted: a blind
        // timer here is what flipped the composer back to send while the agent
        // was still working (and stranded the turn signature mid-turn).
        if (p.aborted === true && abortPendingRef.current === true) {
          finishRun(true, "settled");
        } else {
          // Non-operator aborts include compaction's internal abort: wait for
          // the runtime verdict (compaction_start will mark it as internal).
          telMark(p.aborted === true ? "settle-aborted-deferred" : "settle-deferred");
          const run = liveRun.current;
          if (run) probeSettlement(run, "settled", SETTLE_FIRST_MS);
        }
      }
    });
    return () => {
      active = false;
      armSettleProbeRef.current = null;
      clearTimeout(idleTimer);
      if (rescanTimer !== undefined) window.clearTimeout(rescanTimer);
      window.clearInterval(telTimer);
      window.clearInterval(domProbeTimer);
      telFlush();
      longtaskObs?.disconnect();
      if (assistantFrameFlush.current !== undefined) window.clearTimeout(assistantFrameFlush.current);
      assistantFrameFlush.current = undefined;
      pendingAssistantFrame.current = null;
      unsubscribe();
    };
  }, [sessionId, beginRun, clearRun, rescanSessions]);

  // pin maintenance belongs in the LAYOUT phase, keyed on the entries array
  // itself — not its length. two distinct failure modes lived in the old
  // version: a passive effect paints the shifted frame first and snaps after
  // (visible flicker), and length-keying misses every same-length mutation —
  // text growth, thinking-row settle collapses, meta strip attachment. a
  // settled thinking block collapsing above the viewport used to yank the
  // view upward for one painted frame before the next stream delta snapped
  // it back; pinning pre-paint on every commit makes shift and correction
  // the same frame, so the fight is never drawn at all.
  useLayoutEffect(() => {
    scrollToEndIfPinned();
  }, [entries, working, scrollToEndIfPinned]);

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

  // prompt enhance — one-shot completion through pi-host, presented as a
  // visible loading → streaming process. The draft stays in state while the
  // editor is hidden so switching sessions or closing the app can never lose
  // the operator's original prompt; a failure simply reveals it again.
  const fadeEnhanceBeam = () => {
    setBeamPhase("fading");
    if (beamFadeTimerRef.current !== undefined) window.clearTimeout(beamFadeTimerRef.current);
    beamFadeTimerRef.current = window.setTimeout(() => {
      beamFadeTimerRef.current = undefined;
      setBeamPhase("idle");
    }, 560);
  };
  const cancelEnhance = useCallback(() => {
    enhanceRunRef.current++;
    if (beamFadeTimerRef.current !== undefined) {
      window.clearTimeout(beamFadeTimerRef.current);
      beamFadeTimerRef.current = undefined;
    }
    setEnhanceState(null);
    setBeamPhase("idle");
  }, []);
  useEffect(() => {
    cancelEnhance();
    return () => {
      enhanceRunRef.current++;
      if (beamFadeTimerRef.current !== undefined) {
        window.clearTimeout(beamFadeTimerRef.current);
        beamFadeTimerRef.current = undefined;
      }
    };
  }, [sessionId, cancelEnhance]);
  const completeEnhance = (runId: number, finalText: string) => {
    if (enhanceRunRef.current !== runId) return;
    setDraft(finalText);
    setErrorText("");
    setEnhanceState(null);
    fadeEnhanceBeam();
    requestAnimationFrame(() => {
      const el = composerRef.current;
      if (!el) return;
      el.focus();
      try { el.setSelectionRange(finalText.length, finalText.length); } catch { /* not focusable */ }
    });
  };
  const failEnhance = (runId: number, message: string) => {
    if (enhanceRunRef.current !== runId) return;
    setEnhanceState(null);
    setErrorText(`${queueT("优化失败：")}${message}`);
    fadeEnhanceBeam();
    requestAnimationFrame(() => composerRef.current?.focus());
  };
  const runEnhance = async () => {
    const text = draftRef.current.trim();
    if (!text || enhancing) return;
    const runId = ++enhanceRunRef.current;
    if (beamFadeTimerRef.current !== undefined) {
      window.clearTimeout(beamFadeTimerRef.current);
      beamFadeTimerRef.current = undefined;
    }
    setErrorText("");
    const ownerSession = sessionId ?? "";
    setEnhanceState({ phase: "loading", sessionId: ownerSession });
    setBeamPhase("active");
    burstEnhanceParticles(enhanceBtnRef.current, theme === "light");
    try {
      const res = await bridge.piEnhance(text, readModelPref() || undefined);
      if (enhanceRunRef.current !== runId) return;
      if (res?.text?.trim()) {
        setEnhanceState({ phase: "streaming", text: res.text.trim(), runId, sessionId: ownerSession });
      } else if (res?.error) {
        failEnhance(runId, res.error);
      } else {
        failEnhance(runId, queueT("未知"));
      }
    } catch (e) {
      failEnhance(runId, String(e).slice(0, 80));
    }
  };

  const sendPinned = () => {
    pinnedRef.current = true;
    timelineEndRef.current?.scrollIntoView({ block: "end" });
  };
  // dispatchNow — the wire path for exactly one message: optimistic echo,
  // working latch, retry-clad prompt. Shared by the composer send and the
  // queue release; both mean "this text goes NOW".
  // wire/display split for paste transcription: the wire carries the full
  // composed truth (draft + transcribed content), the echo stays compact —
  // draft text + annotation lines, same family as the [N 张图片] note.
  const composeWire = (text: string, pastes: PasteChipData[]): string => composeQueueWire(text, pastes);
  const pasteNoteLines = (pastes: PasteChipData[]): string =>
    pastes.map((p) => `[📄 ${queueT("粘贴文本")} · ${p.chars.toLocaleString()} ${queueT("字")}]`).join("\n");

  const buildAttachments = (outgoing: DeckImage[], pastes: PasteChipData[]) => {
    const atts: import("../atoms").BubbleAttachment[] = [];
    for (const img of outgoing) atts.push({ kind: "image", data: img.data, mimeType: img.mimeType });
    for (const p of pastes) atts.push({ kind: "paste", chars: p.chars, lines: p.lines, preview: p.preview, content: p.content });
    return atts.length > 0 ? atts : undefined;
  };

  /** Make sure the live runtime was spawned with the employee's current identity/memory/skills. */
  async function syncRuntimePrompt(expectedSessionId: string, desiredPrompt: string, desiredHrTool: boolean) {
    await respawnPromiseRef.current;
    if (!session || session.id !== expectedSessionId) return;
    if (!spawnedRef.current) return; // initial spawn / pending respawn path will carry the fresh prompt
    const known = spawnedPromptRef.current;
    if (known?.sessionId === expectedSessionId && known.prompt === desiredPrompt && known.hrTool === desiredHrTool) return;
    setAgentRespawning(true);
    try {
      await bridge.piDestroySession(expectedSessionId);
    } catch {
      /* host may have lost it already */
    }
    try {
      await bridge.piSpawnSession(
        expectedSessionId,
        session.cwd,
        session.path || undefined,
        readModelPref() || undefined,
        desiredPrompt || undefined,
        readThinkingPref() || undefined,
        desiredHrTool,
      );
      spawnedRef.current = true;
      spawnedPromptRef.current = { sessionId: expectedSessionId, prompt: desiredPrompt, hrTool: desiredHrTool };
    } catch {
      spawnedRef.current = false;
      spawnedPromptRef.current = null;
    }
    setAgentRespawning(false);
  }

  const dispatchNow = async (
    text: string,
    outgoing: DeckImage[],
    echoNote?: string,
    attachments?: import("../atoms").BubbleAttachment[],
    identityOverride?: TurnIdentitySnapshot | null,
  ) => {
    invalidateSessionHistory(session.path || undefined);
    // a draft's first send baptizes it: the header stops reading 新会话
    // immediately, the sidebar scan catches up on turn_end
    if (isDraft && text && session && !session.first_user_text) {
      patchOpenSession({ first_user_text: text.slice(0, 120), virgin: false });
    }
    // a new operator message starts a new turn: never fold into the settled one
    settledRunRef.current = null;
    const run = beginRun();
    const note = echoNote ?? (outgoing.length > 0 ? `${text}${text ? "\n" : ""}[${outgoing.length} 张图片]` : text);
    const turnIdentity = identityOverride === undefined ? captureTurnIdentity() : identityOverride;
    appendTurnIdentity(session.path || session.id, text, turnIdentity);
    setEntries((prev) => [...prev, { key: nextKey(), role: "user", text: note, ts: new Date().toISOString(), attachments, replyIdentity: turnIdentity }]);
    try {
      const desiredBinding = sessionEmployeeBindings.get(session.id);
      const desiredPrompt = await freshEmployeeSpawnPrompt(desiredBinding);
      const desiredHrTool = isHrBinding(desiredBinding);
      await syncRuntimePrompt(session.id, desiredPrompt, desiredHrTool);
      const wireText = wrapTurnMessage(desiredPrompt, text);
      const imgs = outgoing.map((img) => ({ data: img.data, mimeType: img.mimeType }));
      const ack = await bridge.piPrompt(session.id, wireText, imgs).catch(async (e: unknown) => {
        // runtime registry is volatile by nature — a host restart forgets every
        // session, and the open-time spawn can lose the race or silently degrade.
        // unknown-session is therefore a RETRYABLE condition, not a failure:
        // re-spawn from the session file (memory survives in the jsonl) and send
        // once more. anything else is a real error and surfaces honestly.
        if (String(e)!=="unknown session: "+session.id) throw e;
        if (liveRun.current !== run) return;
        const retryBinding = sessionEmployeeBindings.get(session.id);
        const retryPrompt = await freshEmployeeSpawnPrompt(retryBinding);
        const retryHrTool = isHrBinding(retryBinding);
        await bridge.piSpawnSession(session.id, session.cwd, session.path || undefined, readModelPref() || undefined, retryPrompt || undefined, readThinkingPref() || undefined, retryHrTool);
        spawnedRef.current = true;
        spawnedPromptRef.current = { sessionId: session.id, prompt: retryPrompt, hrTool: retryHrTool };
        if (liveRun.current !== run) return;
        return bridge.piPrompt(session.id, wrapTurnMessage(retryPrompt, text), imgs);
      });
      // Some slash commands are handled by pi without an agent run at all.
      if (ack?.status === "handled" && liveRun.current === run && !run.rows) {
        clearRun();
        abortPendingRef.current = false;
      }
      return ack?.accepted === true;
    } catch (e) {
      if (liveRun.current !== run) return false;
      clearRun();
      abortPendingRef.current = false;
      setEntries((prev) => [...prev, { key: nextKey(), role: "error", text: `${queueT("发送失败：")}${String(e)}` }]);
      return false;
    }
  };

  // persona runtime rebuild — persona is a spawn-time payload, so applying or
  // changing a binding means destroy + respawn (memory survives in the jsonl).
  // the chip pulses for the seconds it takes; a dead end degrades honestly to
  // the next natural respawn, which reads the same binding.
  const bindRespawnPending = useRef(false);
  const respawnForBinding = () => {
    if (!session || !spawnedRef.current) return;
    const sid = session.id;
    const target = session;
    spawnedRef.current = false;
    setAgentRespawning(true);
    respawnPromiseRef.current = (async () => {
      const binding = sessionEmployeeBindings.get(sid);
      const prompt = await freshEmployeeSpawnPrompt(binding);
      const hrTool = isHrBinding(binding);
      try { await bridge.piDestroySession(sid); } catch { /* host may have lost it already */ }
      try {
        await bridge.piSpawnSession(sid, target.cwd, target.path || undefined, readModelPref() || undefined, prompt || undefined, readThinkingPref() || undefined, hrTool);
        spawnedRef.current = true;
        spawnedPromptRef.current = { sessionId: sid, prompt, hrTool };
      } catch {
        spawnedPromptRef.current = null;
        /* degraded: the next natural respawn carries the binding */
      }
      setAgentRespawning(false);
    })();
  };

  // mid-turn picks cannot kill the in-flight turn — they queue the rebuild
  // and it fires the moment the turn settles. without this the binding would
  // display on the chip yet never reach the runtime for the whole session.
  // a non-empty intent queue holds it back too: the drain fires a fresh turn
  // at settlement, and respawning underneath it would orphan that message.
  useEffect(() => {
    if (!working && queue.length === 0 && bindRespawnPending.current) {
      bindRespawnPending.current = false;
      respawnForBinding();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [working, queue.length]);

  // 员工名单是身份的唯一来源：进会话取一次，之后跟着公司库版本重取。
  // ① 重启后已绑定的会话靠它回填缓存（cache 空 → spawn 的 prompt 会变空）；
  // ② 员工改了人格/岗位，下一次 spawn 立即生效，不留过期 prompt。
  const employeesRev = useAtomValue(employeesRevisionAtom);
  useEffect(() => {
    let live = true;
    companyApi.listEmployees()
      .then((rows) => {
        if (!live) return;
        // 全量重建：员工被删/改名后，缓存里不会留下过期人格
        refreshEmployeeCache(rows);
        // 绑定指向已删除员工的会话，身份直接作废（UI 不该显示查无此人的身份）
        pruneEmployeeBindings(rows.map((e) => e.id));
        setIdentityDirectory(rows);
        setEmployeeList(rows.filter((e) => !isLeader(e)));
        setEmployeesLoaded(true);
      })
      .catch(() => {
        if (live) setEmployeesLoaded(true);
      });
    return () => {
      live = false;
    };
  }, [employeesRev]);

  // Per-turn reply identity snapshot: captured when the user sends this turn,
  // never mutated by later identity switches.
  const captureTurnIdentity = (): TurnIdentitySnapshot | null => {
    if (!session) return null;
    const binding = sessionEmployeeBindings.get(session.id);
    if (!binding) return null;
    const resolved = resolveReplyIdentity(binding, identityDirectory);
    return resolved ? { employeeId: resolved.employeeId, name: resolved.name } : { employeeId: binding.employeeId, name: binding.name };
  };

  // 身份选择 —— + 菜单与工具行身份 pill 共用。人格不进 localStorage：
  // 绑定只记 employeeId，spawn 时从员工缓存现取，员工改了人格立即生效。
  const pickEmployee = (emp: Employee | null) => {
    if (!session || (emp && isLeader(emp))) return;
    if (emp) {
      cacheEmployee(emp);
      bindSessionEmployee(session.id, { employeeId: emp.id, name: emp.name });
    } else {
      unbindSessionEmployee(session.id);
    }
    setOpenMenu(null);
    if (!spawnedRef.current) return;
    if (working) bindRespawnPending.current = true;
    else respawnForBinding();
  };

  const send = async (overrideText?: string) => {
    if (reviewedSession !== session.id) { notify(queueT("请先核对中断记录，草稿已保留。")); return; }
    try { if (session) localStorage.removeItem("apix-tombstone:" + session.id); } catch { /* no-op */ }
    sendPinned();
    const text = (overrideText ?? draft).trim();
    if (!text && images.length === 0 && pasteChips.length === 0) return;
    // mid-turn sends no longer die silently at the door — the draft packs
    // itself into the intent queue (text + images, order preserved) and the
    // composer is immediately reusable. the strip above the composer carries
    // steer/edit/cancel; clean settlement auto-drains the head.
    if (working) {
      setQueue((prev) => [...prev, { id: crypto.randomUUID(), text, images, pastes: pasteChips, replyIdentity: captureTurnIdentity(), createdAt: Date.now() }]);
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

  // queue release: the mid-turn queue drains through the module-level pump, not
  // from this page's settle handler — a turn that ends while another session is
  // open still has to release its queue, and only a listener that outlives the
  // page can do that. this page only CLAIMS releases for the session it shows,
  // so the operator sees the optimistic echo and the working latch; anything
  // else is sent by the pump directly. aborts and model errors still do not
  // drain — after either, the queued words no longer mean what they meant.
  // the ref indirection follows this file's event-closure discipline.
  const queueSenderRef = useRef<(item: QueuedMessage) => Promise<boolean>>(async() => false);
  queueSenderRef.current = (item) => {
    const pastes = (item.pastes ?? []) as PasteChipData[];
    const wire = composeWire(item.text, pastes);
    const identity = item.replyIdentity === undefined ? captureTurnIdentity() : item.replyIdentity;
    return dispatchNow(wire, item.images, item.text, buildAttachments(item.images, pastes), identity);
  };
  useEffect(() => {
    if (!sessionId) return;
    return registerQueueSender(sessionId, (item) => activeQueueId.current===sessionId ? queueSenderRef.current(item) : Promise.resolve(false));
  }, [sessionId]);

  // direct insert — pi steer(): delivered after the current tool execution,
  // before the next LLM call. the host degrades atomically to a plain prompt
  // when the turn already ended, so the click can never lose the message.
  // the echo is optimistic and safe: live message events for user roles are
  // filtered out upstream, so pi's own delivery never double-renders.
  const queueInsert = async (item: QueuedMessage) => {
    if (!session || item.held || item.sending) return;
    await releaseQueued(session.id,item.id,async()=>{
      if(activeQueueId.current!==session.id)return false;
      const pastes = item.pastes ?? [];
      const wire = composeWire(item.text, pastes);
      const turnIdentity = item.replyIdentity === undefined ? captureTurnIdentity() : item.replyIdentity;
      appendTurnIdentity(session.path || session.id, wire, turnIdentity);
      settledRunRef.current = null;
      setEntries((prev) => [...prev, { key: nextKey(), role: "user", text: item.text, ts: new Date().toISOString(), attachments: buildAttachments(item.images, pastes), replyIdentity: turnIdentity }]);
      try {
        const identityPrompt = await freshEmployeeSpawnPrompt(sessionEmployeeBindings.get(session.id));
        const imgs = item.images.map((img) => ({ data: img.data, mimeType: img.mimeType }));
        await bridge.piSteer(session.id, wrapTurnMessage(identityPrompt, wire), imgs);
        return true;
      } catch (e) {
        if(activeQueueId.current===session.id) setEntries((prev) => [...prev, { key: nextKey(), role: "error", text: `${queueT("插入失败：")}${String(e)}` }]);
        return false;
      }
    },()=>setQueue((prev) => prev.filter((q) => q.id !== item.id)));
  };

  // Recreate expired paste files only on review. Never trust restored paths.
  const queueEdit = async (item: QueuedMessage) => {
    if(item.sending||!sessionId)return;
    const empty=()=>!draftRef.current&&!imagesRef.current.length&&!pastesRef.current.length;
    if(!empty()){notify(queueT('请先处理当前草稿。'));return}
    try {
      const pastes = await Promise.all((item.pastes??[]).map(async p=>p.path?p:{...p,...await bridge.pasteFileWrite(p.content)}));
      if(activeQueueId.current!==sessionId||!empty()||!canEditQueued(sessionId,item.id))return;
      setQueue((prev) => prev.filter((q) => q.id !== item.id));
      setDraft(item.text);
      setImages(item.images);
      setPasteChips(pastes);
      composerRef.current?.focus();
    } catch {notify(queueT('无法恢复队列附件，请重新选择。'))}
  };

  const queueRemove = (item: QueuedMessage) => {
    setQueue((prev) => prev.filter((q) => q.id !== item.id));
  };

  // send order is the operator's to choose: the head goes out first
  const queueReorder = (from: number, to: number) => {
    setQueue((prev) => moveQueueItem(prev, from, to));
  };

  // ---- bubble mutations: revert / fork / delete (v1 action bar parity) ----
  // all three anchor at a user message's tree entry. history rows carry the
  // entryId from the branch-aware scan; freshly-sent rows resolve by text
  // match against the live runtime — v1's own fallback discipline.
  const [bubbleBusy, setBubbleBusy] = useState(false);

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
      // tombstone: navigation alone does NOT survive a restart — pi's tree is
      // append-only and a fresh spawn scans the original branch tip, so the
      // "deleted" tail resurrected (caught live: 18 turns deleted to, 21 after
      // relaunch). record the anchor; on reload the trim is re-applied and the
      // navigation re-fired so a later send forks exactly where the operator
      // left the tree. cleared the moment a new prompt actually sends.
      try { localStorage.setItem("apix-tombstone:" + session.id, anchorId); } catch { /* quota — cosmetic */ }
      // plain navigation is in-memory — nothing is appended until the next
      // prompt — so the timeline trim happens client-side: entries from the
      // anchor onward leave immediately. the next send forks the tree at the
      // navigated leaf and the branch-aware scan stays correct from then on.
      setEntries((prev) => {
        const idx = prev.findIndex((x) => x.key === entry.key);
        return idx >= 0 ? prev.slice(0, idx) : prev;
      });
    } catch (e) {
      setEntries((prev) => [...prev, { key: nextKey(), role: "error", text: `${queueT("回退失败：")}${String(e)}` }]);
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

  // tombstone re-application: once entries land from the file, re-trim at the
  // recorded anchor and re-fire the navigation so the fork point is armed
  const tombAppliedRef = useRef<string | null>(null);
  useEffect(() => {
    if (!session || entries.length === 0) return;
    if (tombAppliedRef.current === session.id) return;
    tombAppliedRef.current = session.id;
    let anchor: string | null = null;
    try { anchor = localStorage.getItem("apix-tombstone:" + session.id); } catch { /* no-op */ }
    if (!anchor) return;
    if (!entries.some((e) => e.entryId === anchor)) return;
    setEntries((prev) => {
      const i = prev.findIndex((x) => x.entryId === anchor);
      return i >= 0 ? prev.slice(0, i) : prev;
    });
    void bridge.piNavigateTree(session.id, anchor).catch(() => {});
  }, [entries, session]);

  const forkAtEntry = async (entry: TimelineEntry) => {
    if (!session || bubbleBusy) return;
    setBubbleBusy(true);
    try {
      const anchorId = await resolveAnchor(entry);
      if (!anchorId) return;
      const result = await bridge.piForkSession(session.id, anchorId);
      // open the forked session as the active session — v1 fork-before semantics:
      // the anchor text lands in the composer for editing, original untouched.
      const now = Date.now();
      setOpenSession({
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
      setEntries((prev) => [...prev, { key: nextKey(), role: "error", text: `${queueT("分叉失败：")}${String(e)}` }]);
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

  const readImageFile = (file: File, fallbackMime: string) => new Promise<DeckImage | null>((resolve) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || "");
      const base64 = result.includes(",") ? result.split(",")[1] : result;
      if (!base64) {
        resolve(null);
        return;
      }
      resolve({
        id: crypto.randomUUID(),
        data: base64,
        mimeType: file.type || fallbackMime || "image/png",
        preview: result,
      });
    };
    reader.onerror = () => resolve(null);
    reader.readAsDataURL(file);
  });

  const addImageFiles = (files: File[]) => {
    if (files.length === 0) return;
    const room = Math.max(0, MAX_DECK_IMAGES - imagesRef.current.length);
    if (files.length > room) notify(queueT("最多添加 12 张图片"));
    const accepted = files.slice(0, room);
    if (accepted.length === 0) return;
    void Promise.all(accepted.map((file) => readImageFile(file, file.type))).then((list) => {
      const valid = list.filter((img): img is DeckImage => img !== null);
      if (valid.length === 0) return;
      setImages((prev) => [...prev, ...valid.slice(0, Math.max(0, MAX_DECK_IMAGES - prev.length))]);
      composerRef.current?.focus();
    });
  };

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
          setEntries((prevE) => [...prevE, { key: nextKey(), role: "error", text: `${queueT("转录失败已回退为原文插入：")}${String(err)}` }]);
        });
      }
      return;
    }
    e.preventDefault();
    const files = items
      .map((item) => item.getAsFile())
      .filter((file): file is File => file !== null);
    if (files.length > 0) addImageFiles(files);
  };

  const abort = async () => {
    // the primary witness: the operator's own click. the settlement event's
    // structured stopReason confirms it — but if that payload is ever
    // misshapen, intent alone still earns the pill.
    abortPendingRef.current = true;
    try {
      await bridge.piAbort(session.id);
    } catch {
      /* best effort */
    }
    // normally pi answers an abort with agent_end/agent_settled and the run
    // settles on its own. if the host is wedged those frames never come — arm
    // the idle probe so the working state cannot zombie forever.
    armSettleProbeRef.current?.();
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
  const [dialOpen, setDialOpen] = useState(false);
  const [chainOpen, setChainOpen] = useState(() => (typeof window !== "undefined" ? window.innerWidth > 1180 : true));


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
      // target outside the window — REBASE the window onto it instead of
      // materializing everything in between: jumping to turn 1 of 300 costs
      // one O(window) render regardless of distance. the layout effect
      // retries the jump once the rebased rows exist
      const tIdx = railTurns.findIndex((t) => t.key === key);
      if (tIdx >= 0 && lazyActive) {
        const inWindow = tIdx >= winStart && tIdx < winEnd;
        if (!inWindow) {
          pendingJumpRef.current = key;
          let ns = Math.max(0, tIdx - Math.floor(LAZY_WINDOW / 2));
          let ne = Math.min(totalTurns, ns + LAZY_WINDOW);
          ns = Math.max(0, ne - LAZY_WINDOW);
          setLazyWin({ start: ns, below: totalTurns - ne });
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

  const label = session.custom_title?.trim() || session.first_user_text?.trim() || (isDraft ? queueT("新会话") : session.cwd);
  const legacyIdentity = resolveReplyIdentity(undefined, identityDirectory, session.first_user_text);
  const turnIdentityView = (snapshot: TurnIdentitySnapshot | null | undefined) => {
    if (snapshot === undefined) {
      return legacyIdentity ? { name: legacyIdentity.name, avatar: legacyIdentity.avatar ?? null } : null;
    }
    if (snapshot === null) return null;
    const resolved = resolveReplyIdentity(
      { employeeId: snapshot.employeeId ?? "", name: snapshot.name },
      identityDirectory,
    );
    return resolved ? { name: resolved.name, avatar: resolved.avatar ?? null } : null;
  };
  const showChain = !isDraft || entries.length > 0;
  const workingPhase = deriveWorkingPhase(entries, { working, zh: settings?.language !== "en", runStartKey, compacting: compactingActive });
  const turnFileChanges = useMemo(() => buildTurnFileChanges(entries), [entries]);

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
      } else if (e.role === "assistant" && (runStartKey === null || e.key < runStartKey)) {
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
  // user is supervising, not decoding a small-print ledger; at settlement the
  // whole run folds into ONE archive box anchored where the turn began.
  type RenderItem =
    | { kind: "entry"; entry: TimelineEntry }
    | { kind: "group"; key: number; entries: TimelineEntry[]; aborted: boolean; durationMs?: number; live: boolean };
  const renderList: RenderItem[] = [];
  // duration authority: wall clock — user-send timestamp to reply-end. pi's
  // durationMs measures only the final generation call (the 9s lie on a
  // 3-hour flashing turn); the timestamps bracket the whole truth
  const turnDurationByFinalKey = new Map<number, number>();
  const isLiveEntry = (entry: TimelineEntry) =>
    (runStartKey !== null && entry.key >= runStartKey) || entry.streaming || entry.tool?.running;
  // Live-run final assistant candidate: the last content row of the current run
  // is an assistant message with no toolCall block. A streaming candidate stays
  // outside the process while the process group remains live/open; it only
  // settles (and folds) once the message ended without tool calls. This stops
  // mid-turn narration (text preceding a tool call) from collapsing the process.
  const liveFinalAssistantKeys = new Set<number>();
  if (runStartKey !== null) {
    const visibleForFinal = entries.filter((entry) => !(entry.role === "tool" && entry.tool?.name === "todo"));
    for (let i = visibleForFinal.length - 1; i >= 0; i--) {
      const e = visibleForFinal[i];
      if (e.key < runStartKey || e.role === "user") break;
      if (e.role === "assistant") {
        if (!e.hasToolCall) liveFinalAssistantKeys.add(e.key);
        break;
      }
      if (e.role === "tool" || e.role === "thinking" || e.role === "error" || e.role === "aborted") break;
    }
  }
  {
    const visible = entries.filter((entry) => !(entry.role === "tool" && entry.tool?.name === "todo"));
    let run: TimelineEntry[] = [];
    let turnUserTs: number | undefined;
    let lastGroupThisTurn: { kind: "group"; key: number; entries: TimelineEntry[]; aborted: boolean; durationMs?: number; live: boolean } | null = null;
    const wallMs = (finalEntry?: TimelineEntry): number | undefined => {
      const endMs = finalEntry?.meta?.endedAt;
      if (endMs && turnUserTs && endMs > turnUserTs) return endMs - turnUserTs;
      return finalEntry?.meta?.durationMs;
    };
    const flush = (aborted = false, finalEntry?: TimelineEntry, forceSettled = false) => {
      if (run.length === 0) return;
      const live = forceSettled ? false : run.some(isLiveEntry);
      const g = { kind: "group" as const, key: run[0].key, entries: run, aborted, durationMs: wallMs(finalEntry), live };
      renderList.push(g);
      lastGroupThisTurn = g;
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
      const isFinal = entry.role === "assistant" && !entry.streaming && (turnFinalAssistantKeys.has(entry.key) || liveFinalAssistantKeys.has(entry.key));
      const isLiveFinalStreaming = entry.role === "assistant" && entry.streaming === true && liveFinalAssistantKeys.has(entry.key);
      if (isFinal || isLiveFinalStreaming) {
        // Streaming final candidates keep the process group live/open until the
        // message ends (or a tool call proves it was interim narration).
        flush(false, entry, !entry.streaming);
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
  const LAZY_TURN_THRESHOLD = 24;
  const LAZY_WINDOW = 4;
  const LAZY_BATCH = 8;
  // window model: [start, end) in absolute turn ordinals, with `below` counting
  // turns hidden under the window's end — storing the OFFSET rather than the
  // absolute end makes tail-following free: below=0 means the window always
  // reaches the live tail no matter how fast turns grow. jump-rebase: a far
  // rail jump re-centers the window on the target instead of materializing
  // everything in between — O(window) cost regardless of jump distance.
  // start=-1 is the sentinel for "default tail window" — 0 is a legitimate
  // ordinal (scrolled all the way up) and must never collide with the default
  const [lazyWin, setLazyWin] = useState<{ start: number; below: number }>({ start: -1, below: 0 });
  const sessionIdentity = session.id || session.path || "";
  const lazyResetRef = useRef(sessionIdentity);
  if (lazyResetRef.current !== sessionIdentity) {
    lazyResetRef.current = sessionIdentity;
    if (lazyWin.start !== -1 || lazyWin.below !== 0) setLazyWin({ start: -1, below: 0 });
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
  // effective window: sentinel means "tail-anchored, as late as possible";
  // once the user scrolls up or jumps, the window holds concrete ordinals
  const winEnd = lazyActive ? totalTurns - lazyWin.below : totalTurns;
  const winStart = lazyActive ? Math.max(0, lazyWin.start < 0 ? winEnd - LAZY_WINDOW : lazyWin.start) : 0;
  const hiddenAbove = lazyActive ? winStart : 0;
  const hiddenBelow = lazyActive ? lazyWin.below : 0;
  const visibleTurns = Math.max(0, winEnd - winStart);
  const lazyCutoff = hiddenAbove > 0 ? turnStartIdxs[winStart] : 0;
  const lazyEndIdx = hiddenBelow > 0 && winEnd < totalTurns ? turnStartIdxs[winEnd] : renderList.length;
  const visibleList = lazyActive ? renderList.slice(lazyCutoff, lazyEndIdx) : renderList;
  // spacer estimate: average height of visible turns times hidden count —
  // self-refining as real content mounts; seeded with a conservative guess
  const avgTurnHRef = useRef(420);
  const spacerH = hiddenAbove * avgTurnHRef.current;
  const bottomSpacerH = hiddenBelow * avgTurnHRef.current;
  // scroll anchoring: materializing above the viewport must not visually
  // jump — capture scroll metrics before the state write, compensate after.
  // only UPWARD extension anchors; downward growth happens below the viewport
  const scrollAnchorRef = useRef<{ sh: number; st: number } | null>(null);
  const materializeUp = (batches = 1) => {
    const el = timelineRef.current;
    if (el && !scrollAnchorRef.current) scrollAnchorRef.current = { sh: el.scrollHeight, st: el.scrollTop };
    setLazyWin((w) => {
      const curStart = w.start < 0 ? totalTurns - w.below - LAZY_WINDOW : w.start;
      return { ...w, start: Math.max(0, curStart - LAZY_BATCH * batches) };
    });
  };
  const materializeDown = (batches = 1) => {
    setLazyWin((w) => ({ ...w, below: Math.max(0, w.below - LAZY_BATCH * batches) }));
  };
  useLayoutEffect(() => {
    const el = timelineRef.current;
    const anchor = scrollAnchorRef.current;
    if (!el || !anchor) return;
    scrollAnchorRef.current = null;
    const delta = el.scrollHeight - anchor.sh;
    if (delta !== 0) el.scrollTop = anchor.st + delta;
    // refine the height estimate from reality
    const spT = el.querySelector(".lazy-spacer")?.getBoundingClientRect().height ?? 0;
    const spB = el.querySelector(".lazy-spacer-bottom")?.getBoundingClientRect().height ?? 0;
    const realH = el.scrollHeight - spT - spB;
    if (visibleTurns > 0 && realH > 0) avgTurnHRef.current = Math.max(120, realH / visibleTurns);
    // pending rail jump — the row exists now if the rebase covered it
    const pending = pendingJumpRef.current;
    if (pending != null) {
      pendingJumpRef.current = null;
      jumpToTurn(pending);
    }
  }, [lazyWin, entries.length]);
  // scroll proximity triggers — nearing either spacer materializes that side
  useEffect(() => {
    const el = timelineRef.current;
    if (!el || !lazyActive) return;
    const onScroll = () => {
      if (hiddenAbove > 0 && el.scrollTop < spacerH + 300) materializeUp();
      const distBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
      if (hiddenBelow > 0 && distBottom < bottomSpacerH + 300) materializeDown();
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => el.removeEventListener("scroll", onScroll);
  }, [lazyActive, hiddenAbove, hiddenBelow, spacerH, bottomSpacerH]);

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
      // hidden turns hold no DOM — estimate their ratios linearly inside
      // their spacer band so the rail still maps the whole session: hidden
      // above into the top band, hidden below into the bottom band
      if (hiddenAbove > 0 || hiddenBelow > 0) {
        const topH = hiddenAbove * avgTurnHRef.current;
        const botH = hiddenBelow * avgTurnHRef.current;
        const topRatio = topH / sh;
        const botStart = (sh - botH) / sh;
        const botRatio = botH / sh;
        for (let i = 0; i < pos.length; i++) {
          if (pos[i] >= 0) continue;
          if (hiddenAbove > 0 && i < hiddenAbove) {
            pos[i] = ((i + 0.5) / hiddenAbove) * topRatio;
          } else if (hiddenBelow > 0 && i >= totalTurns - hiddenBelow) {
            const j = i - (totalTurns - hiddenBelow);
            pos[i] = botStart + ((j + 0.5) / hiddenBelow) * botRatio;
          }
        }
      }
      setTickPos(pos);
      setRailHeight(el.clientHeight);
    }, 150);
    return () => clearTimeout(id);
    // lazyWin is a real dependency: a jump-rebase changes scrollHeight and
    // every tick's position without touching entries — missing it left the
    // rail mapping the pre-jump layout until the next entries mutation
  }, [railTurns, entries.length, lazyWin]);

  // artifact open-state: settled folds by default — the archive box is space
  // management, not information demotion; the operator's manual toggle is
  // remembered per artifact key. live turns produce no artifacts at all, so
  // the entire latch/auto-open machinery of the group era retires here
  // regenerate resolves through refs: the memoized rows hold ONE stable
  // callback identity for their whole life, yet the logic always sees the
  // current entries — append-only growth means the prefix lookup is exact
  const entriesRef = useRef(entries);
  entriesRef.current = entries;
  const sendRef = useRef(send);
  sendRef.current = send;
  const regenerateAtKey = useCallback((entryKey: number) => {
    const arr = entriesRef.current;
    const idx = arr.findIndex((x) => x.key === entryKey);
    const lastUser = [...arr.slice(0, idx)].reverse().find((x) => x.role === "user");
    if (lastUser) void sendRef.current(lastUser.text);
  }, []);

  const resolveGroupOpen = (item: { key: number; live?: boolean }) => groupOverrides[item.key] ?? item.live === true;
  const toggleGroup = (item: { key: number; live?: boolean }) =>
    setGroupOverrides((prev) => ({ ...prev, [item.key]: !resolveGroupOpen(item) }));

  // models imitate the conversation's own precedents — bare C:/-style links
  // keep appearing no matter what the doctrine says. instead of depending on
  // compliance, rewrite every path-shaped markdown link into the gateway form
  // before the markdown pipeline sees it: sanitize passes https unmolested,
  // and the chip layer reverses the gateway back into the real path
  const preprocessFileLinks = preprocessFileLinksMod;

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
          return <FileChip path={fp} label={label} onMenu={(e, path) => openTlMenu(e, fileChipMenuItems(path, queueT))} />;
        }
        return (
          <a href={href} target="_blank" rel="noreferrer">
            {children}
          </a>
        );
      },
      code: ({ className, children, ...rest }: { className?: string; children?: React.ReactNode } & Record<string, unknown>) => {
        // mermaid/diagram fences render as real drawings — intercept before any
        // highlighting or chip logic. children can nest when the highlighter
        // pre-tokenized, so flatten recursively rather than trusting a string
        const flatten = (n: React.ReactNode): string =>
          typeof n === "string" ? n : typeof n === "number" ? String(n) : Array.isArray(n) ? n.map(flatten).join("") : n && typeof n === "object" && "props" in n ? flatten((n.props as { children?: React.ReactNode }).children) : "";
        const language = codeLanguageFromClass(className);
        if (language === "diagram") return <DiagramBlock source={flatten(children).replace(/\n$/, "")} />;
        if (language === "mermaid") return <MermaidBlock source={flatten(children).replace(/\n$/, "")} />;
        const text = flatten(children);
        // streamdown marks a fenced/indented block by cloning this element with
        // data-block; a language class is the same answer when that marker is
        // absent. inline code never carries either.
        // the previous rule ("block code carries a language class — never touch
        // it") rendered blocks bare: no frame, no colours, no copy — which is
        // what the operator reported for both prompts and shell commands.
        if ("data-block" in rest || language) {
          return <MarkdownCodeBlock code={text} language={language} variant="code" />;
        }
        // bare inline code only becomes a chip when the whole text is strictly
        // path-shaped
        const fp = !className ? textAsFilePath(text) : null;
        if (fp) {
          return <FileChip path={fp} label={fileBaseName(fp)} onMenu={(e, path) => openTlMenu(e, fileChipMenuItems(path, queueT))} />;
        }
        // a prompt the model hands over verbatim: inline boxes are unreadable at
        // this length and cannot be grabbed in one gesture
        if (isCopyableTextBlock(text)) {
          return <MarkdownCodeBlock code={text} language="" variant="text" />;
        }
        return <code className={className}>{children}</code>;
      },
    }),
    [openTlMenu],
  );

  // Interim replies inside the execution process are real Markdown too (bold, inline code, lists, fences).
  const renderInterimMarkdown = useCallback(
    (text: string) => (
      <Streamdown isAnimating={false} plugins={{ code }} components={streamdownComponents as never} linkSafety={{ enabled: false }} urlTransform={(url, key, node) => linkAsFilePath(url) ? url : defaultUrlTransform(url, key, node)}>{preprocessFileLinksMod(text)}</Streamdown>
    ),
    [streamdownComponents],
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
        </div>
        {(stats?.tokens || working || showChain) && (
          <div className="detail-hud">
            <div className="detail-hud-items">
              {stats?.tokens && railTurns.length >= 2 && (
                <button type="button" className="detail-hud-item hud-dial-chip" data-tip={`${queueT("会话表盘")} · ${formatTokens(stats.tokens?.total ?? 0)} tok — ${queueT("扫看每轮提示词，点击跳转")}`} onClick={() => setDialOpen(true)}>
                  <MIcon name="history" size={20} />
                </button>
              )}
              {showChain && (
                <button
                  type="button"
                  className={`detail-hud-item hud-dial-chip apix-chain-toggle${chainOpen ? " is-on" : ""}`}
                  data-tip={chainOpen ? queueT("收起思考链") : queueT("展开思考链")}
                  aria-label={chainOpen ? queueT("收起思考链") : queueT("展开思考链")}
                  aria-pressed={chainOpen}
                  onClick={() => setChainOpen((v) => !v)}
                >
                  <MIcon name="checklist" size={20} />
                </button>
              )}
              {stats?.tokens && railTurns.length < 2 && <span className="detail-hud-item">{formatTokens(stats.tokens.total ?? 0)} tok</span>}
            </div>
          </div>
        )}
            </header>

      <div className={`apix-session-body${showChain && chainOpen ? " has-chainbar" : ""}`}>
        <div className="apix-stream-main">
      <div className="timeline-wrap">
        <div ref={timelineRef} onScroll={measureScroll} className="timeline">

          {loadState === "loading" && (
          <div className="state-block">
            <div className="state-spinner" />
            <div className="state-title">{queueT("正在读取会话…")}</div>
          </div>
        )}
        {loadState === "error" && (
          <div className="state-block state-error">
            <div className="state-title">{queueT("读取失败")}</div>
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
            <div className="state-title">{queueT("空会话")}</div>
            <div className="state-detail">{queueT("发送一条消息开始对话。")}</div>
          </div>
        )}
        {hiddenAbove > 0 && (
          <div className="lazy-spacer" style={{ height: spacerH }}>
            <span>{queueT("更早的")} {hiddenAbove} {queueT("轮 · 向上滚动加载")}</span>
          </div>
        )}
        {(() => {
          let identityShown = false;
          let turnIdentity = turnIdentityView(undefined);
          return visibleList.map((item) => {
            const isUserItem = item.kind === "entry" && item.entry.role === "user";
            if (isUserItem && item.kind === "entry") {
              identityShown = false;
              turnIdentity = turnIdentityView(item.entry.replyIdentity);
            }
            const showHead = !isUserItem && !identityShown;
            if (showHead) identityShown = true;
            const head = showHead ? <AgentIdentityHead identity={turnIdentity} /> : null;
            const wrap = (node: React.ReactNode, key: string) => (head ? <Fragment key={key}>{head}{node}</Fragment> : node);
            if (item.kind === "group") {
              return wrap(
                <ProcessGroup
                  entries={item.entries}
                  open={resolveGroupOpen(item)}
                  onToggle={() => toggleGroup(item)}
                  aborted={item.aborted}
                  durationMs={item.durationMs}
                  live={item.live}
                  sessionPath={session.path || undefined}
                  renderMarkdown={renderInterimMarkdown}
                />,
                "g" + item.key,
              );
            }
            const entry = item.entry;
            if (entry.role === "user") {
              /* user: right-aligned narrow bubble — composition itself carries role identity (v1 language) */
              return (
                <div
                  key={entry.key}
                  data-turn-key={entry.key}
                  className="tl-user-row"
                  onContextMenu={(e) =>
                    openTlMenu(e, [
                      { label: queueT("复制"), action: () => void navigator.clipboard.writeText(entry.text) },
                      {
                        label: queueT("编辑重发"),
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
              );
            }
            if (entry.role === "thinking") {
              return wrap(<ThinkingRow text={entry.text} streaming={entry.streaming} thinkMs={entry.thinkMs} thinkStartMs={entry.thinkStartMs} />, "e" + entry.key);
            }
            if (entry.role === "tool" && entry.tool) {
              return wrap(<ToolRow tool={entry.tool} sessionPath={session.path || undefined} />, "e" + entry.key);
            }
            if (entry.role === "aborted") {
              return wrap(
                <div className="tl-abort-row">
                  <span className="tl-abort-pill">
                    <MIcon name="pause" size={11} />
                    {queueT("已被您手动停止")}
                  </span>
                </div>,
                "e" + entry.key,
              );
            }
            if (entry.role === "error") {
              return wrap(
                <div
                  className="tl-error-card"
                  onContextMenu={(e) =>
                    openTlMenu(e, [
                      { label: queueT("复制错误信息"), action: () => void navigator.clipboard.writeText(entry.text) },
                    ])
                  }
                >
                  <span className="tl-error-label">{queueT("错误")}</span>
                  {entry.text}
                </div>,
                "e" + entry.key,
              );
            }
            return wrap(
              <AssistantRow
                entry={entry}
                isFinal={turnFinalAssistantKeys.has(entry.key)}
                turnDurationMs={turnDurationByFinalKey.get(entry.key)}
                working={working}
                streamdownComponents={streamdownComponents}
                onMenu={openTlMenu}
                onRegenerate={regenerateAtKey}
                onOpenChain={() => setChainOpen(true)}
                fileChanges={turnFileChanges.get(entry.key)}
              />,
              "e" + entry.key,
            );
          });
        })()}
        {hiddenBelow > 0 && (
          <div className="lazy-spacer lazy-spacer-bottom" style={{ height: bottomSpacerH }}>
            <span>{queueT("更晚的")} {hiddenBelow} {queueT("轮 · 向下滚动加载")}</span>
          </div>
        )}
        {working && <WorkingIndicator startMs={liveRun.current?.startedAt ?? 0} phase={workingPhase} />}
        <div ref={timelineEndRef} />
        {tlMenu && <ContextMenu {...tlMenu} />}
        {pendingDelete && (
          <ConfirmDialog
            title={queueT("删除这条消息？")}
            body={queueT("这条消息及其之后的所有内容将从会话中移除，此操作不可撤销。")}
            confirmLabel={queueT("删除")}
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
              {sendStatus.phase === "timeout_detected" && queueT("检测到 pi 响应超时，正在诊断…")}
              {sendStatus.phase === "retrying" &&
                queueT("正在重试") + " " + (sendStatus.attempt ?? 1) + "/" + (sendStatus.maxAttempts ?? 3) + " · " + queueT("已等待") + " " + elapsedSec + "s"}
              {ok && queueT("已恢复——消息确认送达")}
              {failed && queueT("没有收到发送回执。请先核对会话，避免重复发送。")}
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
                        const binding = sessionEmployeeBindings.get(session.id);
                        const prompt = await freshEmployeeSpawnPrompt(binding);
                        const hrTool = isHrBinding(binding);
                        await bridge.piSpawnSession(session.id, session.cwd, session.path || undefined, readModelPref() || undefined, prompt || undefined, readThinkingPref() || undefined, hrTool);
                        spawnedRef.current = true;
                        spawnedPromptRef.current = { sessionId: session.id, prompt, hrTool };
                      } catch {
                        // respawn failure surfaces through normal error paths
                      }
                      setSendStatus(null);
                    })();
                  }}
                >
                  {queueT("重连宿主")}
                </button>
                <button
                  style={{
                    fontSize: 12, padding: "2px 10px", borderRadius: 6, cursor: "pointer",
                    background: "transparent", border: "1px solid rgba(255,255,255,0.15)", color: "inherit",
                  }}
                  onClick={() => setSendStatus(null)}
                >
                  {queueT("放弃")}
                </button>
              </span>
            )}
          </div>
        );
      })()}
      <div
        className={`composer${images.length > 0 ? " has-images" : ""}`}
        onDragOver={(e) => {
          if (Array.from(e.dataTransfer.types).includes("Files")) e.preventDefault();
        }}
        onDrop={(e) => {
          const files = Array.from(e.dataTransfer.files).filter((f) => f.type.startsWith("image/"));
          if (files.length === 0) return;
          e.preventDefault();
          addImageFiles(files);
        }}
      >
        {/* scroll-to-bottom fab: anchored to the composer's own top edge so it
            floats over the timeline regardless of how tall the input grows.
            it appears only when unseen content exists below — a button that
            scrolls to where you already are is decoration */}
        <button type="button" ref={fabRef} className="scroll-end-fab" data-tip={queueT("回到底部")} onClick={scrollToEndSmooth}>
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
                  data-tip={queueT("选择工作区——会话的第一条消息将在此落地")}
                  onClick={() => setOpenMenu(openMenu === "workspace" ? null : "workspace")}
                >
                  <svg className="composer-ctl-icon" width="18" height="18" viewBox="0 -960 960 960" fill="currentColor"><path d="M145.09-145.87q-32.51 0-55.87-23.85-23.35-23.86-23.35-55.37v-509.82q0-31.74 23.35-55.76 23.36-24.03 55.87-24.03h269.69L481-747.91h333.91q31.74 0 55.76 23.85 24.03 23.86 24.03 55.36v443.61q0 31.51-24.03 55.37-24.02 23.85-55.76 23.85H145.09Zm0-79.22h669.82V-668.7H448.09l-66.22-66.21H145.09v509.82Zm0 0v-509.82 509.82Z"/></svg>
                  <span className="composer-ctl-label">{wsLabel}</span>
                  <svg className="composer-ctl-caret" width="15" height="15" viewBox="0 -960 960 960" fill="currentColor"><path d="M480-331.999 226.434-585.565 283-642.131l197 198 197-197 56.566 56.566L480-331.999Z"/></svg>
                </button>
                {openMenu === "workspace" && (
                  <div className="composer-menu composer-menu-down ws-menu">
                    <div className="composer-menu-title">{queueT("工作区——会话落地目录")}</div>
                    <div className="composer-menu-scroll">
                      {projects.map((p) => (
                        <button
                          key={p.id}
                          className={`composer-menu-item${p.path === session.cwd ? " active" : ""}`}
                          data-tip={p.path}
                          onClick={() => void retargetWorkspace(p.path)}
                        >
                          <span className="composer-menu-item-label">{p.name}</span>
                          <span className="composer-menu-item-detail num-mono">{p.path}</span>
                        </button>
                      ))}
                    </div>
                    <button className="composer-menu-item ws-create-entry" onClick={() => void createWorkspace()}>
                      <span className="composer-menu-item-label">{queueT("+ 新建工作区…")}</span>
                    </button>
                  </div>
                )}
              </div>
            </div>
          );
        })()}
        <ComposerImageDeck images={images} onRemove={(id) => setImages((prev) => prev.filter((img) => img.id !== id))} />
        <div
          className="composer-beam"
          data-beam={beamPhase !== "idle" ? (theme === "light" ? "apixbeaml" : "apixbeamd") : undefined}
          data-active={beamPhase === "active" ? "" : undefined}
          data-fading={beamPhase === "fading" ? "" : undefined}
        >
        <div className="composer-card">
          {session && sessionEmployeeBindings.get(session.id) && (() => {
            const bound = sessionEmployeeBindings.get(session.id);
            const emp = employeeList.find((x) => x.id === bound?.employeeId);
            return (
              <div className={"composer-identity-bar" + (identityRespawning ? " is-respawning" : "")}>
                <PortraitImage className="cib-av" avatar={emp?.avatar ?? null} name={bound?.name} />
                <span className="cib-text">{queueT("以")}<strong className="cib-name">「{bound?.name}」</strong>{queueT("的身份回答")}</span>
                <span className="cib-grow" />
                <button
                  className="cib-x"
                  data-tip={queueT("解除身份")}
                  aria-label={queueT("解除身份")}
                  onClick={() => pickEmployee(null)}
                >
                  ✕
                </button>
              </div>
            );
          })()}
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
                  <span className="slash-item-label num-mono">{item.label}</span>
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
                  <span className="slash-item-label num-mono">{item.label}</span>
                  <span className="slash-item-detail">{item.isDir ? queueT("目录") : queueT("文件")}</span>
                </button>
              ))}
            </div>
          )}
          {/* the poker hand rides the card's own top-left — tight against the
              input in every mode. the picker strip can't hit-block it anymore:
              that container is hit-transparent now, only its real controls click */}
          {sessionId && <InterruptedSend key={sessionId} session={sessionId} ready={setReviewedSession} />}
          {sessionId && sessionPath && !isDraft && composerOwner===sessionId && <DraftRecovery address={{scope:"chat",session:sessionId,binding:JSON.stringify([sessionCwd,sessionPath,sessionEmployeeBindings.get(sessionId)?.employeeId??null])}} text={draft} images={images} pastes={pasteChips} apply={item=>{
             if(activeQueueId.current!==sessionId || draftRef.current || imagesRef.current.length || pastesRef.current.length)return false;
             setDraft(item.text);setImages(item.images);setPasteChips(item.pastes??[]);return true;
          }}/>}
          <QueueStrip items={queue} working={working} onInsert={(item) => void queueInsert(item)} onEdit={queueEdit} onRemove={queueRemove} onReorder={queueReorder} />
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
          <div className={`composer-editor${enhancing ? " is-enhancing" : ""}`}>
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
                    label: queueT("粘贴"),
                    action: () => {
                      void navigator.clipboard.readText().then((text) => {
                        if (text) insertAtCaret(text);
                      });
                    },
                  },
                  {
                    label: queueT("全选"),
                    action: () => {
                      composerRef.current?.focus();
                      composerRef.current?.select();
                    },
                  },
                  {
                    label: queueT("清空"),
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
                      label: `${queueT("常用语：")}${p.length > 18 ? p.slice(0, 18) + "…" : p}`,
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
                ? queueT("pi 正在工作…")
                : shiftSends
                  ? queueT("输入消息，Shift+Enter 发送，Enter 换行")
                  : queueT("输入消息，Enter 发送，Shift+Enter 换行")
            }
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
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
            {activeEnhance && (
              <PromptEnhanceStage
                phase={activeEnhance.phase}
                text={activeEnhance.phase === "streaming" ? activeEnhance.text : undefined}
                onComplete={() => {
                  if (activeEnhance.phase !== "streaming") return;
                  completeEnhance(activeEnhance.runId, activeEnhance.text);
                }}
              />
            )}
          </div>
          {/* 三段式：左（加号/安全/常用语）· 中（模型+思考，真正居中）· 右（优化/发送）。
              中段用 auto 列、两侧 1fr，无论左右的宽度怎么变，中段始终在卡片正中。 */}
          <div className="composer-controls">
            <div className="composer-zone is-left">
            {/* + 菜单 — 技能按 / 命令插到光标处；数字员工把身份绑到会话上，
                成为 spawn 时的人格层（改员工人格 → 下次 spawn 自动生效） */}
            <div className="composer-picker">
              <button
                className="composer-ctl composer-ctl-icononly"
                data-tip={queueT("添加——技能 / 数字员工")}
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
                        <span className="composer-menu-item-detail">{queueT("插入 / 命令到光标处")}</span>
                      </button>
                      <button className="composer-menu-item plus-entry" onClick={() => setPlusSection("employees")}>
                        <span className="composer-menu-item-label">{queueT("数字员工")}</span>
                        <span className="composer-menu-item-detail">{queueT("AI 将用该员工的身份工作和回答")}</span>
                      </button>
                    </>
                  )}
                  {plusSection === "skills" && (
                    <>
                      <button className="composer-menu-item plus-back" onClick={() => setPlusSection(null)}>
                        <span className="composer-menu-item-label">{queueT("← 返回")}</span>
                      </button>
                      {arsenalSkills.length === 0 && <div className="composer-menu-empty">{queueT("暂无技能")}</div>}
                      <div className="composer-menu-scroll">
                        {arsenalSkills.map((s) => (
                          <button key={s.name} className="composer-menu-item" data-tip={s.description || s.name}
                            onClick={() => { insertAtCaret("/skill:" + s.name + " "); setOpenMenu(null); }}>
                            <span className="composer-menu-item-label">/skill:{s.name}</span>
                          </button>
                        ))}
                      </div>
                    </>
                  )}
                  {plusSection === "employees" && (
                    <>
                      <button className="composer-menu-item plus-back" onClick={() => setPlusSection(null)}>
                        <span className="composer-menu-item-label">{queueT("← 返回")}</span>
                      </button>
                      {session && sessionEmployeeBindings.get(session.id) && (
                        <button className="composer-menu-item" onClick={() => pickEmployee(null)}>
                          <span className="composer-menu-item-label">{queueT("解除身份")}</span>
                          <span className="composer-menu-item-detail">{queueT("回到通用助手")}</span>
                        </button>
                      )}
                      {employeeList.length === 0 && <div className="composer-menu-empty">{employeesLoaded ? queueT("还没有数字员工——去「数字员工」页招纳") : queueT("加载中…")}</div>}
                      <div className="composer-menu-scroll">
                        {employeeList.map((e) => {
                          const bound = sessionEmployeeBindings.get(session.id)?.employeeId === e.id;
                          return (
                            <button key={e.id} className={"composer-menu-item" + (bound ? " active" : "")} data-tip={e.purpose || e.role}
                              onClick={() => pickEmployee(bound ? null : e)}>
                              <span className="composer-menu-item-label ident-item">
                                <PortraitImage className="ident-av" avatar={e.avatar} name={e.name} />
                                {e.name}
                              </span>
                              <span className="composer-menu-item-detail">{bound ? queueT("已启用") : e.role}</span>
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
                data-tip={queueT("安全模式：") + (secLevels.find((l) => l.id === secLevel)?.name ?? secLevel) + queueT("——点击切换")}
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
                data-tip={queueT("常用语——点击插入到光标处")}
                onClick={() => setOpenMenu(openMenu === "phrases" ? null : "phrases")}
              >
                <MIcon name="docs_add_on" size={18} />
              </button>
              {openMenu === "phrases" && (
                <div className="composer-menu composer-menu-up">
                  <div className="composer-menu-title">{queueT("常用语——点击插入到光标处")}</div>
                  {phrases.length === 0 && <div className="composer-menu-empty">{queueT("还没有常用语——在下方添加")}</div>}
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
                            <button className="phrase-confirm-yes" data-tip={queueT("确认删除")}
                              onClick={() => { persistPhrases(phrases.filter((_, j) => j !== i)); setPhraseConfirmIdx(null); }}>{queueT("删")}</button>
                            <button className="phrase-confirm-no" data-tip={queueT("取消")}
                              onClick={() => setPhraseConfirmIdx(null)}>{queueT("留")}</button>
                          </span>
                        ) : (
                          <button className="phrase-delete" data-tip={queueT("删除")}
                            onClick={() => setPhraseConfirmIdx(i)}>×</button>
                        )}
                      </div>
                    ))}
                  </div>
                  <div className="phrase-add">
                    <input
                      className="composer-menu-input"
                      placeholder={queueT("输入新的常用语，Enter 保存")}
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

            </div>

            <div className="composer-zone is-center">
            {/* model picker — pref applies at spawn; on a live session the same
                choice hot-switches via pi_set_model, no restart needed */}
            <div className="composer-model-tools">
            <div className="composer-picker model-trigger">
              <button
                className="composer-ctl composer-text-ctl"
                aria-expanded={openMenu === "model"}
                data-tip={queueT("选择模型——新会话在 spawn 时生效，活会话立即热切换")}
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
                <span className="composer-ctl-label">{displayModel ? prettyModelKey(displayModel) : queueT("默认模型")}</span>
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
                            {modelPoolLoaded ? queueT("模型池为空——先去 设置 → 模型 配置供应商") : queueT("加载中…")}
                          </div>
                        );
                      }
                      return (
                        <div className="accord-scroll">
                          {groups.map((g) => {
                            // accordion: models unfold directly beneath their provider
                            // row — the window frame never moves, the click target never
                            // jumps; the flyout column is extinct by operator decree
                            const open = cascadeProvider === g.provider;
                            return (
                              <div key={g.provider} className={`accord-group${open ? " is-open" : ""}`}>
                                <button
                                  className={`accord-head${open ? " active" : ""}`}
                                  onClick={() => setCascadeProvider(open ? null : g.provider)}
                                >
                                  <svg className="accord-caret" width="12" height="12" viewBox="0 -960 960 960" fill="currentColor"><path d="M504-480 348-636q-11-11-11-28t11-28q11-11 28-11t28 11l184 184q6 6 8.5 13t2.5 15q0 8-2.5 15t-8.5 13L404-268q-11 11-28 11t-28-11q-11-11-11-28t11-28l156-156Z"/></svg>
                                  <span className="accord-name">{prettyProvider(g.provider)}</span>
                                  <span className="accord-count">{g.entries.length}</span>
                                </button>
                                <div className="accord-body">
                                  <div className="accord-inner">
                                    {g.entries.map((e) => (
                                      <button
                                        key={e.key}
                                        className={`accord-model${e.key === displayModel ? " active" : ""}`}
                                        data-tip={prettyModelKey(e.key)}
                                        onClick={() => {
                                          applyModelPref(e.key);
                                          setOpenMenu(null);
                                        }}
                                      >
                                        <span className="accord-model-name">{e.id}</span>
                                        {(e.priceFactor != null || e.contextWindow) && (
                                          <span className="accord-model-meta">
                                            {e.priceFactor != null ? `${e.priceFactor}×` : ""}
                                            {e.priceFactor != null && e.contextWindow ? " · " : ""}
                                            {e.contextWindow ? (e.contextWindow >= 1000000 ? `${e.contextWindow / 1000000}M`.replace(/\.0?M$/, "M") : `${Math.round(e.contextWindow / 1000)}K`) : ""}
                                          </span>
                                        )}
                                      </button>
                                    ))}
                                  </div>
                                </div>
                              </div>
                            );
                          })}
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
            </div>

            <div className="composer-zone is-right">
            {/* prompt enhance — icon only; loading dots → streaming text, with
                BorderBeam around the composer card and a particle click burst */}
            <button
              ref={enhanceBtnRef}
              type="button"
              className={`composer-ctl composer-enhance${enhancing ? " is-busy" : ""}`}
              disabled={!draft.trim() || enhancing}
              data-tip={enhancing ? queueT("优化中…") : queueT("增强提示词——把粗糙的草稿改写成更清晰的指令")}
              aria-label={queueT("增强提示词——把粗糙的草稿改写成更清晰的指令")}
              onClick={() => void runEnhance()}
            >
              <EnhanceIcon />
            </button>

            {working ? (
              <button className="composer-send is-stop" onClick={() => void abort()} data-tip={queueT("中断")} aria-label={queueT("中断")}>
                {/* 谷歌 Material Symbols · stop（实心圆角方块） */}
                <MIcon name="stop" size={16} />
              </button>
            ) : (
              <button className="composer-send" onClick={() => void send()} disabled={reviewedSession !== session.id || enhancing || (!draft.trim() && images.length === 0)} data-tip={queueT("发送")} aria-label={queueT("发送")}>
                <svg width="17" height="17" viewBox="0 -960 960 960" fill="currentColor"><path d="M433-135v-510L201-413l-66-67 345-346 346 346-67 67-232-232v510h-94Z"/></svg>
              </button>
            )}
            </div>
          </div>
        </div>
        <div data-beam-bloom />
        </div>
              {stats?.tokens && railTurns.length > 0 && (() => {
                const tk = stats.tokens;
                if (!tk) return null;
                const cu = stats.contextUsage;
                const ctxTokens = cu && typeof cu.tokens === "number" ? cu.tokens : null;
                const contextWindow = cu && cu.contextWindow > 0 ? cu.contextWindow : 0;
                const kinds = buildContextKinds(entries, ctxTokens ?? 0);
                const cacheRead = tk.cacheRead ?? 0;
                const cacheWrite = tk.cacheWrite ?? 0;
                const hitRate = Math.round((cacheRead / Math.max((tk.input ?? 0) + cacheRead, 1)) * 100);
                const snapshots = stats.hitRateSnapshots ?? 0;
                const extras: ContextExtraRow[] = [
                  { label: queueT("输入 / 输出"), value: `${formatTokens(tk.input ?? 0)} / ${formatTokens(tk.output ?? 0)} tok` },
                  {
                    label: queueT("缓存命中率"),
                    value: snapshots > 0 ? `${Math.round((stats.latestHitRate ?? 0) * 100)}%` : `${hitRate}%`,
                    meta: snapshots > 0 ? `${queueT("会话平均")} ${Math.round((stats.avgHitRate ?? 0) * 100)}%` : undefined,
                  },
                  { label: queueT("缓存读 / 写"), value: `${formatTokens(cacheRead)} / ${formatTokens(cacheWrite)} tok` },
                  { label: queueT("会话费用"), value: typeof stats.cost === "number" ? `$${stats.cost.toFixed(3)}` : "—" },
                ];
                return (
                  <div className="composer-stats num-mono">
                    <span>{railTurns.length} {queueT("轮")}</span>
                    <span className="composer-stats-sep">|</span>
                    <span>{queueT("缓存命中")} {hitRate}%</span>
                    <span className="composer-stats-sep">|</span>
                    <span>{queueT("输入")} {formatTokens(tk.input ?? 0)} tok · {queueT("输出")} {formatTokens(tk.output ?? 0)} tok</span>
                    <ContextMeter
                      tokens={ctxTokens}
                      contextWindow={contextWindow}
                      kinds={kinds}
                      extras={extras}
                      compactDisabled={working}
                      compactTip={queueT("压缩上下文")}
                      onCompact={() =>
                        void send(
                          queueT("请执行上下文交接流程：严格按照 apix-context-handoff skill 的四步走完——整理工作区文件、更新交接文档、确认无遗漏后，在回复末尾输出 [[APIX-HANDOFF-READY]] 标记。压缩会由系统自动触发，你不要自己发起压缩。"),
                        )
                      }
                    />
                  </div>
                );
              })()}
              </div>
        </div>
        {showChain && <ThoughtChainPanel entries={entries} working={working} open={chainOpen} />}
      </div>
      {dialOpen && railTurns.length >= 2 && (
        <SessionDial
          turns={railTurns}
          activeIndex={activeTick}
          totalLabel={`${formatTokens(stats?.tokens?.total ?? 0)} tok`}
          onJump={jumpToTurn}
          onClose={() => setDialOpen(false)}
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
/// module-scope pure lift of the file-link rewriter (was a per-render closure —
/// no captured deps, so hoisting is free and memoized rows can share one identity)
function preprocessFileLinksMod(text: string): string {
  return text.replace(/\[([^\]]*)\]\(((?:[a-zA-Z]:[\\/]|file:\/\/\/|\/)[^)\s]+)\)/g, (_m: string, label: string, p: string) => {
    const bare = p.startsWith('file:///') ? p.slice('file://'.length) : p;
    return '[' + label + '](https://local-file/' + bare + ')';
  });
}

/// Settled assistant prose is the heaviest leaf in the timeline: Streamdown
/// re-parses the full markdown on every render it is asked to perform, and
/// streaming deltas re-render the whole visible window dozens of times per
/// second. memoizing at the row level confines re-parse cost to the one row
/// actually receiving tokens. comparator contract: entry objects are immutable
/// (updates replace, never mutate), so identity covers text/streaming/meta;
/// the regenerate callback resolves through a ref, so no stale closure exists.
const AssistantRow = memo(function AssistantRow({
  entry,
  isFinal,
  turnDurationMs,
  working,
  streamdownComponents,
  onMenu,
  onRegenerate,
  onOpenChain,
  fileChanges,
}: {
  entry: TimelineEntry;
  isFinal: boolean;
  turnDurationMs?: number;
  working: boolean;
  streamdownComponents: object;
  onMenu: (e: React.MouseEvent, items: { label: string; disabled?: boolean; action: () => void }[]) => void;
  onRegenerate: (entryKey: number) => void;
  onOpenChain: () => void;
  fileChanges?: import("./sessionFileChanges").FileChange[];
}) {
  const t = useT();
  const [copied, setCopied] = useState<"plain" | "md" | null>(null);
  return (
    <div
      className={`tl-assistant${entry.streaming ? " is-streaming" : ""}`}
      onContextMenu={(e) =>
        onMenu(e, [
          { label: t("复制 Markdown 源文"), action: () => void navigator.clipboard.writeText(entry.text) },
          { label: t("重新生成"), disabled: working, action: () => onRegenerate(entry.key) },
        ])
      }
    >
      <div className={`tl-markdown${entry.streaming ? " is-streaming" : ""}`}>
        <MermaidStreamingContext.Provider value={entry.streaming ?? false}>
          <Streamdown isAnimating={entry.streaming ?? false} plugins={{ code }} components={streamdownComponents as never} linkSafety={{ enabled: false }} urlTransform={(url, key, node) => linkAsFilePath(url) ? url : defaultUrlTransform(url, key, node)}>{preprocessFileLinksMod(entry.text)}</Streamdown>
        </MermaidStreamingContext.Provider>
        {entry.streaming && <span className="stream-cursor" aria-hidden="true" />}
      </div>
      {isFinal && !entry.streaming && <FileChangeCard changes={fileChanges} />}
      {entry.meta && !entry.streaming && isFinal && (
        <div className="tl-turn-meta">
          {entry.meta.model && <span>{entry.meta.model}{entry.meta.level ? ` · ${entry.meta.level}` : ""}</span>}
          {(turnDurationMs ?? entry.meta.durationMs) ? <span>{t("共")} {formatDuration(turnDurationMs ?? entry.meta.durationMs ?? 0)}</span> : null}
          {entry.meta.endedAt ? <span>{formatEndedAt(entry.meta.endedAt)}</span> : null}
        </div>
      )}
      {isFinal && !entry.streaming && (
        <div className="tl-assistant-actions">
          <button
            type="button"
            className="tl-assistant-action"
            data-tip={t("复制")}
            aria-label={t("复制")}
            onClick={() => {
              void navigator.clipboard.writeText(entry.text);
              setCopied("plain");
              window.setTimeout(() => setCopied(null), 1200);
            }}
          >
            <MIcon name={copied === "plain" ? "check" : "content_copy"} size={14} />
          </button>
          <button
            type="button"
            className="tl-assistant-action"
            data-tip={t("复制 Markdown")}
            aria-label={t("复制 Markdown")}
            onClick={() => {
              void navigator.clipboard.writeText(entry.text);
              setCopied("md");
              window.setTimeout(() => setCopied(null), 1200);
            }}
          >
            <MIcon name={copied === "md" ? "check" : "data_object"} size={14} />
          </button>
          <button
            type="button"
            className="tl-assistant-action"
            data-tip={t("查看思考链")}
            aria-label={t("查看思考链")}
            onClick={onOpenChain}
          >
            <MIcon name="checklist" size={14} />
          </button>
        </div>
      )}
    </div>
  );
}, (prev, next) =>
  prev.entry === next.entry &&
  prev.isFinal === next.isFinal &&
  prev.turnDurationMs === next.turnDurationMs &&
  prev.working === next.working &&
  prev.streamdownComponents === next.streamdownComponents &&
  prev.onMenu === next.onMenu &&
  prev.onRegenerate === next.onRegenerate &&
  prev.onOpenChain === next.onOpenChain &&
  prev.fileChanges === next.fileChanges,
);

// memoized with a structural comparator: the parent rebuilds the group object
// every render, but a settled group's entries never mutate — element identity
// + scalars tell the whole truth. without this every streaming delta
// re-invokes the band render of every visible turn for nothing.
const ProcessGroup = memo(function ProcessGroup({
  entries,
  open,
  onToggle,
  aborted,
  durationMs,
  live,
  sessionPath,
  renderMarkdown,
}: {
  entries: TimelineEntry[];
  open: boolean;
  onToggle: () => void;
  aborted?: boolean;
  durationMs?: number;
  live?: boolean;
  sessionPath?: string;
  renderMarkdown?: (text: string) => React.ReactNode;
}) {
  const t = useT();
  const summaryEntries = entries.filter((e) => !(e.role === "tool" && e.tool?.name === "todo"));
  const toolCount = summaryEntries.filter((e) => e.role === "tool" && e.tool).length;
  const thinkingCount = summaryEntries.filter((e) => e.role === "thinking").length;
  const interimCount = summaryEntries.filter((e) => e.role === "assistant" && e.text.trim().length > 0).length;
  const stats = (
    <span className="tp-stats">
      {toolCount > 0 && (
        <span className="tp-stat" title={`${toolCount} ${t("个工具")}`}>
          <MIcon name="build" size={15} />
          <span>{toolCount}</span>
        </span>
      )}
      {thinkingCount > 0 && (
        <span className="tp-stat" title={`${thinkingCount} ${t("次思考")}`}>
          <MIcon name="psychology" size={15} />
          <span>{thinkingCount}</span>
        </span>
      )}
      {interimCount > 0 && (
        <span className="tp-stat" title={`${interimCount} ${t("段中途回复")}`}>
          <MIcon name="forum" size={15} />
          <span>{interimCount}</span>
        </span>
      )}
    </span>
  );
  return (
    <div className={`tp-artifact${open ? " is-open" : ""}${live ? " is-live" : ""}`}>
      {live ? (
        <div className="tp-head tp-live-head">
          <span className="tp-leading"><MIcon name="account_tree" size={15} /></span>
          <span className="tp-title">{t("执行过程")}</span>
          {stats}
          <span className="tp-live-dot" aria-hidden="true" />
        </div>
      ) : (
        <button type="button" className="tp-band" onClick={onToggle} aria-expanded={open}>
          <span className="proc-chevron"><MIcon name={open ? "keyboard_double_arrow_down" : "keyboard_arrow_right"} size={15} /></span>
          <span className="tp-leading"><MIcon name="account_tree" size={15} /></span>
          <span className="tp-title">{t("执行过程")}</span>
          {stats}
          {durationMs !== undefined && <span className="tp-duration">· {fmtMs(durationMs)}</span>}
          {aborted && <span className="tp-aborted"><MIcon name="pause" size={10} />{t("已中断")}</span>}
        </button>
      )}
      {open && (
        <div className="tp-body">
          <ThoughtStream
            entries={entries}
            renderImage={(tool) => (
              <ToolImgThumb sessionPath={sessionPath} toolCallId={tool.id} caption={tool.summary || tool.name} />
            )}
            renderMarkdown={renderMarkdown}
          />
          {!live && (
            <div className="tp-collapse-wrap">
              <button type="button" className="tp-collapse" onClick={onToggle}>
                <MIcon name="expand_less" size={14} />
                <span>{t("收起")}</span>
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
  // onToggle deliberately absent from the comparator: the parent passes an
  // inline closure (fresh identity every render) so comparing it would void
  // the memo entirely. staleness is impossible in this data flow — the
  // closure only reads the override for THIS group's key, and any change to
  // that override flips the `open` prop, which forces the re-render that
  // refreshes the closure.
  // the parent rebuilds the group wrapper (and its entries array) on every
  // render, so a reference compare of the array itself can never hit — the
  // elements are what carry identity. entries are immutable-updated all the
  // way up the chain, so per-element reference equality is the whole truth.
}, (prev, next) =>
  prev.entries.length === next.entries.length &&
  prev.entries.every((entry, i) => entry === next.entries[i]) &&
  prev.open === next.open &&
  prev.aborted === next.aborted &&
  prev.durationMs === next.durationMs &&
  prev.live === next.live &&
  prev.sessionPath === next.sessionPath &&
  prev.renderMarkdown === next.renderMarkdown,
);

/// Thinking process — lightweight collapsible row, collapsed by default.
/// Quiet typography: the work narrative, dimmed but readable on demand.
function ThinkingRow({ text, streaming, thinkMs, thinkStartMs }: { text: string; streaming?: boolean; thinkMs?: number; thinkStartMs?: number }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  // streaming rows carry a live clock: the label ticks elapsed tenths so the
  // user watches reasoning cost accumulate instead of wondering whether the
  // machine is alive. interval scope is this row only — cheap by construction
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!streaming) return;
    const id = setInterval(() => setTick((t) => t + 1), 250);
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
          {streaming ? `${t("正在思考")} ${fmtMs(liveMs ?? 0)}` : thinkMs ? `${t("思考了")} ${fmtMs(thinkMs)}` : t("思考过程")}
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
  const t = useT();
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
        data-tip={t("查看 AI 当时看到的图")}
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
  const t = useT();
  const [open, setOpen] = useState(false);
  const running = tool.running === true;
  // running rows tick elapsed time where the settled duration will land —
  // the cost of the work is visible while it happens, not just after
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!running) return;
    const id = setInterval(() => setTick((t) => t + 1), 250);
    return () => clearInterval(id);
  }, [running]);
  const liveMs = running && tool.startMs ? Date.now() - tool.startMs : undefined;
  const phrase = getToolPhrase(tool.name, tool.args ?? {}, t);
  // Model-initiated skill load: read tool on a SKILL.md reads as cognition
  const skillName = readSkillName(tool);
  const diff = toolDiffTarget(tool.name, tool.args);
  const isShell = ["bash", "shell", "cmd", "powershell", "run"].includes(tool.name.toLowerCase());
  const titleParts = [skillName ? `skill:${skillName}` : tool.name, tool.summary];
  if (!running && tool.duration_ms !== undefined) titleParts.push(`${t("耗时")} ${(tool.duration_ms / 1000).toFixed(1)}s`);
  return (
    <div className={`tool-row${open ? " is-open" : ""}${tool.is_error ? " is-error" : ""}${running ? " is-running" : ""}`}>
      <button className="tool-trigger" onClick={() => setOpen(!open)} data-tip={titleParts.filter(Boolean).join("\n")} aria-expanded={open}>
        <span className="proc-chevron"><MIcon name={open ? "keyboard_double_arrow_down" : "keyboard_arrow_right"} size={14} /></span>
        <span className="tool-verb">{skillName ? `skill:${skillName}` : phrase.verb}</span>
        {tool.is_error && <span className="tool-badge-error">{t("失败")}</span>}
        {(phrase.object || tool.summary) && !skillName && (
          <span className="tool-object" data-tip={phrase.object || tool.summary}>
            {phrase.object || tool.summary}
          </span>
        )}
        {tool.has_image && <ToolImgThumb sessionPath={sessionPath} toolCallId={tool.id} caption={tool.summary || tool.name} />}
        {running && (
          <span className="tool-duration is-live">{t("执行中")}{liveMs === undefined ? "" : ` · ${fmtMs(liveMs)}`}</span>
        )}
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
          {!tool.result_text && !diff && <div className="tool-result-empty">{running ? t("执行中…") : t("（无输出文本）")}</div>}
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


/// Key-argument summary mirroring the Rust extractor — the trigger row's intent.
function formatTokens(n: number): string {
  if (n >= 1e9) return (n / 1e9).toFixed(2) + "B";
  if (n >= 1e6) return (n / 1e6).toFixed(2) + "M";
  if (n >= 1e3) return (n / 1e3).toFixed(1) + "K";
  return String(n);
}
