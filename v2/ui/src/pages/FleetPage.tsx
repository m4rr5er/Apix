// FleetPage — 1:1 port of the approved demo (apix_demo.html). Markup and class
// names follow the demo; only the data is real (IPC) and the demo-only preview
// scaffolding (fake status switcher, state showcase) is omitted.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useAtomValue, useSetAtom } from "jotai";
import { activeProjectIdAtom, openSessionInTabsAtom, pageAtom, projectsAtom } from "../atoms";
import { WarRoom } from "./WarRoom";
import {
  bridge,
  notifyFleetChanged,
  onFleetChanged,
  type FleetTask,
} from "../bridge";

const TASK_STATUS: Record<string, { label: string; color: string; bg: string }> = {
  intake: { label: "接单", color: "var(--fd-info)", bg: "var(--fd-info-soft)" },
  clarify: { label: "澄清", color: "var(--fd-warn)", bg: "var(--fd-warn-soft)" },
  plan: { label: "规划", color: "var(--fd-info)", bg: "var(--fd-info-soft)" },
  "awaiting-plan-approval": { label: "待批规划", color: "var(--fd-warn)", bg: "var(--fd-warn-soft)" },
  dispatch: { label: "调度", color: "var(--fd-info)", bg: "var(--fd-info-soft)" },
  monitor: { label: "执行", color: "var(--fd-info)", bg: "var(--fd-info-soft)" },
  review: { label: "验收", color: "var(--fd-info)", bg: "var(--fd-info-soft)" },
  "awaiting-deliverable-approval": { label: "待批交付", color: "var(--fd-warn)", bg: "var(--fd-warn-soft)" },
  done: { label: "完成", color: "var(--fd-ok)", bg: "var(--fd-ok-soft)" },
  failed: { label: "失败", color: "var(--fd-err)", bg: "var(--fd-err-soft)" },
  paused: { label: "暂停", color: "var(--fd-fg-50)", bg: "var(--fd-fg-soft)" },
  canceled: { label: "取消", color: "var(--fd-fg-50)", bg: "var(--fd-fg-soft)" },
};

function fmtShort(ms?: number): string {
  if (!ms) return "";
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function FleetPage() {
  const projects = useAtomValue(projectsAtom);
  const activeProjectId = useAtomValue(activeProjectIdAtom);
  const setPage = useSetAtom(pageAtom);
  const openSession = useSetAtom(openSessionInTabsAtom);

  const [tasks, setTasks] = useState<FleetTask[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [openTaskId, setOpenTaskId] = useState<string | null>(null);

  // list state
  const [creating, setCreating] = useState(false);
  const [title, setTitle] = useState("");
  const [desc, setDesc] = useState("");
  const [scope, setScope] = useState("default");
  const [agents, setAgents] = useState<{ id: string; name: string; role: string }[]>([]);
  const [teams, setTeams] = useState<{ id: string; name: string; roles: string[]; modelChain?: { provider: string; modelId: string }[] }[]>([]);
  const [chains, setChains] = useState<Record<string, { provider: string; modelId: string }[]>>({});
  const [defaultChain, setDefaultChain] = useState<{ provider: string; modelId: string }[]>([]);
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<{ id: number; text: string; ok?: boolean } | null>(null);
  const [needsYou, setNeedsYou] = useState(0);

  const showToast = useCallback((text: string, ok = false) => setToast({ id: Date.now(), text, ok }), []);

  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(null), 2400);
    return () => window.clearTimeout(t);
  }, [toast]);

  const projectId = activeProjectId ?? projects[0]?.id ?? null;

  const load = useCallback(async () => {
    if (!projectId) {
      setTasks([]);
      setLoading(false);
      return;
    }
    try {
      const list = await bridge.fleetListTasks(projectId);
      setTasks([...list].sort((a, b) => b.updatedAt - a.updatedAt));
      bridge.fleetPendingDecisions().then(setNeedsYou).catch(() => setNeedsYou(0));
      setError(null);
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => onFleetChanged(() => void load()), [load]);

  useEffect(() => {
    void (async () => {
      try {
        const [agentList, teamList, models] = await Promise.all([
          invoke<{ id: string; name: string; role: string }[]>("fleet_list_agents").catch(() => []),
          invoke<{ id: string; name: string; roles: string[]; modelChain?: { provider: string; modelId: string }[] }[]>("fleet_list_teams").catch(() => []),
          bridge.fleetModelsGet().catch(() => null),
        ]);
        setAgents(agentList);
        setTeams(teamList);
        if (models) {
          setChains(models.agents ?? {});
          setDefaultChain(models.defaultChain ?? []);
        }
      } catch {
        /* roster unavailable — the task still runs on the default chain */
      }
    })();
  }, []);

  const selectedTeam = scope.startsWith("team:") ? teams.find((t) => `team:${t.id}` === scope) : undefined;
  const scopeAgentIds = selectedTeam
    ? agents.filter((a) => selectedTeam.roles.includes(a.role)).map((a) => a.id)
    : scope && scope !== "default"
      ? [scope]
      : [];
  const chainFor = (list: { provider: string; modelId: string }[]) =>
    list.length ? list.map((m) => `${m.provider}/${m.modelId}`).join(" → ") : "qoder/DeepSeek-Flash → AI-VBV/deepseek-v4.1-flash-1017";
  const resolvedChain = selectedTeam
    ? chainFor(selectedTeam.modelChain ?? [])
    : scope && scope !== "default"
      ? chainFor(chains[scope] ?? defaultChain)
      : chainFor(defaultChain);

  const createTask = async () => {
    if (!projectId || !title.trim() || busy) return;
    setBusy(true);
    try {
      await bridge.fleetCreateTask(projectId, title.trim(), desc.trim() || title.trim(), scopeAgentIds.length ? scopeAgentIds : undefined);
      setTitle("");
      setDesc("");
      setCreating(false);
      showToast(`已启动任务：${title.trim()}`);
      await load();
    } catch (e) {
      showToast(String(e));
    } finally {
      setBusy(false);
    }
  };

  if (openTaskId) {
    return (
      <WarRoom
        taskId={openTaskId}
        onBack={() => {
          setOpenTaskId(null);
          void load();
        }}
        onToast={showToast}
        openSession={(file) => {
          void (async () => {
            const session = await bridge.sessionsScanOne(file);
            if (session) {
              openSession(session);
              setPage("sessions");
            }
          })();
        }}
      />
    );
  }

  return (
    <div className="fleet-demo flex h-full min-h-0 flex-col">
      <div className="flex-1 overflow-y-auto p-6">
        <div className="max-w-[960px] mx-auto space-y-4">
          <div className="flex items-center justify-between pb-3 border-b b-subtle">
            <div className="flex items-center gap-3">
              <h1 className="fs-20 font-semibold text-[var(--fd-fg-100)]">多智能体任务</h1>
              <span className="fs-12 text-[var(--fd-fg-50)] px-2 py-0.5 surf-card border b-subtle rounded">主控调度与 DAG 执行监控</span>
            </div>
            <div className="flex items-center gap-3">
              {needsYou > 0 && (
                <button
                  className="fs-11 px-2 py-0.5 rounded border surf-hover"
                  style={{ color: "var(--fd-warn)", borderColor: "var(--fd-warn-line)", backgroundColor: "var(--fd-warn-soft)" }}
                  data-tip="跳到第一个等待你决定的任务"
                  onClick={() => {
                    void bridge.fleetPendingDecisionTasks().then((ids) => {
                      if (ids[0]) setOpenTaskId(ids[0]);
                    });
                  }}
                >
                  {needsYou} 条需要你
                </button>
              )}
              <span className="fs-12 text-[var(--fd-fg-50)]">{tasks.length} 个任务</span>
              <button className="btn-primary px-3 py-1.5 fs-13 flex items-center gap-1.5" onClick={() => setCreating((v) => !v)}>
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <line x1="12" y1="5" x2="12" y2="19" />
                  <line x1="5" y1="12" x2="19" y2="12" />
                </svg>
                <span>新建任务</span>
              </button>
            </div>
          </div>

          {creating && (
            <div className="surf-card border b-strong rounded overflow-hidden">
              <div className="px-5 py-4 border-b b-subtle flex items-start justify-between gap-4">
                <div className="min-w-0">
                  <div className="fs-14 font-semibold text-[var(--fd-fg-100)]">新建任务</div>
                  <div className="fs-12 text-[var(--fd-fg-50)] mt-0.5">主控智能体先评估需求清晰度，再拆解执行 DAG</div>
                </div>
                <button className="fs-11 text-[var(--fd-fg-50)] hover:text-[var(--fd-fg-100)] shrink-0" onClick={() => setCreating(false)}>
                  关闭
                </button>
              </div>

              <div className="p-5 space-y-5">
                <div className="space-y-1.5">
                  <label className="block fs-11 tracking-[0.08em] text-[var(--fd-fg-50)]">任务标题</label>
                  <input
                    className="apix-input w-full px-3 py-2.5 fs-14"
                    placeholder="一句话说清目标，例如：把扩展中心拆成三个 tab"
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                  />
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <label className="fs-11 tracking-[0.08em] text-[var(--fd-fg-50)]">需求详述</label>
                    <span className="fs-11 font-mono-code text-[var(--fd-fg-50)]">{desc.length}/2000</span>
                  </div>
                  <textarea
                    className="apix-input w-full px-3 py-2.5 fs-13 leading-relaxed resize-y"
                    rows={6}
                    maxLength={2000}
                    placeholder={"背景、约束、验收标准。\n例如：只改 v2/ui/src/pages/ArsenalPage.tsx 与 app.css；验收要求 npx tsc --noEmit 零错误。"}
                    value={desc}
                    onChange={(e) => setDesc(e.target.value)}
                  />
                  <div className="fs-11 text-[var(--fd-fg-50)]">写清「做什么、不做什么、怎么算完成」——描述越具体，返工越少。</div>
                </div>

                <div className="pt-4 border-t b-subtle grid grid-cols-1 lg:grid-cols-2 gap-4">
                  <div className="space-y-1.5 min-w-0">
                    <label className="block fs-11 tracking-[0.08em] text-[var(--fd-fg-50)]">指派范围</label>
                    <select className="apix-input w-full px-3 py-2 fs-13" value={scope} onChange={(e) => setScope(e.target.value)}>
                      <option value="default">不指定智能体——用任务默认链</option>
                      {teams.length > 0 && (
                        <optgroup label="按团队指派">
                          {teams.map((t) => (
                            <option key={t.id} value={`team:${t.id}`}>团队：{t.name}（{t.roles.length} 人）</option>
                          ))}
                        </optgroup>
                      )}
                      {agents.length > 0 && (
                        <optgroup label="按智能体指派">
                          {agents.map((a) => (
                            <option key={a.id} value={a.id}>{a.name}</option>
                          ))}
                        </optgroup>
                      )}
                    </select>
                  </div>

                  <div className="space-y-1.5 min-w-0">
                    <label className="block fs-11 tracking-[0.08em] text-[var(--fd-fg-50)]">解析链</label>
                    <div className="px-3 py-2 min-h-[38px] bg-[var(--fd-bg-0)] border b-subtle rounded flex items-center gap-2">
                      <span className="w-1.5 h-1.5 rounded-full shrink-0 bg-[var(--fd-ok)]" />
                      <span className="fs-12 font-mono-code text-[var(--fd-fg-70)] truncate">{resolvedChain}</span>
                    </div>
                  </div>
                </div>
              </div>

              <div className="px-5 py-3 bg-[var(--fd-bg-1)] border-t b-subtle flex items-center justify-between gap-3">
                <span className="fs-11 text-[var(--fd-fg-50)]">启动后自动进入澄清阶段，可随时暂停或取消</span>
                <div className="flex items-center gap-2">
                  <button className="btn-secondary px-3.5 py-2 fs-12" onClick={() => setCreating(false)}>取消</button>
                  <button
                    className="btn-primary px-4 py-2 fs-13 flex items-center gap-1.5"
                    disabled={!title.trim() || busy}
                    onClick={() => void createTask()}
                  >
                    <span>{busy ? "创建中…" : "启动任务"}</span>
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                      <line x1="5" y1="12" x2="19" y2="12" />
                      <polyline points="12 5 19 12 12 19" />
                    </svg>
                  </button>
                </div>
              </div>
            </div>
          )}

          {error && (
            <div className="surf-card border b-subtle rounded p-4">
              <div className="flex items-center gap-1.5 fs-13 font-medium text-[var(--fd-err)]">
                <span className="w-1.5 h-1.5 rounded-full bg-[var(--fd-err)]" />
                <span>加载失败</span>
              </div>
              <div className="fs-12 font-mono-code text-[var(--fd-fg-50)] mt-1">{error}</div>
            </div>
          )}

          {!error && loading && tasks.length === 0 && (
            <div className="flex items-center gap-2.5 py-6">
              <div className="w-4 h-4 border-2 border-[var(--fd-fg-100)]/20 border-t-[var(--fd-fg-100)] rounded-full spinner-ring" />
              <span className="fs-13 text-[var(--fd-fg-70)]">正在加载任务…</span>
            </div>
          )}

          {!error && !loading && tasks.length === 0 && (
            <div className="surf-card border b-subtle rounded p-8 text-center space-y-1">
              <div className="fs-13 font-medium text-[var(--fd-fg-100)]">还没有任务</div>
              <div className="fs-12 text-[var(--fd-fg-50)]">描述任务目标——系统会自动拆解、调度子任务智能体执行，并验收结果。</div>
            </div>
          )}

          <div className="space-y-2">
            {tasks.map((task) => {
              const st = TASK_STATUS[task.status] ?? TASK_STATUS.monitor;
              return (
                <div
                  key={task.id}
                  onClick={() => setOpenTaskId(task.id)}
                  className="surf-card border b-subtle rounded surf-hover cursor-pointer overflow-hidden flex"
                >
                  <div className="w-[2px] shrink-0" style={{ backgroundColor: st.color }} />
                  <div className="p-4 flex-1 min-w-0 space-y-2">
                    <div className="flex items-center justify-between gap-3">
                      <h3 className="fs-14 font-semibold text-[var(--fd-fg-100)] truncate">{task.title}</h3>
                      <span className="shrink-0 inline-flex items-center gap-1.5 px-2 py-0.5 rounded fs-11 font-medium" style={{ color: st.color, backgroundColor: st.bg }}>
                        <span className={`w-1.5 h-1.5 rounded-full ${task.status === "monitor" ? "dot-pulse" : ""}`} style={{ backgroundColor: st.color }} />
                        <span>{st.label}</span>
                      </span>
                    </div>
                    <p className="fs-12 text-[var(--fd-fg-70)] line-clamp-2">{task.intakeText}</p>
                    <div className="flex items-center justify-between pt-1">
                      <div className="flex items-center gap-3 fs-11 font-mono-code text-[var(--fd-fg-50)]">
                        <span>{task.id.slice(0, 8)}</span>
                        <span>·</span>
                        <span>更新 {fmtShort(task.updatedAt)}</span>
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {toast && <Toast text={toast.text} ok={toast.ok} />}
    </div>
  );
}

function Toast({ text, ok }: { text: string; ok?: boolean }) {
  return (
    <div className="fixed bottom-4 right-4 z-50 pointer-events-none">
      <div className="surf-card border b-strong rounded px-3.5 py-2.5 shadow-xl flex items-center gap-2.5 t-base">
        <span className="w-1.5 h-1.5 rounded-full shrink-0" style={{ backgroundColor: ok ? "var(--fd-ok)" : "var(--fd-info)" }} />
        <span className="fs-12 text-[var(--fd-fg-100)]">{text}</span>
      </div>
    </div>
  );
}
