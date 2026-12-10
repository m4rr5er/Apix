//! core/fleet/types — full type contract ported from src/shared/types/fleet.ts.
//! Port contract: docs/apix-v2-implementation.md 附录 A.2 — field names kept in
//! TS camelCase via serde renames so SQLite JSON columns stay byte-compatible
//! with migrated fleet.db data.

use serde::{Deserialize, Serialize};

/// Task state machine. awaiting-* states are the explicit "needs a human" signal.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum FleetTaskStatus {
    Intake,
    Clarify,
    Plan,
    AwaitingPlanApproval,
    Dispatch,
    Monitor,
    Review,
    AwaitingDeliverableApproval,
    Done,
    Failed,
    Paused,
    Canceled,
}

/// Subtask states. blocked = deps not ready; rework = rejected by review, awaiting redo.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum FleetSubtaskStatus {
    Queued,
    Blocked,
    Running,
    Done,
    Rework,
    Failed,
    Skipped,
    Consulting,
}

/// agent = worker executes; check = orchestrator runs a command directly (machine verification).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum FleetSubtaskKind {
    Agent,
    Check,
}

/// Worker runtime shape: active = process alive; sleeping = recycled, session file resumable.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum FleetWorkerRuntimeState {
    Active,
    Sleeping,
    Done,
    Failed,
}

/// Work authorization contract: granted once at plan approval, no per-action popups afterwards.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FleetConsent {
    pub network_egress: NetworkEgress,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub proxy_url: Option<String>,
    #[serde(default)]
    pub allowed_high_risk: Vec<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum NetworkEgress {
    Local,
    Proxy,
}

/// Project-level resource constraints (fall back to FleetSettings defaults when unset).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct FleetBudget {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub concurrency_cap: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_cost_usd: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_tokens: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_duration_ms: Option<u64>,
}

/// Global defaults; projects may override.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FleetSettings {
    pub default_concurrency_cap: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default_max_cost_usd: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default_max_tokens: Option<u64>,
    /// true = high-risk actions still need per-action approval (overrides blanket consent).
    pub require_per_action_approval: bool,
    /// Worker idle TTL in ms: recycle process to sleeping after timeout.
    pub worker_idle_ttl_ms: u64,
    /// Transport failures before model-chain failover kicks in.
    pub model_failover_threshold: u32,
    /// Max rework rounds per subtask before escalating to human.
    pub max_rework_rounds: u32,
}

impl Default for FleetSettings {
    fn default() -> Self {
        Self {
            default_concurrency_cap: 3,
            default_max_cost_usd: None,
            default_max_tokens: None,
            require_per_action_approval: false,
            worker_idle_ttl_ms: 300_000,
            model_failover_threshold: 3,
            max_rework_rounds: 3,
        }
    }
}

/// Leader-produced task understanding (converged in clarify stage).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FleetTaskUnderstanding {
    pub goal: String,
    pub deliverables: Vec<String>,
    pub boundary: String,
}

/// DAG node (shared by plan card and ledger).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FleetDagNode {
    /// Unique id within the plan (seq number or short slug), referenced by deps.
    pub id: String,
    pub kind: FleetSubtaskKind,
    /// kind=agent: role id (builtin fleetRoles or user agentProfileId); kind=check: may be "check".
    pub role: String,
    pub title: String,
    /// Dispatch brief: the body of the worker's开工指令 (Leader proposes, human may edit).
    pub brief: String,
    /// Upstream node ids (data dependency: upstream artifacts injected into this node's brief).
    #[serde(default)]
    pub deps: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expected_artifacts: Option<Vec<String>>,
    /// Expected max execution minutes (A6 timeout tiering); long batch tasks declared by Leader.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub timeout_minutes: Option<u32>,
    /// kind=check: command the orchestrator executes (cwd = workspace).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub check_command: Option<String>,
    /// Overrides the role's default model chain (swappable on the plan card).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model_chain_override: Option<Vec<AgentModelRef>>,
    /// Paths this node is allowed to touch. Declared by the leader so parallel
    /// nodes can be checked for overlap instead of silently overwriting each other.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub write_scope: Option<Vec<String>>,
}

/// Plan card = understanding + consent + DAG — the single object the human signs.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FleetPlanCard {
    pub understanding: FleetTaskUnderstanding,
    pub consent: FleetConsent,
    pub budget: FleetBudget,
    pub nodes: Vec<FleetDagNode>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FleetTask {
    pub id: String,
    pub project_id: String,
    pub title: String,
    pub intake_text: String,
    #[serde(default)]
    pub clarify_log: Vec<FleetClarifyTurn>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub understanding: Option<FleetTaskUnderstanding>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub consent: Option<FleetConsent>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub budget: Option<FleetBudget>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub plan: Option<FleetPlanCard>,
    pub status: FleetTaskStatus,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workspace_dir: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub leader_session_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reject_reason: Option<String>,
    /// Team constraint: restricted expert role ids; None/empty = everyone available.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent_ids: Option<Vec<String>>,
    /// Hidden from the board, ledger intact.
    #[serde(default)]
    pub archived: bool,
    pub created_at: u64,
    pub updated_at: u64,
}

/// Clarify image: `data` is base64 for renderer echo; `path` is the materialized absolute
/// path — leader views images via pi's @path reference.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FleetClarifyImage {
    pub data: String,
    pub mime_type: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FleetClarifyTurn {
    pub role: ClarifyRole,
    pub text: String,
    pub ts: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub images: Option<Vec<FleetClarifyImage>>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ClarifyRole {
    Leader,
    User,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FleetSubtask {
    pub id: String,
    pub task_id: String,
    pub node_id: String,
    pub seq: u32,
    pub kind: FleetSubtaskKind,
    pub role: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent_entity_id: Option<String>,
    pub title: String,
    pub brief: String,
    #[serde(default)]
    pub deps: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expected_artifacts: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub check_command: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model_chain: Option<Vec<AgentModelRef>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub timeout_minutes: Option<u32>,
    pub status: FleetSubtaskStatus,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    /// pi session transcript on disk (spawn returns it) — the door to "watch this worker".
    pub session_file: Option<String>,
    /// One attempt of this node. Completion authority is scoped to it: a settle
    /// from an older dispatch can never close the current one (Orca doctrine).
    pub dispatch_id: Option<String>,
    /// Workspace HEAD at spawn: the baseline a node's own diff is measured against.
    pub base_sha: Option<String>,
    /// Last time entering running (F2 duration observability): duration = updated_at - started_at.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub started_at: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub result_summary: Option<String>,
    pub retry_count: u32,
    pub rework_count: u32,
    pub failover_count: u32,
    pub created_at: u64,
    pub updated_at: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum FleetArtifactKind {
    Capture,
    Analysis,
    Script,
    Service,
    Frontend,
    Doc,
    CheckOutput,
    Other,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FleetArtifact {
    pub id: String,
    pub task_id: String,
    pub subtask_id: String,
    /// Workspace-relative path.
    pub path: String,
    pub kind: FleetArtifactKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub summary: Option<String>,
    pub created_at: u64,
}

/// Persistent worker entity: identity + model chain + permission profile + knowledge dir.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FleetAgent {
    pub id: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    pub role: String,
    pub system_prompt: String,
    pub model_chain: Vec<AgentModelRef>,
    pub permission_profile: String,
    pub knowledge_dir: String,
    pub builtin: bool,
    pub stats: FleetAgentStats,
    pub created_at: u64,
    pub updated_at: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct FleetAgentStats {
    pub tasks: u32,
    pub succeeded: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_active_at: Option<u64>,
}

/// Expert team preset: stored in fleet.db teams table — orchestrator-aware, survives machine changes.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FleetTeam {
    pub id: String,
    pub name: String,
    /// Member role ids (FleetAgent.role).
    pub roles: Vec<String>,
    pub created_at: u64,
    pub updated_at: u64,
    /// Team-level model chain: when a task is scoped to exactly this team's
    /// roles, it runs on this chain (overrides the task default).
    #[serde(default)]
    pub model_chain: Vec<AgentModelRef>,
}

/// The event stream is the ONLY cross-party communication surface — all 30 types preserved.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum FleetEventType {
    TaskCreated,
    TaskStatus,
    LeaderMessage,
    ClarifyTurn,
    PlanProposed,
    PlanApproved,
    PlanRejected,
    SubtaskStatus,
    SubtaskArtifact,
    SubtaskRework,
    SubtaskRetry,
    SubtaskFailed,
    CheckRun,
    LeaderConsult,
    LeaderError,
    TaskImpossible,
    ReviewApproved,
    WorkerRecovered,
    ApprovalRequested,
    WorkerSpawned,
    /// Files this node touched (diff against its spawn baseline).
    FilesChanged,
    /// Two nodes touched the same path — the coordination failure the operator
    /// needs to see before it silently overwrites work.
    ScopeConflict,
    WorkerSlept,
    WorkerWoke,
    ModelFailover,
    BudgetWarning,
    TaskDone,
    TaskFailed,
    TaskReopened,
    RiskcontrolConsult,
    SubtaskSkipped,
    WorklogObserved,
    DownstreamStale,
    TaskRosterChanged,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FleetEvent {
    pub id: i64,
    pub task_id: String,
    #[serde(rename = "type")]
    pub event_type: FleetEventType,
    pub payload: serde_json::Value,
    pub ts: u64,
}

/// Check node execution result (recorded by orchestrator, never enters LLM).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FleetCheckResult {
    pub subtask_id: String,
    pub command: String,
    pub exit_code: i32,
    pub stdout_tail: String,
    pub stderr_tail: String,
    pub duration_ms: u64,
}

/// Playbook: distilled from approved plans — Leader references the分工 structure for similar new tasks.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FleetPlaybook {
    pub id: String,
    pub title: String,
    pub goal: String,
    pub intake_summary: String,
    /// Original plan card JSON text (structure evolves with Leader versions; ledger passes through verbatim).
    pub plan_json: String,
    pub created_at: u64,
    pub use_count: u32,
}

/// Why a node failed — the taxonomy self-learning hangs off. Free-text errors
/// cannot be aggregated; these classes can.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum FailureClass {
    /// Worker did more than asked (or reworked unrelated code).
    ScopeCreep,
    /// Claimed done without running the check / without evidence.
    UnverifiedClaim,
    /// Expected artifact never landed on disk.
    MissingArtifact,
    /// Tool/command failure (bash, build, missing dependency).
    ToolError,
    /// Ran out of context or forgot the brief mid-run.
    ContextLoss,
    /// Model output could not be parsed (leader JSON).
    ProtocolError,
    Unknown,
}

impl FailureClass {
    /// Heuristic classifier over the failure text. Deliberately simple: a wrong
    /// guess costs a less-relevant lesson, not a wrong decision.
    pub fn classify(message: &str) -> Self {
        let m = message.to_lowercase();
        if m.contains("协议") || m.contains("json") || m.contains("parse") || m.contains("无法解析") {
            FailureClass::ProtocolError
        } else if m.contains("产物") || m.contains("artifact") || m.contains("未生成") || m.contains("缺少文件") {
            FailureClass::MissingArtifact
        } else if m.contains("越界") || m.contains("超出") || m.contains("scope") {
            FailureClass::ScopeCreep
        } else if m.contains("未验证") || m.contains("没有运行") || m.contains("unverified") {
            FailureClass::UnverifiedClaim
        } else if m.contains("context") || m.contains("上下文") || m.contains("压缩") {
            FailureClass::ContextLoss
        } else if m.contains("command") || m.contains("命令") || m.contains("exit") || m.contains("构建") || m.contains("test") {
            FailureClass::ToolError
        } else {
            FailureClass::Unknown
        }
    }
}

/// Model reference (mirrors src/shared/types/agentProfile.ts AgentModelRef).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AgentModelRef {
    pub provider: String,
    pub model_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thinking_level: Option<String>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn task_status_serializes_kebab_case() {
        assert_eq!(
            serde_json::to_string(&FleetTaskStatus::AwaitingPlanApproval).unwrap(),
            "\"awaiting-plan-approval\""
        );
        assert_eq!(serde_json::to_string(&FleetSubtaskStatus::Rework).unwrap(), "\"rework\"");
    }

    #[test]
    fn event_type_serializes_kebab_case() {
        assert_eq!(serde_json::to_string(&FleetEventType::WorkerSpawned).unwrap(), "\"worker-spawned\"");
        assert_eq!(serde_json::to_string(&FleetEventType::RiskcontrolConsult).unwrap(), "\"riskcontrol-consult\"");
    }

    #[test]
    fn subtask_roundtrip_matches_ts_shape() {
        // Shape mirrors a TS-serialized row — field names must stay camelCase for fleet.db compat.
        let ts_json = r#"{
            "id":"st1","taskId":"t1","nodeId":"n1","seq":1,"kind":"agent","role":"coder",
            "title":"do thing","brief":"instructions","deps":["n0"],"status":"running",
            "retryCount":0,"reworkCount":1,"failoverCount":0,"createdAt":100,"updatedAt":200
        }"#;
        let st: FleetSubtask = serde_json::from_str(ts_json).unwrap();
        assert_eq!(st.task_id, "t1");
        assert_eq!(st.status, FleetSubtaskStatus::Running);
        assert_eq!(st.rework_count, 1);
        let back = serde_json::to_string(&st).unwrap();
        assert!(back.contains("\"taskId\":\"t1\""));
        assert!(back.contains("\"reworkCount\":1"));
        // Optional absent fields must not serialize (matches TS optional semantics).
        assert!(!back.contains("sessionId"));
    }

    #[test]
    fn consent_roundtrip() {
        let consent = FleetConsent {
            network_egress: NetworkEgress::Proxy,
            proxy_url: Some("http://127.0.0.1:7890".into()),
            allowed_high_risk: vec!["install-deps".into()],
        };
        let json = serde_json::to_string(&consent).unwrap();
        assert!(json.contains("\"networkEgress\":\"proxy\""));
        let back: FleetConsent = serde_json::from_str(&json).unwrap();
        assert_eq!(back, consent);
    }

    #[test]
    fn failure_class_classifies_common_messages() {
        assert_eq!(FailureClass::classify("产物未生成：report.md"), FailureClass::MissingArtifact);
        assert_eq!(FailureClass::classify("Leader 输出协议错误：无法解析 JSON"), FailureClass::ProtocolError);
        assert_eq!(FailureClass::classify("command exited with code 1"), FailureClass::ToolError);
        assert_eq!(FailureClass::classify("超出范围改动了无关文件"), FailureClass::ScopeCreep);
        assert_eq!(FailureClass::classify("whatever happened"), FailureClass::Unknown);
    }
}
