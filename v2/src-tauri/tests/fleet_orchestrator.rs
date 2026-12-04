//! Fleet orchestrator integration tests — semantic parity with the TS suite.
//! Each test names the TS behavior it pins down.

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Mutex;

use apix_lib::core::fleet::orchestrator::*;
use apix_lib::core::fleet::store::FleetStore;
use apix_lib::core::fleet::types::*;
use async_trait::async_trait;

fn plan_card(nodes: Vec<FleetDagNode>) -> FleetPlanCard {
    FleetPlanCard {
        understanding: FleetTaskUnderstanding { goal: "g".into(), deliverables: vec!["d".into()], boundary: "b".into() },
        consent: FleetConsent { network_egress: NetworkEgress::Local, proxy_url: None, allowed_high_risk: vec![] },
        budget: FleetBudget::default(),
        nodes,
    }
}

fn agent_node(id: &str, deps: &[&str]) -> FleetDagNode {
    FleetDagNode {
        id: id.into(),
        kind: FleetSubtaskKind::Agent,
        role: "coder".into(),
        title: format!("t-{id}"),
        brief: "brief".into(),
        deps: deps.iter().map(|d| d.to_string()).collect(),
        expected_artifacts: None,
        timeout_minutes: None,
        check_command: None,
        model_chain_override: None,
    }
}

fn check_node(id: &str, deps: &[&str]) -> FleetDagNode {
    FleetDagNode {
        id: id.into(),
        kind: FleetSubtaskKind::Check,
        role: "check".into(),
        title: format!("check-{id}"),
        brief: String::new(),
        deps: deps.iter().map(|d| d.to_string()).collect(),
        expected_artifacts: None,
        timeout_minutes: None,
        check_command: Some("node check.js".into()),
        model_chain_override: None,
    }
}

struct TestEffects {
    spawned: Mutex<Vec<String>>,
    check_results: Mutex<Vec<bool>>,
    check_calls: AtomicUsize,
    consults: AtomicUsize,
    checkpoints: AtomicUsize,
}

impl TestEffects {
    fn new() -> Self {
        Self { spawned: Mutex::new(vec![]), check_results: Mutex::new(vec![]), check_calls: AtomicUsize::new(0), consults: AtomicUsize::new(0), checkpoints: AtomicUsize::new(0) }
    }
    fn with_check_results(results: Vec<bool>) -> Self {
        let fx = Self::new();
        *fx.check_results.lock().unwrap() = results;
        fx
    }
}

#[async_trait]
impl FleetEffects for TestEffects {
    async fn spawn_worker(&self, ctx: SpawnWorkerCtx) -> Result<Option<String>, String> {
        self.spawned.lock().unwrap().push(ctx.subtask.id.clone());
        Ok(Some(format!("session-{}", ctx.subtask.id)))
    }
    async fn run_check(&self, _ctx: RunCheckCtx) -> Result<CheckOutcome, String> {
        self.check_calls.fetch_add(1, Ordering::SeqCst);
        let mut results = self.check_results.lock().unwrap();
        let pass = if results.is_empty() { true } else { results.remove(0) };
        Ok(CheckOutcome { pass, output_tail: "tail-output".into() })
    }
    async fn checkpoint_workspace(&self, _task: &FleetTask, _message: &str) -> Result<(), String> {
        self.checkpoints.fetch_add(1, Ordering::SeqCst);
        Ok(())
    }
    fn consult_leader(&self, _task: &FleetTask, _subtask: &FleetSubtask) {
        self.consults.fetch_add(1, Ordering::SeqCst);
    }
}

fn setup() -> (FleetStore, TestEffects) {
    (FleetStore::open_memory().unwrap(), TestEffects::new())
}

fn orchestrator<'a>(store: &'a FleetStore, fx: &'a TestEffects) -> FleetOrchestrator<'a> {
    FleetOrchestrator::new(store, fx, OrchestratorOptions::default())
}

/// TS parity: 人批准计划后无依赖节点立即 running，有依赖节点 blocked 等 upstream。
#[tokio::test]
async fn approve_dispatches_dep_free_nodes_only() {
    let (store, fx) = setup();
    let orch = orchestrator(&store, &fx);
    let task = orch.create_task("p1", "t", "intake", None).unwrap();
    let plan = plan_card(vec![agent_node("a", &[]), agent_node("b", &["a"])]);
    assert!(orch.propose_plan(&task.id, plan).unwrap().is_ok());
    orch.approve_plan(&task.id).await.unwrap();

    let subs = store.list_subtasks(&task.id).unwrap();
    let a = subs.iter().find(|s| s.node_id == "a").unwrap();
    let b = subs.iter().find(|s| s.node_id == "b").unwrap();
    assert_eq!(a.status, FleetSubtaskStatus::Running);
    assert_eq!(b.status, FleetSubtaskStatus::Blocked);
    assert_eq!(fx.spawned.lock().unwrap().len(), 1);
    // Task transitions dispatch → monitor in the same tick.
    assert_eq!(store.get_task(&task.id).unwrap().unwrap().status, FleetTaskStatus::Monitor);
}

/// TS parity: 全链完工 —— a 完工 unblock b，b 完工触发收官判据翻 review。
#[tokio::test]
async fn full_chain_reaches_review() {
    let (store, fx) = setup();
    let orch = orchestrator(&store, &fx);
    let task = orch.create_task("p1", "t", "intake", None).unwrap();
    orch.propose_plan(&task.id, plan_card(vec![agent_node("a", &[]), agent_node("b", &["a"])])).unwrap().unwrap();
    orch.approve_plan(&task.id).await.unwrap();

    let subs = store.list_subtasks(&task.id).unwrap();
    let a_id = subs.iter().find(|s| s.node_id == "a").unwrap().id.clone();
    orch.complete_subtask(&a_id, "a done", &[]).await.unwrap();

    let subs = store.list_subtasks(&task.id).unwrap();
    let b = subs.iter().find(|s| s.node_id == "b").unwrap();
    assert_eq!(b.status, FleetSubtaskStatus::Running, "b must unblock after a completes");

    orch.complete_subtask(&b.id, "b done", &[]).await.unwrap();
    assert_eq!(store.get_task(&task.id).unwrap().unwrap().status, FleetTaskStatus::Review);
    // Checkpoint happened per completion.
    assert_eq!(fx.checkpoints.load(Ordering::SeqCst), 2);
}

/// TS parity: check 失败 → 上游 done 节点回 rework，check 回 blocked，重做完工后 check 自动重跑。
#[tokio::test]
async fn check_failure_reworks_upstream_and_reruns() {
    let fx = TestEffects::with_check_results(vec![false, true]);
    let store = FleetStore::open_memory().unwrap();
    let orch = orchestrator(&store, &fx);
    let task = orch.create_task("p1", "t", "intake", None).unwrap();
    orch.propose_plan(&task.id, plan_card(vec![agent_node("a", &[]), check_node("c", &["a"])])).unwrap().unwrap();
    orch.approve_plan(&task.id).await.unwrap();

    let subs = store.list_subtasks(&task.id).unwrap();
    let a_id = subs.iter().find(|s| s.node_id == "a").unwrap().id.clone();
    orch.complete_subtask(&a_id, "a done", &[]).await.unwrap();
    // First check run: fails → a reworks, check blocked.
    // Note: tick is a fixed-point loop — the reworked node re-dispatches within the same
    // tick, so its resting state is Running again; the rework evidence lives in the counters.
    let subs = store.list_subtasks(&task.id).unwrap();
    let a = subs.iter().find(|s| s.node_id == "a").unwrap();
    let c = subs.iter().find(|s| s.node_id == "c").unwrap();
    assert_eq!(a.rework_count, 1, "upstream must have cycled through rework");
    assert_eq!(c.status, FleetSubtaskStatus::Blocked, "check returns to blocked");
    assert!(a.result_summary.as_deref().unwrap_or("").contains("返工原因"));

    // Reworked a starts again automatically (rework is schedulable), complete it.
    let subs = store.list_subtasks(&task.id).unwrap();
    let a = subs.iter().find(|s| s.node_id == "a").unwrap();
    assert_eq!(a.status, FleetSubtaskStatus::Running, "reworked node reschedules automatically");
    orch.complete_subtask(&a.id, "a redone", &[]).await.unwrap();

    // Second check run: passes → everything done → review.
    assert_eq!(fx.check_calls.load(Ordering::SeqCst), 2, "check must rerun after upstream redo");
    assert_eq!(store.get_task(&task.id).unwrap().unwrap().status, FleetTaskStatus::Review);
}

/// TS parity: 连续失败达阈值进 consulting，会诊后 applyConsultRework 按新思路回炉。
#[tokio::test]
async fn consecutive_failures_trigger_consult() {
    let fx = TestEffects::with_check_results(vec![false, false, false]);
    let store = FleetStore::open_memory().unwrap();
    let orch = orchestrator(&store, &fx);

    let task = orch.create_task("p1", "t", "intake", None).unwrap();
    orch.propose_plan(&task.id, plan_card(vec![agent_node("a", &[]), check_node("c", &["a"])])).unwrap().unwrap();
    orch.approve_plan(&task.id).await.unwrap();

    // Drive three fail-rework rounds.
    for round in 0..3 {
        let subs = store.list_subtasks(&task.id).unwrap();
        let a = subs.iter().find(|s| s.node_id == "a").unwrap();
        let active = a.status == FleetSubtaskStatus::Running || a.status == FleetSubtaskStatus::Rework;
        assert!(active, "round {round}: a must be active, got {:?}", a.status);
        orch.complete_subtask(&a.id, "done", &[]).await.unwrap();
    }
    let subs = store.list_subtasks(&task.id).unwrap();
    let c = subs.iter().find(|s| s.node_id == "c").unwrap();
    assert_eq!(c.status, FleetSubtaskStatus::Consulting, "3 consecutive failures must consult");
    assert_eq!(fx.consults.load(Ordering::SeqCst), 1);

    // Consult verdict: new approach rework.
    orch.apply_consult_rework(&task.id, "c", "换用新思路").await.unwrap();
    let subs = store.list_subtasks(&task.id).unwrap();
    let a = subs.iter().find(|s| s.node_id == "a").unwrap();
    assert!(a.result_summary.as_deref().unwrap_or("").contains("会诊新思路"));
}

/// TS parity: skip 级联 —— 中止上游，依赖它的未终态下游递归跳过；幸存节点收官翻 review（T3 教训）。
#[tokio::test]
async fn skip_cascades_and_survivors_close() {
    let (store, fx) = setup();
    let orch = orchestrator(&store, &fx);
    let task = orch.create_task("p1", "t", "intake", None).unwrap();
    orch.propose_plan(&task.id, plan_card(vec![agent_node("a", &[]), agent_node("b", &[]), agent_node("c", &["a"])])).unwrap().unwrap();
    orch.approve_plan(&task.id).await.unwrap();

    // Complete b; a is still running.
    let subs = store.list_subtasks(&task.id).unwrap();
    let b_id = subs.iter().find(|s| s.node_id == "b").unwrap().id.clone();
    orch.complete_subtask(&b_id, "b done", &[]).await.unwrap();

    // Skip a → c cascades (can never start); only b survives → task reaches review.
    let subs = store.list_subtasks(&task.id).unwrap();
    let a_id = subs.iter().find(|s| s.node_id == "a").unwrap().id.clone();
    orch.skip_subtask(&task.id, &a_id).await.unwrap();

    let subs = store.list_subtasks(&task.id).unwrap();
    assert_eq!(subs.iter().find(|s| s.node_id == "a").unwrap().status, FleetSubtaskStatus::Skipped);
    assert_eq!(subs.iter().find(|s| s.node_id == "c").unwrap().status, FleetSubtaskStatus::Skipped);
    assert_eq!(
        store.get_task(&task.id).unwrap().unwrap().status,
        FleetTaskStatus::Review,
        "T3 criterion: done+skipped mix must reach review"
    );
}

/// TS parity: failSubtask 重试内重排，超限标 failed；无在途节点任务翻 failed。
#[tokio::test]
async fn fail_subtask_retries_then_fails_task() {
    let (store, fx) = setup();
    let orch = orchestrator(&store, &fx);
    let task = orch.create_task("p1", "t", "intake", None).unwrap();
    orch.propose_plan(&task.id, plan_card(vec![agent_node("a", &[])])).unwrap().unwrap();
    orch.approve_plan(&task.id).await.unwrap();

    for round in 1..=3 {
        let subs = store.list_subtasks(&task.id).unwrap();
        let a = subs.iter().find(|s| s.node_id == "a").unwrap();
        assert_eq!(a.status, FleetSubtaskStatus::Running, "round {round}");
        orch.fail_subtask(&a.id, "transport boom").await.unwrap();
    }
    let subs = store.list_subtasks(&task.id).unwrap();
    let a = subs.iter().find(|s| s.node_id == "a").unwrap();
    assert_eq!(a.status, FleetSubtaskStatus::Failed, "retries exhausted at maxRetry=2 → 3rd failure terminal");
    assert_eq!(a.retry_count, 2);
    assert_eq!(store.get_task(&task.id).unwrap().unwrap().status, FleetTaskStatus::Failed);
}

/// TS parity: recover 回收 lease 过期的 running 节点重排，consulting 回 blocked。
#[tokio::test]
async fn recover_recycles_expired_leases() {
    let (store, fx) = setup();
    let orch = orchestrator(&store, &fx);
    let task = orch.create_task("p1", "t", "intake", None).unwrap();
    orch.propose_plan(&task.id, plan_card(vec![agent_node("a", &[])])).unwrap().unwrap();
    orch.approve_plan(&task.id).await.unwrap();

    // Force-expire the lease: release the fresh one, then acquire with zero ttl
    // (a zero-ttl lease is instantly expired — expiry judged by stored ttl).
    let subs = store.list_subtasks(&task.id).unwrap();
    let a = subs.iter().find(|s| s.node_id == "a").unwrap();
    store.release_lease(&a.id).unwrap();
    store.acquire_lease(&a.id, 0).unwrap();

    let recovered = orch.recover().await.unwrap();
    assert_eq!(recovered.len(), 1);
    // Recovered node requeues then immediately re-dispatches (fixed-point tick in recover).
    let subs = store.list_subtasks(&task.id).unwrap();
    let a = subs.iter().find(|s| s.node_id == "a").unwrap();
    assert_eq!(a.status, FleetSubtaskStatus::Running, "recovered node re-dispatches in the recovery tick");
    // worker-recovered event in the stream.
    let events = store.list_events(&task.id).unwrap();
    assert!(events.iter().any(|e| e.event_type == FleetEventType::WorkerRecovered));
}

/// TS parity: 并发上限——cap=1 时第二节点保持 queued。
#[tokio::test]
async fn concurrency_cap_respected() {
    let (store, fx) = setup();
    let orch = FleetOrchestrator::new(&store, &fx, OrchestratorOptions { concurrency_per_task: Some(1), ..Default::default() });
    let task = orch.create_task("p1", "t", "intake", None).unwrap();
    orch.propose_plan(&task.id, plan_card(vec![agent_node("a", &[]), agent_node("b", &[])])).unwrap().unwrap();
    orch.approve_plan(&task.id).await.unwrap();

    let running = store.list_subtasks(&task.id).unwrap().into_iter().filter(|s| s.status == FleetSubtaskStatus::Running).count();
    assert_eq!(running, 1, "cap=1 must serialize parallel branches");
}

/// TS parity: upstreamArtifactsFor —— 下游开工注入上游产物路径。
#[tokio::test]
async fn upstream_artifacts_injected_into_spawn() {
    struct CaptureFx(Mutex<Vec<Vec<String>>>);
    #[async_trait]
    impl FleetEffects for CaptureFx {
        async fn spawn_worker(&self, ctx: SpawnWorkerCtx) -> Result<Option<String>, String> {
            self.0.lock().unwrap().push(ctx.upstream_artifacts.clone());
            Ok(Some("s".into()))
        }
    }
    let store = FleetStore::open_memory().unwrap();
    let fx = CaptureFx(Mutex::new(vec![]));
    let orch = FleetOrchestrator::new(&store, &fx, OrchestratorOptions::default());
    let task = orch.create_task("p1", "t", "intake", None).unwrap();
    orch.propose_plan(&task.id, plan_card(vec![agent_node("a", &[]), agent_node("b", &["a"])])).unwrap().unwrap();
    orch.approve_plan(&task.id).await.unwrap();

    let subs = store.list_subtasks(&task.id).unwrap();
    let a_id = subs.iter().find(|s| s.node_id == "a").unwrap().id.clone();
    orch.complete_subtask(&a_id, "done", &[("out/capture.json".to_string(), FleetArtifactKind::Capture, None)]).await.unwrap();

    let calls = fx.0.lock().unwrap();
    assert_eq!(calls.len(), 2);
    assert_eq!(calls[1], vec!["out/capture.json".to_string()], "b's spawn must carry a's artifact paths");
}

/// TS parity: 终态任务 reopen 续作回 clarify；reviewApprove 自动收官 done。
#[tokio::test]
async fn reopen_and_review_approve() {
    let (store, fx) = setup();
    let orch = orchestrator(&store, &fx);
    let task = orch.create_task("p1", "t", "intake", None).unwrap();
    orch.propose_plan(&task.id, plan_card(vec![agent_node("a", &[])])).unwrap().unwrap();
    orch.approve_plan(&task.id).await.unwrap();
    let subs = store.list_subtasks(&task.id).unwrap();
    orch.complete_subtask(&subs[0].id, "done", &[]).await.unwrap();

    let reviewed = orch.review_approve(&task.id, "report").unwrap();
    assert_eq!(reviewed.status, FleetTaskStatus::Done);

    let reopened = orch.reopen_for_continuation(&task.id).unwrap();
    assert_eq!(reopened.status, FleetTaskStatus::Clarify);
    let events = store.list_events(&task.id).unwrap();
    assert!(events.iter().any(|e| e.event_type == FleetEventType::TaskReopened));
}

/// TS parity: 结构校验失败计划回喂 issues，任务停 clarify。
#[tokio::test]
async fn invalid_plan_returns_issues() {
    let (store, fx) = setup();
    let orch = orchestrator(&store, &fx);
    let task = orch.create_task("p1", "t", "intake", None).unwrap();
    // Cyclic plan.
    let mut plan = plan_card(vec![agent_node("a", &["b"]), agent_node("b", &["a"])]);
    let result = orch.propose_plan(&task.id, plan.clone()).unwrap();
    assert!(result.is_err());
    assert_eq!(store.get_task(&task.id).unwrap().unwrap().status, FleetTaskStatus::Intake);
    // Fix and propose again.
    plan.nodes[0].deps = vec![];
    plan.nodes[1].deps = vec!["a".into()];
    assert!(orch.propose_plan(&task.id, plan).unwrap().is_ok());
}
