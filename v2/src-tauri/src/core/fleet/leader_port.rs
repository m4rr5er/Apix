//! core/fleet/leader_port — LeaderModelPort over the pi-host multiplexed harness.
//!
//! Design: ephemeral toolless session per completion — TS used pi CLI print mode
//! (fresh process per call, zero cross-call memory); per-call sessions are the exact
//! semantic match, and at 2-3MB marginal cost inside the shared host they are cheap.
//! A persistent session would accumulate context pollution across independent
//! clarify/plan/review/consult completions — rejected deliberately.
//!
//! Live-verified facts this implementation relies on (verify-live.mjs, 2026-11):
//! - systemPrompt reaches the model through DefaultResourceLoader ONLY after reload()
//!   (host handles this) — verified with the ZEBRA42 marker round-trip
//! - error turns terminate with agent_end too; stopReason "error" on the terminal
//!   assistant message is the discriminator
//! - model selection: "provider/modelId" resolved through pi's own resolveCliModel

use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use async_trait::async_trait;

use crate::core::pihost::{PiHostEvent, PiHostManager};

use super::leader::LeaderModelPort;
use super::types::AgentModelRef;

/// Leader completions draft plans/reviews — large prompts, streamed long answers.
/// 5 minutes mirrors the check-runner ceiling; silence within the turn is normal
/// (long generation) so no inner silence watchdog here, just the outer cap.
const LEADER_COMPLETION_TIMEOUT: Duration = Duration::from_secs(300);

pub struct PihostLeaderPort {
    host: Arc<PiHostManager>,
    /// Leader sessions are toolless — cwd is scaffolding only (pi requires a valid one).
    scratch_cwd: PathBuf,
}

impl PihostLeaderPort {
    pub fn new(host: Arc<PiHostManager>) -> Self {
        Self { host, scratch_cwd: std::env::temp_dir().join("apix-leader-scratch") }
    }

    pub fn with_cwd(host: Arc<PiHostManager>, cwd: PathBuf) -> Self {
        Self { host, scratch_cwd: cwd }
    }
}

#[async_trait]
impl LeaderModelPort for PihostLeaderPort {
    async fn complete(&self, system_prompt: &str, user_text: &str, model: Option<&AgentModelRef>) -> Result<String, String> {
        tokio::fs::create_dir_all(&self.scratch_cwd).await.map_err(|e| format!("leader scratch cwd: {e}"))?;
        let session_id = format!("leader-{}", uuid::Uuid::new_v4());
        let cwd = self.scratch_cwd.to_string_lossy().to_string();
        let model_str = model.map(|m| {
            if m.provider.is_empty() {
                m.model_id.clone()
            } else {
                format!("{}/{}", m.provider, m.model_id)
            }
        });
        // tools: empty vec = toolless completion — the doctrine states "你没有任何工具";
        // declaring it in the spawn makes the physical loadout match the doctrine.
        self.host
            .spawn_session_full(&session_id, &cwd, None, Some(system_prompt), model_str.as_deref(), Some(vec![]), None, false)
            .await
            .map_err(|e| format!("leader spawn failed: {e}"))?;

        // Subscribe BEFORE the prompt — streaming events start immediately.
        let mut rx = self.host.subscribe();
        if let Err(e) = self.host.prompt(&session_id, user_text).await {
            let _ = self.host.destroy_session(&session_id).await;
            return Err(format!("leader prompt rejected: {e}"));
        }

        let sid = session_id.clone();
        let collect = async {
            let mut text = String::new();
            let mut stop_reason: Option<String> = None;
            let mut error_message: Option<String> = None;
            loop {
                // Lagged is NOT fatal: the leader only consumes message_end/agent_end,
                // so skipped streaming updates are noise. The channel floods because pi
                // streams token-level message_update bursts faster than any async consumer
                // drains — worker.rs already treats this identically. Closed remains fatal.
                let event = match rx.recv().await {
                    Ok(e) => e,
                    Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
                    Err(tokio::sync::broadcast::error::RecvError::Closed) => {
                        return Err("leader event channel closed".to_string());
                    }
                };
                let PiHostEvent::SessionEvent { session_id, payload } = event else { continue };
                if session_id != sid {
                    continue;
                }
                let event_type = payload.get("type").and_then(|t| t.as_str()).unwrap_or("");
                if event_type == "message_end" {
                    let message = payload.get("message");
                    if message.and_then(|m| m.get("role")).and_then(|r| r.as_str()) == Some("assistant") {
                        if let Some(content) = message.and_then(|m| m.get("content")).and_then(|c| c.as_array()) {
                            for block in content {
                                if block.get("type").and_then(|t| t.as_str()) == Some("text") {
                                    if let Some(t) = block.get("text").and_then(|t| t.as_str()) {
                                        text.push_str(t);
                                    }
                                }
                            }
                        }
                        if let Some(sr) = message.and_then(|m| m.get("stopReason")).and_then(|s| s.as_str()) {
                            stop_reason = Some(sr.to_string());
                        }
                        if let Some(em) = message.and_then(|m| m.get("errorMessage")).and_then(|s| s.as_str()) {
                            error_message = Some(em.to_string());
                        }
                    }
                } else if event_type == "agent_end" {
                    if stop_reason.as_deref() == Some("error") {
                        return Err(format!("leader model error: {}", error_message.unwrap_or_else(|| "unknown".into())));
                    }
                    return Ok(text);
                }
            }
        };

        let result = tokio::time::timeout(LEADER_COMPLETION_TIMEOUT, collect).await;
        // Session always destroyed — leader completions are one-shot by design,
        // and idle sessions are pure memory rent in the host.
        let _ = self.host.destroy_session(&session_id).await;
        match result {
            Ok(r) => r,
            Err(_) => Err("leader completion timeout (300s)".into()),
        }
    }
}
