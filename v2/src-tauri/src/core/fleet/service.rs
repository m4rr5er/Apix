//! core/fleet/service — fleet assembly layer: CRUD passthrough + clarify/plan/review/consult
//! drive loops + worker settlement. Semantic port of FleetService.ts per Appendix C.
//!
//! v2 structural design: the orchestrator is stateless and constructed on demand;
//! external effects funnel through ServiceEffects (workspace/check-runner/worker-surface);
//! worker spawning surface is a trait — the pi-host concrete adapter lands with shell
//! integration, while every semantic here is test-covered with mocks.

use std::path::PathBuf;
use std::sync::Arc;

use async_trait::async_trait;
use tokio::sync::mpsc;

use super::check_runner::run_check_command;
use super::leader::*;
use super::leader_prompt::RoleInfo;
use super::orchestrator::*;
use super::plan::scope_agents_for_task;
use super::review_evidence::{collect_review_evidence, format_review_evidence};
use super::store::FleetStore;
use super::types::*;
use super::worker::{build_worker_prompt, WorkerSpawnContext};
use super::workspace::FleetWorkspace;

/// Worker spawning surface — pi-host concrete implementation lands at shell integration.
/// TS parity: spawn returns sessionId when dispatched; None means rejected (orchestrator
/// keeps running-state test-driven in that case).
/// What a successful spawn produced: the host session id plus the on-disk
/// transcript (when pi persists one) so the operator can open the worker later.
#[derive(Debug, Clone)]
pub struct SpawnedWorker {
    pub session_id: String,
    pub session_file: Option<String>,
}

#[async_trait]
pub trait WorkerSurface: Send + Sync {
    async fn spawn(&self, ctx: &WorkerSpawnContext, message: &str, agent_message: &str) -> Result<Option<SpawnedWorker>, String>;
    async fn abort(&self, subtask_id: &str) -> Result<(), String>;
}

/// Consult/effect decoupling channel payload.
pub type ConsultRequest = (String, String); // (task_id, subtask_id)

/// Pi-less machines: worker dispatch is impossible but the shell must still boot —
/// spawns report clean rejection (orchestrator keeps the node queued for retry),
/// aborts are no-ops.
pub struct NullWorkerSurface;

#[async_trait]
impl WorkerSurface for NullWorkerSurface {
    async fn spawn(&self, _ctx: &WorkerSpawnContext, _message: &str, _agent_message: &str) -> Result<Option<SpawnedWorker>, String> {
        Ok(None)
    }
    async fn abort(&self, _subtask_id: &str) -> Result<(), String> {
        Ok(())
    }
}

/// Service effects — the orchestrator's real-world effect implementations.
pub struct ServiceEffects {
    pub resolve_project_dir: Arc<dyn Fn(&str) -> Option<PathBuf> + Send + Sync>,
    pub worker_surface: Arc<dyn WorkerSurface>,
    pub consult_tx: mpsc::UnboundedSender<ConsultRequest>,
    /// Live operator model config — shared with the IPC layer so a save takes
    /// effect on the next dispatch without a restart.
    pub models: Arc<std::sync::Mutex<super::models::FleetModels>>,
    /// Ledger handle — spawn-time lesson injection records which lessons ran.
    pub store: Arc<FleetStore>,
}

#[async_trait]
impl FleetEffects for ServiceEffects {
    async fn init_workspace(&self, task: &FleetTask) -> Result<Option<String>, String> {
        let project_dir = (self.resolve_project_dir)(&task.project_id).ok_or("fleet workspace: project not found")?;
        let initialized = FleetWorkspace::init(&project_dir, &task.id).await?;
        Ok(Some(initialized.to_string_lossy().to_string()))
    }

    async fn checkpoint_workspace(&self, task: &FleetTask, message: &str) -> Result<(), String> {
        if let Some(dir) = &task.workspace_dir {
            // Checkpoint failure must not block the completion settlement — TS catches and logs.
            let _ = FleetWorkspace::checkpoint(std::path::Path::new(dir), message).await;
        }
        Ok(())
    }

    async fn run_check(&self, ctx: RunCheckCtx) -> Result<CheckOutcome, String> {
        let (Some(command), Some(dir)) = (ctx.subtask.check_command.clone(), ctx.task.workspace_dir.clone()) else {
            return Ok(CheckOutcome { pass: false, output_tail: "缺少 checkCommand 或 workspaceDir".into() });
        };
        let result = run_check_command(&command, &dir).await;
        Ok(CheckOutcome { pass: result.pass, output_tail: result.output_tail })
    }

    async fn spawn_worker(&self, ctx: SpawnWorkerCtx) -> Result<Option<SpawnedWorker>, String> {
        // Chain stamping happens here, once, at the boundary between "who was
        // asked" and "what runs": an operator-assigned chain on the subtask wins,
        // otherwise the task scope resolves against the live fleet model config.
        let mut subtask = ctx.subtask.clone();
        if subtask.model_chain.as_ref().map(|c| c.is_empty()).unwrap_or(true) {
            let models = self.models.lock().map(|m| m.clone()).unwrap_or_default();
            subtask.model_chain = Some(resolve_task_chain(self.store.as_ref(), &models, &ctx.task));
        }
        let spawn_ctx = WorkerSpawnContext {
            task: ctx.task.clone(),
            subtask,
            agent: ctx.agent.clone(),
            upstream_artifacts: ctx.upstream_artifacts.clone(),
            upstream_notes: ctx.upstream_notes.clone(),
        };
        let (message, mut agent_message) = build_worker_prompt(&spawn_ctx);
        // Lessons ride the system prompt (standing guidance, survives compaction).
        // The ids are recorded so adoption can be credited later.
        if let Ok(rows) = self.store.list_lesson_rows_for_role(&spawn_ctx.subtask.role, 3) {
            if !rows.is_empty() {
                let ids: Vec<String> = rows.iter().map(|(id, _)| id.clone()).collect();
                let _ = self.store.record_lesson_injections(&ctx.task.id, &ids);
                agent_message.push_str("\n\n【历史教训】\n");
                for (_, lesson) in &rows {
                    agent_message.push_str(&format!("- {lesson}\n"));
                }
            }
        }
        self.worker_surface.spawn(&spawn_ctx, &message, &agent_message).await
    }

    async fn abort_worker(&self, subtask_id: &str) -> Result<(), String> {
        self.worker_surface.abort(subtask_id).await
    }

    fn consult_leader(&self, task: &FleetTask, subtask: &FleetSubtask) {
        // Fire-and-forget — the service's consult consumer drives the actual consultation.
        let _ = self.consult_tx.send((task.id.clone(), subtask.id.clone()));
    }
}

/// Chain resolution shared by the leader and the worker surface: a team chain
/// (when the task is scoped to exactly that team's roles) beats the agent/default
/// chain. One function, so both sides can never disagree about the model.
pub fn resolve_task_chain(store: &FleetStore, models: &super::models::FleetModels, task: &FleetTask) -> Vec<AgentModelRef> {
    if let Some(ids) = task.agent_ids.as_deref() {
        if !ids.is_empty() {
            if let (Ok(agents), Ok(teams)) = (store.list_agents(), store.list_teams()) {
                let roles: Vec<String> = ids
                    .iter()
                    .filter_map(|id| agents.iter().find(|a| &a.id == id).map(|a| a.role.clone()))
                    .collect();
                if let Some(team) = teams.iter().find(|t| {
                    !t.model_chain.is_empty()
                        && t.roles.len() == roles.len()
                        && t.roles.iter().all(|r| roles.contains(r))
                }) {
                    return team.model_chain.clone();
                }
            }
        }
    }
    super::models::resolve_chain(models, task.agent_ids.as_deref())
}

pub struct FleetService {
    pub store: Arc<FleetStore>,
    effects: Arc<ServiceEffects>,
    leader_port: Option<Arc<dyn LeaderModelPort>>,
    leader_persona: Option<String>,
    model_ref: Option<AgentModelRef>,
    heavy_model_ref: Option<AgentModelRef>,
    consult_rx: tokio::sync::Mutex<mpsc::UnboundedReceiver<ConsultRequest>>,
    /// Live fleet model config (per-agent chains + task default) — see core/fleet/models.
    models: Arc<std::sync::Mutex<super::models::FleetModels>>,
    /// Live guardrails (concurrency caps, worker security level, delivery gate).
    runtime: Arc<std::sync::Mutex<crate::core::settings::FleetRuntimeSettings>>,
}

impl FleetService {
    pub fn new(
        store: Arc<FleetStore>,
        effects: Arc<ServiceEffects>,
        leader_port: Option<Arc<dyn LeaderModelPort>>,
        consult_rx: mpsc::UnboundedReceiver<ConsultRequest>,
        models: Arc<std::sync::Mutex<super::models::FleetModels>>,
        runtime: Arc<std::sync::Mutex<crate::core::settings::FleetRuntimeSettings>>,
    ) -> Self {
        Self {
            store,
            effects,
            leader_port,
            leader_persona: None,
            model_ref: None,
            heavy_model_ref: None,
            consult_rx: tokio::sync::Mutex::new(consult_rx),
            models,
            runtime,
        }
    }

    /// Snapshot of the guardrails — read at dispatch time so a settings save
    /// applies to the next tick without a restart.
    pub fn runtime_settings(&self) -> crate::core::settings::FleetRuntimeSettings {
        self.runtime.lock().map(|r| r.clone()).unwrap_or_default()
    }

    pub fn set_leader_config(&mut self, persona: Option<String>, model_ref: Option<AgentModelRef>, heavy_model_ref: Option<AgentModelRef>) {
        self.leader_persona = persona;
        self.model_ref = model_ref;
        self.heavy_model_ref = heavy_model_ref;
    }

    fn orchestrator(&self) -> FleetOrchestrator<'_> {
        let runtime = self.runtime_settings();
        let opts = OrchestratorOptions {
            concurrency_per_task: None,
            default_concurrency: runtime.concurrency_default.max(1),
            global_worker_cap: runtime
                .max_concurrent_tasks
                .max(1)
                .saturating_mul(runtime.concurrency_default.max(1)),
            max_rework_rounds: runtime.max_rework_rounds,
            ..OrchestratorOptions::default()
        };
        FleetOrchestrator::new(&self.store, self.effects.as_ref(), opts)
    }

    /// The leader runs on the task's resolved chain: agent scope first, then the
    /// operator default, then the product default. The chain is also the failover
    /// ladder, so a dead provider degrades instead of wedging the task.
    /// Persona precedence: settings > boot-time config.
    fn persona_override(&self) -> Option<String> {
        let live = self.runtime_settings().leader_persona;
        let persona = if live.trim().is_empty() { self.leader_persona.clone() } else { Some(live) };
        persona.filter(|p| !p.trim().is_empty())
    }

    fn leader(&self, task: &FleetTask) -> Option<LeaderRuntime<'_>> {
        // Persona is read live so a settings change applies to the next call.
        let persona = self.runtime_settings().leader_persona;
        let models = self.models.lock().map(|m| m.clone()).unwrap_or_default();
        let chain = resolve_task_chain(self.store.as_ref(), &models, task);
        self.leader_port.as_ref().map(|port| {
            LeaderRuntime::new(port.as_ref(), self.model_ref.clone(), self.heavy_model_ref.clone())
                .with_chain(chain)
                .with_store(self.store.as_ref(), &task.id)
        })
    }

    // ---- CRUD passthrough ----

    pub fn list_tasks(&self, project_id: &str) -> Result<Vec<FleetTask>, String> {
        self.store.list_tasks(project_id)
    }

    pub fn get_task(&self, task_id: &str) -> Result<Option<FleetTask>, String> {
        self.store.get_task(task_id)
    }

    pub fn list_subtasks(&self, task_id: &str) -> Result<Vec<FleetSubtask>, String> {
        self.store.list_subtasks(task_id)
    }

    pub fn list_events(&self, task_id: &str) -> Result<Vec<FleetEvent>, String> {
        self.store.list_events(task_id)
    }

    pub fn create_task(&self, project_id: &str, title: &str, intake_text: &str, agent_ids: Option<Vec<String>>) -> Result<FleetTask, String> {
        self.orchestrator().create_task(project_id, title, intake_text, agent_ids)
    }

    // ---- clarify drive loop ----

    /// User answers clarify: append turn then drive one leader round in-place.
    /// TS runs it fire-and-forget backgrounded; v2 exposes the async drive directly —
    /// the shell layer decides the backgrounding.
    pub async fn answer_clarify(&self, task_id: &str, text: &str) -> Result<(), String> {
        let before = self.must_task(task_id)?;
        if matches!(before.status, FleetTaskStatus::Done | FleetTaskStatus::Failed | FleetTaskStatus::Canceled) {
            self.orchestrator().reopen_for_continuation(task_id)?;
        }
        self.orchestrator().append_clarify_turn(task_id, FleetClarifyTurn { role: ClarifyRole::User, text: text.into(), ts: now_ms(), images: None })?;
        self.step_clarify(task_id).await?;
        Ok(())
    }

    /// One leader clarify round: either a follow-up question batch, or ready → auto-plan.
    pub async fn step_clarify(&self, task_id: &str) -> Result<ClarifyStepOutcome, String> {
        let task = self.must_task(task_id)?;
        // Round cap: a leader that keeps asking would never reach planning. At the
        // cap we stop interviewing and plan with what the intake already gave us.
        if self.orchestrator().clarify_capped(task_id)? {
            let mut updated = task.clone();
            if updated.understanding.is_none() {
                updated.understanding = Some(FleetTaskUnderstanding {
                    goal: updated.title.clone(),
                    deliverables: vec![],
                    boundary: String::new(),
                });
                self.store.update_task(&updated)?;
            }
            self.step_plan(task_id).await?;
            return Ok(ClarifyStepOutcome::Ready);
        }
        let Some(leader) = self.leader(&task) else { return Ok(ClarifyStepOutcome::NoLeader) };
        let result = match leader.clarify(&task, self.persona_override().as_deref()).await {
            Ok(r) => r,
            Err(err) => {
                self.record_leader_error(task_id, "clarify", &err);
                return Ok(ClarifyStepOutcome::LeaderError(err));
            }
        };
        match result {
            LeaderClarifyResult::Questions(questions) => {
                // 模型常自带编号——已编号则原样保留否则补序号。
                let text = questions
                    .iter()
                    .enumerate()
                    .map(|(i, q)| {
                        if q.trim_start().len() != q.len() || q.chars().take(3).collect::<String>().chars().next().map(|c| c.is_ascii_digit()).unwrap_or(false) {
                            q.clone()
                        } else {
                            format!("{}. {q}", i + 1)
                        }
                    })
                    .collect::<Vec<_>>()
                    .join("\n");
                self.orchestrator().append_clarify_turn(task_id, FleetClarifyTurn { role: ClarifyRole::Leader, text: text.clone(), ts: now_ms(), images: None })?;
                Ok(ClarifyStepOutcome::Questions(text))
            }
            LeaderClarifyResult::Ready(understanding) => {
                let mut updated = self.must_task(task_id)?;
                updated.understanding = Some(understanding);
                self.store.update_task(&updated)?;
                self.step_plan(task_id).await?;
                Ok(ClarifyStepOutcome::Ready)
            }
        }
    }

    /// Leader drafts the plan card: structural issues feed back as rejection reason (stays in clarify).
    pub async fn step_plan(&self, task_id: &str) -> Result<(), String> {
        let task = self.must_task(task_id)?;
        let Some(leader) = self.leader(&task) else { return Ok(()) };
        // 任务级编制（§1）：投喂面与校验面走同一个裁剪函数，不得分叉。
        let agents = self.store.list_agents()?;
        let scoped = scope_agents_for_task(&agents, task.agent_ids.as_deref());
        let roles: Vec<RoleInfo> = scoped
            .iter()
            .map(|a| RoleInfo { role: a.role.clone(), name: a.name.clone(), description: a.description.clone() })
            .collect();
        let playbooks = self.store.list_playbooks_limited(5)?;
        let playbook_ids: Vec<String> = playbooks.iter().map(|p| p.id.clone()).collect();
        if !playbook_ids.is_empty() {
            let _ = self.store.record_playbook_injections(task_id, &playbook_ids);
        }
        let lessons = self.store.list_lessons_for_role("", 5).unwrap_or_default();
        let plan = match leader.draft_plan(&task, &roles, &playbooks, &lessons, self.persona_override().as_deref()).await {
            Ok(p) => p,
            Err(err) => {
                self.record_leader_error(task_id, "plan", &err);
                return Ok(());
            }
        };
        if let Err(issues) = self.orchestrator().propose_plan(task_id, plan)? {
            let reason = issues.iter().map(|i| format!("{}: {}", i.node_id.as_deref().unwrap_or("plan"), i.message)).collect::<Vec<_>>().join("; ");
            let mut updated = self.must_task(task_id)?;
            updated.reject_reason = Some(format!("计划卡结构问题：{reason}"));
            self.store.update_task(&updated)?;
        }
        Ok(())
    }

    // ---- plan approval ----

    pub async fn approve_plan(&self, task_id: &str) -> Result<FleetTask, String> {
        let task = self.orchestrator().approve_plan(task_id).await?;
        // Signed plan: the skeletons shown for this task now count as used.
        let _ = self.store.bump_injected_playbooks(task_id);
        Ok(task)
    }

    pub fn reject_plan(&self, task_id: &str, reason: &str) -> Result<FleetTask, String> {
        self.orchestrator().reject_plan(task_id, reason)
    }

    // ---- review drive ----

    pub async fn run_review(&self, task_id: &str) -> Result<Option<LeaderReviewResult>, String> {
        let task = self.must_task(task_id)?;
        let Some(leader) = self.leader(&task) else { return Ok(None) };
        // 验收证据由编排器真实采集——Leader 没有文件系统权限，不喂证据它只会幻觉实测。
        let evidence_text = format_review_evidence(&collect_review_evidence(task.workspace_dir.as_deref()));
        let check_runs_text = self
            .store
            .list_events(task_id)?
            .iter()
            .filter(|e| e.event_type == FleetEventType::CheckRun)
            .map(|e| {
                let p = &e.payload;
                let pass = p.get("pass").and_then(|v| v.as_bool()).unwrap_or(false);
                let command = p.get("command").and_then(|v| v.as_str()).unwrap_or("");
                let tail = p.get("outputTail").and_then(|v| v.as_str()).unwrap_or("");
                format!(
                    "- {}: {}{}",
                    if pass { "通过" } else { "失败" },
                    command,
                    if tail.is_empty() { String::new() } else { format!("\n  输出: {tail}") }
                )
            })
            .collect::<Vec<_>>()
            .join("\n");
        let subtasks = self.store.list_subtasks(task_id)?;
        let artifacts = self.store.list_artifacts(task_id)?;
        let result = leader.review(&task, &subtasks, &artifacts, &evidence_text, &check_runs_text, self.persona_override().as_deref()).await.map_err(|e| e.to_string());
        let result = match result {
            Ok(r) => r,
            Err(err) => {
                self.record_leader_error(task_id, "review", &err);
                return Ok(None);
            }
        };
        match &result {
            LeaderReviewResult::Approved { report } => {
                // Adoption credit: a clean pass (no node reworked) is the only
                // evidence that the injected lessons actually helped.
                let clean = self
                    .store
                    .list_subtasks(task_id)
                    .map(|list| list.iter().all(|st| st.rework_count == 0))
                    .unwrap_or(false);
                if clean {
                    let _ = self.store.bump_injected_lessons(task_id);
                }
                let require_approval = self.runtime_settings().require_deliverable_approval;
                self.orchestrator().review_approve_gated(task_id, report, require_approval)?;
                // 预案沉淀：验收通过的分工结构进 playbook 库。同 goal 查重——重跑相同任务不产生重复预案；
                // 沉淀失败只告警，不影响交付主链路。
                if let Some(plan) = &task.plan {
                    let goal = task.understanding.as_ref().map(|u| u.goal.clone()).unwrap_or_else(|| task.title.clone());
                    if self.store.find_playbook_by_goal(&goal)?.is_none() {
                        let intake_summary: String = task.intake_text.chars().take(300).collect();
                        let playbook = FleetPlaybook {
                            id: uuid::Uuid::new_v4().to_string(),
                            title: task.title.clone(),
                            goal,
                            intake_summary,
                            plan_json: serde_json::to_string(plan).unwrap_or_default(),
                            created_at: now_ms(),
                            use_count: 0,
                        };
                        let _ = self.store.insert_playbook(&playbook);
                    }
                }
            }
            LeaderReviewResult::Impossible { evidence } => {
                self.orchestrator().fail_task_impossible(task_id, evidence)?;
            }
            LeaderReviewResult::Rework { rework_nodes, reason } => {
                let class = FailureClass::classify(reason);
                let class_text = serde_json::to_string(&class).unwrap_or_default().trim_matches('"').to_string();
                let _ = self.store.insert_lesson("", &class_text, reason, Some(&format!("task {task_id}")));
                self.orchestrator().review_reject(task_id, rework_nodes, reason).await?;
            }
        }
        Ok(Some(result))
    }

    // ---- consult drive ----

    /// 会诊定夺：check 连续失败达阈值后由编排器触发。
    /// 会诊调用本身失败不能卡死任务——退回机械返工继续（无限返工语义），失败进日志。
    pub async fn run_consult(&self, task_id: &str, check_subtask_id: &str) -> Result<(), String> {
        let task = self.must_task(task_id)?;
        let Some(leader) = self.leader(&task) else { return Ok(()) };
        let Some(st) = self.store.list_subtasks(task_id)?.into_iter().find(|s| s.id == check_subtask_id) else { return Ok(()) };
        let failures_text = render_failure_evidence(&self.store, task_id, check_subtask_id)?;
        let verdict = leader.consult(&task, &st, &failures_text, self.persona_override().as_deref()).await;
        match verdict {
            Ok(LeaderConsultResult::Impossible { evidence }) => {
                self.orchestrator().fail_task_impossible(task_id, &evidence)?;
            }
            Ok(LeaderConsultResult::Rework { instructions }) => {
                self.orchestrator().apply_consult_rework(task_id, &st.node_id, &instructions).await?;
            }
            Err(err) => {
                self.record_leader_error(task_id, "consult", &err);
                self.orchestrator().apply_consult_rework(task_id, &st.node_id, "（会诊调用失败，沿原路继续返工）").await?;
            }
        }
        Ok(())
    }

    /// Drain pending consult requests — the shell runtime calls this in its event loop.
    pub async fn drive_consults(&self) -> Result<(), String> {
        loop {
            let req = {
                let mut rx = self.consult_rx.lock().await;
                rx.try_recv().ok()
            };
            let Some((task_id, subtask_id)) = req else { break };
            let _ = self.run_consult(&task_id, &subtask_id).await;
        }
        Ok(())
    }

    // ---- worker settlement ----

    /// handleWorkerDone parity: cost accounting → success/failure branching →
    /// artifact collection → worklog observation → auto-review trigger.
    pub async fn handle_worker_done(&self, subtask_id: &str, outcome_ok: bool, outcome_summary: &str, usage: Option<(u64, u64, Option<String>)>) -> Result<(), String> {
        self.handle_worker_done_for(subtask_id, None, outcome_ok, outcome_summary, usage).await
    }

    /// Dispatch-scoped settlement: a report from an older attempt can never close
    /// the current one (Orca doctrine — completion authority is per dispatch).
    pub async fn handle_worker_done_for(
        &self,
        subtask_id: &str,
        dispatch_id: Option<&str>,
        outcome_ok: bool,
        outcome_summary: &str,
        usage: Option<(u64, u64, Option<String>)>,
    ) -> Result<(), String> {
        let Some(st) = self.store.get_subtask(subtask_id)? else { return Ok(()) };
        if let (Some(reported), Some(current)) = (dispatch_id, st.dispatch_id.as_deref()) {
            if reported != current {
                let _ = self.store.append_event(
                    &st.task_id,
                    FleetEventType::SubtaskStatus,
                    &serde_json::json!({ "subtaskId": subtask_id, "ignoredDispatch": reported, "currentDispatch": current }),
                );
                return Ok(());
            }
        }
        // Settlement must be idempotent: a host-exit sweep and the worker's own
        // terminal event can both arrive, and a second pass would burn a retry.
        if !matches!(st.status, FleetSubtaskStatus::Running | FleetSubtaskStatus::Consulting) {
            return Ok(());
        }
        // 成本落账（F2/D4 链闭环）：终态用量快照进 budget_ledger——成功失败都记，
        // 返工/超时的 token 同样是成本；cost_est 暂无定价数据先记 0，tokens 是硬通货。
        if let Some((tokens_in, tokens_out, provider)) = usage {
            if tokens_in > 0 || tokens_out > 0 {
                let _ = self.store.record_budget(&st.task_id, provider.as_deref().unwrap_or("unknown"), tokens_in, tokens_out, 0.0);
            }
        }
        if !outcome_ok {
            self.orchestrator().fail_subtask(subtask_id, outcome_summary).await?;
            return Ok(());
        }
        let task = self.must_task(&st.task_id)?;
        // collectArtifacts parity: expected artifacts that actually landed on disk.
        let mut artifacts: Vec<(String, FleetArtifactKind, Option<String>)> = Vec::new();
        if let Some(dir) = &task.workspace_dir {
            if let Some(expected) = &st.expected_artifacts {
                for p in expected {
                    if std::path::Path::new(dir).join(p).exists() {
                        artifacts.push((p.clone(), FleetArtifactKind::Other, None));
                    }
                }
            }
        }
        // Change tracking: what this node touched, and whether it collided with a
        // sibling. Recorded before completion so the ledger has it even if the
        // completion settlement itself fails.
        if let (Some(dir), Some(base)) = (task.workspace_dir.as_deref(), st.base_sha.as_deref()) {
            if let Ok(files) = super::workspace::FleetWorkspace::changed_files(std::path::Path::new(dir), base).await {
                if !files.is_empty() {
                    let _ = self.store.append_event(
                        &st.task_id,
                        FleetEventType::FilesChanged,
                        &serde_json::json!({ "subtaskId": st.id, "nodeId": st.node_id, "files": files }),
                    );
                    if let Ok(events) = self.store.list_events(&st.task_id) {
                        let mine: std::collections::HashSet<&String> = files.iter().collect();
                        let mut collisions: Vec<String> = vec![];
                        for event in events.iter().filter(|e| e.event_type == FleetEventType::FilesChanged) {
                            let other_id = event.payload.get("subtaskId").and_then(|v| v.as_str()).unwrap_or("");
                            if other_id == st.id {
                                continue;
                            }
                            if let Some(other) = event.payload.get("files").and_then(|v| v.as_array()) {
                                for path in other.iter().filter_map(|v| v.as_str()) {
                                    if mine.contains(&path.to_string()) {
                                        collisions.push(path.to_string());
                                    }
                                }
                            }
                        }
                        collisions.sort();
                        collisions.dedup();
                        if !collisions.is_empty() {
                            let _ = self.store.append_event(
                                &st.task_id,
                                FleetEventType::ScopeConflict,
                                &serde_json::json!({ "subtaskId": st.id, "files": collisions }),
                            );
                        }
                    }
                }
            }
        }
        self.orchestrator().complete_subtask(subtask_id, outcome_summary, &artifacts).await?;
        // B3 台账纪律观测：完工时 workspace 有无 worklog.md——不惩罚只观测。
        if let Some(dir) = &task.workspace_dir {
            let present = std::path::Path::new(dir).join("worklog.md").exists();
            let _ = self.store.append_event(&st.task_id, FleetEventType::WorklogObserved, &serde_json::json!({ "subtaskId": subtask_id, "present": present }));
        }
        // 全部 done 后编排器停在 review——自动让 Leader 验收一轮；异常不阻断但留痕。
        if self.store.get_task(&st.task_id)?.map(|t| t.status == FleetTaskStatus::Review).unwrap_or(false) {
            if self.run_review(&st.task_id).await.is_err() {
                let _ = self.store.append_event(&st.task_id, FleetEventType::LeaderError, &serde_json::json!({ "stage": "review", "message": "auto-review failed" }));
            }
        }
        Ok(())
    }

    // ---- task lifecycle passthrough ----

    pub async fn pause_task(&self, task_id: &str) -> Result<FleetTask, String> {
        self.orchestrator().pause_task(task_id).await
    }

    pub fn resume_task(&self, task_id: &str) -> Result<FleetTask, String> {
        self.orchestrator().resume_task(task_id)
    }

    pub async fn cancel_task(&self, task_id: &str) -> Result<FleetTask, String> {
        self.orchestrator().cancel_task(task_id).await
    }

    /// Re-run a task: same project, intake and agent scope, fresh ledger and
    /// workspace. The old task stays as the comparison baseline.
    pub fn clone_task(&self, task_id: &str) -> Result<FleetTask, String> {
        let task = self.must_task(task_id)?;
        let title = format!("{}（重跑）", task.title);
        self.orchestrator()
            .create_task(&task.project_id, &title, &task.intake_text, task.agent_ids.clone())
    }

    /// Delete the ledger rows for a task (workspace stays on disk as evidence).
    pub fn delete_task(&self, task_id: &str) -> Result<(), String> {
        self.store.delete_task(task_id)
    }

    /// Human confirms delivery: awaiting-deliverable-approval → done.
    pub fn deliver(&self, task_id: &str) -> Result<FleetTask, String> {
        self.orchestrator().deliver(task_id)
    }

    pub async fn retry_subtask(&self, task_id: &str, subtask_id: &str) -> Result<(), String> {
        self.orchestrator().retry_subtask(task_id, subtask_id).await
    }

    pub async fn skip_subtask(&self, task_id: &str, subtask_id: &str) -> Result<(), String> {
        self.orchestrator().skip_subtask(task_id, subtask_id).await
    }

    /// Test seam: one scheduling round without going through the public drives.
    #[cfg(test)]
    pub async fn crate_tick_for_test(&self, task_id: &str) {
        let _ = self.orchestrator().tick(task_id).await;
    }

    pub async fn recover(&self) -> Result<Vec<String>, String> {
        self.orchestrator().recover().await
    }

    /// Boot sweep: requeue every subtask left `running` by a previous process.
    pub async fn recover_orphans(&self) -> Result<Vec<String>, String> {
        self.orchestrator().recover_orphans().await
    }

    // ---- helpers ----

    fn must_task(&self, task_id: &str) -> Result<FleetTask, String> {
        self.store.get_task(task_id)?.ok_or(format!("fleet task not found: {task_id}"))
    }

    fn record_leader_error(&self, task_id: &str, stage: &str, message: &str) {
        let _ = self.store.append_event(task_id, FleetEventType::LeaderError, &serde_json::json!({ "stage": stage, "message": message.chars().take(300).collect::<String>() }));
    }
}

fn now_ms() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::SystemTime::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub enum ClarifyStepOutcome {
    NoLeader,
    LeaderError(String),
    Questions(String),
    Ready,
}

/// 会诊证据渲染：该 check 节点最近 3 次失败输出（事件流水永续，重启不丢）。
fn render_failure_evidence(store: &FleetStore, task_id: &str, check_subtask_id: &str) -> Result<String, String> {
    let events = store.list_events(task_id)?;
    let failures: Vec<&FleetEvent> = events
        .iter()
        .filter(|e| {
            if e.event_type != FleetEventType::CheckRun {
                return false;
            }
            let p = &e.payload;
            p.get("subtaskId").and_then(|v| v.as_str()) == Some(check_subtask_id) && !p.get("pass").and_then(|v| v.as_bool()).unwrap_or(false)
        })
        .collect();
    let text = failures
        .iter()
        .rev()
        .take(3)
        .rev()
        .enumerate()
        .map(|(i, e)| {
            let tail = e.payload.get("outputTail").and_then(|v| v.as_str()).unwrap_or("（无输出）");
            format!("--- 失败{} ---\n{tail}", i + 1)
        })
        .collect::<Vec<_>>()
        .join("\n");
    Ok(if text.is_empty() { "（无失败输出留证）".into() } else { text })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    struct MockWorkerSurface {
        spawned: Mutex<Vec<String>>,
        aborted: Mutex<Vec<String>>,
        fail_spawn: bool,
    }

    impl MockWorkerSurface {
        fn ok() -> Self {
            Self { spawned: Mutex::new(vec![]), aborted: Mutex::new(vec![]), fail_spawn: false }
        }
        fn failing() -> Self {
            Self { spawned: Mutex::new(vec![]), aborted: Mutex::new(vec![]), fail_spawn: true }
        }
    }

    #[async_trait]
    impl WorkerSurface for MockWorkerSurface {
        async fn spawn(&self, _ctx: &WorkerSpawnContext, _message: &str, _agent_message: &str) -> Result<Option<SpawnedWorker>, String> {
            if self.fail_spawn {
                return Err("provider unavailable".into());
            }
            let id = format!("sess-{}", self.spawned.lock().unwrap().len());
            self.spawned.lock().unwrap().push(id.clone());
            Ok(Some(SpawnedWorker { session_id: id, session_file: None }))
        }
        async fn abort(&self, subtask_id: &str) -> Result<(), String> {
            self.aborted.lock().unwrap().push(subtask_id.to_string());
            Ok(())
        }
    }

    fn test_task(id: &str, status: FleetTaskStatus) -> FleetTask {
        FleetTask {
            id: id.into(),
            project_id: "p1".into(),
            title: "t".into(),
            intake_text: "i".into(),
            clarify_log: vec![],
            understanding: None,
            consent: None,
            budget: None,
            plan: None,
            status,
            workspace_dir: None,
            leader_session_id: None,
            reject_reason: None,
            agent_ids: None,
            archived: false,
            created_at: crate::core::fleet::store::now_ms(),
            updated_at: crate::core::fleet::store::now_ms(),
        }
    }

    fn test_subtask(id: &str, task_id: &str, status: FleetSubtaskStatus) -> FleetSubtask {
        FleetSubtask {
            id: id.into(),
            task_id: task_id.into(),
            node_id: "n1".into(),
            seq: 1,
            kind: FleetSubtaskKind::Agent,
            role: "coder".into(),
            agent_entity_id: None,
            title: "sub".into(),
            brief: "brief".into(),
            deps: vec![],
            expected_artifacts: None,
            check_command: None,
            model_chain: None,
            timeout_minutes: None,
            started_at: None,
            status,
            session_id: None,
            session_file: None,
            dispatch_id: None,
            base_sha: None,
            result_summary: None,
            retry_count: 0,
            rework_count: 0,
            failover_count: 0,
            created_at: crate::core::fleet::store::now_ms(),
            updated_at: crate::core::fleet::store::now_ms(),
        }
    }

    /// A tiny throwaway project dir — the workspace snapshots it, so pointing at
    /// the system temp root would try to copy the whole machine's temp tree.
    fn test_project_dir() -> std::path::PathBuf {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::SystemTime::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("apix-fleet-proj-{nanos}"));
        let _ = std::fs::create_dir_all(&dir);
        let _ = std::fs::write(dir.join("README.md"), "fixture project");
        dir
    }

    fn service_with(surface: Arc<MockWorkerSurface>) -> (Arc<FleetStore>, Arc<FleetService>) {
        let store = Arc::new(FleetStore::open_memory().unwrap());
        let (consult_tx, consult_rx) = mpsc::unbounded_channel();
        let models = Arc::new(std::sync::Mutex::new(crate::core::fleet::models::FleetModels::default()));
        let runtime = Arc::new(std::sync::Mutex::new(crate::core::settings::FleetRuntimeSettings::default()));
        let effects = Arc::new(ServiceEffects {
            resolve_project_dir: Arc::new(|_| Some(test_project_dir())),
            worker_surface: surface,
            consult_tx,
            models: Arc::clone(&models),
            store: Arc::clone(&store),
        });
        let service = Arc::new(FleetService::new(
            Arc::clone(&store),
            effects,
            None,
            consult_rx,
            models,
            runtime,
        ));
        (store, service)
    }

    struct MockLeaderPort {
        clarify_responses: Mutex<Vec<String>>,
        plan_responses: Mutex<Vec<String>>,
        review_responses: Mutex<Vec<String>>,
    }

    #[async_trait]
    impl LeaderModelPort for MockLeaderPort {
        async fn complete(&self, system_prompt: &str, _user_text: &str, _model: Option<&AgentModelRef>) -> Result<String, String> {
            // Route by prompt content — clarify/plan/review prompts are distinguishable.
            if system_prompt.contains("澄清教义") {
                let mut r = self.clarify_responses.lock().unwrap();
                Ok(if r.is_empty() { r#"{"type":"ready","understanding":{"goal":"g","deliverables":["d"],"boundary":"b"}}"#.into() } else { r.remove(0) })
            } else if system_prompt.contains("拆解教义") {
                let mut r = self.plan_responses.lock().unwrap();
                Ok(if r.is_empty() {
                    r#"{"understanding":{"goal":"g","deliverables":["d"],"boundary":"b"},"consent":{"networkEgress":"local","allowedHighRisk":[]},"budget":{},"nodes":[{"id":"a","kind":"agent","role":"coder","title":"t","brief":"b","deps":[]}]}"#.into()
                } else {
                    r.remove(0)
                })
            } else {
                let mut r = self.review_responses.lock().unwrap();
                Ok(if r.is_empty() { r#"{"approved":true,"report":"全部达标"}"#.into() } else { r.remove(0) })
            }
        }
    }

    fn setup() -> (Arc<FleetStore>, Arc<FleetService>) {
        let store = Arc::new(FleetStore::open_memory().unwrap());
        let (consult_tx, consult_rx) = mpsc::unbounded_channel();
        let models = Arc::new(std::sync::Mutex::new(crate::core::fleet::models::FleetModels::default()));
        let runtime = Arc::new(std::sync::Mutex::new(crate::core::settings::FleetRuntimeSettings::default()));
        let effects = Arc::new(ServiceEffects {
            resolve_project_dir: Arc::new(|_| Some(test_project_dir())),
            worker_surface: Arc::new(MockWorkerSurface::ok()),
            consult_tx,
            models: Arc::clone(&models),
            store: Arc::clone(&store),
        });
        let service = Arc::new(FleetService::new(store.clone(), effects, Some(Arc::new(MockLeaderPort {
            clarify_responses: Mutex::new(vec![]),
            plan_responses: Mutex::new(vec![]),
            review_responses: Mutex::new(vec![]),
        })), consult_rx, Arc::clone(&models), Arc::clone(&runtime)));
        (store, service)
    }

    #[tokio::test]
    async fn full_drive_loop_intake_to_awaiting_approval() {
        let (_store, service) = setup();
        let task = service.create_task("p1", "采集任务", "帮我爬站", None).unwrap();
        // User answer drives clarify → mock leader returns ready → auto-plan drafted.
        service.answer_clarify(&task.id, "要全部商品数据").await.unwrap();
        let updated = service.get_task(&task.id).unwrap().unwrap();
        assert_eq!(updated.status, FleetTaskStatus::AwaitingPlanApproval, "ready+plan draft must land in awaiting-plan-approval");
        assert!(updated.plan.is_some());
        assert!(updated.understanding.is_some());
    }

    #[tokio::test]
    async fn questions_loop_appends_leader_turns() {
        let store = Arc::new(FleetStore::open_memory().unwrap());
        let (consult_tx, consult_rx) = mpsc::unbounded_channel();
        let models = Arc::new(std::sync::Mutex::new(crate::core::fleet::models::FleetModels::default()));
        let runtime = Arc::new(std::sync::Mutex::new(crate::core::settings::FleetRuntimeSettings::default()));
        let effects = Arc::new(ServiceEffects {
            resolve_project_dir: Arc::new(|_| Some(test_project_dir())),
            worker_surface: Arc::new(MockWorkerSurface::ok()),
            consult_tx,
            models: Arc::clone(&models),
            store: Arc::clone(&store),
        });
        let leader = MockLeaderPort {
            clarify_responses: Mutex::new(vec![r#"{"type":"questions","questions":["要什么格式","预算多少"]}"#.into()]),
            plan_responses: Mutex::new(vec![]),
            review_responses: Mutex::new(vec![]),
        };
        let service = FleetService::new(store.clone(), effects, Some(Arc::new(leader)), consult_rx, Arc::clone(&models), Arc::clone(&runtime));
        let task = service.create_task("p1", "t", "intake", None).unwrap();
        service.answer_clarify(&task.id, "爬站").await.unwrap();
        let updated = service.get_task(&task.id).unwrap().unwrap();
        // Questions path: stays in clarify, leader turn recorded.
        assert_eq!(updated.status, FleetTaskStatus::Clarify);
        assert!(updated.clarify_log.iter().any(|t| t.role == ClarifyRole::Leader && t.text.contains("要什么格式")));
    }

    #[tokio::test]
    async fn worker_done_settles_with_cost_and_auto_review() {
        let (store, service) = setup();
        let task = service.create_task("p1", "t", "intake", None).unwrap();
        // Manually drive to approved state with a single-node plan.
        service.answer_clarify(&task.id, "需求").await.unwrap();
        let task = service.get_task(&task.id).unwrap().unwrap();
        assert_eq!(task.status, FleetTaskStatus::AwaitingPlanApproval);
        service.approve_plan(&task.id).await.unwrap();

        let subtasks = service.list_subtasks(&task.id).unwrap();
        assert_eq!(subtasks.len(), 1);
        // Worker completes with usage — cost must land and auto-review must trigger.
        service.handle_worker_done(&subtasks[0].id, true, "交付完成", Some((1500, 300, Some("AI-AAA".into())))).await.unwrap();

        let (tokens_in, tokens_out) = store.budget_totals(&task.id).unwrap();
        assert_eq!(tokens_in, 1500);
        assert_eq!(tokens_out, 300);
        // Auto-review approved the task (mock returns approved) → done + playbook captured.
        let final_task = service.get_task(&task.id).unwrap().unwrap();
        assert_eq!(final_task.status, FleetTaskStatus::Done);
        assert!(!store.list_playbooks().unwrap().is_empty(), "approved plan must sediment as playbook");
    }

    #[tokio::test]
    async fn failed_worker_goes_through_retry_chain() {
        let (store, service) = setup();
        let task = service.create_task("p1", "t", "intake", None).unwrap();
        service.answer_clarify(&task.id, "需求").await.unwrap();
        service.approve_plan(&task.id).await.unwrap();
        let subtasks = service.list_subtasks(&task.id).unwrap();

        service.handle_worker_done(&subtasks[0].id, false, "传输错误", None).await.unwrap();
        let reloaded = service.list_subtasks(&task.id).unwrap();
        assert_eq!(reloaded[0].retry_count, 1);
        assert_eq!(reloaded[0].status, FleetSubtaskStatus::Running, "retry requeues and redispatches");
    }


    #[tokio::test]
    async fn cancel_stops_live_workers_and_releases_leases() {
        let surface = Arc::new(MockWorkerSurface::ok());
        let (store, service) = service_with(Arc::clone(&surface));
        store.insert_task(&test_task("t1", FleetTaskStatus::Dispatch)).unwrap();
        store.insert_subtask(&test_subtask("s1", "t1", FleetSubtaskStatus::Running)).unwrap();
        store.acquire_lease("s1", 60_000).unwrap();

        service.cancel_task("t1").await.unwrap();

        assert_eq!(surface.aborted.lock().unwrap().as_slice(), ["s1".to_string()]);
        assert_eq!(store.get_task("t1").unwrap().unwrap().status, FleetTaskStatus::Canceled);
        assert!(store.expired_leases().unwrap().is_empty(), "cancel must release leases");
    }

    #[tokio::test]
    async fn spawn_failure_requeues_instead_of_leaving_running() {
        let surface = Arc::new(MockWorkerSurface::failing());
        let (store, service) = service_with(Arc::clone(&surface));
        store.insert_task(&test_task("t1", FleetTaskStatus::Dispatch)).unwrap();
        store.insert_subtask(&test_subtask("s1", "t1", FleetSubtaskStatus::Queued)).unwrap();

        service.crate_tick_for_test("t1").await;

        let st = store.get_subtask("s1").unwrap().unwrap();
        assert_eq!(st.status, FleetSubtaskStatus::Queued, "failed spawn must not leave the node running");
        assert_eq!(st.retry_count, 1, "failed spawn consumes one retry");
    }

    #[tokio::test]
    async fn resume_returns_to_review_when_all_nodes_terminal() {
        let surface = Arc::new(MockWorkerSurface::ok());
        let (store, service) = service_with(surface);
        store.insert_task(&test_task("t1", FleetTaskStatus::Paused)).unwrap();
        store.insert_subtask(&test_subtask("s1", "t1", FleetSubtaskStatus::Done)).unwrap();

        let resumed = service.resume_task("t1").unwrap();
        assert_eq!(resumed.status, FleetTaskStatus::Review, "pausing during review must resume into review");
    }

    #[tokio::test]
    async fn budget_overrun_pauses_the_task() {
        let surface = Arc::new(MockWorkerSurface::ok());
        let (store, service) = service_with(surface);
        let mut task = test_task("t1", FleetTaskStatus::Dispatch);
        task.budget = Some(FleetBudget { concurrency_cap: None, max_cost_usd: None, max_tokens: Some(10), max_duration_ms: None });
        store.insert_task(&task).unwrap();
        store.insert_subtask(&test_subtask("s1", "t1", FleetSubtaskStatus::Queued)).unwrap();
        store.record_budget("t1", "qoder", 8, 5, 0.0).unwrap();

        service.crate_tick_for_test("t1").await;

        let paused = store.get_task("t1").unwrap().unwrap();
        assert_eq!(paused.status, FleetTaskStatus::Paused);
        assert!(paused.reject_reason.unwrap_or_default().contains("预算"));
    }

    #[test]
    fn team_chain_wins_when_task_matches_the_team() {
        let store = FleetStore::open_memory().unwrap();
        let mut agent = crate::core::fleet::types::FleetAgent {
            id: "a1".into(),
            name: "架构师".into(),
            description: None,
            role: "arch".into(),
            system_prompt: String::new(),
            model_chain: vec![],
            permission_profile: "standard".into(),
            knowledge_dir: String::new(),
            builtin: false,
            stats: Default::default(),
            created_at: 0,
            updated_at: 0,
        };
        agent.model_chain = vec![];
        store.upsert_agent(&agent).unwrap();
        let mut team = crate::core::fleet::types::FleetTeam {
            id: "tm1".into(),
            name: "小队".into(),
            roles: vec!["arch".into()],
            model_chain: vec![AgentModelRef { provider: "AI-VBV".into(), model_id: "x".into(), thinking_level: None }],
            created_at: 0,
            updated_at: 0,
        };
        store.upsert_team(&team).unwrap();
        let mut task = test_task("t1", FleetTaskStatus::Dispatch);
        task.agent_ids = Some(vec!["a1".into()]);
        let models = crate::core::fleet::models::FleetModels::default();
        let chain = resolve_task_chain(&store, &models, &task);
        assert_eq!(chain[0].provider, "AI-VBV", "team chain must beat the task default");
        team.model_chain.clear();
        store.upsert_team(&team).unwrap();
        let fallback = resolve_task_chain(&store, &models, &task);
        assert_ne!(fallback[0].provider, "AI-VBV");
    }

    #[test]
    fn clone_creates_a_fresh_task_with_the_same_intake() {
        let surface = Arc::new(MockWorkerSurface::ok());
        let (_store, service) = service_with(surface);
        let original = service.create_task("p1", "采集", "帮我爬站", None).unwrap();
        let cloned = service.clone_task(&original.id).unwrap();
        assert_ne!(cloned.id, original.id);
        assert_eq!(cloned.intake_text, original.intake_text);
        assert!(cloned.title.contains("重跑"));
        assert_eq!(cloned.status, FleetTaskStatus::Intake);
    }
}
