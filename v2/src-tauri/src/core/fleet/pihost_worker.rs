//! core/fleet/pihost_worker — concrete WorkerSurface over the pi-host multiplexed harness.
//! This is where the harness dividend pays out: leader and workers are lightweight sessions
//! in ONE host process (2-3MB marginal each) instead of independent processes (35-76MB each).
//!
//! Supervision design: scanner-based timeout enforcement — a single periodic scan checks
//! silence/hardcap expiries across all trackers. Semantically equivalent to per-tracker
//! timers (TS) but robust against timer-management drift; every pi event refreshes
//! last_activity (heartbeat = liveness evidence, batch collectors survive on it).

use std::collections::HashMap;
use std::sync::Arc;
use std::time::{Duration, Instant};

use async_trait::async_trait;
use tokio::sync::{mpsc, Mutex};

use crate::core::pihost::{PiHostEvent, PiHostManager};

use super::service::WorkerSurface;
use super::worker::{hard_cap_ms, WorkerOutcome, WorkerSpawnContext, WorkerTracker, DEFAULT_TURN_TIMEOUT_MS};

/// Terminal worker event — shell layer feeds these into FleetService::handle_worker_done.
#[derive(Debug, Clone)]
pub struct WorkerDoneEvent {
    pub subtask_id: String,
    /// Which attempt produced this outcome — stale dispatches are ignored.
    pub dispatch_id: Option<String>,
    pub ok: bool,
    pub summary: String,
    /// (tokens_in, tokens_out, provider) — cost accounting payload.
    pub usage: Option<(u64, u64, Option<String>)>,
}

struct SupervisedTracker {
    tracker: WorkerTracker,
    dispatch_id: Option<String>,
    last_activity: Instant,
    started: Instant,
    hard_cap: Duration,
}

pub struct PihostWorkerSurface {
    host: Arc<PiHostManager>,
    trackers: Arc<Mutex<HashMap<String, SupervisedTracker>>>,
    done_tx: mpsc::UnboundedSender<WorkerDoneEvent>,
    silence_ms: u64,
    /// Where `security-policy.json` lives — workers are pinned to a constrained
    /// level per session, and the pin must be removed when the session dies.
    user_data_dir: std::path::PathBuf,
    /// Live guardrails (worker security level) — read at spawn time.
    runtime: Arc<std::sync::Mutex<crate::core::settings::FleetRuntimeSettings>>,
    /// Ledger for worker-side model failover events.
    store: Arc<super::store::FleetStore>,
}

impl PihostWorkerSurface {
    /// Construct + spawn the supervision tasks (event router + timeout scanner).
    /// `done_tx` is the shell-owned channel — worker completions flow there for settlement.
    pub fn start(
        host: Arc<PiHostManager>,
        done_tx: mpsc::UnboundedSender<WorkerDoneEvent>,
        user_data_dir: std::path::PathBuf,
        runtime: Arc<std::sync::Mutex<crate::core::settings::FleetRuntimeSettings>>,
        store: Arc<super::store::FleetStore>,
    ) -> Arc<Self> {
        Self::start_with_silence(host, done_tx, user_data_dir, runtime, store, DEFAULT_TURN_TIMEOUT_MS)
    }

    pub fn start_with_silence(
        host: Arc<PiHostManager>,
        done_tx: mpsc::UnboundedSender<WorkerDoneEvent>,
        user_data_dir: std::path::PathBuf,
        runtime: Arc<std::sync::Mutex<crate::core::settings::FleetRuntimeSettings>>,
        store: Arc<super::store::FleetStore>,
        silence_ms: u64,
    ) -> Arc<Self> {
        let surface = Arc::new(Self { host, trackers: Arc::new(Mutex::new(HashMap::new())), done_tx, silence_ms, user_data_dir, runtime, store });
        surface.spawn_event_router();
        surface.spawn_timeout_scanner();
        surface
    }

    /// Event router: every pi session event routes to its tracker — heartbeat refresh,
    /// completion detection, usage capture. Terminal events settle + destroy the session.
    fn spawn_event_router(self: &Arc<Self>) {
        let surface = Arc::clone(self);
        let mut rx = self.host.subscribe();
        tokio::spawn(async move {
            loop {
                let event = match rx.recv().await {
                    Ok(e) => e,
                    Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
                    Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
                };
                let PiHostEvent::SessionEvent { session_id, payload } = event else { continue };
                let mut trackers = surface.trackers.lock().await;
                let Some(entry) = trackers.get_mut(&session_id) else { continue };
                entry.last_activity = Instant::now();
                if let Some(outcome) = entry.tracker.observe(&payload) {
                    let subtask_id = entry.tracker.subtask_id.clone();
                    let dispatch = entry.dispatch_id.clone();
                    trackers.remove(&session_id);
                    drop(trackers);
                    surface.settle(session_id.clone(), subtask_id, dispatch, outcome).await;
                }
            }
        });
    }

    /// Timeout scanner: single periodic pass over all trackers.
    /// silence = no activity within window (stuck verdict); hardcap = anti-perpetual-motion ceiling.
    fn spawn_timeout_scanner(self: &Arc<Self>) {
        let surface = Arc::clone(self);
        tokio::spawn(async move {
            let mut interval = tokio::time::interval(Duration::from_secs(5));
            loop {
                interval.tick().await;
                let now = Instant::now();
                let mut expired: Vec<(String, String, Option<String>, bool, u64)> = vec![]; // (session_id, subtask_id, dispatch, is_silence, silence_ms)
                {
                    let trackers = surface.trackers.lock().await;
                    for (session_id, entry) in trackers.iter() {
                        if entry.tracker.done {
                            continue;
                        }
                        if now.duration_since(entry.last_activity) > Duration::from_millis(surface.silence_ms) {
                            expired.push((session_id.clone(), entry.tracker.subtask_id.clone(), entry.dispatch_id.clone(), true, surface.silence_ms));
                        } else if now.duration_since(entry.started) > entry.hard_cap {
                            expired.push((session_id.clone(), entry.tracker.subtask_id.clone(), entry.dispatch_id.clone(), false, surface.silence_ms));
                        }
                    }
                }
                for (session_id, _subtask_id, dispatch_id, is_silence, silence) in expired {
                    let outcome = {
                        let mut trackers = surface.trackers.lock().await;
                        let Some(entry) = trackers.get_mut(&session_id) else { continue };
                        entry.tracker.timeout_outcome(is_silence, silence).map(|o| (o, entry.tracker.subtask_id.clone()))
                    };
                    if let Some((outcome, subtask_id)) = outcome {
                        // 处决在途会话止血 token 燃烧——abort 失败不阻塞终态判定（TS parity）。
                        let _ = surface.host.abort(&session_id).await.ok();
                        let mut trackers = surface.trackers.lock().await;
                        trackers.remove(&session_id);
                        drop(trackers);
                        surface.settle(session_id, subtask_id, dispatch_id, outcome).await;
                    }
                }
            }
        });
    }

    /// Settlement: emit the done event + destroy the session (memory self-discipline).
    async fn settle(&self, session_id: String, subtask_id: String, dispatch_id: Option<String>, outcome: WorkerOutcome) {
        let usage = outcome.usage.as_ref().map(|u| (u.tokens_in.unwrap_or(0), u.tokens_out.unwrap_or(0), u.provider.clone()));
        let _ = self.done_tx.send(WorkerDoneEvent { subtask_id, dispatch_id, ok: outcome.ok, summary: outcome.summary.clone(), usage });
        let _ = self.host.destroy_session(&session_id).await.ok();
        let _ = super::policy::clear_session_level(&self.user_data_dir, &session_id);
    }
}

#[async_trait]
impl WorkerSurface for PihostWorkerSurface {
    /// Spawn: pi-host session with the full brief as system prompt (role setting survives
    /// compaction — key v2 design decision), short message as the first user prompt.
    async fn spawn(&self, ctx: &WorkerSpawnContext, message: &str, agent_message: &str) -> Result<Option<super::service::SpawnedWorker>, String> {
        let Some(workspace) = ctx.task.workspace_dir.clone() else {
            return Err("worker spawn requires initialized workspace".into());
        };
        // tools: None = pi default loadout — workers do real filesystem work, unlike
        // the toolless leader. Model resolution follows fleet doctrine: the subtask's
        // resolved chain (stamped by the service from the operator config) is an
        // ordered preference list, and a provider that refuses the session is a
        // failover trigger — the node keeps working instead of wedging.
        let mut chain: Vec<(String, String, Option<String>)> = ctx
            .subtask
            .model_chain
            .clone()
            .unwrap_or_default()
            .into_iter()
            .map(|m| (m.provider, m.model_id, m.thinking_level))
            .collect();
        if chain.is_empty() {
            chain.push(("qoder".to_string(), "DeepSeek-Flash".to_string(), None));
        }
        // Security level: an explicitly strict agent profile wins, otherwise the
        // operator's fleet level (default `fleet-worker`: workspace-only writes,
        // dangerous bash denied instead of prompting). Unattended workers must
        // never inherit the interactive "standard" level.
        let level = {
            let runtime = self.runtime.lock().map(|r| r.clone()).unwrap_or_default();
            let profile = ctx.agent.as_ref().map(|a| a.permission_profile.trim().to_string()).unwrap_or_default();
            if profile == "strict" || profile == super::policy::WORKER_LEVEL_ID {
                profile
            } else {
                runtime.worker_security_level
            }
        };
        let mut session_id = String::new();
        let mut session_file: Option<String> = None;
        let mut last_err = String::new();
        for (index, (provider, model_id, thinking_level)) in chain.iter().enumerate() {
            // fresh id per attempt: a half-spawned session must never collide with the retry
            let candidate_id = format!("fw-{}", uuid::Uuid::new_v4());
            let model = format!("{provider}/{model_id}");
            if let Err(err) = super::policy::set_session_level(&self.user_data_dir, &candidate_id, &level) {
                eprintln!("[fleet] worker security level pin failed: {err}");
            }
            match self
                .host
                .spawn_session_full(
                    &candidate_id,
                    &workspace,
                    None,
                    Some(agent_message),
                    Some(model.as_str()),
                    None,
                    thinking_level.as_deref(),
                    true,
                )
                .await
            {
                Ok(response) => {
                    session_file = response
                        .get("sessionFile")
                        .and_then(|v| v.as_str())
                        .map(str::to_string);
                    session_id = candidate_id;
                    break;
                }
                Err(err) => {
                    eprintln!("[fleet] worker spawn on {model} failed: {err}");
                    let _ = super::policy::clear_session_level(&self.user_data_dir, &candidate_id);
                    last_err = err;
                    if let Some((next_provider, next_model, _)) = chain.get(index + 1) {
                        eprintln!("[fleet] model failover: worker {model} → {next_provider}/{next_model}");
                        let _ = self.store.append_event(
                            &ctx.task.id,
                            super::types::FleetEventType::ModelFailover,
                            &serde_json::json!({
                                "from": model,
                                "to": format!("{next_provider}/{next_model}"),
                                "stage": "worker-spawn",
                                "lastError": last_err,
                            }),
                        );
                    }
                }
            }
        }
        if session_id.is_empty() {
            return Err(format!("worker dispatch failed on every model in the chain: {last_err}"));
        }
        // Register tracker BEFORE the first prompt — events may arrive immediately.
        let hard_cap = Duration::from_millis(hard_cap_ms(ctx.subtask.timeout_minutes, self.silence_ms));
        {
            let mut trackers = self.trackers.lock().await;
            trackers.insert(
                session_id.clone(),
                SupervisedTracker {
                    tracker: WorkerTracker::new(&session_id, &ctx.task.id, &ctx.subtask.id),
                    dispatch_id: ctx.subtask.dispatch_id.clone(),
                    last_activity: Instant::now(),
                    started: Instant::now(),
                    hard_cap,
                },
            );
        }
        if let Err(e) = self.host.prompt(&session_id, message).await {
            let mut trackers = self.trackers.lock().await;
            trackers.remove(&session_id);
            let _ = self.host.destroy_session(&session_id).await;
            let _ = super::policy::clear_session_level(&self.user_data_dir, &session_id);
            return Err(format!("worker dispatch rejected: {e}"));
        }
        Ok(Some(super::service::SpawnedWorker { session_id, session_file }))
    }

    /// A10 manual stop: abort the in-flight session. Terminal settlement rides the normal
    /// flow — the subtask is already skipped so retry chains no-op naturally (TS parity).
    async fn abort(&self, subtask_id: &str) -> Result<(), String> {
        let session_id = {
            let trackers = self.trackers.lock().await;
            trackers.iter().find(|(_, e)| e.tracker.subtask_id == subtask_id).map(|(sid, _)| sid.clone())
        };
        if let Some(sid) = session_id {
            let _ = self.host.abort(&sid).await;
            let mut trackers = self.trackers.lock().await;
            trackers.remove(&sid);
            let _ = self.host.destroy_session(&sid).await;
            let _ = super::policy::clear_session_level(&self.user_data_dir, &sid);
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn done_event_carries_cost_payload() {
        // Structural pin: the settlement payload shape the service consumes.
        let event = WorkerDoneEvent { subtask_id: "st1".into(), dispatch_id: None, ok: true, summary: "done".into(), usage: Some((100, 50, Some("p".into()))) };
        let (i, o, _) = event.usage.unwrap();
        assert_eq!((i, o), (100, 50));
    }
}
