//! core/fleet/orchestrator — deterministic state machine + DAG scheduling.
//! Faithful semantic port of FleetOrchestrator.ts (docs/fleet-plan.md §6).
//! This type only does "state judgment + ledger writes"; all external effects
//! (spawning pi sessions, running checks, git checkpoints) are injected via
//! the FleetEffects trait — orchestration logic itself stays unit-testable.

use std::collections::HashSet;

use async_trait::async_trait;

use super::plan::{scope_agents_for_task, topo_layers, validate_plan_card, PlanIssue, ScopeableAgent};
use super::store::{now_ms, FleetStore};
use super::types::*;

impl ScopeableAgent for FleetAgent {
    fn scope_role(&self) -> &str {
        &self.role
    }
    fn scope_id(&self) -> Option<&str> {
        Some(&self.id)
    }
}

/// External effects injected into the orchestrator — every method optional in TS;
/// in Rust the trait is total but a NoopEffects implementation provides the defaults.
/// Test suites implement only what they drive.
#[async_trait]
pub trait FleetEffects: Send + Sync {
    /// Spawn a worker session, returning its sessionId.
    /// Default (None) means "running state is driven by the test".
    async fn spawn_worker(&self, _ctx: SpawnWorkerCtx) -> Result<Option<super::service::SpawnedWorker>, String> {
        Ok(None)
    }
    /// Run a check node's command: pass + outputTail for the event-stream record.
    async fn run_check(&self, _ctx: RunCheckCtx) -> Result<CheckOutcome, String> {
        Ok(CheckOutcome { pass: true, output_tail: String::new() })
    }
    /// Initialize task workspace (mandatory git init), returning the directory.
    async fn init_workspace(&self, _task: &FleetTask) -> Result<Option<String>, String> {
        Ok(None)
    }
    /// Workspace checkpoint commit after subtask completion.
    async fn checkpoint_workspace(&self, _task: &FleetTask, _message: &str) -> Result<(), String> {
        Ok(())
    }
    /// Leader consultation when consecutive check failures hit threshold (fire-and-forget).
    fn consult_leader(&self, _task: &FleetTask, _subtask: &FleetSubtask) {}
    /// Abort an in-flight worker session (A10 manual stop): terminal state flows back via
    /// completion channels, but the subtask is already skipped so retry chains no-op naturally.
    async fn abort_worker(&self, _subtask_id: &str) -> Result<(), String> {
        Ok(())
    }
}

pub struct SpawnWorkerCtx {
    pub task: FleetTask,
    pub subtask: FleetSubtask,
    pub agent: Option<FleetAgent>,
    pub upstream_artifacts: Vec<String>,
    /// One line per upstream node (title + its conclusion). Paths alone force the
    /// worker to re-derive context that the upstream node already paid for.
    pub upstream_notes: Vec<String>,
}

pub struct RunCheckCtx {
    pub task: FleetTask,
    pub subtask: FleetSubtask,
}

pub struct CheckOutcome {
    pub pass: bool,
    pub output_tail: String,
}

/// Default no-op effects — mirrors TS `{}` default.
pub struct NoopEffects;

#[async_trait]
impl FleetEffects for NoopEffects {}

#[derive(Debug, Clone, Copy)]
pub struct OrchestratorOptions {
    /// Clarify cap (default 3) — plan card mandatory once reached.
    pub max_clarify_turns: u32,
    /// Transport-level failure retry cap (default 2).
    pub max_retry: u32,
    /// Per-task parallel running cap.
    pub concurrency_per_task: Option<u32>,
    /// Fallback per-task worker cap when the plan card carries no budget — the
    /// operator default from settings. `u32::MAX` here was the "unbounded fan-out"
    /// bug: a 20-node plan started 20 sessions at once.
    pub default_concurrency: u32,
    /// Global worker budget across every task (memory guard).
    pub global_worker_cap: u32,
    /// Rework rounds before consulting the leader (0 = unbounded).
    pub max_rework_rounds: u32,
}

impl Default for OrchestratorOptions {
    fn default() -> Self {
        Self { max_clarify_turns: 3, max_retry: 2, concurrency_per_task: None, default_concurrency: 3, global_worker_cap: 6, max_rework_rounds: 3 }
    }
}

fn is_terminal_task(status: FleetTaskStatus) -> bool {
    matches!(status, FleetTaskStatus::Done | FleetTaskStatus::Failed | FleetTaskStatus::Canceled)
}

fn is_active_subtask(status: FleetSubtaskStatus) -> bool {
    matches!(status, FleetSubtaskStatus::Queued | FleetSubtaskStatus::Running | FleetSubtaskStatus::Rework)
}

/// How many consecutive check failures before pausing mechanical rework and consulting
/// the Leader (new approach or evidence-based impossibility verdict). Rework itself is
/// unbounded — consultation just stops "the same error brainlessly repeated a 3rd+ time".
const CHECK_CONSULT_THRESHOLD: u32 = 3;

pub const LEASE_TTL_MS: u64 = 5 * 60 * 1000;

/// Per-task scheduling guard: reentrancy-safe (nested ticks skip instead of
/// deadlocking), process-wide so two service instances cannot interleave.
fn tick_guard_set() -> &'static std::sync::Mutex<std::collections::HashSet<String>> {
    static SET: std::sync::OnceLock<std::sync::Mutex<std::collections::HashSet<String>>> = std::sync::OnceLock::new();
    SET.get_or_init(|| std::sync::Mutex::new(std::collections::HashSet::new()))
}

struct TickGuard(String);

impl Drop for TickGuard {
    fn drop(&mut self) {
        if let Ok(mut set) = tick_guard_set().lock() {
            set.remove(&self.0);
        }
    }
}

fn acquire_tick_guard(task_id: &str) -> Option<TickGuard> {
    let mut set = tick_guard_set().lock().ok()?;
    if !set.insert(task_id.to_string()) {
        return None;
    }
    Some(TickGuard(task_id.to_string()))
}

pub struct FleetOrchestrator<'a> {
    store: &'a FleetStore,
    effects: &'a dyn FleetEffects,
    opts: OrchestratorOptions,
}

impl<'a> FleetOrchestrator<'a> {
    pub fn new(store: &'a FleetStore, effects: &'a dyn FleetEffects, opts: OrchestratorOptions) -> Self {
        Self { store, effects, opts }
    }

    pub fn create_task(&self, project_id: &str, title: &str, intake_text: &str, agent_ids: Option<Vec<String>>) -> Result<FleetTask, String> {
        self.store.create_task(project_id, title, intake_text, agent_ids)
    }

    /// Clarify progression: first intake turn enters clarify; user answers accumulate
    /// to the cap, then conversation stalls until a plan card emerges.
    pub fn append_clarify_turn(&self, task_id: &str, turn: FleetClarifyTurn) -> Result<FleetTask, String> {
        let mut task = self.must_task(task_id)?;
        assert_status(&task, &[FleetTaskStatus::Intake, FleetTaskStatus::Clarify])?;
        task.clarify_log.push(turn.clone());
        self.store.append_event(task_id, FleetEventType::ClarifyTurn, &serde_json::json!({ "role": turn.role }))?;
        task.status = FleetTaskStatus::Clarify;
        self.store.update_task(&task)?;
        Ok(task)
    }

    /// Continuation: terminal tasks (done/failed/canceled) reopen — user keeps feeding
    /// requirements after delivery; status returns to clarify, re-running the clarify-plan loop.
    pub fn reopen_for_continuation(&self, task_id: &str) -> Result<FleetTask, String> {
        let mut task = self.must_task(task_id)?;
        assert_status(&task, &[FleetTaskStatus::Done, FleetTaskStatus::Failed, FleetTaskStatus::Canceled])?;
        self.store.append_event(task_id, FleetEventType::TaskReopened, &serde_json::json!({}))?;
        task.status = FleetTaskStatus::Clarify;
        task.reject_reason = None;
        self.store.update_task(&task)?;
        Ok(task)
    }

    pub fn clarify_turn_count(&self, task_id: &str) -> Result<usize, String> {
        let task = self.must_task(task_id)?;
        Ok(task.clarify_log.iter().filter(|t| t.role == ClarifyRole::User).count())
    }

    pub fn clarify_capped(&self, task_id: &str) -> Result<bool, String> {
        Ok(self.clarify_turn_count(task_id)? >= self.opts.max_clarify_turns as usize)
    }

    /// Leader proposes a plan card: structural validation failure returns issues
    /// (task stays in clarify, issues feed back to the Leader).
    pub fn propose_plan(&self, task_id: &str, plan: FleetPlanCard) -> Result<Result<(), Vec<PlanIssue>>, String> {
        let mut task = self.must_task(task_id)?;
        assert_status(
            &task,
            &[FleetTaskStatus::Intake, FleetTaskStatus::Clarify, FleetTaskStatus::Plan, FleetTaskStatus::AwaitingPlanApproval],
        )?;
        // Task-level roster (§1): role validation must respect the task roster, not the global one.
        let agents = self.store.list_agents()?;
        let scoped = scope_agents_for_task(&agents, task.agent_ids.as_deref());
        let known_roles: HashSet<String> = scoped.iter().map(|a| a.role.clone()).collect();
        let issues = validate_plan_card(&plan, if known_roles.is_empty() { None } else { Some(&known_roles) });
        if !issues.is_empty() {
            self.store
                .append_event(task_id, FleetEventType::PlanRejected, &serde_json::json!({ "stage": "structure", "count": issues.len() }))?;
            return Ok(Err(issues));
        }
        task.understanding = Some(plan.understanding.clone());
        task.consent = Some(plan.consent.clone());
        task.budget = Some(plan.budget.clone());
        task.plan = Some(plan.clone());
        task.status = FleetTaskStatus::AwaitingPlanApproval;
        self.store.update_task(&task)?;
        self.store.append_event(task_id, FleetEventType::PlanProposed, &serde_json::json!({ "nodes": plan.nodes.len() }))?;
        Ok(Ok(()))
    }

    /// Human approves plan: write subtask ledger + init workspace + enter dispatch with immediate tick.
    pub async fn approve_plan(&self, task_id: &str) -> Result<FleetTask, String> {
        let mut task = self.must_task(task_id)?;
        assert_status(&task, &[FleetTaskStatus::AwaitingPlanApproval])?;
        let plan = task.plan.clone().ok_or(format!("task {task_id} has no plan"))?;
        self.store.insert_subtasks(task_id, &plan)?;
        self.store.append_event(task_id, FleetEventType::PlanApproved, &serde_json::json!({ "nodes": plan.nodes.len() }))?;
        if task.workspace_dir.is_none() {
            if let Some(dir) = self.effects.init_workspace(&task).await? {
                task.workspace_dir = Some(dir);
            }
        }
        task.status = FleetTaskStatus::Dispatch;
        self.store.update_task(&task)?;
        self.tick(task_id).await?;
        Ok(task)
    }

    /// Plan rejected: back to clarify with the rejection reason fed back to the Leader.
    pub fn reject_plan(&self, task_id: &str, reason: &str) -> Result<FleetTask, String> {
        let mut task = self.must_task(task_id)?;
        assert_status(&task, &[FleetTaskStatus::AwaitingPlanApproval])?;
        self.store.append_event(task_id, FleetEventType::PlanRejected, &serde_json::json!({ "stage": "user", "reason": reason }))?;
        task.status = FleetTaskStatus::Clarify;
        task.reject_reason = Some(reason.into());
        self.store.update_task(&task)?;
        Ok(task)
    }

    /// Scheduling round: advance the DAG in dispatch/monitor — fixed-point loop.
    /// State changes within one pass (check completes, rework cycles) keep advancing
    /// in the next pass until quiescence or exit from dispatch/monitor.
    /// The loop is mandatory: check nodes have no external completion callback —
    /// single-pass scheduling would leave their downstream waiting for unblock forever.
    /// Budget enforcement. Cost accounting exists (budget_ledger) but nothing
    /// ever read it — a task could burn through any cap and keep going.
    fn budget_exceeded(&self, task: &FleetTask) -> Result<Option<String>, String> {
        let Some(budget) = &task.budget else { return Ok(None) };
        if let Some(max_tokens) = budget.max_tokens {
            if max_tokens > 0 {
                let (tokens_in, tokens_out) = self.store.budget_totals(&task.id)?;
                let used = tokens_in + tokens_out;
                if used >= max_tokens {
                    return Ok(Some(format!("token 预算超限：已用 {used} / 上限 {max_tokens}")));
                }
            }
        }
        if let Some(max_ms) = budget.max_duration_ms {
            if max_ms > 0 {
                let elapsed = now_ms().saturating_sub(task.created_at);
                if elapsed >= max_ms {
                    return Ok(Some(format!("时长预算超限：已用 {elapsed}ms / 上限 {max_ms}ms")));
                }
            }
        }
        Ok(None)
    }

    pub async fn tick(&self, task_id: &str) -> Result<(), String> {
        // One scheduling round per task at a time. Nested callers (a settlement
        // that triggers another tick) simply skip — the outer fixed-point loop
        // already covers the state they would have advanced.
        let Some(_guard) = acquire_tick_guard(task_id) else { return Ok(()) };
        let task = self.must_task(task_id)?;
        if matches!(task.status, FleetTaskStatus::Dispatch | FleetTaskStatus::Monitor) {
            if let Some(reason) = self.budget_exceeded(&task)? {
                self.store.append_event(task_id, FleetEventType::BudgetWarning, &serde_json::json!({ "reason": reason }))?;
                if !self.store.has_pending_decision(task_id, "budget").unwrap_or(false) {
                    let _ = self.store.insert_decision(task_id, None, "budget", "预算超限，任务已暂停", Some(&reason));
                }
                let mut paused = task.clone();
                paused.status = FleetTaskStatus::Paused;
                paused.reject_reason = Some(reason);
                self.store.update_task(&paused)?;
                return Ok(());
            }
        }
        for _guard in 0..32 {
            let task = self.must_task(task_id)?;
            if task.status != FleetTaskStatus::Dispatch && task.status != FleetTaskStatus::Monitor {
                return Ok(());
            }
            if !self.tick_pass(task_id).await? {
                return Ok(());
            }
        }
        Ok(())
    }

    /// Single pass: blocked→queued→running/check execution. Returns whether anything changed.
    async fn tick_pass(&self, task_id: &str) -> Result<bool, String> {
        let mut changed = false;
        let subtasks = self.store.list_subtasks(task_id)?;
        let done_by_node: HashSet<String> =
            subtasks.iter().filter(|s| s.status == FleetSubtaskStatus::Done).map(|s| s.node_id.clone()).collect();

        for st in &subtasks {
            if st.status == FleetSubtaskStatus::Blocked && st.deps.iter().all(|d| done_by_node.contains(d)) {
                let mut updated = st.clone();
                updated.status = FleetSubtaskStatus::Queued;
                self.store.update_subtask(&updated)?;
                changed = true;
            }
        }

        let task = self.must_task(task_id)?;
        let cap = task
            .budget
            .as_ref()
            .and_then(|b| b.concurrency_cap)
            .or(self.opts.concurrency_per_task)
            .unwrap_or_else(|| self.opts.default_concurrency.max(1));
        let mut running = subtasks.iter().filter(|s| s.status == FleetSubtaskStatus::Running).count() as u32;
        // Global memory guard: workers are pi sessions inside one host process, so
        // the fleet-wide running count — not the per-task cap — is what keeps the
        // machine alive when several tasks run at once.
        let saturated = self.opts.global_worker_cap > 0
            && self.store.count_running_subtasks()? >= self.opts.global_worker_cap;
        for st in self.store.list_subtasks(task_id)? {
            if (st.status != FleetSubtaskStatus::Queued && st.status != FleetSubtaskStatus::Rework) || running >= cap {
                continue;
            }
            // Rework nodes obey the same dependency constraint: they must not start in parallel
            // before upstream redo completes (or downstream builds on stale upstream artifacts —
            // the farce of check re-running on fresh data while report consumed the old version).
            if !st.deps.iter().all(|d| done_by_node.contains(d)) {
                continue;
            }
            if st.kind == FleetSubtaskKind::Check {
                self.run_check_node(&task, &st).await?;
                changed = true;
                continue;
            }
            if saturated {
                continue;
            }
            let agent = self.store.get_agent_by_role(&st.role)?;
            let mut started = st.clone();
            started.status = FleetSubtaskStatus::Running;
            started.started_at = Some(now_ms());
            // One dispatch per attempt: completion authority is scoped to it.
            started.dispatch_id = Some(uuid::Uuid::new_v4().to_string());
            self.store.update_subtask(&started)?;
            self.store.acquire_lease(&st.id, LEASE_TTL_MS)?;
            let upstream = self.upstream_artifacts_for(&task.id, &st)?;
            let upstream_notes = self.upstream_notes_for(&task.id, &st)?;
            let ctx = SpawnWorkerCtx {
                task: task.clone(),
                subtask: started.clone(),
                agent,
                upstream_artifacts: upstream,
                upstream_notes,
            };
            // Baseline for this node's own diff: HEAD right before it starts.
            let base_sha = match task.workspace_dir.as_deref() {
                Some(dir) => super::workspace::FleetWorkspace::head_sha(std::path::Path::new(dir)).await.ok(),
                None => None,
            };
            let dispatch_id = started.dispatch_id.clone();
            let chain_label = started
                .model_chain
                .as_ref()
                .and_then(|c| c.first())
                .map(|m| format!("{}/{}", m.provider, m.model_id))
                .unwrap_or_default();
            match self.effects.spawn_worker(ctx).await {
                Ok(Some(spawned)) => {
                    let _ = self.store.append_event(
                        &task.id,
                        FleetEventType::WorkerSpawned,
                        &serde_json::json!({
                            "subtaskId": st.id,
                            "dispatchId": dispatch_id,
                            "model": chain_label,
                        }),
                    );
                    let mut with_session = started.clone();
                    with_session.session_id = Some(spawned.session_id);
                    with_session.session_file = spawned.session_file;
                    with_session.base_sha = base_sha;
                    self.store.update_subtask(&with_session)?;
                    self.store.increment_agent_stat(&st.role, "tasks")?;
                    running += 1;
                }
                Ok(None) => {
                    // spawn declined (no host): put the node back in the queue and end
                    // this round — retrying inside the fixed-point loop would spin.
                    let mut queued = st.clone();
                    queued.status = FleetSubtaskStatus::Queued;
                    self.store.update_subtask(&queued)?;
                    self.store.release_lease(&st.id)?;
                    return Ok(false);
                }
                Err(err) => {
                    // A failed spawn is a failed attempt: retry, never a zombie.
                    // While retries remain, end the round (backoff). Once they are
                    // exhausted, fall through so the completion criterion below can
                    // mark the task failed — returning here would strand it in monitor.
                    if self.record_spawn_failure(&st, &err)? {
                        return Ok(false);
                    }
                }
            }
            changed = true;
        }

        if task.status == FleetTaskStatus::Dispatch {
            let mut updated = task.clone();
            updated.status = FleetTaskStatus::Monitor;
            self.store.update_task(&updated)?;
            changed = true;
        }
        let latest = self.store.list_subtasks(task_id)?;
        // Completion criterion: all nodes terminal (done or skipped) → enter review.
        // skipped is the user's manual-stop discretion — user-cut scope must not hang
        // the task in monitor forever: surviving deliverables must reach review closure.
        // (T3 field lesson: the old all-done-only criterion never terminated after stop cascades.)
        if !latest.is_empty() && latest.iter().all(|s| s.status == FleetSubtaskStatus::Done || s.status == FleetSubtaskStatus::Skipped) {
            let mut updated = self.must_task(task_id)?;
            updated.status = FleetTaskStatus::Review;
            self.store.update_task(&updated)?;
        } else if latest.iter().any(|s| s.status == FleetSubtaskStatus::Failed) {
            let any_active = latest.iter().any(|s| is_active_subtask(s.status) || s.status == FleetSubtaskStatus::Blocked);
            if !any_active {
                let mut updated = self.must_task(task_id)?;
                updated.status = FleetTaskStatus::Failed;
                updated.reject_reason = Some("存在失败子任务且无在途节点".into());
                self.store.update_task(&updated)?;
            }
        }
        Ok(changed)
    }

    /// Spawn failure accounting: same retry ladder as a worker failure, but done
    /// inline because we are already inside a tick (re-entering would recurse).
    /// Returns true when the node was requeued for another attempt, false when the
    /// retry budget is exhausted (the caller must then let the tick continue so the
    /// completion criterion can flip the task to failed).
    fn record_spawn_failure(&self, st: &FleetSubtask, error: &str) -> Result<bool, String> {
        self.store.release_lease(&st.id)?;
        if st.retry_count < self.opts.max_retry {
            let mut retried = st.clone();
            retried.status = FleetSubtaskStatus::Queued;
            retried.retry_count = st.retry_count + 1;
            retried.result_summary = Some(format!("重试({})：派工失败 {error}", st.retry_count + 1));
            self.store.update_subtask(&retried)?;
            self.store.append_event(
                &st.task_id,
                FleetEventType::SubtaskRetry,
                &serde_json::json!({ "subtaskId": st.id, "error": error, "count": st.retry_count + 1 }),
            )?;
            return Ok(true);
        } else {
            let mut failed = st.clone();
            failed.status = FleetSubtaskStatus::Failed;
            failed.result_summary = Some(format!("派工失败：{error}"));
            self.store.update_subtask(&failed)?;
            self.store.append_event(
                &st.task_id,
                FleetEventType::SubtaskFailed,
                &serde_json::json!({ "subtaskId": st.id, "error": error }),
            )?;
        }
        Ok(false)
    }

    /// Check node: machine verification. Pass → done; fail → verified upstream dep nodes
    /// cycle back to rework (done downstream cascades back to blocked), the check node itself
    /// returns to blocked awaiting upstream redo; no upstream to rework → check node failed.
    async fn run_check_node(&self, task: &FleetTask, st: &FleetSubtask) -> Result<(), String> {
        let mut running = st.clone();
        running.status = FleetSubtaskStatus::Running;
        running.started_at = Some(now_ms());
        self.store.update_subtask(&running)?;

        let outcome = self.effects.run_check(RunCheckCtx { task: task.clone(), subtask: st.clone() }).await?;
        let tail_slice: String = outcome.output_tail.chars().rev().take(500).collect::<String>().chars().rev().collect();
        self.store.append_event(
            &task.id,
            FleetEventType::CheckRun,
            &serde_json::json!({
                "subtaskId": st.id,
                "command": st.check_command,
                "pass": outcome.pass,
                "outputTail": if tail_slice.is_empty() { serde_json::Value::Null } else { serde_json::Value::String(tail_slice) },
            }),
        )?;
        if outcome.pass {
            let mut done = st.clone();
            done.status = FleetSubtaskStatus::Done;
            done.result_summary = Some("check 通过".into());
            self.store.update_subtask(&done)?;
            return Ok(());
        }

        let tail200: String = outcome.output_tail.chars().rev().take(200).collect::<String>().chars().rev().collect();
        let reason = format!(
            "check 失败：{}{}",
            st.check_command.clone().unwrap_or_default(),
            if tail200.is_empty() { String::new() } else { format!(" — {tail200}") }
        );
        // Rework is unbounded: failure means keep cycling. The only discipline is that the same
        // failure must not brainlessly repeat — at threshold, pause mechanical rework and consult
        // the Leader (concrete new approach, or evidence-based impossibility verdict).
        let failures = self.consecutive_check_failures(&task.id, &st.id)?;
        if failures >= CHECK_CONSULT_THRESHOLD {
            let mut consulting = st.clone();
            consulting.status = FleetSubtaskStatus::Consulting;
            consulting.result_summary = Some(format!("连续 {failures} 次校验失败，等待会诊裁决"));
            self.store.update_subtask(&consulting)?;
            self.store.append_event(&task.id, FleetEventType::LeaderConsult, &serde_json::json!({ "subtaskId": st.id, "failures": failures }))?;
            self.effects.consult_leader(task, st);
            return Ok(());
        }
        self.rework_check_upstream(task, st, &reason)?;
        Ok(())
    }

    /// Consecutive failures of the same check node since last pass / last consult (inclusive).
    /// The event ledger is permanent — rhythm survives restarts.
    fn consecutive_check_failures(&self, task_id: &str, subtask_id: &str) -> Result<u32, String> {
        let events = self.store.list_events(task_id)?;
        let mut count = 0u32;
        for e in events.iter().rev() {
            let sid = e.payload.get("subtaskId").and_then(|v| v.as_str());
            if e.event_type == FleetEventType::LeaderConsult && sid == Some(subtask_id) {
                break;
            }
            if e.event_type != FleetEventType::CheckRun || sid != Some(subtask_id) {
                continue;
            }
            if e.payload.get("pass").and_then(|v| v.as_bool()).unwrap_or(false) {
                break;
            }
            count += 1;
        }
        Ok(count)
    }

    /// Check failure rework: verified upstream done nodes cycle to rework (unbounded), check returns
    /// to blocked awaiting rerun, downstream done cascades to blocked. No upstream to rework is the
    /// real dead end — check node failed.
    fn rework_check_upstream(&self, task: &FleetTask, st: &FleetSubtask, reason: &str) -> Result<(), String> {
        let subtasks = self.store.list_subtasks(&task.id)?;
        let mut reworked_any = false;
        for dep_node_id in &st.deps {
            let Some(dep) = subtasks.iter().find(|s| &s.node_id == dep_node_id) else { continue };
            if dep.status != FleetSubtaskStatus::Done {
                continue;
            }
            // Check nodes have no "redo" of their own — they rerun automatically after upstream
            // rework; naming them just burns in-flight nodes for nothing.
            if dep.kind == FleetSubtaskKind::Check {
                continue;
            }
            let count = dep.rework_count + 1;
            reworked_any = true;
            let mut updated = dep.clone();
            updated.status = FleetSubtaskStatus::Rework;
            updated.rework_count = count;
            updated.result_summary = Some(format!("返工原因：{reason}"));
            self.store.update_subtask(&updated)?;
            self.store.append_event(
                &task.id,
                FleetEventType::SubtaskRework,
                &serde_json::json!({ "subtaskId": dep.id, "reason": reason, "count": count }),
            )?;
        }
        if !reworked_any {
            let mut failed = st.clone();
            failed.status = FleetSubtaskStatus::Failed;
            failed.result_summary = Some(format!("{reason}（无上游可返工）"));
            self.store.update_subtask(&failed)?;
            return Ok(());
        }
        // Self back to blocked: unblocks for rerun once upstream redo completes.
        let mut blocked = st.clone();
        blocked.status = FleetSubtaskStatus::Blocked;
        let summary: String = reason.chars().take(300).collect();
        blocked.result_summary = Some(summary);
        self.store.update_subtask(&blocked)?;
        // Downstream done cascades to blocked (reworked upstream conclusions voided, downstream equally void).
        let rest = self.store.list_subtasks(&task.id)?;
        for s in &rest {
            if s.status != FleetSubtaskStatus::Done {
                continue;
            }
            let deps_reworked = s.deps.iter().any(|d| rest.iter().any(|x| &x.node_id == d && x.status == FleetSubtaskStatus::Rework));
            if deps_reworked {
                let mut updated = s.clone();
                updated.status = FleetSubtaskStatus::Blocked;
                self.store.update_subtask(&updated)?;
            }
        }
        self.mark_stale_downstream(task)?;
        Ok(())
    }

    /// A4 in-flight warning: when upstream cycles to rework, downstream nodes still running on
    /// stale artifact snapshots don't stop immediately — the check re-verifies on fresh artifacts
    /// after they finish, but "input voided" must leave a trace, or the kanban can't show that
    /// this node's current output builds on expired data.
    fn mark_stale_downstream(&self, task: &FleetTask) -> Result<(), String> {
        let rest = self.store.list_subtasks(&task.id)?;
        let invalidated: HashSet<&str> = rest
            .iter()
            .filter(|x| x.status == FleetSubtaskStatus::Rework || x.status == FleetSubtaskStatus::Blocked)
            .map(|x| x.node_id.as_str())
            .collect();
        if invalidated.is_empty() {
            return Ok(());
        }
        for s in &rest {
            if s.status != FleetSubtaskStatus::Running {
                continue;
            }
            let stale_deps: Vec<&String> = s.deps.iter().filter(|d| invalidated.contains(d.as_str())).collect();
            if !stale_deps.is_empty() {
                self.store.append_event(
                    &task.id,
                    FleetEventType::DownstreamStale,
                    &serde_json::json!({ "subtaskId": s.id, "staleDeps": stale_deps }),
                )?;
                let mut updated = s.clone();
                updated.result_summary = Some("上游已返工，当前在途成果基于旧产物（完工后将以新版复验）".into());
                self.store.update_subtask(&updated)?;
            }
        }
        Ok(())
    }

    /// Consultation verdict "rework with new approach": the Leader's new instructions become
    /// the rework reason cycling check upstream, then scheduling continues.
    pub async fn apply_consult_rework(&self, task_id: &str, check_node_id: &str, instructions: &str) -> Result<(), String> {
        let task = self.must_task(task_id)?;
        let Some(st) = self.store.list_subtasks(task_id)?.into_iter().find(|s| s.node_id == check_node_id) else { return Ok(()) };
        if st.kind != FleetSubtaskKind::Check {
            return Ok(());
        }
        self.rework_check_upstream(&task, &st, &format!("会诊新思路：{instructions}"))?;
        self.tick(task_id).await
    }

    /// Leader evidence verdict: goal objectively unachievable. The sole exit from unbounded
    /// rework — failure means keep reworking forever, unless concrete evidence supports
    /// "truly impossible". Evidence enters the event stream and rejectReason.
    pub fn fail_task_impossible(&self, task_id: &str, evidence: &str) -> Result<FleetTask, String> {
        let mut task = self.must_task(task_id)?;
        if is_terminal_task(task.status) {
            return Ok(task);
        }
        self.store.append_event(task_id, FleetEventType::TaskImpossible, &serde_json::json!({ "evidence": evidence }))?;
        task.status = FleetTaskStatus::Failed;
        let short: String = evidence.chars().take(300).collect();
        task.reject_reason = Some(format!("会诊判定无法实现：{short}"));
        self.store.update_task(&task)?;
        Ok(task)
    }

    /// Worker delivery: record artifacts + checkpoint + mark done + schedule another round.
    pub async fn complete_subtask(
        &self,
        subtask_id: &str,
        result_summary: &str,
        artifacts: &[(String, FleetArtifactKind, Option<String>)],
    ) -> Result<(), String> {
        let st = self.must_subtask(subtask_id)?;
        if st.status != FleetSubtaskStatus::Running && st.status != FleetSubtaskStatus::Rework {
            return Err(format!("subtask {} not active ({:?})", subtask_id, st.status));
        }
        for (path, kind, summary) in artifacts {
            self.store.add_artifact(&st.task_id, subtask_id, path, *kind, summary.clone())?;
        }
        let mut done = st.clone();
        done.status = FleetSubtaskStatus::Done;
        done.result_summary = Some(result_summary.into());
        self.store.update_subtask(&done)?;
        self.store.increment_agent_stat(&st.role, "succeeded")?;
        self.store.release_lease(subtask_id)?;
        let task = self.must_task(&st.task_id)?;
        self.effects.checkpoint_workspace(&task, &format!("fleet: {} - {}", st.role, st.title)).await?;
        self.tick(&st.task_id).await
    }

    /// Transport-level failure (model unreachable / process crash): requeue within retryCount; failed beyond.
    pub async fn fail_subtask(&self, subtask_id: &str, error: &str) -> Result<(), String> {
        let st = self.must_subtask(subtask_id)?;
        if !is_active_subtask(st.status) {
            return Ok(());
        }
        self.store.release_lease(subtask_id)?;
        // Failure taxonomy: free text cannot be aggregated, classes can.
        let class = FailureClass::classify(error);
        let class_text = serde_json::to_string(&class).unwrap_or_default().trim_matches('"').to_string();
        let _ = self.store.record_failure(&st.task_id, Some(&st.id), &st.role, &class_text, error);
        if st.retry_count < self.opts.max_retry {
            let mut retried = st.clone();
            retried.status = FleetSubtaskStatus::Queued;
            retried.retry_count = st.retry_count + 1;
            retried.result_summary = Some(format!("重试({})：{error}", st.retry_count + 1));
            self.store.update_subtask(&retried)?;
            self.store.append_event(
                &st.task_id,
                FleetEventType::SubtaskRetry,
                &serde_json::json!({ "subtaskId": subtask_id, "error": error, "count": st.retry_count + 1 }),
            )?;
        } else {
            let mut failed = st.clone();
            failed.status = FleetSubtaskStatus::Failed;
            failed.result_summary = Some(error.into());
            self.store.update_subtask(&failed)?;
            let _ = self.store.increment_agent_stat(&st.role, "failed");
            self.store.append_event(&st.task_id, FleetEventType::SubtaskFailed, &serde_json::json!({ "subtaskId": subtask_id, "error": error }))?;
        }
        self.tick(&st.task_id).await
    }

    /// Leader review approval: review → done, direct delivery. The review state itself already
    /// implies all check nodes passed (no node unfinished reaching review); signing authority
    /// was granted at plan approval — no second human question.
    pub fn review_approve(&self, task_id: &str, report: &str) -> Result<FleetTask, String> {
        self.review_approve_gated(task_id, report, false)
    }

    /// `require_approval` turns the pass into a stop at awaiting-deliverable-approval:
    /// the human signs the delivery instead of the leader delivering on their behalf.
    pub fn review_approve_gated(&self, task_id: &str, report: &str, require_approval: bool) -> Result<FleetTask, String> {
        let mut task = self.must_task(task_id)?;
        assert_status(&task, &[FleetTaskStatus::Review])?;
        self.store.append_event(task_id, FleetEventType::ReviewApproved, &serde_json::json!({ "report": report }))?;
        if require_approval {
            task.status = FleetTaskStatus::AwaitingDeliverableApproval;
            self.store.update_task(&task)?;
            return Ok(task);
        }
        self.store.append_event(task_id, FleetEventType::TaskDone, &serde_json::json!({ "auto": true }))?;
        task.status = FleetTaskStatus::Done;
        self.store.update_task(&task)?;
        Ok(task)
    }

    /// Human confirms delivery: awaiting-deliverable-approval → done.
    pub fn deliver(&self, task_id: &str) -> Result<FleetTask, String> {
        let mut task = self.must_task(task_id)?;
        assert_status(&task, &[FleetTaskStatus::AwaitingDeliverableApproval])?;
        self.store.append_event(task_id, FleetEventType::TaskDone, &serde_json::json!({}))?;
        task.status = FleetTaskStatus::Done;
        self.store.update_task(&task)?;
        Ok(task)
    }

    /// Review rejection: named nodes rework (rework→queued, reason injected into resultSummary).
    /// Rework unbounded — failure means keep reworking; abandonment only via the Leader's
    /// evidence verdict (fail_task_impossible).
    pub async fn review_reject(&self, task_id: &str, rework_node_ids: &[String], reason: &str) -> Result<FleetTask, String> {
        let task = self.must_task(task_id)?;
        assert_status(&task, &[FleetTaskStatus::Review])?;
        let subtasks = self.store.list_subtasks(task_id)?;
        {
            let class = FailureClass::classify(reason);
            let class_text = serde_json::to_string(&class).unwrap_or_default().trim_matches('"').to_string();
            for node_id in rework_node_ids {
                if let Some(st) = subtasks.iter().find(|s| &s.node_id == node_id) {
                    let _ = self.store.record_failure(task_id, Some(&st.id), &st.role, &class_text, reason);
                }
            }
        }
        for node_id in rework_node_ids {
            let Some(st) = subtasks.iter().find(|s| &s.node_id == node_id) else { continue };
            if st.status != FleetSubtaskStatus::Done {
                continue;
            }
            // Check nodes have no redo — they rerun automatically after upstream rework; skip them.
            if st.kind == FleetSubtaskKind::Check {
                continue;
            }
            let count = st.rework_count + 1;
            // Rework cap: past N rounds another blind redo is just burning tokens —
            // hand the node to the leader for a different approach instead.
            let capped = self.opts.max_rework_rounds > 0 && count > self.opts.max_rework_rounds;
            let mut updated = st.clone();
            updated.rework_count = count;
            if capped {
                updated.status = FleetSubtaskStatus::Consulting;
                updated.result_summary = Some(format!("返工 {count} 轮仍未通过，转主控会诊：{reason}"));
                self.store.update_subtask(&updated)?;
                self.store.append_event(
                    task_id,
                    FleetEventType::LeaderConsult,
                    &serde_json::json!({ "subtaskId": st.id, "reason": reason, "reworkRounds": count }),
                )?;
                self.effects.consult_leader(&task, &updated);
            } else {
                updated.status = FleetSubtaskStatus::Rework;
                updated.result_summary = Some(format!("返工原因：{reason}"));
                self.store.update_subtask(&updated)?;
                self.store.append_event(task_id, FleetEventType::SubtaskRework, &serde_json::json!({ "subtaskId": st.id, "reason": reason, "count": count }))?;
            }
        }
        let rest = self.store.list_subtasks(task_id)?;
        for st in &rest {
            if st.status != FleetSubtaskStatus::Done {
                continue;
            }
            let deps_reworked = st.deps.iter().any(|d| rest.iter().any(|s| &s.node_id == d && s.status == FleetSubtaskStatus::Rework));
            if deps_reworked {
                let mut updated = st.clone();
                updated.status = FleetSubtaskStatus::Blocked;
                self.store.update_subtask(&updated)?;
            }
        }
        self.mark_stale_downstream(&task)?;
        let mut next = task.clone();
        next.status = FleetTaskStatus::Dispatch;
        self.store.update_task(&next)?;
        self.tick(task_id).await?;
        Ok(next)
    }

    /// Manual retry of one node: failed/skipped/rework → queued, then one round.
    pub async fn retry_subtask(&self, task_id: &str, subtask_id: &str) -> Result<(), String> {
        let st = self.must_subtask(subtask_id)?;
        if st.task_id != task_id {
            return Err("subtask does not belong to this task".into());
        }
        if matches!(st.status, FleetSubtaskStatus::Running | FleetSubtaskStatus::Consulting) {
            return Err("node is still live".into());
        }
        let mut queued = st.clone();
        queued.status = FleetSubtaskStatus::Queued;
        queued.result_summary = Some("人工重试".into());
        self.store.update_subtask(&queued)?;
        self.store.release_lease(&st.id)?;
        let mut task = self.must_task(task_id)?;
        if matches!(task.status, FleetTaskStatus::Done | FleetTaskStatus::Failed | FleetTaskStatus::Canceled) {
            task.status = FleetTaskStatus::Dispatch;
            self.store.update_task(&task)?;
        }
        self.store.append_event(
            task_id,
            FleetEventType::SubtaskRetry,
            &serde_json::json!({ "subtaskId": st.id, "manual": true }),
        )?;
        self.tick(task_id).await
    }

    /// A10 manual stop of a single subtask: mark skipped and cascade-skip downstream nodes
    /// that depend on it and thus can never start. Order matters: mark skipped first, then
    /// abort — abort's terminal backflow goes through fail_subtask which no-ops on skipped
    /// (non-active); reversed, the retry chain would requeue the node. Done downstream does
    /// not cascade (results already exist); non-terminal downstream skips recursively.
    pub async fn skip_subtask(&self, task_id: &str, subtask_id: &str) -> Result<(), String> {
        let _task = self.must_task(task_id)?;
        let st = self.must_subtask(subtask_id)?;
        let active = |s: FleetSubtaskStatus| {
            matches!(s, FleetSubtaskStatus::Queued | FleetSubtaskStatus::Blocked | FleetSubtaskStatus::Running | FleetSubtaskStatus::Rework)
        };
        if !active(st.status) {
            return Ok(());
        }
        let mut skipped = st.clone();
        skipped.status = FleetSubtaskStatus::Skipped;
        skipped.result_summary = Some("人工中止".into());
        self.store.update_subtask(&skipped)?;
        self.store.release_lease(subtask_id)?;
        self.store.append_event(task_id, FleetEventType::SubtaskSkipped, &serde_json::json!({ "subtaskId": subtask_id }))?;
        if st.status == FleetSubtaskStatus::Running {
            self.effects.abort_worker(subtask_id).await.ok();
        }
        let mut skipped_node_ids: HashSet<String> = [st.node_id.clone()].into_iter().collect();
        loop {
            let mut cascaded = false;
            for s in self.store.list_subtasks(task_id)? {
                if !active(s.status) || !s.deps.iter().any(|d| skipped_node_ids.contains(d)) {
                    continue;
                }
                let mut cs = s.clone();
                cs.status = FleetSubtaskStatus::Skipped;
                cs.result_summary = Some("上游被中止，级联跳过".into());
                self.store.update_subtask(&cs)?;
                self.store.release_lease(&s.id)?;
                self.store.append_event(
                    task_id,
                    FleetEventType::SubtaskSkipped,
                    &serde_json::json!({ "subtaskId": s.id, "cascadeFrom": st.node_id }),
                )?;
                if s.status == FleetSubtaskStatus::Running {
                    self.effects.abort_worker(&s.id).await.ok();
                }
                skipped_node_ids.insert(s.node_id.clone());
                cascaded = true;
            }
            if !cascaded {
                break;
            }
        }
        self.tick(task_id).await
    }

    /// Pause freezes dispatch AND stops the workers already running — a paused
    /// task that keeps burning tokens is not paused, it is hidden.
    pub async fn pause_task(&self, task_id: &str) -> Result<FleetTask, String> {
        let mut task = self.must_task(task_id)?;
        if is_terminal_task(task.status) {
            return Err(format!("task {} is {:?}", task_id, task.status));
        }
        self.abort_live_workers(task_id).await?;
        task.status = FleetTaskStatus::Paused;
        self.store.update_task(&task)?;
        Ok(task)
    }

    /// Abort every live worker of a task and release its leases. Shared by pause,
    /// cancel and skip paths so no exit leaves a session running behind.
    async fn abort_live_workers(&self, task_id: &str) -> Result<(), String> {
        for st in self.store.list_subtasks(task_id)? {
            if st.status == FleetSubtaskStatus::Running || st.status == FleetSubtaskStatus::Consulting {
                let _ = self.effects.abort_worker(&st.id).await;
                let mut updated = st.clone();
                updated.status = FleetSubtaskStatus::Queued;
                updated.result_summary = Some("任务已暂停/取消，工人已中止".into());
                self.store.update_subtask(&updated)?;
            }
            self.store.release_lease(&st.id)?;
        }
        Ok(())
    }

    pub fn resume_task(&self, task_id: &str) -> Result<FleetTask, String> {
        let mut task = self.must_task(task_id)?;
        assert_status(&task, &[FleetTaskStatus::Paused])?;
        // Resume where the task actually was: pausing during review must not drag
        // it back to dispatch (all nodes terminal → review is the honest state).
        let subtasks = self.store.list_subtasks(task_id)?;
        let all_terminal = !subtasks.is_empty()
            && subtasks
                .iter()
                .all(|s| matches!(s.status, FleetSubtaskStatus::Done | FleetSubtaskStatus::Skipped));
        task.status = if all_terminal { FleetTaskStatus::Review } else { FleetTaskStatus::Dispatch };
        self.store.update_task(&task)?;
        Ok(task)
    }

    pub async fn cancel_task(&self, task_id: &str) -> Result<FleetTask, String> {
        let mut task = self.must_task(task_id)?;
        if task.status == FleetTaskStatus::Done || task.status == FleetTaskStatus::Failed {
            return Err(format!("task {task_id} already terminal"));
        }
        self.abort_live_workers(task_id).await?;
        // Cancelled means cancelled: leaving nodes queued would render them as
        // pending work in the lanes of a dead task.
        for st in self.store.list_subtasks(task_id)? {
            if !matches!(
                st.status,
                FleetSubtaskStatus::Done | FleetSubtaskStatus::Skipped | FleetSubtaskStatus::Failed
            ) {
                let mut skipped = st.clone();
                skipped.status = FleetSubtaskStatus::Skipped;
                skipped.result_summary = Some("任务已取消".into());
                self.store.update_subtask(&skipped)?;
            }
        }
        task.status = FleetTaskStatus::Canceled;
        self.store.update_task(&task)?;
        Ok(task)
    }

    /// Crash recovery: in dispatch/monitor, running subtasks with expired leases recycle
    /// to queued (docs/fleet-plan.md §10). Consulting nodes return to blocked — restart
    /// interrupted in-flight consultations; rerun check failure counts live permanently
    /// in the event ledger, naturally resuming the mechanical-rework→consult rhythm.
    pub async fn recover(&self) -> Result<Vec<String>, String> {
        let mut recovered = Vec::new();
        for task in self.store.list_all_tasks()? {
            if task.status != FleetTaskStatus::Dispatch && task.status != FleetTaskStatus::Monitor {
                continue;
            }
            for st in self.store.list_subtasks(&task.id)? {
                if st.status == FleetSubtaskStatus::Consulting {
                    let mut updated = st.clone();
                    updated.status = FleetSubtaskStatus::Blocked;
                    updated.result_summary = Some("会诊被重启打断，重新排队校验".into());
                    self.store.update_subtask(&updated)?;
                }
            }
        }
        for subtask_id in self.store.expired_leases()? {
            let Some(st) = self.store.get_subtask(&subtask_id)? else {
                self.store.release_lease(&subtask_id)?;
                continue;
            };
            if st.status != FleetSubtaskStatus::Running {
                self.store.release_lease(&subtask_id)?;
                continue;
            }
            let mut updated = st.clone();
            updated.status = FleetSubtaskStatus::Queued;
            updated.result_summary = Some("进程失联，重新排队".into());
            self.store.update_subtask(&updated)?;
            self.store.release_lease(&subtask_id)?;
            self.store.append_event(&st.task_id, FleetEventType::WorkerRecovered, &serde_json::json!({ "subtaskId": subtask_id, "reason": "lease-expired" }))?;
            recovered.push(subtask_id);
        }
        // Recovery closure: one extra scheduling round per in-flight task — nodes requeued
        // by lease recycling need re-dispatch; fully-terminal tasks stuck in monitor (T3 field:
        // surviving nodes long done after stop cascades) need the completion criterion flipping
        // to review. tick is a fixed-point loop — naturally no-op for tasks needing nothing.
        for task in self.store.list_all_tasks()? {
            if task.status != FleetTaskStatus::Dispatch && task.status != FleetTaskStatus::Monitor {
                continue;
            }
            self.tick(&task.id).await?;
        }
        Ok(recovered)
    }

    /// Boot recovery: a fresh process has no pi sessions, so every `running`
    /// subtask is by definition orphaned. Requeue them all (leases are renewed
    /// during normal operation, so expiry alone cannot detect this), then give
    /// each affected task one scheduling round.
    pub async fn recover_orphans(&self) -> Result<Vec<String>, String> {
        let mut recovered = Vec::new();
        for st in self.store.list_running_subtasks()? {
            let mut updated = st.clone();
            updated.status = FleetSubtaskStatus::Queued;
            updated.result_summary = Some("进程重启，重新排队".into());
            self.store.update_subtask(&updated)?;
            self.store.release_lease(&st.id)?;
            self.store.append_event(
                &st.task_id,
                FleetEventType::WorkerRecovered,
                &serde_json::json!({ "subtaskId": st.id, "reason": "process-restart" }),
            )?;
            recovered.push(st.id);
        }
        let mut tasks: Vec<String> = self
            .store
            .list_all_tasks()?
            .into_iter()
            .filter(|t| matches!(t.status, FleetTaskStatus::Dispatch | FleetTaskStatus::Monitor))
            .map(|t| t.id)
            .collect();
        tasks.sort();
        tasks.dedup();
        for task_id in tasks {
            let _ = self.tick(&task_id).await;
        }
        Ok(recovered)
    }

    pub fn layers_for(&self, task_id: &str) -> Result<Vec<Vec<FleetDagNode>>, String> {
        let task = self.must_task(task_id)?;
        let Some(plan) = &task.plan else { return Ok(vec![]) };
        Ok(topo_layers(&plan.nodes))
    }

    /// Upstream artifact injection: artifact paths registered by dependency nodes
    /// (the physical transfer surface of data dependencies).
    fn upstream_artifacts_for(&self, task_id: &str, st: &FleetSubtask) -> Result<Vec<String>, String> {
        if st.deps.is_empty() {
            return Ok(vec![]);
        }
        let subtasks = self.store.list_subtasks(task_id)?;
        let dep_ids: HashSet<&str> = st
            .deps
            .iter()
            .filter_map(|d| subtasks.iter().find(|s| &s.node_id == d).map(|s| s.id.as_str()))
            .collect();
        let artifacts = self.store.list_artifacts(task_id)?;
        Ok(artifacts.into_iter().filter(|a| dep_ids.contains(a.subtask_id.as_str())).map(|a| a.path).collect())
    }

    /// Conclusions of upstream nodes, clipped — the cheapest way to keep a
    /// downstream worker from re-reading what its predecessor already settled.
    fn upstream_notes_for(&self, task_id: &str, st: &FleetSubtask) -> Result<Vec<String>, String> {
        if st.deps.is_empty() {
            return Ok(vec![]);
        }
        let subtasks = self.store.list_subtasks(task_id)?;
        let mut notes = vec![];
        for dep in &st.deps {
            if let Some(up) = subtasks.iter().find(|s| &s.node_id == dep) {
                if let Some(summary) = &up.result_summary {
                    let clipped: String = summary.chars().take(200).collect();
                    notes.push(format!("{}：{}", up.title, clipped));
                }
            }
        }
        Ok(notes)
    }

    fn must_task(&self, id: &str) -> Result<FleetTask, String> {
        self.store.get_task(id)?.ok_or(format!("fleet task not found: {id}"))
    }

    fn must_subtask(&self, id: &str) -> Result<FleetSubtask, String> {
        self.store.get_subtask(id)?.ok_or(format!("fleet subtask not found: {id}"))
    }
}

fn assert_status(task: &FleetTask, allowed: &[FleetTaskStatus]) -> Result<(), String> {
    if !allowed.contains(&task.status) {
        return Err(format!(
            "task {} in {:?}, expected {}",
            task.id,
            task.status,
            allowed.iter().map(|s| format!("{s:?}")).collect::<Vec<_>>().join("/")
        ));
    }
    Ok(())
}
