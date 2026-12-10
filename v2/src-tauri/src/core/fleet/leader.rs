//! core/fleet/leader — Leader runtime: wraps the three structured judgment types
//! (clarify/plan/review) into model-port calls. Faithful port of FleetLeaderRuntime.ts.
//! The port only promises "systemPrompt+userText → text" — underneath may be a pi-host
//! session or a one-shot completion. Output contracts live in leader_prompt.rs;
//! parse failures / structural mismatches raise LeaderProtocolError, fed back for retry upstream.

use async_trait::async_trait;

use super::leader_prompt::*;
use super::types::*;

/// Model port abstraction — in v2 backed by pi-host sessions.
#[async_trait]
pub trait LeaderModelPort: Send + Sync {
    async fn complete(&self, system_prompt: &str, user_text: &str, model: Option<&AgentModelRef>) -> Result<String, String>;
}

#[derive(Debug)]
pub struct LeaderProtocolError {
    pub message: String,
    pub raw: String,
}

impl std::fmt::Display for LeaderProtocolError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}", self.message)
    }
}

fn protocol_error(message: impl Into<String>, raw: &str) -> LeaderProtocolError {
    LeaderProtocolError { message: message.into(), raw: raw.to_string() }
}

/// JSON extraction tolerant of ```json fences and prefix/suffix noise.
pub fn parse_leader_json(text: &str) -> Result<serde_json::Value, LeaderProtocolError> {
    let body = extract_fenced(text).unwrap_or(text);
    let start = body.find('{');
    let end = body.rfind('}');
    let (Some(start), Some(end)) = (start, end) else {
        return Err(protocol_error("Leader 输出不含 JSON 对象", text));
    };
    if end <= start {
        return Err(protocol_error("Leader 输出不含 JSON 对象", text));
    }
    serde_json::from_str(&body[start..=end]).map_err(|e| protocol_error(format!("Leader JSON 解析失败：{e}"), text))
}

fn extract_fenced(text: &str) -> Option<&str> {
    // ```json ... ``` or ``` ... ``` — first fence pair wins.
    let open = text.find("```")?;
    let after_open = &text[open + 3..];
    // Skip optional language tag on the same line.
    let body_start = after_open.find('\n').map(|i| i + 1).unwrap_or(0);
    let body = &after_open[body_start..];
    let close = body.find("```")?;
    Some(&body[..close])
}

#[derive(Debug, Clone, PartialEq)]
pub enum LeaderClarifyResult {
    Questions(Vec<String>),
    Ready(FleetTaskUnderstanding),
}

#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub enum LeaderReviewResult {
    Approved { report: String },
    Rework { rework_nodes: Vec<String>, reason: String },
    Impossible { evidence: String },
}

#[derive(Debug, Clone, PartialEq)]
pub enum LeaderConsultResult {
    Rework { instructions: String },
    Impossible { evidence: String },
}

const MAX_PROMPT_CHARS: usize = 32_000;

fn clip(s: &str) -> String {
    if s.chars().count() > MAX_PROMPT_CHARS {
        format!("{}\n…(截断)", s.chars().take(MAX_PROMPT_CHARS).collect::<String>())
    } else {
        s.to_string()
    }
}

fn is_understanding(v: &serde_json::Value) -> bool {
    v.get("goal").and_then(|g| g.as_str()).map(|g| !g.trim().is_empty()).unwrap_or(false)
        && v.get("deliverables").and_then(|d| d.as_array()).is_some()
        && v.get("boundary").and_then(|b| b.as_str()).is_some()
}

/// clarify parse — pure, unit-testable.
pub fn parse_clarify(raw: &str) -> Result<LeaderClarifyResult, LeaderProtocolError> {
    let parsed = parse_leader_json(raw)?;
    if parsed.get("type").and_then(|t| t.as_str()) == Some("ready") {
        if let Some(u) = parsed.get("understanding") {
            if is_understanding(u) {
                let understanding: FleetTaskUnderstanding =
                    serde_json::from_value(u.clone()).map_err(|e| protocol_error(format!("understanding 结构不符：{e}"), raw))?;
                return Ok(LeaderClarifyResult::Ready(understanding));
            }
        }
    }
    if parsed.get("type").and_then(|t| t.as_str()) == Some("questions") {
        let questions: Vec<String> = parsed
            .get("questions")
            .and_then(|q| q.as_array())
            .map(|arr| arr.iter().filter_map(|q| q.as_str()).filter(|q| !q.trim().is_empty()).map(|q| q.to_string()).take(3).collect())
            .unwrap_or_default();
        if !questions.is_empty() {
            return Ok(LeaderClarifyResult::Questions(questions));
        }
    }
    Err(protocol_error("Leader clarify 输出既不是 questions 也不是合法 ready", raw))
}

/// review parse — reworkNodes must be real nodeIds from the ledger; fabricated entries
/// get filtered here. The error text doubles as retry feedback — it must carry executable
/// correction info: valid node id list + the role-uuid/node-id confusion called out.
/// (T4 field lesson: the Leader mistook role uuids for node ids; a vague "invalid" feedback
/// made it repeat the same mistake three times.)
pub fn parse_review(raw: &str, subtasks: &[FleetSubtask]) -> Result<LeaderReviewResult, LeaderProtocolError> {
    let parsed = parse_leader_json(raw)?;
    if parsed.get("approved").and_then(|a| a.as_bool()) == Some(true) {
        let report = parsed.get("report").and_then(|r| r.as_str()).filter(|r| !r.trim().is_empty()).unwrap_or("验收通过");
        return Ok(LeaderReviewResult::Approved { report: report.to_string() });
    }
    if parsed.get("verdict").and_then(|v| v.as_str()) == Some("impossible") {
        let evidence = parsed.get("evidence").and_then(|e| e.as_str()).map(|e| e.trim()).unwrap_or("");
        if evidence.is_empty() {
            return Err(protocol_error("Leader review impossible 但未给出 evidence", raw));
        }
        return Ok(LeaderReviewResult::Impossible { evidence: evidence.to_string() });
    }
    let known: std::collections::HashSet<&str> = subtasks.iter().map(|s| s.node_id.as_str()).collect();
    let given: Vec<&str> = parsed
        .get("reworkNodes")
        .and_then(|n| n.as_array())
        .map(|arr| arr.iter().filter_map(|n| n.as_str()).collect())
        .unwrap_or_default();
    let rework_nodes: Vec<String> = given.iter().filter(|n| known.contains(**n)).map(|n| n.to_string()).collect();
    if rework_nodes.is_empty() {
        let hint = if !given.is_empty() { format!("你给的 {} 不是节点 id（疑似角色 uuid）——", given.join(", ")) } else { String::new() };
        return Err(protocol_error(
            format!("{hint}reworkNodes 必须填节点 id，有效值只有：{}", known.into_iter().collect::<Vec<_>>().join(", ")),
            raw,
        ));
    }
    let reason = parsed.get("reason").and_then(|r| r.as_str()).filter(|r| !r.trim().is_empty()).unwrap_or("未达标");
    Ok(LeaderReviewResult::Rework { rework_nodes, reason: reason.to_string() })
}

/// consult parse — evidence/instructions mandatory, anti-empty-talk.
pub fn parse_consult(raw: &str) -> Result<LeaderConsultResult, LeaderProtocolError> {
    let parsed = parse_leader_json(raw)?;
    if parsed.get("decision").and_then(|d| d.as_str()) == Some("impossible") {
        let evidence = parsed.get("evidence").and_then(|e| e.as_str()).map(|e| e.trim()).unwrap_or("");
        if evidence.is_empty() {
            return Err(protocol_error("Leader consult impossible 但未给出 evidence", raw));
        }
        return Ok(LeaderConsultResult::Impossible { evidence: evidence.to_string() });
    }
    let instructions = parsed.get("instructions").and_then(|i| i.as_str()).map(|i| i.trim()).unwrap_or("");
    if parsed.get("decision").and_then(|d| d.as_str()) == Some("rework") && !instructions.is_empty() {
        return Ok(LeaderConsultResult::Rework { instructions: instructions.to_string() });
    }
    Err(protocol_error("Leader consult 输出既不是合法 rework 也不是合法 impossible", raw))
}

/// plan parse — structural legitimacy is double-checked downstream by orchestrator.propose_plan.
pub fn parse_plan(raw: &str) -> Result<FleetPlanCard, LeaderProtocolError> {
    let parsed = parse_leader_json(raw)?;
    if parsed.get("nodes").and_then(|n| n.as_array()).is_none() {
        return Err(protocol_error("Leader plan 输出缺少 nodes 数组", raw));
    }
    serde_json::from_value(parsed).map_err(|e| protocol_error(format!("plan 结构不符：{e}"), raw))
}

pub struct LeaderRuntime<'a> {
    model: &'a dyn LeaderModelPort,
    model_ref: Option<AgentModelRef>,
    heavy_model_ref: Option<AgentModelRef>,
    /// Ordered failover chain — empty means "run the single configured slot".
    chain: Vec<AgentModelRef>,
    /// Optional ledger: when present, every model switch lands as a ModelFailover
    /// event so the operator can see it in the task timeline.
    store: Option<&'a super::store::FleetStore>,
    task_id: Option<String>,
}

impl<'a> LeaderRuntime<'a> {
    pub fn new(model: &'a dyn LeaderModelPort, model_ref: Option<AgentModelRef>, heavy_model_ref: Option<AgentModelRef>) -> Self {
        Self { model, model_ref, heavy_model_ref, chain: vec![], store: None, task_id: None }
    }

    pub fn with_store(mut self, store: &'a super::store::FleetStore, task_id: &str) -> Self {
        self.store = Some(store);
        self.task_id = Some(task_id.to_string());
        self
    }

    /// Operator-configured chain (index 0 preferred). When set it overrides the
    /// light/heavy slot split — a chain is already an ordered preference, and
    /// failover needs the whole list, not one slot.
    pub fn with_chain(mut self, chain: Vec<AgentModelRef>) -> Self {
        self.chain = chain;
        self
    }

    /// A8 staged models: clarify is light work (questioning) on model_ref; plan/review/consult
    /// are heavy work (DAG reasoning / evidence verdicts) on heavy_model_ref (falling back to
    /// model_ref) — heavy work on a light model is a quality problem, light work on a heavy
    /// model is a cost problem. An operator chain supersedes both slots.
    fn candidates(&self, heavy: bool) -> Vec<AgentModelRef> {
        if !self.chain.is_empty() {
            return self.chain.clone();
        }
        self.resolve_model(heavy).cloned().into_iter().collect()
    }

    fn resolve_model(&self, heavy: bool) -> Option<&AgentModelRef> {
        if heavy {
            self.heavy_model_ref.as_ref().or(self.model_ref.as_ref())
        } else {
            self.model_ref.as_ref()
        }
    }

    /// Failover doctrine (operator choice A): a model gets three strikes before
    /// the next chain entry takes over. One flaky timeout must not swap the
    /// model mid-task — that changes style and burns the operator's trust — but
    /// a dead provider must not wedge the whole task either.
    const MODEL_STRIKES: u32 = 3;

    /// Protocol-error auto-retry: models occasionally emit bad JSON (truncation / trailing
    /// commas / mixed explanations) and that shouldn't bother the user — feed the parse error
    /// back verbatim, at most 3 attempts; only then raise upstream (real case: qoder output
    /// truncated at 3321 chars).
    async fn call_with_retry<T>(
        &self,
        system_prompt: &str,
        user_text: &str,
        parse: impl Fn(&str) -> Result<T, LeaderProtocolError>,
        heavy: bool,
    ) -> Result<T, String> {
        let mut text = user_text.to_string();
        let candidates = self.candidates(heavy);
        if candidates.is_empty() {
            let mut last_err: Option<LeaderProtocolError> = None;
            for _attempt in 1..=Self::MODEL_STRIKES {
                let raw = self.model.complete(system_prompt, &text, None).await?;
                match parse(&raw) {
                    Ok(result) => return Ok(result),
                    Err(err) => {
                        text = format!(
                            "{user_text}\n\n【协议错误】你上一次的输出无法解析（{}）。严格只输出一个合法 JSON 对象：不要 markdown 围栏、不要解释文字、不要省略号、不要尾逗号。",
                            err.message
                        );
                        last_err = Some(err);
                    }
                }
            }
            return Err(last_err.map(|e| e.message).unwrap_or_else(|| "Leader 输出协议错误".into()));
        }

        let mut trail: Vec<String> = Vec::new();
        let mut last_err: Option<String> = None;
        for (index, candidate) in candidates.iter().enumerate() {
            let label = format!("{}/{}", candidate.provider, candidate.model_id);
            for _attempt in 1..=Self::MODEL_STRIKES {
                match self.model.complete(system_prompt, &text, Some(candidate)).await {
                    Ok(raw) => match parse(&raw) {
                        Ok(result) => return Ok(result),
                        Err(err) => {
                            text = format!(
                                "{user_text}\n\n【协议错误】你上一次的输出无法解析（{}）。严格只输出一个合法 JSON 对象：不要 markdown 围栏、不要解释文字、不要省略号、不要尾逗号。",
                                err.message
                            );
                            last_err = Some(err.message);
                        }
                    },
                    Err(err) => {
                        // transport failure — a strike against this model, not a protocol retry
                        eprintln!("[fleet] leader model {label} strike: {err}");
                        last_err = Some(err);
                    }
                }
            }
            trail.push(label.clone());
            if let Some(next) = candidates.get(index + 1) {
                eprintln!(
                    "[fleet] model failover: {label} failed {}x → {}/{}",
                    Self::MODEL_STRIKES,
                    next.provider,
                    next.model_id
                );
                if let (Some(store), Some(task_id)) = (self.store, self.task_id.as_deref()) {
                    let _ = store.append_event(
                        task_id,
                        FleetEventType::ModelFailover,
                        &serde_json::json!({
                            "from": label,
                            "to": format!("{}/{}", next.provider, next.model_id),
                            "strikes": Self::MODEL_STRIKES,
                            "lastError": last_err,
                        }),
                    );
                }
            }
        }
        Err(format!(
            "全部模型均失败（{}）：{}",
            trail.join(" → "),
            last_err.unwrap_or_else(|| "Leader 输出协议错误".into())
        ))
    }

    /// clarify — questioning or ready understanding.
    /// Runs on the heavy model slot: the clarify doctrine (requirement judgment / exemption
    /// verdicts / assumption bans) is the highest-leverage judgment in the chain — a wrong
    /// direction costs orders of magnitude more than extra questioning rounds. Light models
    /// love the "specs clear, zero questions" exemption shortcut (T0 evidence).
    pub async fn clarify(&self, task: &FleetTask, persona: Option<&str>) -> Result<LeaderClarifyResult, String> {
        let prompt = clip(&build_clarify_prompt(task, persona));
        self.call_with_retry(&prompt, "请输出下一轮 JSON。", parse_clarify, true).await
    }

    pub async fn draft_plan(
        &self,
        task: &FleetTask,
        roles: &[RoleInfo],
        playbooks: &[FleetPlaybook],
        lessons: &[String],
        persona: Option<&str>,
    ) -> Result<FleetPlanCard, String> {
        let prompt = clip(&build_plan_prompt(task, roles, playbooks, lessons, persona));
        self.call_with_retry(&prompt, "请输出计划卡 JSON。", parse_plan, true).await
    }

    pub async fn review(
        &self,
        task: &FleetTask,
        subtasks: &[FleetSubtask],
        artifacts: &[FleetArtifact],
        evidence_text: &str,
        check_runs_text: &str,
        persona: Option<&str>,
    ) -> Result<LeaderReviewResult, String> {
        let prompt = clip(&build_review_prompt(task, subtasks, artifacts, evidence_text, check_runs_text, persona));
        let subs = subtasks.to_vec();
        self.call_with_retry(&prompt, "请输出验收 JSON。", move |raw| parse_review(raw, &subs), true).await
    }

    pub async fn consult(&self, task: &FleetTask, check_node: &FleetSubtask, failures_text: &str, persona: Option<&str>) -> Result<LeaderConsultResult, String> {
        let prompt = clip(&build_consult_prompt(task, check_node, failures_text, persona));
        self.call_with_retry(&prompt, "请输出会诊 JSON。", parse_consult, true).await
    }

    /// Generic structured one-shot completion (shared protocol retry / model resolution):
    /// non-Leader-persona structured judgments like risk-control consults go here.
    pub async fn complete_structured<T>(
        &self,
        system_prompt: &str,
        user_text: &str,
        parse: impl Fn(&str) -> Result<T, LeaderProtocolError>,
    ) -> Result<T, String> {
        self.call_with_retry(system_prompt, user_text, parse, true).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    #[test]
    fn json_extraction_handles_fences_and_noise() {
        assert!(parse_leader_json(r#"{"a":1}"#).is_ok());
        assert!(parse_leader_json("```json\n{\"a\":1}\n```").is_ok());
        assert!(parse_leader_json("好的，以下是结果：\n```\n{\"a\":1}\n```\n希望对你有帮助").is_ok());
        assert!(parse_leader_json("没有JSON").is_err());
    }

    #[test]
    fn clarify_parses_questions_and_ready() {
        let q = parse_clarify(r#"{"type":"questions","questions":["q1","q2"]}"#).unwrap();
        assert_eq!(q, LeaderClarifyResult::Questions(vec!["q1".into(), "q2".into()]));

        let r = parse_clarify(r#"{"type":"ready","understanding":{"goal":"g","deliverables":["d"],"boundary":"b"}}"#).unwrap();
        assert!(matches!(r, LeaderClarifyResult::Ready(_)));

        // Empty questions array is invalid.
        assert!(parse_clarify(r#"{"type":"questions","questions":[]}"#).is_err());
        // Ready with empty goal is invalid.
        assert!(parse_clarify(r#"{"type":"ready","understanding":{"goal":"","deliverables":[],"boundary":"b"}}"#).is_err());
    }

    #[test]
    fn review_rework_nodes_validated_against_ledger() {
        let subtasks = vec![FleetSubtask {
            id: "s1".into(),
            task_id: "t".into(),
            node_id: "collect".into(),
            seq: 0,
            kind: FleetSubtaskKind::Agent,
            role: "scout".into(),
            agent_entity_id: None,
            title: "".into(),
            brief: "".into(),
            deps: vec![],
            expected_artifacts: None,
            check_command: None,
            model_chain: None,
            timeout_minutes: None,
            started_at: None,
            status: FleetSubtaskStatus::Done,
            session_id: None,
            session_file: None,
            dispatch_id: None,
            base_sha: None,
            result_summary: None,
            retry_count: 0,
            rework_count: 0,
            failover_count: 0,
            created_at: 0,
            updated_at: 0,
        }];
        // Valid node id passes.
        let ok = parse_review(r#"{"approved":false,"verdict":"rework","reworkNodes":["collect"],"reason":"r"}"#, &subtasks).unwrap();
        assert!(matches!(ok, LeaderReviewResult::Rework { .. }));

        // T4 lesson: role uuid instead of node id → protocol error with executable hint.
        let err = parse_review(r#"{"approved":false,"verdict":"rework","reworkNodes":["uuid-abc-123"],"reason":"r"}"#, &subtasks).unwrap_err();
        assert!(err.message.contains("疑似角色 uuid"));
        assert!(err.message.contains("collect"), "error must list valid node ids");

        // Impossible requires evidence.
        assert!(parse_review(r#"{"approved":false,"verdict":"impossible","evidence":""}"#, &subtasks).is_err());
        let imp = parse_review(r#"{"approved":false,"verdict":"impossible","evidence":"接口不存在"}"#, &subtasks).unwrap();
        assert!(matches!(imp, LeaderReviewResult::Impossible { .. }));
    }

    #[test]
    fn consult_requires_substance() {
        assert!(parse_consult(r#"{"decision":"rework","instructions":"换数据源"}"#).is_ok());
        assert!(parse_consult(r#"{"decision":"rework","instructions":""}"#).is_err());
        assert!(parse_consult(r#"{"decision":"impossible","evidence":"权限硬阻断"}"#).is_ok());
        assert!(parse_consult(r#"{"decision":"impossible"}"#).is_err());
    }

    struct MockPort {
        responses: Mutex<Vec<String>>,
        calls: Mutex<usize>,
    }

    #[async_trait]
    impl LeaderModelPort for MockPort {
        async fn complete(&self, _system_prompt: &str, _user_text: &str, _model: Option<&AgentModelRef>) -> Result<String, String> {
            let mut calls = self.calls.lock().unwrap();
            *calls += 1;
            let mut responses = self.responses.lock().unwrap();
            if responses.is_empty() {
                return Ok(r#"{"type":"questions","questions":["default"]}"#.into());
            }
            Ok(responses.remove(0))
        }
    }

    fn sample_task() -> FleetTask {
        FleetTask {
            id: "t1".into(),
            project_id: "p1".into(),
            title: "t".into(),
            intake_text: "intake".into(),
            clarify_log: vec![],
            understanding: None,
            consent: None,
            budget: None,
            plan: None,
            status: FleetTaskStatus::Clarify,
            workspace_dir: None,
            leader_session_id: None,
            reject_reason: None,
            agent_ids: None,
            archived: false,
            created_at: 0,
            updated_at: 0,
        }
    }

    #[tokio::test]
    async fn protocol_error_retries_with_feedback() {
        let port = MockPort {
            responses: Mutex::new(vec![
                "这不是JSON".into(),
                r#"{"type":"questions","questions":["恢复了吗"]}"#.into(),
            ]),
            calls: Mutex::new(0),
        };
        let runtime = LeaderRuntime::new(&port, None, None);
        let result = runtime.clarify(&sample_task(), None).await.unwrap();
        assert!(matches!(result, LeaderClarifyResult::Questions(_)));
        assert_eq!(*port.calls.lock().unwrap(), 2, "bad JSON must trigger retry");
    }

    #[tokio::test]
    async fn three_failures_raise() {
        let port = MockPort {
            responses: Mutex::new(vec!["坏1".into(), "坏2".into(), "坏3".into()]),
            calls: Mutex::new(0),
        };
        let runtime = LeaderRuntime::new(&port, None, None);
        let result = runtime.clarify(&sample_task(), None).await;
        assert!(result.is_err());
        assert_eq!(*port.calls.lock().unwrap(), 3, "exactly 3 attempts");
    }
}
