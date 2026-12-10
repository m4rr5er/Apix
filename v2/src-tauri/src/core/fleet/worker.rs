//! core/fleet/worker — worker runtime: lands the orchestrator's spawn effect onto real
//! pi-host sessions (docs/fleet-plan.md §7). v2 redesign: instead of Electron's
//! catalog-draft + SessionRuntimeCoordinator, workers are pi-host multiplexed sessions
//! with per-session system prompts. The lifecycle semantics (silence/hardcap dual
//! timeout, heartbeat lease renewal, usage snapshot capture) are faithful ports.

use super::types::*;

pub const DEFAULT_TURN_TIMEOUT_MS: u64 = 15 * 60 * 1000;

pub struct WorkerSpawnContext {
    pub task: FleetTask,
    pub subtask: FleetSubtask,
    pub agent: Option<FleetAgent>,
    /// Delivered artifacts of upstream dependency nodes (workspace-relative paths), injected into the brief.
    pub upstream_artifacts: Vec<String>,
    /// Upstream conclusions (title: summary) — context the worker would otherwise re-derive.
    pub upstream_notes: Vec<String>,
}

/// Terminal outcome of a worker run — mirrors TS WorkerOutcome.
#[derive(Debug, Clone)]
pub struct WorkerOutcome {
    pub ok: bool,
    pub summary: String,
    pub usage: Option<WorkerUsage>,
}

#[derive(Debug, Clone)]
pub struct WorkerUsage {
    pub tokens_in: Option<u64>,
    pub tokens_out: Option<u64>,
    pub provider: Option<String>,
}

/// 工蚁开工指令：角色 + brief + 工作目录 + 上游产物 + 授权约束。
/// Direct port of TS buildWorkerPrompt — the (message, agentMessage) split:
/// message is the short visible user-line, agentMessage the full instruction body.
pub fn build_worker_prompt(ctx: &WorkerSpawnContext) -> (String, String) {
    let WorkerSpawnContext { task, subtask, agent, upstream_artifacts, .. } = ctx;
    let agent_name = agent.as_ref().map(|a| a.name.clone()).unwrap_or_else(|| subtask.role.clone());
    let mut lines: Vec<String> = vec![
        format!("你是一支 AI 工作团队里的「{agent_name}」专家，只做你分内的子任务，不越界、不等待追问。"),
        String::new(),
        format!("【子任务】{}", subtask.title),
        format!("【派工指令】{}", subtask.brief),
        format!("【任务背景】{}", task.understanding.as_ref().map(|u| u.goal.clone()).unwrap_or_else(|| task.title.clone())),
        format!("【工作目录】{} —— 所有产物写到此目录内，路径相对该目录。", task.workspace_dir.as_deref().unwrap_or("（未初始化）")),
    ];
    if !upstream_artifacts.is_empty() {
        lines.push("【上游交付的产物】".into());
        for p in upstream_artifacts {
            lines.push(format!("- {p}"));
        }
    }
    if !ctx.upstream_notes.is_empty() {
        lines.push("【上游结论】".into());
        for note in &ctx.upstream_notes {
            lines.push(format!("- {note}"));
        }
    }
    if let Some(understanding) = &task.understanding {
        if !understanding.deliverables.is_empty() {
            lines.push(format!("【交付物】{}", understanding.deliverables.join("、")));
        }
        if !understanding.boundary.trim().is_empty() {
            lines.push(format!("【边界】{}", understanding.boundary.trim()));
        }
    }
    if let Some(expected) = &subtask.expected_artifacts {
        if !expected.is_empty() {
            lines.push("【本节点预期产物】".into());
            for p in expected {
                lines.push(format!("- {p}"));
            }
        }
    }
    if let Some(consent) = &task.consent {
        let egress = match consent.network_egress {
            NetworkEgress::Proxy => format!("代理 {}", consent.proxy_url.as_deref().unwrap_or("未提供")),
            NetworkEgress::Local => "本机直连".into(),
        };
        let high_risk = if consent.allowed_high_risk.is_empty() { "未授权任何高危动作".into() } else { consent.allowed_high_risk.join(",") };
        lines.push(format!("【授权】网络出站={egress}；高危动作={high_risk}"));
    }
    if let Some(agent) = agent {
        if !agent.system_prompt.trim().is_empty() {
            lines.push(String::new());
            lines.push("【你的角色设定】".into());
            lines.push(agent.system_prompt.trim().to_string());
        }
    }
    if subtask.result_summary.as_deref().map(|s| s.starts_with("返工原因")).unwrap_or(false) {
        lines.push(String::new());
        lines.push(format!("【注意】本子任务曾被验收打回：{}——先修正这点再交付。", subtask.result_summary.as_deref().unwrap_or("")));
    }
    lines.push(String::new());
    lines.push("完成后：把产物写进工作目录，并在最后一条消息里列出「产物路径 + 一句话说明」。".into());
    lines.push("交接：在工作目录写 handoff.md（本次结论 / 对外接口或数据结构 / 未决问题），供下游节点直接读取。".into());
    let message = format!("{}：{}", subtask.title, subtask.brief);
    (message, lines.join("\n"))
}

/// v2 completion detection over pi-host session events.
/// TS relied on Electron runtime state machine (running/idle/error/closed); pi SDK events
/// carry the equivalent signals in their own taxonomy. Port mapping:
/// - turn start evidence: `agent_start` / first tool execution event
/// - completion: `agent_end` (agent loop settling after a turn)
/// - failure: event payload carrying error / session shutdown prematurely
/// Every event is a heartbeat (silence-timer reset + lease renewal).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WorkerEventSignal {
    Heartbeat,
    TurnStarted,
    Completed,
    Failed,
}

pub fn classify_pi_event(payload: &serde_json::Value) -> WorkerEventSignal {
    let event_type = payload.get("type").and_then(|t| t.as_str()).unwrap_or("");
    match event_type {
        "agent_start" | "turn_start" => WorkerEventSignal::TurnStarted,
        "agent_end" => WorkerEventSignal::Completed,
        _ => {
            // Error-bearing events are failures; everything else is liveness.
            if payload.get("error").is_some() && (event_type.contains("error") || event_type.contains("shutdown")) {
                WorkerEventSignal::Failed
            } else {
                WorkerEventSignal::Heartbeat
            }
        }
    }
}

/// Worker tracker state machine — mirrors the TS tracker semantics without timers
/// (timers live in the service layer's async runtime; this is the pure logic core).
pub struct WorkerTracker {
    pub session_id: String,
    pub task_id: String,
    pub subtask_id: String,
    pub turn_started: bool,
    pub done: bool,
    pub tokens_in: Option<u64>,
    pub tokens_out: Option<u64>,
    pub provider: Option<String>,
    /// Terminal assistant message state — live-verified 2026-11: `agent_end` fires on
    /// ERROR turns too (e.g. provider 402), so completion detection must inspect the
    /// terminal message's stopReason/errorMessage rather than treating agent_end as success.
    pub last_stop_reason: Option<String>,
    pub last_error_message: Option<String>,
}

impl WorkerTracker {
    pub fn new(session_id: &str, task_id: &str, subtask_id: &str) -> Self {
        Self {
            session_id: session_id.into(),
            task_id: task_id.into(),
            subtask_id: subtask_id.into(),
            turn_started: false,
            done: false,
            tokens_in: None,
            tokens_out: None,
            provider: None,
            last_stop_reason: None,
            last_error_message: None,
        }
    }

    /// Feed a pi session event. Returns the terminal outcome when the event completes
    /// the worker run, None while still in flight.
    /// 终态判定（TS parity）：running 证据 + 回落 idle/agent_end = 交付；error = 失败。
    pub fn observe(&mut self, payload: &serde_json::Value) -> Option<WorkerOutcome> {
        if self.done {
            return None;
        }
        // Token/usage capture — live-verified shape: usage/provider/stopReason all ride
        // on payload.message (the assistant message object), NOT on the payload top level.
        // Not captured it's thrown away (the only data source for cost accounting).
        let message = payload.get("message");
        if let Some(usage) = message.and_then(|m| m.get("usage")).or_else(|| payload.get("usage")) {
            if let Some(t) = usage.get("input").and_then(|v| v.as_u64()) {
                self.tokens_in = Some(t);
            }
            if let Some(t) = usage.get("output").and_then(|v| v.as_u64()) {
                self.tokens_out = Some(t);
            }
        }
        let provider = message.and_then(|m| m.get("provider")).and_then(|p| p.as_str()).or_else(|| payload.get("provider").and_then(|p| p.as_str()));
        if let Some(provider) = provider {
            if !provider.is_empty() {
                self.provider = Some(provider.to_string());
            }
        }
        // Terminal assistant message state — agent_end alone is not success evidence.
        if payload.get("type").and_then(|t| t.as_str()) == Some("message_end") {
            if let Some(m) = message {
                if m.get("role").and_then(|r| r.as_str()) == Some("assistant") {
                    if let Some(sr) = m.get("stopReason").and_then(|s| s.as_str()) {
                        self.last_stop_reason = Some(sr.to_string());
                    }
                    if let Some(em) = m.get("errorMessage").and_then(|s| s.as_str()) {
                        self.last_error_message = Some(em.to_string());
                    }
                }
            }
        }
        match classify_pi_event(payload) {
            WorkerEventSignal::TurnStarted => {
                self.turn_started = true;
                None
            }
            WorkerEventSignal::Completed if self.turn_started => {
                // Live-verified 2026-11: error turns (provider 402/429/network) ALSO terminate
                // with agent_end — stopReason "error" on the terminal assistant message is the
                // discriminator. Treating those as delivery would hallucinate success.
                if self.last_stop_reason.as_deref() == Some("error") {
                    let detail = self.last_error_message.clone().unwrap_or_else(|| "模型调用错误".into());
                    let summary = format!("工蚁回合模型错误：{}", detail.chars().take(200).collect::<String>());
                    return Some(self.finish(WorkerOutcome { ok: false, summary, usage: None }));
                }
                Some(self.finish(WorkerOutcome { ok: true, summary: "工蚁回合完成".into(), usage: None }))
            }
            WorkerEventSignal::Failed => {
                let error = payload.get("error").and_then(|e| e.as_str()).unwrap_or("工蚁运行错误");
                Some(self.finish(WorkerOutcome { ok: false, summary: error.to_string(), usage: None }))
            }
            _ => None,
        }
    }

    /// Timeout execution — silence (no activity = stuck) or hardcap (anti-perpetual-motion).
    pub fn timeout_outcome(&mut self, silence: bool, silence_ms: u64) -> Option<WorkerOutcome> {
        if self.done {
            return None;
        }
        let summary = if silence {
            format!("工蚁回合静默超时（{} 分钟无任何活动，判定卡死，进程已终止）", silence_ms / 60000)
        } else {
            "工蚁回合超最长执行时间（进程已终止；若任务确实需要更长时间，请在计划卡声明 timeoutMinutes）".to_string()
        };
        Some(self.finish(WorkerOutcome { ok: false, summary, usage: None }))
    }

    fn finish(&mut self, mut outcome: WorkerOutcome) -> WorkerOutcome {
        self.done = true;
        // 终态用量快照随 outcome 回流——成功失败都落账，失败/超时的 token 也是成本。
        if outcome.usage.is_none() && (self.tokens_in.is_some() || self.tokens_out.is_some() || self.provider.is_some()) {
            outcome.usage = Some(WorkerUsage { tokens_in: self.tokens_in, tokens_out: self.tokens_out, provider: self.provider.clone() });
        }
        outcome
    }
}

/// 静默超时 vs 硬上限的换算（A6 双保险）：计划卡声明 timeoutMinutes 则提档，缺省 8×静默（默认 2h）。
pub fn hard_cap_ms(timeout_minutes: Option<u32>, silence_ms: u64) -> u64 {
    match timeout_minutes {
        Some(mins) => mins as u64 * 60_000,
        None => silence_ms * 8,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ctx() -> WorkerSpawnContext {
        WorkerSpawnContext {
            upstream_notes: vec![],
            task: FleetTask {
                id: "t1".into(),
                project_id: "p1".into(),
                title: "采集任务".into(),
                intake_text: "intake".into(),
                clarify_log: vec![],
                understanding: Some(FleetTaskUnderstanding { goal: "爬取数据".into(), deliverables: vec![], boundary: "".into() }),
                consent: Some(FleetConsent { network_egress: NetworkEgress::Proxy, proxy_url: Some("http://127.0.0.1:7890".into()), allowed_high_risk: vec!["install-deps".into()] }),
                budget: None,
                plan: None,
                status: FleetTaskStatus::Monitor,
                workspace_dir: Some("C:\\work\\ws1".into()),
                leader_session_id: None,
                reject_reason: None,
                agent_ids: None,
                archived: false,
                created_at: 0,
                updated_at: 0,
            },
            subtask: FleetSubtask {
                id: "st1".into(),
                task_id: "t1".into(),
                node_id: "collect".into(),
                seq: 0,
                kind: FleetSubtaskKind::Agent,
                role: "scout".into(),
                agent_entity_id: None,
                title: "采集数据".into(),
                brief: "抓取页面".into(),
                deps: vec!["prep".into()],
                expected_artifacts: Some(vec!["out/data.json".into()]),
                check_command: None,
                model_chain: None,
                timeout_minutes: None,
                started_at: None,
                status: FleetSubtaskStatus::Running,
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
            },
            agent: Some(FleetAgent {
                id: "a1".into(),
                name: "采集专家".into(),
                description: None,
                role: "scout".into(),
                system_prompt: "你是采集专家，精通反爬。".into(),
                model_chain: vec![],
                permission_profile: "default".into(),
                knowledge_dir: "".into(),
                builtin: false,
                stats: FleetAgentStats::default(),
                created_at: 0,
                updated_at: 0,
            }),
            upstream_artifacts: vec!["out/urls.json".into()],
        }
    }

    #[test]
    fn worker_prompt_assembles_all_sections() {
        let (message, agent_message) = build_worker_prompt(&ctx());
        assert_eq!(message, "采集数据：抓取页面");
        assert!(agent_message.contains("「采集专家」专家"));
        assert!(agent_message.contains("【派工指令】抓取页面"));
        assert!(agent_message.contains("【任务背景】爬取数据"));
        assert!(agent_message.contains("C:\\work\\ws1"));
        assert!(agent_message.contains("- out/urls.json"), "upstream artifacts injected");
        assert!(agent_message.contains("- out/data.json"), "expected artifacts listed");
        assert!(agent_message.contains("代理 http://127.0.0.1:7890"));
        assert!(agent_message.contains("install-deps"));
        assert!(agent_message.contains("你是采集专家，精通反爬。"));
        assert!(agent_message.contains("产物路径 + 一句话说明"));
    }

    #[test]
    fn rework_notice_appears_when_rejected() {
        let mut c = ctx();
        c.subtask.result_summary = Some("返工原因：数据缺字段".into());
        let (_, agent_message) = build_worker_prompt(&c);
        assert!(agent_message.contains("曾被验收打回"));
        assert!(agent_message.contains("数据缺字段"));
    }

    /// Live-verified regression (2026-11, verify-live.mjs): provider error turns — e.g.
    /// deepseek 402 insufficient balance — terminate with turn_end + agent_end exactly
    /// like successful turns. The terminal assistant message carries stopReason "error"
    /// and errorMessage; agent_end alone must never count as delivery.
    #[test]
    fn error_turn_agent_end_is_failure_not_delivery() {
        let mut tracker = WorkerTracker::new("sess1", "t1", "st1");
        tracker.observe(&serde_json::json!({"type": "turn_start"}));
        // System/user message_end events don't affect the verdict.
        tracker.observe(&serde_json::json!({"type": "message_end", "message": {"role": "system", "content": ""}}));
        // Error terminal assistant message — the live 402 shape.
        tracker.observe(&serde_json::json!({
            "type": "message_end",
            "message": {
                "role": "assistant", "content": [],
                "provider": "deepseek", "model": "deepseek-v4-pro",
                "usage": {"input": 0, "output": 0, "totalTokens": 0},
                "stopReason": "error",
                "errorMessage": "402: Insufficient Balance"
            }
        }));
        let outcome = tracker.observe(&serde_json::json!({"type": "agent_end"})).expect("must terminate");
        assert!(!outcome.ok, "error turn must not settle as delivery");
        assert!(outcome.summary.contains("Insufficient Balance"), "error detail must surface: {}", outcome.summary);
    }

    /// Usage/provider extraction reads the live payload.message shape (not payload top level).
    #[test]
    fn usage_extracts_from_message_object() {
        let mut tracker = WorkerTracker::new("sess1", "t1", "st1");
        tracker.observe(&serde_json::json!({"type": "turn_start"}));
        tracker.observe(&serde_json::json!({
            "type": "message_end",
            "message": {
                "role": "assistant", "content": [{"type": "text", "text": "done"}],
                "provider": "qoder",
                "usage": {"input": 1500, "output": 300, "totalTokens": 1800},
                "stopReason": "stop"
            }
        }));
        let outcome = tracker.observe(&serde_json::json!({"type": "agent_end"})).expect("must complete");
        assert!(outcome.ok);
        let usage = outcome.usage.expect("usage must be captured");
        assert_eq!(usage.tokens_in, Some(1500));
        assert_eq!(usage.tokens_out, Some(300));
        assert_eq!(usage.provider.as_deref(), Some("qoder"));
    }

    #[test]
    fn tracker_completion_flow() {
        let mut tracker = WorkerTracker::new("sess1", "t1", "st1");
        // agent_end before any turn start is not completion.
        assert!(tracker.observe(&serde_json::json!({"type": "agent_end"})).is_none());
        // Turn start then agent_end = delivery.
        assert!(tracker.observe(&serde_json::json!({"type": "turn_start"})).is_none());
        let outcome = tracker.observe(&serde_json::json!({"type": "agent_end"})).expect("must complete");
        assert!(outcome.ok);
        assert!(tracker.done);
        // Further events no-op.
        assert!(tracker.observe(&serde_json::json!({"type": "agent_end"})).is_none());
    }

    #[test]
    fn tracker_captures_usage_into_outcome() {
        let mut tracker = WorkerTracker::new("sess1", "t1", "st1");
        tracker.observe(&serde_json::json!({"type": "turn_start", "usage": {"input": 1000, "output": 200}, "provider": "AI-AAA"}));
        let outcome = tracker.observe(&serde_json::json!({"type": "agent_end"})).unwrap();
        let usage = outcome.usage.expect("usage snapshot must ride the outcome");
        assert_eq!(usage.tokens_in, Some(1000));
        assert_eq!(usage.tokens_out, Some(200));
        assert_eq!(usage.provider.as_deref(), Some("AI-AAA"));
    }

    #[test]
    fn timeout_outcomes_carry_guidance() {
        let mut tracker = WorkerTracker::new("sess1", "t1", "st1");
        let outcome = tracker.timeout_outcome(true, 900_000).unwrap();
        assert!(!outcome.ok);
        assert!(outcome.summary.contains("15 分钟"));

        let mut tracker2 = WorkerTracker::new("sess2", "t1", "st2");
        let outcome2 = tracker2.timeout_outcome(false, 900_000).unwrap();
        assert!(outcome2.summary.contains("timeoutMinutes"));
    }

    #[test]
    fn hard_cap_calculation() {
        assert_eq!(hard_cap_ms(Some(30), 900_000), 30 * 60_000);
        assert_eq!(hard_cap_ms(None, 900_000), 900_000 * 8);
    }

    #[test]
    fn event_classification() {
        assert_eq!(classify_pi_event(&serde_json::json!({"type": "agent_start"})), WorkerEventSignal::TurnStarted);
        assert_eq!(classify_pi_event(&serde_json::json!({"type": "agent_end"})), WorkerEventSignal::Completed);
        assert_eq!(classify_pi_event(&serde_json::json!({"type": "message_update"})), WorkerEventSignal::Heartbeat);
        assert_eq!(
            classify_pi_event(&serde_json::json!({"type": "session_error", "error": "boom"})),
            WorkerEventSignal::Failed
        );
    }
}
