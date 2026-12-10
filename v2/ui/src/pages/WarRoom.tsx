// WarRoom — 1:1 port of the demo's war-room layout, bound to the real fleet IPC.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { bridge, onFleetChanged, type FleetArtifact, type FleetDecision, type FleetEvent, type FleetSubtask, type FleetTask } from "../bridge";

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

const SUB_STATUS: Record<string, { label: string; color: string; bg: string }> = {
  queued: { label: "排队", color: "var(--fd-fg-50)", bg: "var(--fd-fg-soft)" },
  blocked: { label: "阻塞", color: "var(--fd-fg-50)", bg: "var(--fd-fg-soft)" },
  running: { label: "运行中", color: "var(--fd-info)", bg: "var(--fd-info-soft)" },
  done: { label: "完成", color: "var(--fd-ok)", bg: "var(--fd-ok-soft)" },
  rework: { label: "返工", color: "var(--fd-warn)", bg: "var(--fd-warn-soft)" },
  failed: { label: "失败", color: "var(--fd-err)", bg: "var(--fd-err-soft)" },
  skipped: { label: "跳过", color: "var(--fd-fg-50)", bg: "var(--fd-fg-soft)" },
  consulting: { label: "会诊", color: "var(--fd-warn)", bg: "var(--fd-warn-soft)" },
};

const EVENT_META: Record<string, { label: string; color: string; cat: "normal" | "warn" | "system" }> = {
  "task-created": { label: "任务创建", color: "var(--fd-info)", cat: "system" },
  "task-status": { label: "任务状态", color: "var(--fd-fg-70)", cat: "normal" },
  "leader-message": { label: "主控智能体", color: "var(--fd-fg-70)", cat: "normal" },
  "clarify-turn": { label: "澄清", color: "var(--fd-warn)", cat: "normal" },
  "plan-proposed": { label: "规划提交", color: "var(--fd-info)", cat: "system" },
  "plan-approved": { label: "规划批准", color: "var(--fd-ok)", cat: "system" },
  "plan-rejected": { label: "规划驳回", color: "var(--fd-err)", cat: "warn" },
  "subtask-status": { label: "节点状态", color: "var(--fd-fg-70)", cat: "normal" },
  "subtask-artifact": { label: "产物", color: "var(--fd-ok)", cat: "system" },
  "subtask-rework": { label: "返工", color: "var(--fd-warn)", cat: "warn" },
  "subtask-retry": { label: "重试", color: "var(--fd-warn)", cat: "warn" },
  "subtask-failed": { label: "失败", color: "var(--fd-err)", cat: "warn" },
  "check-run": { label: "机器验收", color: "var(--fd-info)", cat: "system" },
  "leader-consult": { label: "会诊", color: "var(--fd-warn)", cat: "warn" },
  "leader-error": { label: "主控错误", color: "var(--fd-err)", cat: "warn" },
  "task-impossible": { label: "任务不可能", color: "var(--fd-err)", cat: "warn" },
  "review-approved": { label: "验收通过", color: "var(--fd-ok)", cat: "system" },
  "worker-recovered": { label: "工人恢复", color: "var(--fd-warn)", cat: "warn" },
  "approval-requested": { label: "审批请求", color: "var(--fd-warn)", cat: "warn" },
  "worker-spawned": { label: "工人上岗", color: "var(--fd-info)", cat: "normal" },
  "files-changed": { label: "文件变更", color: "var(--fd-fg-70)", cat: "normal" },
  "scope-conflict": { label: "写入冲突", color: "var(--fd-warn)", cat: "warn" },
  "model-failover": { label: "模型切换", color: "var(--fd-warn)", cat: "warn" },
  "budget-warning": { label: "预算告警", color: "var(--fd-warn)", cat: "warn" },
  "task-done": { label: "任务完成", color: "var(--fd-ok)", cat: "system" },
  "worklog-observed": { label: "日志观测", color: "var(--fd-fg-70)", cat: "normal" },
};

interface PlanNode {
  id: string;
  kind?: string;
  role: string;
  title: string;
  deps?: string[];
  modelChainOverride?: { provider: string; modelId: string; thinkingLevel?: string }[];
}

function parsePlan(plan: unknown): PlanNode[] {
  try {
    const obj = typeof plan === "string" ? JSON.parse(plan) : plan;
    const nodes = (obj as { nodes?: PlanNode[] } | null)?.nodes;
    return Array.isArray(nodes) ? nodes : [];
  } catch {
    return [];
  }
}

function parseClarify(log: unknown): { role: string; text: string }[] {
  try {
    const arr = typeof log === "string" ? JSON.parse(log) : log;
    return Array.isArray(arr) ? (arr as { role: string; text: string }[]) : [];
  } catch {
    return [];
  }
}

function fmtTime(ms?: number): string {
  if (!ms) return "";
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function durationText(sub: FleetSubtask): string {
  if (!sub.startedAt) return "00:00";
  const end = sub.status === "running" ? Date.now() : (sub.updatedAt ?? sub.startedAt);
  const sec = Math.max(0, Math.floor((end - sub.startedAt) / 1000));
  return `${String(Math.floor(sec / 60)).padStart(2, "0")}:${String(sec % 60).padStart(2, "0")}`;
}

function eventText(ev: FleetEvent): string {
  const p = (ev.payload ?? {}) as Record<string, unknown>;
  const str = (k: string) => (typeof p[k] === "string" ? (p[k] as string) : "");
  switch (ev.type) {
    case "task-created": return `用户创建多智能体任务「${str("title")}」`;
    case "task-status": return `任务状态 → ${str("status")}`;
    case "plan-approved": return "用户批准执行规划，开始按依赖拓扑调度工人";
    case "plan-proposed": return "主控智能体提交执行方案，等待审批";
    case "plan-rejected": return `规划被驳回：${str("reason")}`;
    case "worker-spawned": return "工人已接管节点开始执行";
    case "files-changed": return `节点改动 ${Array.isArray(p.files) ? (p.files as string[]).length : 0} 个文件`;
    case "scope-conflict": return `检测到并发写入冲突：${Array.isArray(p.files) ? (p.files as string[]).join("、") : ""}`;
    case "model-failover": return `模型切换：${str("from")} → ${str("to")}`;
    case "budget-warning": return `预算告警：${str("reason")}`;
    case "check-run": return `机器验收 ${p.pass ? "通过" : "失败"}${str("command") ? `：${str("command")}` : ""}`;
    case "subtask-rework": return `节点进入返工：${str("reason")}`;
    case "subtask-retry": return `节点重试${p.manual ? "（人工）" : ""}：${str("error")}`;
    case "subtask-failed": return `节点失败：${str("error")}`;
    case "leader-error": return `主控错误（${str("stage")}）：${str("message")}`;
    case "approval-requested": return `工人请求高危动作，已按无人值守策略拒绝：${str("tool")}`;
    case "review-approved": return "验收通过，等待交付确认";
    case "task-done": return "任务完成";
    default: return EVENT_META[ev.type]?.label ?? ev.type;
  }
}

export function WarRoom({
  taskId,
  onBack,
  onToast,
  openSession,
}: {
  taskId: string;
  onBack: () => void;
  onToast: (text: string, ok?: boolean) => void;
  openSession: (file: string) => void;
}) {
  const [task, setTask] = useState<FleetTask | null>(null);
  const [subtasks, setSubtasks] = useState<FleetSubtask[]>([]);
  const [events, setEvents] = useState<FleetEvent[]>([]);
  const [artifacts, setArtifacts] = useState<FleetArtifact[]>([]);
  const [budget, setBudget] = useState<{ tokensIn: number; tokensOut: number; budget?: { maxTokens?: number } } | null>(null);
  const [diff, setDiff] = useState<{ files: string[]; stat: string; patch: string } | null>(null);
  const [decisions, setDecisions] = useState<FleetDecision[]>([]);
  const [decisionAnswer, setDecisionAnswer] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [patchOpen, setPatchOpen] = useState(false);
  const [plan, setPlan] = useState<{ applied: string[]; conflicts: string[]; missing: string[]; dryRun: boolean } | null>(null);
  const [answer, setAnswer] = useState("");
  const [rejectReason, setRejectReason] = useState("");
  const [eventFilter, setEventFilter] = useState<"all" | "warn" | "system">("all");
  const [eventsCollapsed, setEventsCollapsed] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const stageRef = useRef<HTMLDivElement | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);

  const load = useCallback(async () => {
    try {
      const [t, subs, evs, arts, bud, df, decs] = await Promise.all([
        bridge.fleetGetTask(taskId),
        bridge.fleetListSubtasks(taskId),
        bridge.fleetEventsPaged(taskId, undefined, 600),
        bridge.fleetListArtifacts(taskId).catch(() => []),
        bridge.fleetBudget(taskId).catch(() => null),
        bridge.fleetWorkspaceDiff(taskId).catch(() => null),
        bridge.fleetListDecisions(taskId).catch(() => [] as FleetDecision[]),
      ]);
      if (!t) {
        onBack();
        return;
      }
      setTask(t);
      setSubtasks(subs);
      setEvents(evs);
      setArtifacts(arts);
      setBudget(bud);
      setDiff(df);
      setDecisions(decs);
    } catch (e) {
      onToast(String(e));
    } finally {
      setLoading(false);
    }
  }, [taskId, onBack, onToast]);

  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => onFleetChanged(() => void load()), [load]);

  // live poll while the task is moving
  useEffect(() => {
    if (!task) return;
    const live = ["dispatch", "monitor", "review", "clarify", "plan"].includes(task.status);
    if (!live) return;
    const timer = window.setInterval(() => void load(), 3000);
    return () => window.clearInterval(timer);
  }, [task, load]);

  const run = async (fn: () => Promise<unknown>, okText?: string) => {
    if (busy) return;
    setBusy(true);
    try {
      await fn();
      if (okText) onToast(okText, true);
      await load();
    } catch (e) {
      onToast(String(e));
    } finally {
      setBusy(false);
    }
  };

  const lanes = useMemo(() => {
    const map = new Map<string, FleetSubtask[]>();
    for (const sub of [...subtasks].sort((a, b) => a.seq - b.seq)) {
      const list = map.get(sub.role) ?? [];
      list.push(sub);
      map.set(sub.role, list);
    }
    return [...map.entries()];
  }, [subtasks]);

  // dependency curves between cards
  useEffect(() => {
    const stage = stageRef.current;
    const svg = svgRef.current;
    if (!stage || !svg) return;
    const draw = () => {
      const stageRect = stage.getBoundingClientRect();
      const byNode = new Map<string, FleetSubtask>();
      for (const s of subtasks) byNode.set(s.nodeId, s);
      let paths = "";
      for (const sub of subtasks) {
        for (const dep of sub.deps ?? []) {
          const from = stage.querySelector<HTMLElement>(`[data-node-id="${dep}"]`);
          const to = stage.querySelector<HTMLElement>(`[data-node-id="${sub.nodeId}"]`);
          if (!from || !to) continue;
          const r1 = from.getBoundingClientRect();
          const r2 = to.getBoundingClientRect();
          const x1 = r1.right - stageRect.left;
          const y1 = r1.top + r1.height / 2 - stageRect.top;
          const x2 = r2.left - stageRect.left;
          const y2 = r2.top + r2.height / 2 - stageRect.top;
          if (x2 <= x1) continue;
          const dx = (x2 - x1) * 0.5;
          const active = sub.status === "running";
          const stroke = active ? "var(--fd-info)" : "var(--fd-line)";
          paths += `<path d="M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}" fill="none" stroke="${stroke}" stroke-width="1.5" />`;
        }
      }
      svg.innerHTML = paths;
    };
    const raf = requestAnimationFrame(draw);
    const observer = new ResizeObserver(draw);
    observer.observe(stage);
    return () => {
      cancelAnimationFrame(raf);
      observer.disconnect();
    };
  }, [subtasks, eventsCollapsed]);

  if (loading && !task) {
    return (
      <div className="fleet-demo flex h-full items-center justify-center">
        <div className="flex items-center gap-2.5">
          <div className="w-4 h-4 border-2 border-[var(--fd-fg-100)]/20 border-t-[var(--fd-fg-100)] rounded-full spinner-ring" />
          <span className="fs-13 text-[var(--fd-fg-70)]">正在加载任务详情…</span>
        </div>
      </div>
    );
  }
  if (!task) return null;

  const st = TASK_STATUS[task.status] ?? TASK_STATUS.monitor;
  const done = subtasks.filter((s) => s.status === "done").length;
  const active = subtasks.filter((s) => s.status === "running" || s.status === "consulting").length;
  const terminal = ["done", "failed", "canceled"].includes(task.status);
  const elapsedMs = (terminal ? task.updatedAt : Date.now()) - task.createdAt;
  const elapsed = `${String(Math.floor(elapsedMs / 60000)).padStart(2, "0")}:${String(Math.floor((elapsedMs % 60000) / 1000)).padStart(2, "0")}`;
  const progress = subtasks.length ? Math.round((done / subtasks.length) * 100) : 0;
  const showDelivery = !["intake", "clarify", "plan", "awaiting-plan-approval"].includes(task.status) || artifacts.length > 0 || (diff?.files.length ?? 0) > 0;
  const planNodes = parsePlan(task.plan);
  const clarify = parseClarify(task.clarifyLog);
  const tokens = budget ? budget.tokensIn + budget.tokensOut : 0;
  const changed = diff?.files.length ?? 0;
  const filteredEvents = events.filter((ev) => {
    if (eventFilter === "all") return true;
    return EVENT_META[ev.type]?.cat === eventFilter;
  });

  return (
    <div className="fleet-demo flex h-full min-h-0 flex-col overflow-hidden">
      {/* 5.1 header */}
      <div className="px-6 py-3 surf-card border-b b-subtle shrink-0">
        <div className="flex items-center justify-between gap-3 mb-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <button onClick={onBack} title="返回任务列表" className="w-7 h-7 shrink-0 flex items-center justify-center rounded bg-[var(--fd-bg-0)] border b-strong text-[var(--fd-fg-70)] surf-hover">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <polyline points="15 18 9 12 15 6" />
              </svg>
            </button>
            <h2 className="fs-16 font-semibold text-[var(--fd-fg-100)] truncate">{task.title}</h2>
            <span className="shrink-0 inline-flex items-center gap-1.5 px-2 py-0.5 rounded fs-11 font-medium" style={{ color: st.color, backgroundColor: st.bg }}>
              <span className={`w-1.5 h-1.5 rounded-full ${task.status === "monitor" ? "dot-pulse" : ""}`} style={{ backgroundColor: st.color }} />
              <span>{st.label}</span>
            </span>
          </div>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-4 pl-9">
          <div className="flex flex-wrap items-center gap-4">
            <div className="flex items-center gap-2">
              <div className="w-[160px] h-[3px] bg-white/10 overflow-hidden">
                <div className="h-full t-base" style={{ width: `${progress}%`, backgroundColor: st.color }} />
              </div>
              <span className="fs-12 font-mono-code text-[var(--fd-fg-100)]">{done}/{subtasks.length} 节点</span>
            </div>
            <span className="text-[var(--fd-sep)]">|</span>
            <span className="fs-12" style={{ color: active > 0 ? "var(--fd-info)" : "var(--fd-fg-70)" }}>{active > 0 ? `${active} 在作业` : "无活跃作业"}</span>
            <span className="text-[var(--fd-sep)]">|</span>
            <span className="fs-12 text-[var(--fd-fg-70)]">{lanes.length} 角色</span>
            <span className="text-[var(--fd-sep)]">|</span>
            <span className="fs-12 font-mono-code text-[var(--fd-fg-70)]">{terminal ? "用时" : "已进行"} {elapsed}</span>
          </div>
          <span className="fs-11 font-mono-code text-[var(--fd-fg-50)]">{task.id.slice(0, 8)}</span>
        </div>
      </div>

      {/* middle */}
      <div className="flex-1 overflow-y-auto px-6 py-4 space-y-4">
        {/* decision gates — a question blocks until answered (Orca doctrine) */}
        {decisions.filter((d) => d.status === "pending").map((d) => {
          const label = d.kind === "budget" ? "预算" : d.kind === "security" ? "安全审批" : "需要你";
          return (
            <div key={d.id} className="surf-card border rounded p-4 space-y-3" style={{ borderColor: "var(--fd-warn-line)" }}>
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: "var(--fd-warn)" }} />
                  <span className="fs-14 font-semibold text-[var(--fd-fg-100)]">{d.question}</span>
                  <span className="px-1.5 py-0.5 rounded fs-11" style={{ color: "var(--fd-warn)", backgroundColor: "var(--fd-warn-soft)" }}>{label}</span>
                </div>
                <span className="fs-11 font-mono-code text-[var(--fd-fg-50)]">决策门 · 阻塞中</span>
              </div>
              {d.detail && <div className="fs-12 font-mono-code text-[var(--fd-fg-70)] p-2 bg-[var(--fd-bg-0)] border b-subtle rounded">{d.detail}</div>}
              <div className="flex items-center gap-2">
                <input
                  className="apix-input flex-1 px-3 py-1.5 fs-13"
                  placeholder="给出决定或补充说明，任务将据此继续…"
                  value={decisionAnswer[d.id] ?? ""}
                  onChange={(e) => setDecisionAnswer((prev) => ({ ...prev, [d.id]: e.target.value }))}
                />
                <button
                  className="btn-primary px-3.5 py-1.5 fs-13 shrink-0"
                  disabled={busy || !(decisionAnswer[d.id] ?? "").trim()}
                  onClick={() =>
                    void run(async () => {
                      await bridge.fleetAnswerDecision(d.id, (decisionAnswer[d.id] ?? "").trim());
                      setDecisionAnswer((prev) => ({ ...prev, [d.id]: "" }));
                    }, "已提交决定")
                  }
                >
                  提交决定
                </button>
              </div>
            </div>
          );
        })}

        {/* 5.2 action bar */}
        <div className="surf-card border b-strong rounded p-4">
          {(task.status === "intake" || task.status === "clarify") && (
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <span className="w-1.5 h-1.5 rounded-full bg-[var(--fd-warn)]" />
                  <span className="fs-14 font-semibold text-[var(--fd-fg-100)]">澄清阶段——主控智能体在确认需求边界</span>
                </div>
                <span className="fs-11 text-[var(--fd-fg-50)]">对话确认后自动生成执行 DAG</span>
              </div>
              {clarify.length > 0 && (
                <div className="space-y-2 p-3 bg-[var(--fd-bg-0)] border b-subtle rounded max-h-[200px] overflow-y-auto">
                  {clarify.map((turn, i) => (
                    <div key={i} className="flex items-start gap-2.5 fs-12">
                      <span className={`px-1.5 py-0.5 rounded shrink-0 ${turn.role === "leader" ? "bg-[var(--fd-soft)] text-[var(--fd-fg-70)]" : "bg-[var(--fd-info-soft)] text-[var(--fd-info)]"}`}>
                        {turn.role === "leader" ? "主控" : "你"}
                      </span>
                      <span className="text-[var(--fd-fg-100)] whitespace-pre-wrap">{turn.text}</span>
                    </div>
                  ))}
                </div>
              )}
              <div className="flex items-center gap-2">
                <input
                  className="apix-input flex-1 px-3 py-1.5 fs-13"
                  placeholder={clarify.length === 0 ? "启动澄清——主控智能体将审阅需求并提问或判定就绪" : "回答主控智能体的问题…"}
                  value={answer}
                  onChange={(e) => setAnswer(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !busy) {
                      void run(async () => {
                        if (answer.trim()) {
                          await bridge.fleetAnswerClarify(task.id, answer.trim());
                          setAnswer("");
                        } else {
                          await bridge.fleetStepClarify(task.id);
                        }
                      }, "已提交，主控正在处理");
                    }
                  }}
                />
                <button
                  className="btn-primary px-3.5 py-1.5 fs-13 shrink-0"
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      if (answer.trim()) {
                        await bridge.fleetAnswerClarify(task.id, answer.trim());
                        setAnswer("");
                      } else {
                        await bridge.fleetStepClarify(task.id);
                      }
                    }, "已提交，主控正在处理")
                  }
                >
                  {busy ? "主控智能体思考中…" : clarify.length === 0 ? "启动澄清" : "回答并继续"}
                </button>
              </div>
            </div>
          )}

          {task.status === "awaiting-plan-approval" && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="w-1.5 h-1.5 rounded-full bg-[var(--fd-warn)]" />
                  <span className="fs-14 font-semibold text-[var(--fd-fg-100)]">规划待审批——主控智能体已提交执行方案</span>
                </div>
                <div className="flex items-center gap-3 fs-11 font-mono-code text-[var(--fd-fg-50)]">
                  <span>{planNodes.length} 节点 DAG</span>
                  {task.budget?.maxTokens ? <><span>·</span><span>预算上限 {task.budget.maxTokens.toLocaleString()} tok</span></> : null}
                </div>
              </div>

              <div className="border b-subtle rounded divide-y divide-[var(--fd-line)] bg-[var(--fd-bg-0)]">
                {planNodes.map((n, idx) => (
                  <div key={n.id} className="px-3 py-2 flex flex-col lg:flex-row lg:items-center justify-between gap-2">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span className="fs-11 font-mono-code text-[var(--fd-fg-50)] w-4">{idx + 1}.</span>
                      <span className={`px-1.5 py-0.5 fs-11 rounded shrink-0 ${n.kind === "check" ? "bg-[var(--fd-info-soft)] text-[var(--fd-info)]" : "bg-[var(--fd-soft)] text-[var(--fd-fg-70)]"}`}>
                        {n.kind === "check" ? "机器验收" : "工人"}
                      </span>
                      <span className="fs-12 font-mono-code text-[var(--fd-fg-100)] w-24 shrink-0 truncate">{n.role}</span>
                      <span className="fs-13 text-[var(--fd-fg-100)] truncate">{n.title}</span>
                    </div>
                    <div className="flex items-center gap-3 shrink-0 pl-6 lg:pl-0">
                      {n.kind !== "check" && (
                        <input
                          type="text"
                          className="apix-input px-2 py-1 fs-11 font-mono-code w-52"
                          placeholder="默认链 (provider/model@high)"
                          defaultValue={
                            n.modelChainOverride?.[0]
                              ? `${n.modelChainOverride[0].provider}/${n.modelChainOverride[0].modelId}${
                                  n.modelChainOverride[0].thinkingLevel ? `@${n.modelChainOverride[0].thinkingLevel}` : ""
                                }`
                              : ""
                          }
                          onBlur={(e) => {
                            const value = e.target.value.trim();
                            void bridge.fleetSetNodeModel(task.id, n.id, value || null).then(() => void load());
                          }}
                        />
                      )}
                      <span className="fs-11 font-mono-code text-[var(--fd-fg-50)] w-24 text-right">依赖：{n.deps?.join("、") || "无"}</span>
                    </div>
                  </div>
                ))}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <button className="btn-primary px-3.5 py-1.5 fs-13" disabled={busy} onClick={() => void run(() => bridge.fleetApprovePlan(task.id), "规划已批准，调度器正在派发工人")}>
                  批准规划，开始执行
                </button>
                <div className="flex items-center gap-2 flex-1 max-w-md justify-end">
                  <input className="apix-input flex-1 px-2.5 py-1.5 fs-12" placeholder="输入驳回理由或调整建议…" value={rejectReason} onChange={(e) => setRejectReason(e.target.value)} />
                  <button
                    className="btn-secondary px-3 py-1.5 fs-12"
                    disabled={busy || !rejectReason.trim()}
                    onClick={() => void run(async () => { await bridge.fleetRejectPlan(task.id, rejectReason.trim()); setRejectReason(""); }, "已驳回规划，退回主控重新修订")}
                  >
                    驳回
                  </button>
                </div>
              </div>
            </div>
          )}

          {["dispatch", "monitor", "review", "paused"].includes(task.status) && (
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <span className={`w-1.5 h-1.5 rounded-full ${task.status === "paused" ? "bg-[var(--fd-fg-50)]" : "bg-[var(--fd-info)] dot-pulse"}`} />
                <span className="fs-14 font-semibold text-[var(--fd-fg-100)]">{task.status === "paused" ? "任务已暂停——等待恢复" : "任务执行中——生命周期控制"}</span>
              </div>
              <div className="flex items-center gap-2">
                {task.status === "paused" ? (
                  <button className="btn-secondary px-3 py-1.5 fs-12" disabled={busy} onClick={() => void run(() => bridge.fleetResumeTask(task.id), "已恢复执行")}>恢复执行</button>
                ) : (
                  <button className="btn-secondary px-3 py-1.5 fs-12" disabled={busy} onClick={() => void run(() => bridge.fleetPauseTask(task.id), "已暂停，工人已中止")}>暂停</button>
                )}
                <button className="btn-danger px-3 py-1.5 fs-12" onClick={() => setConfirmCancel(true)}>取消任务</button>
              </div>
            </div>
          )}

          {task.status === "awaiting-deliverable-approval" && (
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <span className="w-1.5 h-1.5 rounded-full bg-[var(--fd-ok)]" />
                <span className="fs-14 font-semibold text-[var(--fd-fg-100)]">验收通过——等待你确认交付</span>
              </div>
              <button className="btn-primary px-3.5 py-1.5 fs-13" disabled={busy} onClick={() => void run(() => bridge.fleetDeliver(task.id), "已确认交付")}>确认交付</button>
            </div>
          )}

          {["done", "failed", "canceled"].includes(task.status) && (
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="space-y-1">
                <div className="flex items-center gap-2">
                  <span className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: st.color }} />
                  <span className="fs-14 font-semibold text-[var(--fd-fg-100)]">
                    {task.status === "done" ? "任务已完成" : task.status === "failed" ? "任务失败——存在失败节点且无在途作业" : "任务已取消"}
                  </span>
                </div>
                {task.rejectReason && <div className="fs-12 font-mono-code text-[var(--fd-err)] pl-3.5">失败原因：{task.rejectReason}</div>}
              </div>
              <button className="btn-primary px-3.5 py-1.5 fs-13 shrink-0" disabled={busy} onClick={() => void run(async () => { await bridge.fleetCloneTask(task.id); onBack(); }, "已创建重跑任务")}>
                重跑
              </button>
            </div>
          )}
        </div>

        {/* 5.3 delivery bar */}
        {showDelivery && (
          <div className="surf-card border b-subtle rounded p-4 space-y-3">
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 divide-y lg:divide-y-0 lg:divide-x divide-[var(--fd-line)]">
              <div className="lg:col-span-4 space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="fs-12 font-medium text-[var(--fd-fg-100)]">产物</span>
                  <span className="fs-11 font-mono-code text-[var(--fd-fg-50)]">{artifacts.length}</span>
                </div>
                <div className="space-y-1">
                  {artifacts.length === 0 ? (
                    <div className="fs-12 text-[var(--fd-fg-50)]">暂无产物——节点完工时会记录预期文件。</div>
                  ) : (
                    artifacts.slice(0, 6).map((a) => (
                      <div key={`${a.subtaskId}-${a.path}`} className="fs-12 font-mono-code text-[var(--fd-fg-70)] truncate">{a.path}</div>
                    ))
                  )}
                </div>
              </div>

              <div className="pt-3 lg:pt-0 lg:pl-4 lg:col-span-3 space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="fs-12 font-medium text-[var(--fd-fg-100)]">用量</span>
                  <span className="fs-12 font-mono-code text-[var(--fd-fg-100)]">{tokens.toLocaleString()} tok</span>
                </div>
                <div className="fs-12 font-mono-code text-[var(--fd-fg-70)]">入 {budget?.tokensIn?.toLocaleString() ?? 0} · 出 {budget?.tokensOut?.toLocaleString() ?? 0}</div>
                <div className="fs-11 font-mono-code text-[var(--fd-fg-50)]">{budget?.budget?.maxTokens ? `上限 ${budget.budget.maxTokens.toLocaleString()}` : "未设上限"}</div>
              </div>

              <div className="pt-3 lg:pt-0 lg:pl-4 lg:col-span-5 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="fs-12 font-medium text-[var(--fd-fg-100)]">变更</span>
                  <span className="fs-12 font-mono-code text-[var(--fd-fg-70)]">{changed} 文件</span>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  {changed > 0 && (
                    <button className="btn-secondary px-2.5 py-1 fs-12" onClick={() => setPatchOpen((v) => !v)}>{patchOpen ? "收起补丁" : "查看补丁"}</button>
                  )}
                  {changed > 0 && (
                    <button className="btn-secondary px-2.5 py-1 fs-12" disabled={busy} onClick={() => void run(async () => { const res = await bridge.fleetApplyToProject(task.id, true); setPlan(res); }, "预览回灌完成")}>预览回灌</button>
                  )}
                  {plan?.dryRun && (
                    <button className="btn-primary px-2.5 py-1 fs-12" disabled={busy} onClick={() => void run(async () => { const res = await bridge.fleetApplyToProject(task.id, false); setPlan(res); }, "已确认回灌")}>确认回灌 {plan.applied.length}</button>
                  )}
                  {task.status === "awaiting-deliverable-approval" && (
                    <button className="btn-primary px-2.5 py-1 fs-12" disabled={busy} onClick={() => void run(() => bridge.fleetDeliver(task.id), "已确认交付")}>确认交付</button>
                  )}
                  <button className="btn-secondary px-2.5 py-1 fs-12" disabled={busy} onClick={() => void run(async () => { await bridge.fleetCloneTask(task.id); onBack(); }, "已触发重跑")}>重跑</button>
                  <button className="btn-secondary px-2.5 py-1 fs-12" disabled={busy} onClick={() => void run(async () => { await bridge.fleetArchiveTask(task.id, true); onBack(); }, "任务已归档")}>归档</button>
                  <button className="btn-danger px-2.5 py-1 fs-12" onClick={() => setConfirmDelete(true)}>删除任务</button>
                </div>
              </div>
            </div>

            {plan && (
              <div className="pt-2.5 border-t b-subtle flex flex-wrap items-center gap-3 fs-12 font-mono-code">
                <span className="text-[var(--fd-ok)]">回灌 {plan.applied.length}</span>
                <span className="text-[var(--fd-sep)]">｜</span>
                <span className="text-[var(--fd-warn)]">冲突跳过 {plan.conflicts.length}{plan.conflicts.length ? `：${plan.conflicts.slice(0, 3).join("、")}` : ""}</span>
                <span className="text-[var(--fd-sep)]">｜</span>
                <span className="text-[var(--fd-fg-50)]">缺失 {plan.missing.length}</span>
              </div>
            )}

            {patchOpen && diff && (
              <div className="pt-2 border-t b-subtle">
                <div className="flex items-center justify-between mb-1.5">
                  <span className="fs-11 font-mono-code text-[var(--fd-fg-50)]">{diff.stat?.trim().split("\n").pop() || "diff"}</span>
                  <button className="fs-11 text-[var(--fd-fg-50)] hover:text-[var(--fd-fg-100)]" onClick={() => setPatchOpen(false)}>收起</button>
                </div>
                <pre className="max-h-[220px] overflow-y-auto p-3 bg-[var(--fd-bg-0)] border b-subtle rounded fs-11 font-mono-code leading-relaxed text-[var(--fd-fg-70)] whitespace-pre-wrap">{diff.patch || "（无变更）"}</pre>
              </div>
            )}
          </div>
        )}

        {/* 5.4 lanes */}
        {subtasks.length === 0 ? (
          <div className="surf-card border b-subtle rounded p-6 text-center">
            <div className="fs-13 font-medium text-[var(--fd-fg-100)]">尚未调度</div>
            <div className="fs-12 text-[var(--fd-fg-50)] mt-1">规划批准后，子任务会按角色分配显示在这里。</div>
          </div>
        ) : (
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="fs-13 font-medium text-[var(--fd-fg-100)]">角色执行车道</span>
              <span className="fs-11 text-[var(--fd-fg-50)]">拓扑依赖连线实时同步 · 支持单节点跳过或重试</span>
            </div>

            <div ref={stageRef} className="relative surf-card border b-subtle rounded p-3 overflow-x-auto">
              <svg ref={svgRef} className="absolute inset-0 pointer-events-none w-full h-full" style={{ zIndex: 1 }} />
              <div
                className="relative grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3 min-w-[760px]"
                style={{ zIndex: 2 }}
              >
                {lanes.map(([role, subs]) => {
                  const laneDone = subs.filter((s) => s.status === "done").length;
                  const laneRunning = subs.some((s) => s.status === "running" || s.status === "consulting");
                  return (
                    <div key={role} className="bg-[var(--fd-bg-0)] border b-subtle rounded p-2.5 flex flex-col gap-2.5">
                      <div className="flex items-center justify-between pb-2 border-b b-subtle">
                        <div className="flex items-center gap-2">
                          <span className={`w-1.5 h-1.5 rounded-full ${laneRunning ? "bg-[var(--fd-info)] dot-pulse" : laneDone === subs.length ? "bg-[var(--fd-ok)]" : "bg-[var(--fd-fg-50)]"}`} />
                          <span className="fs-13 font-medium text-[var(--fd-fg-100)]">{role}</span>
                        </div>
                        <span className="fs-11 font-mono-code text-[var(--fd-fg-50)]">{laneDone}/{subs.length}</span>
                      </div>

                      {subs.map((sub) => {
                        const ss = SUB_STATUS[sub.status] ?? SUB_STATUS.queued;
                        const canSkip = ["queued", "blocked", "failed"].includes(sub.status);
                        const canRetry = ["failed", "skipped", "rework"].includes(sub.status);
                        const scars: string[] = [];
                        if (sub.reworkCount > 0) scars.push(`返工×${sub.reworkCount}`);
                        if (sub.retryCount > 0) scars.push(`重试×${sub.retryCount}`);
                        return (
                          <div key={sub.id} data-node-id={sub.nodeId} className="surf-card border b-strong rounded p-3 space-y-2">
                            <div className="flex items-center justify-between gap-1">
                              <div className="flex items-center gap-1.5 flex-wrap">
                                <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded fs-11 font-medium" style={{ color: ss.color, backgroundColor: ss.bg }}>
                                  <span className={`w-1.5 h-1.5 rounded-full ${sub.status === "running" ? "dot-pulse" : ""}`} style={{ backgroundColor: ss.color }} />
                                  <span>{ss.label}</span>
                                </span>
                                {sub.kind === "check" && (
                                  <span className="px-1.5 py-0.5 rounded fs-11 bg-[var(--fd-info-soft)] text-[var(--fd-info)] border border-[var(--fd-info-line)]">机器验收</span>
                                )}
                              </div>
                              <div className="flex items-center gap-1 shrink-0">
                                {canSkip && (
                                  <button className="px-1.5 py-0.5 fs-11 text-[var(--fd-fg-50)] hover:text-[var(--fd-fg-100)] border b-subtle rounded" disabled={busy} onClick={() => void run(() => bridge.fleetSkipSubtask(task.id, sub.id), "已跳过该子任务节点")}>跳过</button>
                                )}
                                {canRetry && (
                                  <button className="px-1.5 py-0.5 fs-11 text-[var(--fd-warn)] border border-[var(--fd-warn-line)] rounded" disabled={busy} onClick={() => void run(() => bridge.fleetRetrySubtask(task.id, sub.id), "已重新调度该节点执行")}>重试</button>
                                )}
                                {sub.sessionFile && (
                                  <button className="px-1.5 py-0.5 fs-11 text-[var(--fd-fg-70)] hover:text-[var(--fd-fg-100)] border b-subtle rounded" onClick={() => openSession(sub.sessionFile as string)}>会话</button>
                                )}
                              </div>
                            </div>

                            <div className="flex items-start justify-between gap-2">
                              <div className="fs-13 font-medium text-[var(--fd-fg-100)]">{sub.title}</div>
                              <span className="fs-11 font-mono-code text-[var(--fd-fg-50)] shrink-0">{durationText(sub)}</span>
                            </div>

                            {scars.length > 0 && (
                              <div className="flex items-center gap-2 fs-11 font-mono-code text-[var(--fd-warn)]">
                                {scars.map((s) => (
                                  <span key={s} className="px-1.5 py-0.5 rounded bg-[var(--fd-warn-soft)]">{s}</span>
                                ))}
                              </div>
                            )}

                            {sub.resultSummary && <p className="fs-12 text-[var(--fd-fg-70)] line-clamp-2">{sub.resultSummary}</p>}
                          </div>
                        );
                      })}
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* 5.5 event stream */}
      <div className="shrink-0 surf-sidebar border-t b-strong flex flex-col t-base" style={{ height: eventsCollapsed ? 36 : 168 }}>
        <div className="px-6 py-2 border-b b-subtle flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-3">
            <span className="fs-13 font-medium text-[var(--fd-fg-100)]">事件流水</span>
            <span className="fs-11 font-mono-code text-[var(--fd-fg-50)]">{filteredEvents.length} 条</span>
            <div className="flex items-center gap-1 ml-2">
              {([["all", "全部"], ["warn", "返工/冲突"], ["system", "验收/产物"]] as const).map(([key, label]) => (
                <button
                  key={key}
                  className={`px-2 py-0.5 fs-11 rounded ${eventFilter === key ? "bg-[var(--fd-bg-3)] text-[var(--fd-fg-100)]" : "text-[var(--fd-fg-50)] hover:text-[var(--fd-fg-100)]"}`}
                  onClick={() => setEventFilter(key)}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
          <button className="fs-11 text-[var(--fd-fg-50)] hover:text-[var(--fd-fg-100)]" onClick={() => setEventsCollapsed((v) => !v)}>
            {eventsCollapsed ? "展开" : "折叠"}
          </button>
        </div>

        {!eventsCollapsed && (
          <div className="flex-1 overflow-y-auto px-6 py-1.5 divide-y divide-[var(--fd-line)]">
            {filteredEvents.length === 0 ? (
              <div className="py-2 fs-11 text-[var(--fd-fg-50)]">暂无事件</div>
            ) : (
              filteredEvents.map((ev, i) => {
                const meta = EVENT_META[ev.type];
                return (
                  <div key={i} className="py-1.5 flex items-center gap-3 fs-12 hover:bg-[var(--fd-hover)]">
                    <span className="font-mono-code fs-11 text-[var(--fd-fg-50)] shrink-0">{fmtTime(ev.ts)}</span>
                    <span className="px-1.5 py-0.5 rounded fs-11 font-medium shrink-0" style={{ color: meta?.color ?? "var(--fd-fg-70)", backgroundColor: "var(--fd-soft)" }}>
                      {meta?.label ?? ev.type}
                    </span>
                    <span className="text-[var(--fd-fg-70)] truncate">{eventText(ev)}</span>
                  </div>
                );
              })
            )}
          </div>
        )}
      </div>

      {confirmCancel && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4">
          <div className="surf-card border b-strong rounded w-full max-w-sm shadow-2xl overflow-hidden">
            <div className="p-4 space-y-2">
              <h3 className="fs-14 font-semibold text-[var(--fd-fg-100)]">确认取消当前任务？</h3>
              <p className="fs-12 text-[var(--fd-fg-50)]">取消后所有在途工人智能体将立即中止执行，未回灌的临时变更将保留在沙箱中。</p>
            </div>
            <div className="px-4 py-3 bg-[var(--fd-bg-1)] border-t b-subtle flex items-center justify-end gap-2">
              <button className="btn-secondary px-3 py-1.5 fs-12" onClick={() => setConfirmCancel(false)}>返回</button>
              <button
                className="btn-danger px-3 py-1.5 fs-12"
                disabled={busy}
                onClick={() => {
                  setConfirmCancel(false);
                  void run(() => bridge.fleetCancelTask(task.id), "任务已取消");
                }}
              >
                确认取消任务
              </button>
            </div>
          </div>
        </div>
      )}

      {confirmDelete && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4">
          <div className="surf-card border b-strong rounded w-full max-w-sm shadow-2xl overflow-hidden">
            <div className="p-4 space-y-2">
              <h3 className="fs-14 font-semibold text-[var(--fd-fg-100)]">删除这个任务的台账？</h3>
              <p className="fs-12 text-[var(--fd-fg-50)]">工作区目录会保留在项目 .fleet 下，只删除任务记录。</p>
            </div>
            <div className="px-4 py-3 bg-[var(--fd-bg-1)] border-t b-subtle flex items-center justify-end gap-2">
              <button className="btn-secondary px-3 py-1.5 fs-12" onClick={() => setConfirmDelete(false)}>返回</button>
              <button
                className="btn-danger px-3 py-1.5 fs-12"
                disabled={busy}
                onClick={() => {
                  setConfirmDelete(false);
                  void run(async () => {
                    await bridge.fleetDeleteTask(task.id);
                    onBack();
                  }, "已删除任务记录");
                }}
              >
                删除任务
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
