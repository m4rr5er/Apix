// NuwaForge — the creation workshop: an embedded conversation with 女娲, the
// persona-smith. She writes agent-profiles.json mid-conversation; the backend
// watcher fires agents://changed and the roster refreshes within a breath.
//
// Architecture: one persistent forge session per app run (module-level) —
// creation work is continuous, not a fresh chat every visit. Spawn injects her
// system prompt through the same spawn_session_full path as 使用 flows.
// Streaming replicates the detail page's event contract, simplified: tool rows
// render as one-line activity, no file drawer / tabs / model chrome.
import { useCallback, useEffect, useRef, useState } from "react";
import { Streamdown } from "streamdown";
import { code } from "@streamdown/code";
import { useAtomValue } from "jotai";
import { projectsAtom } from "../atoms";
import { bridge, onPiHostEvent, type AgentProfile, type ScannedSession } from "../bridge";
import { MIcon } from "../components/MIcon";
import { ThinkingControl } from "../components/ThinkingControl";
import { UserBubble } from "../components/UserBubble";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { ContextMenu, useContextMenuState } from "../components/ContextMenu";
import { composerThinkingLevels } from "../components/settings/lib/thinkingLevels";
import { getToolPhrase } from "./toolPhrase";

let keyCounter = 0;
const nextKey = () => ++keyCounter;

interface ForgeEntry {
  key: number;
  role: "user" | "assistant" | "tool" | "error";
  text: string;
  streaming?: boolean;
  toolRunning?: boolean;
  toolName?: string;
  toolObject?: string;
  ts?: string;
}

// per-target forge sessions: 新建 has one, every modifiable agent has its own —
// the operator asked for a dedicated session file per agent, so switching the
// target never crosses the transcripts. each spawn writes a real pi session
// file on disk (titled 女娲·铸造·<target>), so the archive outlives the app run.
interface ForgeLane {
  session: ScannedSession | null;
  spawned: boolean;
  entries: ForgeEntry[];
  usage?: { input: number; output: number; cacheRead: number };
  modelKey?: string;
  thinkingLevel?: string;
  thinkingLevels?: string[];
  forkLabel?: string;
}
const forgeLanes = new Map<string, ForgeLane>();
const laneOf = (key: string): ForgeLane => {
  let lane = forgeLanes.get(key);
  if (!lane) {
    lane = { session: null, spawned: false, entries: [] };
    forgeLanes.set(key, lane);
  }
  return lane;
};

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

function upsertStreaming(prev: ForgeEntry[], text: string): ForgeEntry[] {
  const last = prev[prev.length - 1];
  if (last?.streaming) return [...prev.slice(0, -1), { ...last, text }];
  return [...prev, { key: nextKey(), role: "assistant", text, streaming: true }];
}

function finalizeStreaming(prev: ForgeEntry[], finalText: string | null): ForgeEntry[] {
  const last = prev[prev.length - 1];
  if (!last?.streaming) return prev;
  const text = finalText ?? last.text;
  if (!text) return prev.slice(0, -1);
  return [...prev.slice(0, -1), { ...last, text, streaming: false }];
}

export function NuwaForge({ nuwa, roster = [] }: { nuwa: AgentProfile | undefined; roster?: AgentProfile[] }) {
  const projects = useAtomValue(projectsAtom);
  // mode lane: 'create' forges a fresh persona; otherwise the lane key is the
  // target agent's id and the session carries her archive as spawn context
  const [laneKey, setLaneKey] = useState<string>("create");
  const lane = laneOf(laneKey);
  const [entries, setEntries] = useState<ForgeEntry[]>(lane.entries);
  const [draft, setDraft] = useState("");
  const [working, setWorking] = useState(false);
  const [spawnState, setSpawnState] = useState<"pending" | "ready" | "error">(lane.spawned ? "ready" : "pending");
  const endRef = useRef<HTMLDivElement>(null);
  const taRef = useRef<HTMLTextAreaElement>(null);
  // lane usage — accumulated from the lane session's own event stream, same
  // source the chat composer's stats strip reads. per-lane keyed like entries.
  const [usage, setUsage] = useState<{ input: number; output: number; cacheRead: number }>({ input: 0, output: 0, cacheRead: 0 });
  const usageRef = useRef(usage);
  usageRef.current = usage;

  // ---- composer internals, grafted from the chat composer verbatim-ish ----
  interface PoolEntry { key: string; provider: string; id: string; levels: string[]; priceFactor?: number; contextWindow?: number }
  const [openMenu, setOpenMenu] = useState<null | "plus" | "mode" | "phrases" | "model" | "thinking">(null);
  const [arsenalSkills, setArsenalSkills] = useState<{ name: string; description?: string }[]>([]);
  const [phrases, setPhrases] = useState<string[]>(() => {
    try { return JSON.parse(localStorage.getItem("apix.phrases") ?? "[]"); } catch { return []; }
  });
  const [phraseDraft, setPhraseDraft] = useState("");
  const [phraseConfirmIdx, setPhraseConfirmIdx] = useState<number | null>(null);
  const [secLevel, setSecLevel] = useState<string>("standard");
  const [secLevels, setSecLevels] = useState<{ id: string; name: string; description: string }[]>([]);
  const [poolEntries, setPoolEntries] = useState<PoolEntry[]>([]);
  const [modelPoolLoaded, setModelPoolLoaded] = useState(false);
  const [cascadeProvider, setCascadeProvider] = useState<string | null>(null);
  const [displayModel, setDisplayModel] = useState<string>(() => {
    try { return localStorage.getItem("apix.model") ?? ""; } catch { return ""; }
  });
  const [thinkingPref, setThinkingPref] = useState<string>(() => {
    try { return localStorage.getItem("apix.thinking") ?? ""; } catch { return ""; }
  });
  const [enhancing, setEnhancing] = useState(false);
  // lane runtime state lives in the module-level lane object (it must survive
  // page switches); this counter is only the render invalidation signal.
  const [, bumpRuntimeVersion] = useState(0);

  const persistPhrases = useCallback((next: string[]) => {
    setPhrases(next);
    localStorage.setItem("apix.phrases", JSON.stringify(next));
  }, []);

  const insertAtCaret = useCallback((text: string) => {
    const el = taRef.current;
    if (!el) { setDraft((d) => d + text); return; }
    const pos = el.selectionStart ?? draft.length;
    setDraft((d) => d.slice(0, pos) + text + d.slice(pos));
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(pos + text.length, pos + text.length);
    });
  }, [draft]);

  const refreshModelPool = useCallback(() => {
    bridge.providersList().then((snap) => {
      const hidden = new Set<string>();
      const out: PoolEntry[] = [];
      const push = (provider: string, m: { id: string; priceFactor?: number; contextWindow?: number }, override?: Record<string, unknown>) => {
        const key = `${provider}/${m.id}`;
        if (hidden.has(key) || out.some((e) => e.key === key)) return;
        out.push({ key, provider, id: m.id, levels: composerThinkingLevels(m as never, override),
          priceFactor: m.priceFactor, contextWindow: m.contextWindow });
      };
      if (snap.qoder.configured) for (const m of snap.qoder.models) push("qoder", m);
      for (const pr of snap.providers) {
        for (const m of pr.models) push(pr.name, m, pr.modelOverrides?.[m.id]);
      }
      setPoolEntries(out);
      setModelPoolLoaded(true);
    }).catch(() => {});
  }, []);
  useEffect(() => { refreshModelPool(); }, [refreshModelPool]);
  useEffect(() => {
    bridge.securityGetLevel().then((r) => { setSecLevel(r.level); setSecLevels(r.levels); }).catch(() => {});
  }, []);
  // menu-open lazy loads + click-outside dismissal — same contract as the chat
  useEffect(() => {
    if (openMenu === "plus") {
      bridge.arsenalScan().then((r) => setArsenalSkills(r.skills as never)).catch(() => {});
    }
  }, [openMenu]);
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

  // model choice — persist the preference, hot-switch the live lane session.
  // piSetModel rides the same RPC as the chat; lanes are real pi sessions.
  const applyModel = useCallback((key: string) => {
    setDisplayModel(key);
    try { localStorage.setItem("apix.model", key); } catch { /* non-fatal */ }
    const allowed = poolEntries.find((m) => m.key === key)?.levels ?? [];
    const level = allowed.includes(thinkingPref) ? thinkingPref : allowed[0];
    if (lane.spawned && lane.session) {
      void bridge.piSetModel(lane.session.id, key, level).then((state) => {
        lane.modelKey = state.model ? state.model.provider + "/" + state.model.id : key;
        lane.thinkingLevel = state.thinkingLevel;
        lane.thinkingLevels = state.levels;
        bumpRuntimeVersion((v) => v + 1);
      }).catch((err) => {
        setEntries((prev) => [...prev, { key: nextKey(), role: "error", text: "模型切换失败：" + String(err).slice(0, 140) }]);
      });
    }
  }, [lane, poolEntries, thinkingPref]);

  // thinking intensity — operator preference independent of the model choice,
  // hot-applied to the live lane by re-asserting the model with the level.
  const applyThinking = useCallback((level: string) => {
    setThinkingPref(level);
    try { localStorage.setItem("apix.thinking", level); } catch { /* non-fatal */ }
    const liveModel = lane.modelKey || displayModel;
    if (lane.spawned && lane.session && liveModel) {
      void bridge.piSetModel(lane.session.id, liveModel, level).then((state) => {
        lane.modelKey = state.model ? state.model.provider + "/" + state.model.id : liveModel;
        lane.thinkingLevel = state.thinkingLevel;
        lane.thinkingLevels = state.levels;
        bumpRuntimeVersion((v) => v + 1);
      }).catch((err) => {
        setEntries((prev) => [...prev, { key: nextKey(), role: "error", text: "思考强度切换失败：" + String(err).slice(0, 140) }]);
      });
    }
  }, [lane, displayModel]);

  // prompt enhance — one-shot completion through pi-host; the rough draft
  // leaves, a sharper one returns. Failure surfaces as a lane error entry,
  // the original draft is never destroyed.
  const runEnhance = useCallback(async () => {
    const text = draft.trim();
    if (!text || enhancing) return;
    setEnhancing(true);
    try {
      const res = await bridge.piEnhance(text, (lane.modelKey || displayModel) || undefined);
      if (res?.text?.trim()) setDraft(res.text.trim());
      else if (res?.error) setEntries((prev) => [...prev, { key: nextKey(), role: "error", text: `优化失败：${res.error}` }]);
    } catch (e) {
      setEntries((prev) => [...prev, { key: nextKey(), role: "error", text: `优化失败：${String(e).slice(0, 80)}` }]);
    } finally {
      setEnhancing(false);
    }
  }, [draft, enhancing, displayModel]);

  const prettyProvider = (raw: string) => {
    const map: Record<string, string> = { qoder: "Qoder", openai: "OpenAI", deepseek: "DeepSeek", anthropic: "Anthropic", google: "Google", gemini: "Gemini", groq: "Groq", mistral: "Mistral", xai: "xAI", openrouter: "OpenRouter", ollama: "Ollama", azure: "Azure", bedrock: "Bedrock", vertex: "Vertex" };
    return map[raw.toLowerCase()] ?? raw.charAt(0).toUpperCase() + raw.slice(1);
  };
  const prettyModelKey = (key: string) => {
    const slash = key.indexOf("/");
    if (slash < 0) return key;
    return prettyProvider(key.slice(0, slash)) + "/" + key.slice(slash + 1);
  };

  // Runtime truth wins over preference paint: the trigger shows what the lane
  // session actually carries, falling back to the stored preference only before
  // spawn state has arrived. This is the invariant that failed in the DeepSeek
  // 402 incident — never let the label and the wire model diverge silently.
  const shownModel = lane.modelKey || displayModel;

  // lane switching — swap the visible transcript to the target's own lane
  const switchLane = (key: string) => {
    if (key === laneKey) return;
    lane.entries = entries;
    const next = laneOf(key);
    setLaneKey(key);
    setEntries(next.entries);
    setSpawnState(next.spawned ? "ready" : "pending");
    setWorking(false);
    setUsage(next.usage ?? { input: 0, output: 0, cacheRead: 0 });
  };

  // mirror entries back into the lane cache so tab switches lose nothing
  useEffect(() => {
    lane.entries = entries;
    lane.usage = usage;
  }, [entries, usage, lane]);

  // spawn the forge session once — bound to 女娲's persona at spawn time.
  // Self-updates mid-conversation cannot disrupt the chat: the running pi
  // session already holds her prompt in memory, reloads only affect futures.
  useEffect(() => {
    if (!nuwa || lane.spawned) {
      if (lane.spawned && spawnState !== "ready") setSpawnState("ready");
      return;
    }
    const project = projects.find((p) => p.id === "builtin-chat") ?? projects[0];
    if (!project) return;
    let cancelled = false;
    const target = laneKey !== "create" ? roster.find((a) => a.id === laneKey) : undefined;
    // modify mode — the lane session opens with the target's archive in context,
    // so 女娲 knows exactly who is on the operating table before the first word
    const prompt = target
      ? `${nuwa.systemPrompt}\n\n【本次任务】用户要修改已有智能体「${target.name}」。其当前档案:\n名称:${target.name}\n简介:${target.description ?? ""}\nSystem Prompt:\n${target.systemPrompt}\n请先确认修改意图再动手。`
      : nuwa.systemPrompt;
    void (async () => {
      try {
        if (!lane.session) {
          lane.session = {
            id: crypto.randomUUID(),
            path: "",
            cwd: project.path,
            created_ms: Date.now(),
            modified_ms: Date.now(),
            size_bytes: 0,
            has_header: false,
            custom_title: target ? `女娲·改·${target.name}` : "女娲·铸造",
          };
        }
        // Same contract as the chat detail page: the composer's persisted
        // preference is the spawn model, not merely a cosmetic label. Passing
        // undefined here silently drops the lane onto pi's global default —
        // the 2026-12 DeepSeek 402 incident: the trigger read qoder/… while
        // the session file proved deepseek/deepseek-v4-pro had actually run.
        let model = "";
        let level = "";
        try {
          model = localStorage.getItem("apix.model") ?? "";
          level = localStorage.getItem("apix.thinking") ?? "";
        } catch { /* private mode — pi default wins */ }
        const state = await bridge.piSpawnSession(lane.session.id, lane.session.cwd, lane.session.path || undefined, model || undefined, prompt, level || undefined);
        lane.modelKey = state.model ? state.model.provider + "/" + state.model.id : model;
        lane.thinkingLevel = state.thinkingLevel;
        lane.thinkingLevels = state.levels;
        lane.spawned = true;
        bumpRuntimeVersion((v) => v + 1);
        if (!cancelled) setSpawnState("ready");
      } catch {
        if (!cancelled) setSpawnState("error");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [nuwa, projects, laneKey]);

  // live event stream — same contract as the detail page, simplified
  useEffect(() => {
    if (!lane.spawned || !lane.session) return;
    const sid = lane.session.id;
    return onPiHostEvent((event) => {
      if (event.sessionId !== sid || !event.payload) return;
      const p = event.payload as Record<string, unknown>;
      const type = p.type as string;
      if (type === "turn_start") {
        setWorking(true);
      } else if (type === "message_start" || type === "message_update") {
        const role = (p.message as Record<string, unknown> | undefined)?.role;
        if (role !== "assistant") return;
        const text = extractMessageText(p);
        if (text) setEntries((prev) => upsertStreaming(prev, text));
      } else if (type === "message_end") {
        const role = (p.message as Record<string, unknown> | undefined)?.role;
        if (role !== "assistant") return;
        setEntries((prev) => finalizeStreaming(prev, extractMessageText(p)));
      } else if (type === "turn_end") {
        setWorking(false);
        // usage harvest — the lane's real meter, same as the chat stats strip.
        // pi reports per-message usage on the assistant message; tolerate the
        // shapes the stream actually carries.
        const umsg = p.message as Record<string, unknown> | undefined;
        const u = (umsg?.usage ?? p.usage) as Record<string, unknown> | undefined;
        if (u) {
          const num = (k: string) => (typeof u[k] === "number" ? (u[k] as number) : 0);
          setUsage((prev) => ({
            input: prev.input + num("input") + num("inputTokens") + num("input_tokens"),
            output: prev.output + num("output") + num("outputTokens") + num("output_tokens"),
            cacheRead: prev.cacheRead + num("cacheRead") + num("cacheReadTokens") + num("cache_read_input_tokens"),
          }));
        }
        const msg = p.message as Record<string, unknown> | undefined;
        if (msg?.stopReason === "error") {
          const errText = (msg.errorMessage as string) ?? "模型调用失败";
          setEntries((prev) => [...finalizeStreaming(prev, null), { key: nextKey(), role: "error", text: errText }]);
        } else {
          setEntries((prev) => finalizeStreaming(prev, extractMessageText(p)));
        }
      } else if (type === "tool_execution_start") {
        const toolName = (p.toolName as string) ?? "tool";
        // verb + object phrasing, same contract as the detail page: "执行 bash"
        // tells the operator nothing — "执行 python fix.py" is the work narrative
        const args = (p.args && typeof p.args === "object" ? p.args : {}) as Record<string, unknown>;
        const phrase = getToolPhrase(toolName, args);
        setEntries((prev) => [...prev, { key: nextKey(), role: "tool", text: phrase.verb, toolObject: phrase.object, toolName, toolRunning: true }]);
      } else if (type === "tool_execution_end") {
        setEntries((prev) => {
          const copy = [...prev];
          for (let i = copy.length - 1; i >= 0; i--) {
            if (copy[i].role === "tool" && copy[i].toolRunning) {
              copy[i] = { ...copy[i], toolRunning: false };
              break;
            }
          }
          return copy;
        });
      } else if (type === "agent_end") {
        setWorking(false);
      }
    });
  }, [spawnState]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: "end" });
  }, [entries.length, working]);

  const send = async () => {
    const text = draft.trim();
    if (!text || working || !lane.session) return;
    setDraft("");
    setEntries((prev) => [...prev, { key: nextKey(), role: "user", text, ts: new Date().toISOString() }]);
    try {
      setWorking(true);
      await bridge.piPrompt(lane.session.id, text);
    } catch (e) {
      setWorking(false);
      setEntries((prev) => [...prev, { key: nextKey(), role: "error", text: `发送失败：${String(e)}` }]);
    }
  };

  const abort = async () => {
    if (!lane.session) return;
    try {
      await bridge.piAbort(lane.session.id);
    } catch {
      /* best effort */
    }
  };

  // ---- user-bubble mutations, same contract as ordinary chat ----
  // Forge rows do not carry pi tree ids (they are live-only render entries),
  // so the anchor resolves by wire text through pi-host's resolver — exactly
  // the fallback discipline SessionDetailPage uses for freshly-sent rows.
  const [bubbleBusy, setBubbleBusy] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<ForgeEntry | null>(null);
  const [tlMenu, openTlMenu] = useContextMenuState();

  const resolveUserAnchor = async (text: string): Promise<string | null> => {
    if (!lane.session) return null;
    try {
      const want = text.split("\n").filter((l) => !/^\[(\d+ 张图片|📄)/.test(l.trim())).join("\n").trim();
      const found = await bridge.piResolveUserEntry(lane.session.id, want || text);
      return found.id;
    } catch {
      return null;
    }
  };

  const revertAtEntry = async (entry: ForgeEntry) => {
    if (!lane.session || bubbleBusy || working) return;
    setBubbleBusy(true);
    try {
      const anchorId = await resolveUserAnchor(entry.text);
      if (!anchorId) throw new Error("无法在会话树中定位这条消息");
      await bridge.piNavigateTree(lane.session.id, anchorId);
      setEntries((prev) => {
        const idx = prev.findIndex((x) => x.key === entry.key);
        return idx >= 0 ? prev.slice(0, idx) : prev;
      });
    } catch (e) {
      setEntries((prev) => [...prev, { key: nextKey(), role: "error", text: "删除失败：" + String(e).slice(0, 140) }]);
    } finally {
      setBubbleBusy(false);
    }
  };

  const forkAtEntry = async (entry: ForgeEntry) => {
    if (!lane.session || bubbleBusy) return;
    setBubbleBusy(true);
    try {
      const anchorId = await resolveUserAnchor(entry.text);
      if (!anchorId) throw new Error("无法在会话树中定位这条消息");
      const result = await bridge.piForkSession(lane.session.id, anchorId);
      const forkKey = "fork:" + result.forkedSessionId;
      const targetName = laneKey === "create" ? "新建智能体" : roster.find((a) => a.id === laneKey)?.name ?? "智能体";
      const forkLane = laneOf(forkKey);
      const anchorIdx = entries.findIndex((x) => x.key === entry.key);
      // fork-before semantics: the forked visible lane carries everything
      // before the anchor, while pi's forked file carries the real ancestor
      // chain. the anchor text itself returns to the composer for editing.
      forkLane.entries = entries.slice(0, anchorIdx >= 0 ? anchorIdx : entries.length).map((x) => ({ ...x, key: nextKey() }));
      forkLane.forkLabel = "分叉 · " + targetName;
      forkLane.spawned = false;
      forkLane.modelKey = undefined;
      forkLane.thinkingLevel = undefined;
      forkLane.thinkingLevels = undefined;
      forkLane.usage = { input: 0, output: 0, cacheRead: 0 };
      forkLane.session = {
        id: crypto.randomUUID(),
        path: result.path,
        cwd: lane.session.cwd,
        created_ms: Date.now(),
        modified_ms: Date.now(),
        size_bytes: 0,
        has_header: true,
        custom_title: "女娲·分叉·" + targetName,
      };
      lane.entries = entries;
      setLaneKey(forkKey);
      setEntries(forkLane.entries);
      setSpawnState("pending");
      setWorking(false);
      setUsage(forkLane.usage);
      if (result.text) {
        setDraft(result.text);
        setTimeout(() => taRef.current?.focus(), 120);
      }
    } catch (e) {
      setEntries((prev) => [...prev, { key: nextKey(), role: "error", text: "分叉失败：" + String(e).slice(0, 140) }]);
    } finally {
      setBubbleBusy(false);
    }
  };

  if (!nuwa) {
    return (
      <div className="state-block">
        <div className="state-title">女娲不在档案中</div>
        <div className="state-detail">铸造需要女娲——档案文件里未找到她的条目。</div>
      </div>
    );
  }

  return (
    <div className="forge">
      {/* the operating-table rail — creation vs surgery as a vertical lane
          list, the app's own session-rail idiom. identity roundels mirror the
          roster cards; a mono badge counts the lane's turns once it has life.
          vertical scroll: the archive can grow forever, nothing ever truncates */}
      <aside className="forge-rail">
        <div className="forge-rail-head">
          <span className="forge-rail-title">手术台</span>
          <span className="forge-rail-count">{roster.filter((a) => a.name !== "女娲").length + 1}</span>
        </div>
        <div className="forge-rail-list" role="tablist">
          <button role="tab" aria-selected={laneKey === "create"} className={`forge-rail-row forge-rail-create${laneKey === "create" ? " is-active" : ""}`} onClick={() => switchLane("create")}>
            <span className="forge-rail-roundel forge-rail-plusroundel"><MIcon name="add" size={15} /></span>
            <span className="forge-rail-name">新建智能体</span>
            {laneOf("create").entries.some((e) => e.role === "user") && (
              <span className="forge-rail-badge fleet-mono">{laneOf("create").entries.filter((e) => e.role === "user").length}</span>
            )}
          </button>
          <div className="forge-rail-sep" />
          {roster.filter((a) => a.name !== "女娲").map((a) => {
            const turns = laneOf(a.id).entries.filter((e) => e.role === "user").length;
            return (
              <button key={a.id} role="tab" aria-selected={laneKey === a.id} className={`forge-rail-row${laneKey === a.id ? " is-active" : ""}`} data-tip={`修改「${a.name}」——专属会话，与新建互不串台`} onClick={() => switchLane(a.id)}>
                <span className="forge-rail-roundel">{a.icon?.trim() ? a.icon : a.name.trim().charAt(0)}</span>
                <span className="forge-rail-name">{a.name}</span>
                {turns > 0 && <span className="forge-rail-badge fleet-mono">{turns}</span>}
              </button>
            );
          })}
          {Array.from(forgeLanes.entries()).filter(([key, l]) => key.startsWith("fork:") && l.session).map(([key, l]) => {
            const turns = l.entries.filter((e) => e.role === "user").length;
            return (
              <button key={key} role="tab" aria-selected={laneKey === key} className={"forge-rail-row" + (laneKey === key ? " is-active" : "")} data-tip="分叉车道——从原会话树复制出的独立铸造线" onClick={() => switchLane(key)}>
                <span className="forge-rail-roundel"><MIcon name="fork_right" size={14} /></span>
                <span className="forge-rail-name">{l.forkLabel ?? "分叉车道"}</span>
                {turns > 0 && <span className="forge-rail-badge fleet-mono">{turns}</span>}
              </button>
            );
          })}
        </div>
      </aside>
      <div className="forge-main">
      <div className="forge-timeline">
        {entries.length === 0 && (
          <div className="forge-welcome">
            <div className="forge-welcome-glyph"><MIcon name="token" size={30} /></div>
            <div className="forge-welcome-title">铸造工坊</div>
            <div className="forge-welcome-sub">
              描述你想要的智能体——解决哪类问题、典型任务、决策风格、输出要求。女娲会追问澄清，然后直接写入档案，新智能体即刻出现在列表中。
            </div>
            <div className="forge-welcome-chips">
              {["铸一个专精 Rust 的代码评审员", "铸一个抓包分析专家", "铸一个前端视觉工匠"].map((hint) => (
                <button key={hint} className="forge-welcome-chip" onClick={() => setDraft(hint + "——")}>
                  {hint}
                </button>
              ))}
            </div>
          </div>
        )}
        {entries.map((entry) =>
          entry.role === "user" ? (
            <div
              key={entry.key}
              className="tl-user-row"
              onContextMenu={(e) =>
                openTlMenu(e, [
                  { label: "复制", action: () => void navigator.clipboard.writeText(entry.text) },
                  {
                    label: "编辑重发",
                    action: () => {
                      setDraft(entry.text);
                      taRef.current?.focus();
                    },
                  },
                  { label: "从此处分叉", action: () => void forkAtEntry(entry) },
                  { divider: true },
                  { label: "删除这条及之后", danger: true, action: () => setPendingDelete(entry) },
                ])
              }
            >
              <UserBubble
                text={entry.text}
                ts={entry.ts}
                actions={{
                  busy: bubbleBusy,
                  onCopy: () => void navigator.clipboard.writeText(entry.text),
                  onEditResend: () => {
                    setDraft(entry.text);
                    taRef.current?.focus();
                  },
                  onFork: () => void forkAtEntry(entry),
                  onDelete: () => setPendingDelete(entry),
                }}
              />
            </div>
          ) : entry.role === "tool" ? (
            <div key={entry.key} className={`forge-tool-line${entry.toolRunning ? " is-running" : ""}`} data-tip={entry.toolName}>
              <MIcon name="settings" size={11} /> {entry.text}
              {entry.toolObject && <span className="forge-tool-object">{entry.toolObject}</span>}
              {entry.toolRunning ? "…" : ""}
            </div>
          ) : entry.role === "error" ? (
            <div key={entry.key} className="tl-error-card">
              <span className="tl-error-label">错误</span>
              {entry.text}
            </div>
          ) : (
            <div key={entry.key} className={`tl-assistant${entry.streaming ? " is-streaming" : ""}`}>
              <div className="tl-markdown">
                <Streamdown isAnimating={entry.streaming ?? false} plugins={{ code }}>{entry.text}</Streamdown>
              </div>
            </div>
          ),
        )}
        <div ref={endRef} />
      </div>

      <div className="composer forge-composer">
        <div className="composer-card">
          <textarea
            ref={taRef}
            className="composer-input"
            value={draft}
            onChange={(e) => {
              setDraft(e.target.value);
              // auto-grow — the chat composer's contract: collapse then expand
              const el = e.target;
              el.style.height = "0px";
              el.style.height = Math.min(el.scrollHeight, 200) + "px";
            }}
            placeholder={spawnState === "ready" ? "输入消息，Enter 发送，Shift+Enter 换行" : spawnState === "error" ? "工坊点火失败——pi 未就绪" : "工坊点火中…"}
            disabled={spawnState !== "ready"}
            rows={2}
            onKeyDown={(e) => {
              // chat parity: Enter sends, Shift+Enter breaks the line
              if (e.key === "Enter" && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void send();
              }
            }}
          />
          {/* control row — same instrument layout as the chat composer:
              left context (turn counter of this lane), spacer, model readout,
              send at the right edge where the hand expects it */}
          <div className="composer-controls">
            {/* plus — skills insert at caret; the agents section is dropped by
                design: the lane itself is the persona context here */}
            <div className="composer-picker">
              <button
                className="composer-ctl composer-ctl-icononly"
                data-tip="添加——技能"
                onClick={() => setOpenMenu(openMenu === "plus" ? null : "plus")}
              >
                <MIcon name="add_heavy" size={20} />
              </button>
              {openMenu === "plus" && (
                <div className="composer-menu composer-menu-up">
                  {arsenalSkills.length === 0 && <div className="composer-menu-empty">暂无技能</div>}
                  <div className="composer-menu-scroll">
                    {arsenalSkills.map((s) => (
                      <button key={s.name} className="composer-menu-item" data-tip={s.description || s.name}
                        onClick={() => { insertAtCaret("/" + s.name + " "); setOpenMenu(null); }}>
                        <span className="composer-menu-item-label">/{s.name}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* security mode — global gate, same bridge as the chat */}
            <div className="composer-picker">
              <button
                className="composer-ctl composer-ctl-icononly"
                data-tip={"安全模式：" + (secLevels.find((l) => l.id === secLevel)?.name ?? secLevel) + "——点击切换"}
                onClick={() => setOpenMenu(openMenu === "mode" ? null : "mode")}
              >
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

            {/* quick phrases — same localStorage shelf as the chat, insert at caret */}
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
                    {phrases.map((ph, i) => (
                      <div key={i} className="composer-menu-item phrase-row">
                        <button className="phrase-insert" data-tip={ph}
                          onClick={() => { insertAtCaret(ph); setOpenMenu(null); }}>
                          <span className="composer-menu-item-label phrase-label">{ph}</span>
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

            {/* model cascade — accordion, hot-switches the live lane session */}
            <div className="composer-model-tools">
            <div className="composer-picker model-trigger">
              <button
                className="composer-ctl composer-text-ctl"
                aria-expanded={openMenu === "model"}
                data-tip="选择模型——车道会话立即热切换"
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
                <span className="composer-ctl-label">{shownModel ? prettyModelKey(shownModel) : "默认模型"}</span>
              </button>
              {openMenu === "model" && (
                <div className="composer-menu composer-cascade">
                  {(() => {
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
                    return (
                      <div className="accord-scroll">
                        {groups.map((g) => {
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
                                      className={`accord-model${e.key === shownModel ? " active" : ""}`}
                                      data-tip={prettyModelKey(e.key)}
                                      onClick={() => {
                                        applyModel(e.key);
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
              )}
            </div>
            {(() => {
              const currentModel = poolEntries.find((e) => e.key === shownModel);
              const levels = currentModel?.levels ?? [];
              const selectedLevel = levels.includes(thinkingPref) ? thinkingPref : levels[0];
              if (!selectedLevel || (levels.length === 1 && selectedLevel === "off")) return null;
              return (
                <ThinkingControl key={shownModel} levels={levels} selected={selectedLevel}
                  open={openMenu === "thinking"} onToggle={() => setOpenMenu(openMenu === "thinking" ? null : "thinking")}
                  onCommit={applyThinking} />
              );
            })()}
            </div>

            {/* prompt enhance — the rough draft leaves, a sharper one returns */}
            <button
              className={`composer-ctl composer-enhance composer-ctl-icononly${enhancing ? " is-busy" : ""}`}
              disabled={!draft.trim() || enhancing}
              data-tip={enhancing ? "优化中…" : "提示词优化——把粗糙的草稿改写成更清晰的指令"}
              onClick={() => void runEnhance()}
            >
              <svg className={`composer-ctl-icon${enhancing ? " composer-enhance-spin" : ""}`} width="18" height="18" viewBox="0 -960 960 960" fill="currentColor"><path d="m375-120 13-82h93l89-556H439l-33 200h-85l46-282h518l-46 282h-85l32-200H655l-89 556h93l-13 82H375ZM154-700l10-60h129l-10 60H154Zm-26 165 10-60h129l-10 60H128ZM75-205l10-60h229l-9 60H75Zm27-165 10-60h229l-10 60H102Z"/></svg>
            </button>
            {working ? (
              <button className="composer-send is-working" onClick={() => void abort()} data-tip="停止" aria-label="停止">
                <MIcon name="pause" size={14} />
              </button>
            ) : (
              <button className="composer-send" onClick={() => void send()} disabled={!draft.trim() || spawnState !== "ready"} data-tip="发送 (Enter)——Shift+Enter 换行" aria-label="发送">
                <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor"><path d="M4 12l1.41 1.41L11 7.83V20h2V7.83l5.59 5.58L20 12l-8-8-8 8z"/></svg>
              </button>
            )}
          </div>
        </div>
        {/* the chat composer's signature: the quiet stats strip beneath the
            card — turns of this lane, no chrome, pure information */}
        {(entries.some((e) => e.role === "user") || usage.input > 0) && (
          <div className="composer-stats fleet-mono forge-stats-real">
            <span>{entries.filter((e) => e.role === "user").length} 轮</span>
            {usage.input + usage.cacheRead > 0 && (
              <>
                <span className="composer-stats-sep">|</span>
                <span>缓存命中 {Math.round((usage.cacheRead / Math.max(usage.input + usage.cacheRead, 1)) * 100)}%</span>
              </>
            )}
            {usage.input + usage.output > 0 && (
              <>
                <span className="composer-stats-sep">|</span>
                <span>输入 {usage.input >= 1000 ? (usage.input / 1000).toFixed(1) + "K" : usage.input} tok · 输出 {usage.output >= 1000 ? (usage.output / 1000).toFixed(1) + "K" : usage.output} tok</span>
              </>
            )}
            {laneKey !== "create" && (
              <>
                <span className="composer-stats-sep">|</span>
                <span>{roster.find((a) => a.id === laneKey)?.name ?? ""}·修改中</span>
              </>
            )}
          </div>
        )}
      </div>
      </div>
      {tlMenu && <ContextMenu {...tlMenu} />}
      {pendingDelete && (
        <ConfirmDialog
          title="删除这条消息？"
          body="这条消息及其之后的所有内容将从当前女娲车道中移除，此操作不可撤销。"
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
  );
}
