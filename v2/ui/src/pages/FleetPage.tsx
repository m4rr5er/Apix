// FleetPage — the war room, v2's signature surface.
// Board = the work's view (tasks); detail = the people's view (role lanes with
// live node states). Density-first: this is an operations console, not marketing.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAtomValue, useSetAtom } from "jotai";
import { activeProjectIdAtom, fleetOpenTaskIdAtom, openSessionInTabsAtom, pageAtom, projectsAtom } from "../atoms";
import { bridge, notifyFleetChanged, type FleetArtifact, type FleetEvent, type FleetSubtask, type FleetTask, onFleetChanged } from "../bridge";
import { FlowEdges } from "./FlowEdges";

export function FleetPage() {
  const projects = useAtomValue(projectsAtom);
  const activeProjectId = useAtomValue(activeProjectIdAtom);
  const projectId = activeProjectId ?? projects[0]?.id ?? null;
  const [tasks, setTasks] = useState<FleetTask[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [openTaskId, setOpenTaskId] = useState<string | null>(null);
  // deep link from the sidebar team list — honored once, then cleared
  const deepLinkTask = useAtomValue(fleetOpenTaskIdAtom);
  useEffect(() => {
    if (deepLinkTask) setOpenTaskId(deepLinkTask);
  }, [deepLinkTask]);
  const [creating, setCreating] = useState(false);

  const load = useCallback(async () => {
    if (!projectId) {
      setTasks([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const list = await bridge.fleetListTasks(projectId);
      setTasks([...list].sort((a, b) => b.updatedAt - a.updatedAt));
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    void load();
  }, [load]);

  // live refresh on fleet mutations
  useEffect(() => onFleetChanged(() => void load()), [load]);

  if (openTaskId) {
    return <TaskWarRoom taskId={openTaskId} onBack={() => setOpenTaskId(null)} />;
  }

  return (
    <div className="page">
      <header className="page-header">
        <h1 className="page-title">多智能体任务</h1>
        <div className="page-header-actions">
          <span className="page-meta">{tasks.length > 0 ? `${tasks.length} 个任务` : ""}</span>
          <button className="btn btn-primary" onClick={() => setCreating(true)}>
            新建任务
          </button>
        </div>
      </header>

      {creating && projectId && (
        <CreateTaskCard
          projectId={projectId}
          onDone={() => {
            setCreating(false);
            void load();
          }}
          onCancel={() => setCreating(false)}
        />
      )}

      {error && (
        <div className="state-block state-error">
          <div className="state-title">加载失败</div>
          <div className="state-detail">{error}</div>
        </div>
      )}

      {!error && loading && tasks.length === 0 && (
        <div className="state-block">
          <div className="state-spinner" />
          <div className="state-title">正在加载任务…</div>
        </div>
      )}

      {!error && !loading && tasks.length === 0 && !creating && (
        <div className="state-block">
          <div className="state-title">还没有任务</div>
          <div className="state-detail">描述任务目标——系统会自动拆解、调度子任务智能体执行，并验收结果。</div>
        </div>
      )}

      <div className="fleet-board">
        {tasks.map((task) => (
          <TaskCard key={task.id} task={task} onOpen={() => setOpenTaskId(task.id)} />
        ))}
      </div>
    </div>
  );
}

// ---- board ----

const TASK_STATUS_META: Record<string, { label: string; tone: string }> = {
  intake: { label: "接单", tone: "neutral" },
  clarify: { label: "澄清", tone: "info" },
  plan: { label: "规划", tone: "info" },
  "awaiting-plan-approval": { label: "待批规划", tone: "warn" },
  dispatch: { label: "调度", tone: "accent" },
  monitor: { label: "执行", tone: "accent" },
  review: { label: "验收", tone: "info" },
  "awaiting-deliverable-approval": { label: "待批交付", tone: "warn" },
  done: { label: "完成", tone: "ok" },
  failed: { label: "失败", tone: "err" },
  paused: { label: "暂停", tone: "neutral" },
  canceled: { label: "取消", tone: "neutral" },
};

function statusTone(status: string): { label: string; tone: string } {
  return TASK_STATUS_META[status] ?? { label: status, tone: "neutral" };
}

function TaskCard({ task, onOpen }: { task: FleetTask; onOpen: () => void }) {
  const meta = statusTone(task.status);
  const when = formatMs(task.updatedAt);
  return (
    <button className={`fleet-card fleet-st-${task.status}`} onClick={onOpen}>
      <div className="fleet-card-head">
        <span className="fleet-card-title">{task.title}</span>
        <span className={`fleet-chip tone-${meta.tone}`}>{meta.label}</span>
      </div>
      <div className="fleet-card-intake">{task.intakeText}</div>
      <div className="fleet-card-meta">
        <span className="fleet-mono">{task.id.slice(0, 8)}</span>
        <span className="fleet-mono">{when}</span>
      </div>
    </button>
  );
}

function CreateTaskCard({ projectId, onDone, onCancel }: { projectId: string; onDone: () => void; onCancel: () => void }) {
  const [title, setTitle] = useState("");
  const [intake, setIntake] = useState("");
  const [busy, setBusy] = useState(false);
  // Agent scope: picking an agent here makes the task run on that agent's model
  // chain (configured from its card in 智能体). No agent = the task default chain.
  const [agents, setAgents] = useState<{ id: string; name: string; role?: string }[]>([]);
  const [teams, setTeams] = useState<{ id: string; name: string; roles: string[]; modelChain?: { provider: string; modelId: string }[] }[]>([]);
  const [agentId, setAgentId] = useState("");
  const [chains, setChains] = useState<Record<string, { provider: string; modelId: string }[]>>({});
  const [defaultChain, setDefaultChain] = useState<{ provider: string; modelId: string }[]>([]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const [list, teamList, models] = await Promise.all([
          invoke<{ id: string; name: string; role: string }[]>("fleet_list_agents"),
          invoke<{ id: string; name: string; roles: string[]; modelChain?: { provider: string; modelId: string }[] }[]>("fleet_list_teams").catch(() => []),
          bridge.fleetModelsGet(),
        ]);
        if (cancelled) return;
        setAgents(list.map((a) => ({ id: a.id, name: a.name, role: a.role })));
        setTeams(teamList);
        setChains(models.agents ?? {});
        setDefaultChain(models.defaultChain ?? []);
      } catch {
        /* roster unavailable — the task still runs on the default chain */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const selectedTeam = agentId.startsWith("team:") ? teams.find((t) => `team:${t.id}` === agentId) : undefined;
  const scopeAgentIds: string[] = selectedTeam
    ? agents.filter((a) => a.role && selectedTeam.roles.includes(a.role)).map((a) => a.id)
    : agentId
      ? [agentId]
      : [];
  const activeChain = selectedTeam
    ? (selectedTeam.modelChain?.length ? selectedTeam.modelChain : defaultChain)
    : agentId
      ? (chains[agentId] ?? defaultChain)
      : defaultChain;
  const chainLabel = activeChain.length > 0
    ? activeChain.map((m) => `${m.provider}/${m.modelId}`).join(" → ")
    : "qoder/DeepSeek-Flash → AI-VBV/deepseek-v4.1-flash-1017";

  const submit = async () => {
    if (!title.trim() || !intake.trim() || busy) return;
    setBusy(true);
    try {
      await bridge.fleetCreateTask(projectId, title.trim(), intake.trim(), scopeAgentIds.length ? scopeAgentIds : undefined);
      onDone();
    } catch {
      setBusy(false);
    }
  };
  return (
    <div className="fleet-create">
      <input className="fleet-create-title" placeholder="任务标题——一句话说清目标" value={title} onChange={(e) => setTitle(e.target.value)} />
      <textarea
        className="fleet-create-intake"
        placeholder="需求详述：背景、约束、验收标准。描述越具体，执行结果越准确。"
        value={intake}
        onChange={(e) => setIntake(e.target.value)}
        rows={4}
      />
      <div className="fleet-create-scope">
        <select className="fleet-create-select" value={agentId} onChange={(e) => setAgentId(e.target.value)}>
          <option value="">不指定智能体——用任务默认链</option>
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
        <span className="fleet-create-chain fleet-mono">{chainLabel}</span>
      </div>
      <div className="fleet-create-actions">
        <button className="btn" onClick={onCancel}>
          取消
        </button>
        <button className="btn btn-primary" onClick={() => void submit()} disabled={!title.trim() || !intake.trim() || busy}>
          {busy ? "创建中…" : "启动任务"}
        </button>
      </div>
    </div>
  );
}

// ---- fleet drive bridge calls (kept local — war-room-only surface) ----
import { invoke } from "@tauri-apps/api/core";

const fleetDrive = {
  stepClarify: async (taskId: string) => {
    const out = await invoke<string>("fleet_step_clarify", { taskId });
    notifyFleetChanged();
    return out;
  },
  answerClarify: async (taskId: string, text: string) => {
    await invoke<void>("fleet_answer_clarify", { taskId, text });
    notifyFleetChanged();
  },
  stepPlan: (taskId: string) => invoke<void>("fleet_step_plan", { taskId }),
  approvePlan: async (taskId: string) => {
    const task = await invoke<FleetTask>("fleet_approve_plan", { taskId });
    notifyFleetChanged();
    return task;
  },
  rejectPlan: (taskId: string, reason: string) => invoke<FleetTask>("fleet_reject_plan", { taskId, reason }),
  pauseTask: (taskId: string) => invoke<FleetTask>("fleet_pause_task", { taskId }),
  resumeTask: (taskId: string) => invoke<FleetTask>("fleet_resume_task", { taskId }),
  cancelTask: (taskId: string) => invoke<FleetTask>("fleet_cancel_task", { taskId }),
  skipSubtask: (taskId: string, subtaskId: string) => invoke<void>("fleet_skip_subtask", { taskId, subtaskId }),
};

// ---- war room (task detail) ----

function TaskWarRoom({ taskId, onBack }: { taskId: string; onBack: () => void }) {
  const [task, setTask] = useState<FleetTask | null>(null);
  const [subtasks, setSubtasks] = useState<FleetSubtask[]>([]);
  const [events, setEvents] = useState<FleetEvent[]>([]);
  const [agents, setAgents] = useState<{ role: string; name: string }[]>([]);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    try {
      const [t, subs, evts, agts] = await Promise.all([
        bridge.fleetGetTask(taskId),
        bridge.fleetListSubtasks(taskId),
        bridge.fleetEventsPaged(taskId, undefined, 600),
        bridge.fleetListAgents(),
      ]);
      setTask(t);
      setSubtasks([...subs].sort((a, b) => a.seq - b.seq));
      setEvents(evts);
      setAgents(agts);
    } finally {
      setLoading(false);
    }
  }, [taskId]);

  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => onFleetChanged(() => void load()), [load]);

  // legacy v1 data carries role ENTITY ids (uuid) instead of role keys —
  // resolve through the agents roster (agent.role === uuid → agent.name).
  const roleNames = useMemo(() => {
    const map = new Map<string, string>();
    for (const a of agents) {
      if (a.role && a.name) map.set(a.role, a.name);
    }
    return map;
  }, [agents]);
  const displayRole = useCallback(
    (role: string) => (/^[0-9a-f]{8}-[0-9a-f]{4}-/.test(role) ? (roleNames.get(role) ?? role.slice(0, 8)) : role),
    [roleNames],
  );

  // role lanes: group subtasks preserving seq order — the people's view
  const lanes = useMemo(() => {
    const map = new Map<string, FleetSubtask[]>();
    for (const sub of subtasks) {
      const key = sub.role;
      if (!map.has(key)) map.set(key, []);
      map.get(key)!.push(sub);
    }
    return [...map.entries()];
  }, [subtasks]);

  const lanesWrapRef = useRef<HTMLDivElement | null>(null);

  if (loading && !task) {
    return (
      <div className="page">
        <div className="state-block">
          <div className="state-spinner" />
          <div className="state-title">正在加载任务详情…</div>
        </div>
      </div>
    );
  }
  if (!task) return null;
  const meta = statusTone(task.status);
  const doneCount = subtasks.filter((x) => x.status === "done").length;
  const activeCount = subtasks.filter((x) => x.status === "running" || x.status === "consulting").length;
  // terminal tasks freeze at completion time; only live work keeps counting
  const terminal = ["done", "failed", "canceled"].includes(task.status);
  const elapsed = (terminal ? task.updatedAt : Date.now()) - task.createdAt;

  return (
    <div className="page warroom">
      <header className="warroom-header">
        <div className="warroom-header-top">
          <button className="btn btn-ghost warroom-back" onClick={onBack}>
            ←
          </button>
          <h1 className="page-title warroom-title">{task.title}</h1>
          <span className={`fleet-chip tone-${meta.tone}`}>{meta.label}</span>
        </div>
        <div className="warroom-vitals">
          <div className="warroom-progress">
            <div className="warroom-progress-fill" style={{ width: subtasks.length ? `${(doneCount / subtasks.length) * 100}%` : "0%" }} />
          </div>
          <span className="warroom-vital fleet-mono">
            {doneCount}/{subtasks.length} 节点
          </span>
          <span className="warroom-vital-sep" />
          <span className="warroom-vital fleet-mono">{activeCount > 0 ? `${activeCount} 在作业` : "无活跃作业"}</span>
          <span className="warroom-vital-sep" />
          <span className="warroom-vital fleet-mono">{lanes.length} 角色</span>
          <span className="warroom-vital-sep" />
          <span className="warroom-vital fleet-mono">{terminal ? "用时" : "已进行"} {formatDuration(elapsed)}</span>
          <span className="warroom-vital-id fleet-mono">{task.id.slice(0, 8)}</span>
        </div>
      </header>

      <ActionStrip task={task} onChanged={() => void load()} />

      <DeliveryPanel task={task} onChanged={() => void load()} onDeleted={onBack} />

      {lanes.length === 0 && !["intake", "clarify", "awaiting-plan-approval", "plan"].includes(task.status) && (
        <div className="state-block">
          <div className="state-title">尚未调度</div>
          <div className="state-detail">规划批准后，子任务会按角色分配显示在这里。</div>
        </div>
      )}

      <div className="warroom-body">
        <div className="warroom-lanes-wrap" ref={lanesWrapRef}>
        <div className="warroom-lanes">
          {lanes.map(([role, subs]) => (
            <div key={role} className={`warroom-lane${subs.some((x) => x.status === "running" || x.status === "consulting") ? " lane-active" : ""}`}>
              <div className="warroom-lane-head">
                <span className="warroom-role">{displayRole(role)}</span>
                <span className="warroom-count">
                  {subs.filter((x) => x.status === "done").length}/{subs.length}
                </span>
              </div>
              <div className="warroom-lane-body">
                {subs.map((sub) => (
                  <SubtaskCard key={sub.id} sub={sub} taskId={task.id} onChanged={() => void load()} />
                ))}
              </div>
            </div>
          ))}
        </div>
        <FlowEdges subtasks={subtasks} containerRef={lanesWrapRef} />
        </div>

        <EventTicker events={events} />
      </div>
    </div>
  );
}


// DeliveryPanel — what the task actually produced, what it cost, and the door
// back into the project. Apply-back is dry-run first: the operator sees the
// file plan (and conflicts) before anything is written.
function DeliveryPanel({ task, onChanged, onDeleted }: { task: FleetTask; onChanged: () => void; onDeleted?: () => void }) {
  const [artifacts, setArtifacts] = useState<FleetArtifact[]>([]);
  const [budget, setBudget] = useState<{ tokensIn: number; tokensOut: number; budget?: { maxTokens?: number; maxCostUsd?: number } } | null>(null);
  const [diff, setDiff] = useState<{ files: string[]; stat: string; patch: string } | null>(null);
  const [showPatch, setShowPatch] = useState(false);
  const [plan, setPlan] = useState<{ applied: string[]; conflicts: string[]; missing: string[]; dryRun: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const [a, b, d] = await Promise.all([
          bridge.fleetListArtifacts(task.id).catch(() => [] as FleetArtifact[]),
          bridge.fleetBudget(task.id).catch(() => null),
          bridge.fleetWorkspaceDiff(task.id).catch(() => null),
        ]);
        if (cancelled) return;
        setArtifacts(a);
        setBudget(b);
        setDiff(d);
      } catch {
        /* evidence is optional — the war room still works without it */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [task.id, task.updatedAt]);

  const apply = async (dryRun: boolean) => {
    setBusy(true);
    setNote(null);
    try {
      const res = await bridge.fleetApplyToProject(task.id, dryRun);
      setPlan(res);
      if (!dryRun) {
        setNote(`已回灌 ${res.applied.length} 个文件${res.conflicts.length ? `，${res.conflicts.length} 个冲突已跳过` : ""}`);
        onChanged();
      }
    } catch (e) {
      setNote(String(e));
    } finally {
      setBusy(false);
    }
  };

  const rerun = async () => {
    setBusy(true);
    setNote(null);
    try {
      const cloned = await bridge.fleetCloneTask(task.id);
      onDeleted?.();
      onChanged();
      setNote(`已创建重跑任务：${cloned.title}`);
    } catch (e) {
      setNote(String(e));
    } finally {
      setBusy(false);
    }
  };

  const archive = async () => {
    setBusy(true);
    try {
      await bridge.fleetArchiveTask(task.id, true);
      onDeleted?.();
      onChanged();
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!window.confirm("删除这个任务的台账？工作区目录会保留在项目 .fleet 下。")) return;
    setBusy(true);
    try {
      await bridge.fleetDeleteTask(task.id);
      // the task no longer exists — staying in its war room would render a blank page
      onDeleted?.();
      onChanged();
    } finally {
      setBusy(false);
    }
  };

  const deliver = async () => {
    setBusy(true);
    try {
      await bridge.fleetDeliver(task.id);
      onChanged();
    } finally {
      setBusy(false);
    }
  };

  const tokens = budget ? budget.tokensIn + budget.tokensOut : 0;
  const changed = diff?.files.length ?? 0;
  // Before dispatch there is nothing to deliver — an all-zero strip above the
  // lanes is noise, not information.
  const showDelivery =
    !["intake", "clarify", "plan", "awaiting-plan-approval"].includes(task.status)
    || artifacts.length > 0
    || changed > 0;
  if (!showDelivery) return null;

  return (
    <section className="warroom-delivery">
      <div className="delivery-grid">
        <div className="delivery-block">
          <div className="delivery-head">
            <span className="delivery-title">产物</span>
            <span className="delivery-count">{artifacts.length}</span>
          </div>
          {artifacts.length === 0 ? (
            <div className="delivery-empty">暂无产物——节点完工时会记录预期文件。</div>
          ) : (
            <ul className="delivery-list">
              {artifacts.slice(0, 8).map((a) => (
                <li key={`${a.subtaskId}-${a.path}`} className="delivery-item fleet-mono">{a.path}</li>
              ))}
              {artifacts.length > 8 && <li className="delivery-item">…共 {artifacts.length} 项</li>}
            </ul>
          )}
        </div>

        <div className="delivery-block">
          <div className="delivery-head">
            <span className="delivery-title">用量</span>
            <span className="delivery-count">{tokens.toLocaleString()} tok</span>
          </div>
          <div className="delivery-meta fleet-mono">
            入 {budget?.tokensIn?.toLocaleString() ?? 0} · 出 {budget?.tokensOut?.toLocaleString() ?? 0}
          </div>
          <div className="delivery-meta">
            {budget?.budget?.maxTokens ? `上限 ${budget.budget.maxTokens.toLocaleString()}` : "未设上限"}
          </div>
        </div>

        <div className="delivery-block delivery-block-actions">
          <div className="delivery-head">
            <span className="delivery-title">变更</span>
            <span className="delivery-count">{changed} 文件</span>
            <span className="delivery-actions">
              {changed > 0 && (
                <button className="btn btn-ghost delivery-btn" onClick={() => setShowPatch((v) => !v)}>
                  {showPatch ? "收起补丁" : "查看补丁"}
                </button>
              )}
              {changed > 0 && (
                <button className="btn delivery-btn" disabled={busy} onClick={() => void apply(true)}>
                  预览回灌
                </button>
              )}
              {plan && plan.dryRun && (
                <button className="btn btn-primary delivery-btn" disabled={busy} onClick={() => void apply(false)}>
                  确认回灌 {plan.applied.length}
                </button>
              )}
              {task.status === "awaiting-deliverable-approval" && (
                <button className="btn btn-primary delivery-btn" disabled={busy} onClick={() => void deliver()}>
                  确认交付
                </button>
              )}
              <button className="btn btn-ghost delivery-btn" disabled={busy} onClick={() => void rerun()}>
                重跑
              </button>
              <button className="btn btn-ghost delivery-btn" disabled={busy} onClick={() => void archive()}>
                归档
              </button>
              <button className="btn btn-ghost delivery-btn delivery-danger" disabled={busy} onClick={() => void remove()}>
                删除任务
              </button>
            </span>
          </div>
          <div className="delivery-meta fleet-mono">{diff?.stat?.trim().split("\n").pop() || "（尚无提交变更）"}</div>
        </div>
      </div>

      {plan && (
        <div className="delivery-plan">
          <span className="fleet-mono">回灌 {plan.applied.length}</span>
          {plan.conflicts.length > 0 && (
            <span className="delivery-conflict fleet-mono">冲突跳过 {plan.conflicts.length}：{plan.conflicts.slice(0, 3).join("、")}</span>
          )}
          {plan.missing.length > 0 && <span className="fleet-mono">缺失 {plan.missing.length}</span>}
        </div>
      )}
      {note && <div className="delivery-note">{note}</div>}
      {showPatch && diff && <pre className="delivery-patch fleet-mono">{diff.patch || "（无变更）"}</pre>}
    </section>
  );
}

// ---- event ticker: the live wire of the war room ----

const EVENT_LABELS: Record<string, string> = {
  "task-created": "任务创建",
  "task-status": "任务状态",
  "leader-message": "主控智能体",
  "clarify-turn": "澄清",
  "plan-proposed": "规划提交",
  "plan-approved": "规划批准",
  "plan-rejected": "规划驳回",
  "subtask-status": "节点状态",
  "subtask-artifact": "产物",
  "subtask-rework": "返工",
  "subtask-retry": "重试",
  "subtask-failed": "节点失败",
  "check-run": "机器验收",
  "leader-consult": "诊断",
  "leader-error": "主控智能体错误",
  "task-impossible": "任务不可行",
  "review-approved": "验收通过",
  "worker-recovered": "工人恢复",
  "approval-requested": "待审批",
  "worker-spawned": "工人上岗",
  "files-changed": "文件变更",
  "scope-conflict": "写入冲突",
  "worker-slept": "工人休眠",
  "worker-woke": "工人唤醒",
  "model-failover": "模型切换",
  "budget-warning": "预算告警",
  "task-done": "任务完成",
  "task-failed": "任务失败",
  "task-reopened": "任务重开",
  "riskcontrol-consult": "风控诊断",
  "subtask-skipped": "节点跳过",
  "worklog-observed": "日志观测",
  "downstream-stale": "下游过期",
  "task-roster-changed": "智能体变更",
};

function eventTone(type: string): string {
  if (type.includes("failed") || type.includes("error") || type.includes("impossible")) return "err";
  if (type.includes("rework") || type.includes("retry") || type.includes("warning") || type.includes("stale")) return "warn";
  if (type.includes("done") || type.includes("approved") || type.includes("artifact")) return "ok";
  if (type.includes("consult") || type.includes("spawned") || type.includes("woke")) return "info";
  return "neutral";
}

function eventSummary(evt: FleetEvent): string {
  const p = evt.payload as Record<string, unknown>;
  const parts: string[] = [];
  if (typeof p.nodeId === "string") parts.push(String(p.nodeId));
  if (typeof p.role === "string") parts.push(String(p.role));
  if (typeof p.status === "string") parts.push(`→ ${p.status}`);
  if (typeof p.reason === "string") parts.push(String(p.reason));
  if (typeof p.topic === "string") parts.push(String(p.topic));
  if (typeof p.name === "string") parts.push(String(p.name));
  if (typeof p.command === "string") parts.push(String(p.command));
  if (typeof p.from === "string" && typeof p.to === "string") parts.push(`${p.from} → ${p.to}`);
  if (typeof p.stage === "string") parts.push(`[${p.stage}]`);
  if (typeof p.message === "string") parts.push(String(p.message).slice(0, 120));
  return parts.join(" ") || "";
}

function EventTicker({ events }: { events: FleetEvent[] }) {
  const recent = [...events].sort((a, b) => b.ts - a.ts).slice(0, 30);
  return (
    <div className="warroom-ticker">
      <div className="warroom-ticker-head">
        <span className="warroom-ticker-title">事件流水</span>
        <span className="warroom-ticker-count fleet-mono">{events.length}</span>
      </div>
      <div className="warroom-ticker-body">
        {recent.length === 0 && <div className="warroom-ticker-empty">尚无事件——任务启动后这里会滚动显示执行动态。</div>}
        {recent.map((evt) => (
          <div key={evt.id} className="ticker-row">
            <span className="ticker-time fleet-mono">{formatClock(evt.ts)}</span>
            <span className={`ticker-type tone-${eventTone(evt.type)}`}>{EVENT_LABELS[evt.type] ?? evt.type}</span>
            <span className="ticker-summary">{eventSummary(evt)}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

function formatClock(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

// ---- action strip: the war room adapts to what the task needs from the human ----

interface ClarifyTurn {
  role: string;
  text: string;
  ts: number;
}

function ActionStrip({ task, onChanged }: { task: FleetTask; onChanged: () => void }) {
  const [busy, setBusy] = useState(false);
  const [answer, setAnswer] = useState("");
  const [rejectReason, setRejectReason] = useState("");
  const [error, setError] = useState<string | null>(null);

  const run = async (fn: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await fn();
      onChanged();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  // clarify states: intake needs kickoff; clarify shows the conversation + answer input
  if (task.status === "intake" || task.status === "clarify") {
    const log = parseClarifyLog(task.clarifyLog);
    return (
      <div className="action-strip">
        <div className="action-strip-title">澄清阶段——主控智能体在确认需求边界</div>
        {log.length > 0 && (
          <div className="clarify-log">
            {log.map((turn, i) => (
              <div key={i} className={`clarify-turn clarify-${turn.role}`}>
                <span className="clarify-role fleet-mono">{turn.role === "leader" ? "主控" : "你"}</span>
                <span className="clarify-text">{turn.text}</span>
              </div>
            ))}
          </div>
        )}
        <div className="clarify-input-row">
          <input
            className="clarify-input"
            placeholder={log.length === 0 ? "启动澄清——主控智能体将审阅需求并提问或判定就绪" : "回答主控智能体的问题…"}
            value={answer}
            onChange={(e) => setAnswer(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && answer.trim()) {
                void run(async () => {
                  await fleetDrive.answerClarify(task.id, answer.trim());
                  setAnswer("");
                  await fleetDrive.stepClarify(task.id);
                });
              }
            }}
            disabled={busy}
          />
          <button
            className="btn btn-primary"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                if (answer.trim()) {
                  await fleetDrive.answerClarify(task.id, answer.trim());
                  setAnswer("");
                }
                await fleetDrive.stepClarify(task.id);
              })
            }
          >
            {busy ? "主控智能体思考中…" : log.length === 0 ? "启动澄清" : "回答并继续"}
          </button>
        </div>
        {error && <div className="action-error">{error}</div>}
      </div>
    );
  }

  if (task.status === "awaiting-plan-approval") {
    const plan = parsePlan(task.plan);
    return (
      <div className="action-strip">
        <div className="action-strip-title">规划待审批——主控智能体已提交执行方案</div>
        {plan && (
          <div className="plan-preview">
            {plan.nodes.map((node) => (
              <div key={node.id} className="plan-node">
                <span className={`fleet-chip tone-${node.kind === "check" ? "info" : "accent"}`}>{node.kind === "check" ? "机器验收" : "工人"}</span>
                <span className="plan-node-role fleet-mono">{node.role}</span>
                <span className="plan-node-title">{node.title}</span>
                {node.kind !== "check" && (
                  <input
                    className="plan-node-model fleet-mono"
                    placeholder="默认链"
                    defaultValue={
                      node.modelChainOverride && node.modelChainOverride.length > 0
                        ? `${node.modelChainOverride[0].provider}/${node.modelChainOverride[0].modelId}`
                        : ""
                    }
                    data-tip="为该节点单独指定模型（provider/modelId），留空用任务链"
                    onBlur={(e) => {
                      const value = e.target.value.trim();
                      void bridge.fleetSetNodeModel(task.id, node.id, value ? value : null).then(() => onChanged());
                    }}
                  />
                )}
                {node.deps.length > 0 && <span className="plan-node-deps fleet-mono">依赖 {node.deps.join(", ")}</span>}
              </div>
            ))}
          </div>
        )}
        <div className="action-row">
          <button className="btn btn-primary" disabled={busy} onClick={() => void run(() => fleetDrive.approvePlan(task.id))}>
            {busy ? "调度中…" : "批准规划，开始执行"}
          </button>
          <input
            className="reject-reason-input"
            placeholder="驳回理由——主控智能体将带着你的异议重新规划"
            value={rejectReason}
            onChange={(e) => setRejectReason(e.target.value)}
          />
          <button
            className="btn btn-ghost"
            disabled={busy || !rejectReason.trim()}
            data-tip="驳回后主控智能体按你的理由重新规划"
            onClick={() =>
              void run(async () => {
                await fleetDrive.rejectPlan(task.id, rejectReason.trim());
                setRejectReason("");
              })
            }
          >
            驳回重议
          </button>
        </div>
        {error && <div className="action-error">{error}</div>}
      </div>
    );
  }

  // lifecycle controls for active tasks — pause freezes dispatch, cancel is terminal.
  // terminal states (done/failed/canceled) render nothing: the war is over there.
  const active = ["running", "monitor", "consulting", "dispatch", "review", "paused"].includes(task.status);
  if (active) {
    const paused = task.status === "paused";
    return (
      <div className="action-strip">
        <div className="action-strip-title">{paused ? "任务已暂停——等待恢复" : "任务执行中——生命周期控制"}</div>
        <div className="action-row">
          {paused ? (
            <button className="btn btn-primary" disabled={busy} onClick={() => void run(() => fleetDrive.resumeTask(task.id))}>
              恢复执行
            </button>
          ) : (
            <button className="btn btn-ghost" disabled={busy} onClick={() => void run(() => fleetDrive.pauseTask(task.id))}>
              暂停
            </button>
          )}
          <button
            className="btn btn-danger"
            disabled={busy}
            onClick={() => {
              if (window.confirm("取消任务？工人将停下手头作业，此操作不可逆。")) {
                void run(() => fleetDrive.cancelTask(task.id));
              }
            }}
          >
            取消任务
          </button>
        </div>
        {error && <div className="action-error">{error}</div>}
      </div>
    );
  }

  return null;
}

interface PlanNode {
  id: string;
  kind: string;
  role: string;
  title: string;
  deps: string[];
  modelChainOverride?: { provider: string; modelId: string }[];
}

function parsePlan(plan: unknown): { nodes: PlanNode[] } | null {
  try {
    const obj = typeof plan === "string" ? JSON.parse(plan) : plan;
    if (obj && Array.isArray((obj as { nodes?: unknown[] }).nodes)) {
      return { nodes: (obj as { nodes: PlanNode[] }).nodes };
    }
  } catch {
    /* malformed — render nothing rather than crash the war room */
  }
  return null;
}

function parseClarifyLog(log: unknown): ClarifyTurn[] {
  try {
    const arr = typeof log === "string" ? JSON.parse(log) : log;
    if (Array.isArray(arr)) return arr as ClarifyTurn[];
  } catch {
    /* same doctrine */
  }
  return [];
}

const SUB_STATUS_META: Record<FleetSubtask["status"], { label: string; tone: string }> = {
  queued: { label: "排队", tone: "neutral" },
  blocked: { label: "待料", tone: "neutral" },
  running: { label: "作业中", tone: "accent" },
  done: { label: "交付", tone: "ok" },
  rework: { label: "返工", tone: "warn" },
  failed: { label: "失败", tone: "err" },
  skipped: { label: "跳过", tone: "neutral" },
  consulting: { label: "诊断", tone: "info" },
};

function SubtaskCard({ sub, taskId, onChanged }: { sub: FleetSubtask; taskId?: string; onChanged?: () => void }) {
  const setPage = useSetAtom(pageAtom);
  const openSession = useSetAtom(openSessionInTabsAtom);
  const openTranscript = async () => {
    if (!sub.sessionFile) return;
    try {
      const session = await bridge.sessionsScanOne(sub.sessionFile);
      if (!session) return;
      openSession(session);
      setPage("sessions");
    } catch {
      /* transcript missing on disk — nothing to open */
    }
  };
  const skippable = (sub.status === "queued" || sub.status === "blocked" || sub.status === "failed") && taskId && onChanged;
  const retryable = (sub.status === "failed" || sub.status === "skipped" || sub.status === "rework") && taskId && onChanged;
  const meta = SUB_STATUS_META[sub.status] ?? { label: sub.status, tone: "neutral" };
  const duration = sub.startedAt ? Math.max(0, (sub.status === "running" ? Date.now() : sub.updatedAt) - sub.startedAt) : null;
  return (
    <div className={`sub-card st-${sub.status}`} data-node-id={sub.nodeId}>
      <div className="sub-card-head">
        <span className={`fleet-chip tone-${meta.tone}`}>{meta.label}</span>
        {sub.kind === "check" && <span className="sub-kind fleet-mono">机器验收</span>}
        {skippable ? (
          <button
            className="sub-skip-btn"
            data-tip="跳过此节点——标记为跳过并尝试解除下游依赖"
            onClick={() => {
              if (!window.confirm("跳过该节点？下游依赖将按跳过结算。")) return;
              void fleetDrive.skipSubtask(taskId as string, sub.id).then(() => (onChanged as () => void)());
            }}
          >
            跳过
          </button>
        ) : null}
        {duration !== null && (sub.status === "running" || sub.status === "done") && (
          <span className="sub-duration fleet-mono">{formatDuration(duration)}</span>
        )}
        {retryable && (
          <button
            className="sub-skip-btn"
            data-tip="重新排队此节点并立即调度"
            onClick={() => {
              void bridge.fleetRetrySubtask(taskId as string, sub.id).then(() => (onChanged as () => void)());
            }}
          >
            重试
          </button>
        )}
        {sub.sessionFile && (
          <button className="sub-skip-btn" data-tip="打开这名工人的会话记录" onClick={() => void openTranscript()}>
            会话
          </button>
        )}
      </div>
      <div className="sub-title">{sub.title}</div>
      {(sub.reworkCount > 0 || sub.retryCount > 0) && (
        <div className="sub-scars fleet-mono">
          {sub.reworkCount > 0 && <span>返工×{sub.reworkCount}</span>}
          {sub.retryCount > 0 && <span>重试×{sub.retryCount}</span>}
        </div>
      )}
      {sub.resultSummary && <div className="sub-result">{sub.resultSummary}</div>}
    </div>
  );
}

function formatMs(ms: number): string {
  if (!ms) return "";
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getMonth() + 1}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function formatDuration(ms: number): string {
  const sec = Math.floor(ms / 1000);
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m${sec % 60}s`;
  return `${Math.floor(min / 60)}h${min % 60}m`;
}
