// NuwaForge — the creation workshop: an embedded conversation with 女娲, the
// persona-smith. She writes agent-profiles.json mid-conversation; the backend
// watcher fires agents://changed and the roster refreshes within a breath.
//
// Architecture: one persistent forge session per app run (module-level) —
// creation work is continuous, not a fresh chat every visit. Spawn injects her
// system prompt through the same spawn_session_full path as 使用 flows.
// Streaming replicates the detail page's event contract, simplified: tool rows
// render as one-line activity, no file drawer / tabs / model chrome.
import { useEffect, useRef, useState } from "react";
import { Streamdown } from "streamdown";
import { code } from "@streamdown/code";
import { useAtomValue } from "jotai";
import { projectsAtom } from "../atoms";
import { bridge, onPiHostEvent, type AgentProfile, type ScannedSession } from "../bridge";
import { MIcon } from "../components/MIcon";

let keyCounter = 0;
const nextKey = () => ++keyCounter;

interface ForgeEntry {
  key: number;
  role: "user" | "assistant" | "tool" | "error";
  text: string;
  streaming?: boolean;
  toolRunning?: boolean;
}

// one persistent forge session per app run — creation work is continuous
let forgeSession: ScannedSession | null = null;
let forgeSpawned = false;
const forgeEntriesCache: ForgeEntry[] = [];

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

export function NuwaForge({ nuwa }: { nuwa: AgentProfile | undefined }) {
  const projects = useAtomValue(projectsAtom);
  const [entries, setEntries] = useState<ForgeEntry[]>(forgeEntriesCache);
  const [draft, setDraft] = useState("");
  const [working, setWorking] = useState(false);
  const [spawnState, setSpawnState] = useState<"pending" | "ready" | "error">(forgeSpawned ? "ready" : "pending");
  const endRef = useRef<HTMLDivElement>(null);

  // mirror entries into the module cache so tab switches lose nothing
  useEffect(() => {
    forgeEntriesCache.length = 0;
    forgeEntriesCache.push(...entries);
  }, [entries]);

  // spawn the forge session once — bound to 女娲's persona at spawn time.
  // Self-updates mid-conversation cannot disrupt the chat: the running pi
  // session already holds her prompt in memory, reloads only affect futures.
  useEffect(() => {
    if (forgeSpawned || !nuwa) return;
    const project = projects.find((p) => p.id === "builtin-chat") ?? projects[0];
    if (!project) return;
    let cancelled = false;
    void (async () => {
      try {
        if (!forgeSession) {
          forgeSession = {
            id: crypto.randomUUID(),
            path: "",
            cwd: project.path,
            created_ms: Date.now(),
            modified_ms: Date.now(),
            size_bytes: 0,
            has_header: false,
            custom_title: "女娲·铸造",
          };
        }
        await bridge.piSpawnSession(forgeSession.id, forgeSession.cwd, undefined, undefined, nuwa.systemPrompt);
        forgeSpawned = true;
        if (!cancelled) setSpawnState("ready");
      } catch {
        if (!cancelled) setSpawnState("error");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [nuwa, projects]);

  // live event stream — same contract as the detail page, simplified
  useEffect(() => {
    if (!forgeSpawned || !forgeSession) return;
    const sid = forgeSession.id;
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
        const msg = p.message as Record<string, unknown> | undefined;
        if (msg?.stopReason === "error") {
          const errText = (msg.errorMessage as string) ?? "模型调用失败";
          setEntries((prev) => [...finalizeStreaming(prev, null), { key: nextKey(), role: "error", text: errText }]);
        } else {
          setEntries((prev) => finalizeStreaming(prev, extractMessageText(p)));
        }
      } else if (type === "tool_execution_start") {
        const toolName = (p.toolName as string) ?? "tool";
        setEntries((prev) => [...prev, { key: nextKey(), role: "tool", text: toolName, toolRunning: true }]);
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
    if (!text || working || !forgeSession) return;
    setDraft("");
    setEntries((prev) => [...prev, { key: nextKey(), role: "user", text }]);
    try {
      setWorking(true);
      await bridge.piPrompt(forgeSession.id, text);
    } catch (e) {
      setWorking(false);
      setEntries((prev) => [...prev, { key: nextKey(), role: "error", text: `发送失败：${String(e)}` }]);
    }
  };

  const abort = async () => {
    if (!forgeSession) return;
    try {
      await bridge.piAbort(forgeSession.id);
    } catch {
      /* best effort */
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
            <div key={entry.key} className="tl-user-row">
              <div className="tl-user-bubble">{entry.text}</div>
            </div>
          ) : entry.role === "tool" ? (
            <div key={entry.key} className={`forge-tool-line${entry.toolRunning ? " is-running" : ""}`}>
              <MIcon name="settings" size={11} /> {entry.text}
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
            className="composer-input"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder={spawnState === "ready" ? "描述想铸造的智能体…" : spawnState === "error" ? "工坊点火失败——pi 未就绪" : "工坊点火中…"}
            disabled={spawnState !== "ready"}
            rows={3}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
                e.preventDefault();
                void send();
              }
            }}
          />
          <div className="composer-actions">
            {working ? (
              <button className="btn btn-ghost" onClick={() => void abort()}>
                停止
              </button>
            ) : (
              <button className="composer-send" onClick={() => void send()} disabled={!draft.trim() || spawnState !== "ready"} data-tip="发送 (Ctrl+Enter)" aria-label="发送">
                <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor"><path d="M4 12l1.41 1.41L11 7.83V20h2V7.83l5.59 5.58L20 12l-8-8-8 8z"/></svg>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
