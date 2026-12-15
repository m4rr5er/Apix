//! Single native gate for title-bar, OS close and explicit tray quit. Only IDs leave the process.
use crate::ipc::AppState;
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, BTreeSet},
    sync::Arc,
    time::Duration,
};
use tauri::{AppHandle, Emitter, Manager, State};

#[derive(Debug, Serialize, Deserialize, PartialEq, Eq, Default)]
pub struct Activity {
    pub rooms: BTreeSet<String>,
    pub normal: BTreeSet<String>,
    pub unknown: bool,
    pub turns: BTreeSet<String>,
    #[serde(default)]
    pub stages: BTreeMap<String, String>,
    #[serde(default)]
    pub operations: BTreeSet<String>,
    #[serde(default)]
    pub approvals: BTreeSet<String>,
    #[serde(default)]
    pub queued: usize,
    #[serde(default)]
    pub help: usize,
    #[serde(default)]
    pub handoffs: usize,
}
impl Activity {
    fn covers(&self, now: &Activity) -> bool {
        !now.unknown
            && !self.unknown
            && now.operations.is_subset(&self.operations)
            && now.approvals.is_subset(&self.approvals)
            && now
                .stages
                .iter()
                .all(|(id, stamp)| self.stages.get(id) == Some(stamp))
            && now.rooms.is_subset(&self.rooms)
            && now.normal.is_subset(&self.normal)
            && now.turns.is_subset(&self.turns)
    }
}

pub fn request(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        if !w.is_visible().unwrap_or(false) {
            let _ = w.show();
        }
        let _ = w.unminimize();
        let _ = w.set_focus();
        let _ = w.emit("apix://quit-requested", ());
    }
}

async fn inspect(s: &AppState) -> Result<Activity, String> {
    let work = s.company.work_risk()?;
    let mut a = Activity {
        rooms: work.rooms,
        turns: work.turns,
        stages: work.stages,
        queued: work.queued,
        help: work.help,
        handoffs: work.handoffs,
        ..Activity::default()
    };
    if let Some(h) = s.pihost.as_ref() {
        match tokio::time::timeout(Duration::from_secs(3), h.exit_activity()).await {
            Ok(Ok(status)) => {
                a.operations.extend(status.operations);
                a.approvals.extend(status.approvals);
                a.normal.extend(
                    status
                        .busy_session_ids
                        .into_iter()
                        .filter(|id| !work.sessions.contains(id)),
                );
            }
            _ => a.unknown = true,
        }
    }
    Ok(a)
}

#[tauri::command]
pub async fn app_exit_inspect(state: State<'_, Arc<AppState>>) -> Result<Activity, String> {
    inspect(&state).await
}
#[tauri::command]
pub async fn app_exit_background(window: tauri::WebviewWindow) -> Result<(), String> {
    window.hide().map_err(|e| e.to_string())
}

/// Exclude new IPC submissions while rechecking. A changed risk set requires a fresh decision.
#[tauri::command]
pub async fn app_exit_finish(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    approved: Activity,
) -> Result<bool, String> {
    let Ok(_guard) = state.work_admission.try_write() else {
        return Ok(false);
    };
    let _host_guard = state
        .pihost
        .as_ref()
        .map(|host| host.freeze_submissions())
        .transpose()?;
    if !approved.covers(&inspect(&state).await?) {
        return Ok(false);
    }
    if !state.company.suspend_for_exit(&approved.stages)? {
        return Ok(false);
    }
    if let Some(host) = state.pihost.as_ref() {
        host.close_submissions();
        // Stop the shared child only after confirmation; never spawn it just to exit.
        let _ = tokio::time::timeout(Duration::from_secs(3), host.shutdown()).await;
    }
    state
        .exit_permit
        .store(true, std::sync::atomic::Ordering::Release);
    app.exit(0);
    Ok(true)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn a_new_operation_in_the_same_session_needs_fresh_consent() {
        let approved:Activity=serde_json::from_value(serde_json::json!({"normal":["chat"],"turns":[],"rooms":[],"unknown":false,"operations":["a"]})).unwrap();
        let next:Activity=serde_json::from_value(serde_json::json!({"normal":["chat"],"turns":[],"rooms":[],"unknown":false,"operations":["b"]})).unwrap();
        assert!(!approved.covers(&next));
        let mut approval = approved;
        let stale = Activity {
            unknown: true,
            ..Default::default()
        };
        assert!(!stale.covers(&stale));
        approval.approvals.insert("new".into());
        let mut prior = Activity::default();
        prior.normal = approval.normal.clone();
        prior.operations = approval.operations.clone();
        assert!(!prior.covers(&approval));
    }
    #[test]
    fn changed_runtime_requires_fresh_consent() {
        let mut approved = Activity::default();
        approved.rooms.insert("a".into());
        approved.turns.insert("1".into());
        let mut now = Activity::default();
        assert!(approved.covers(&now));
        now.normal.insert("hidden chat".into());
        assert!(!approved.covers(&now));
        now.normal.clear();
        now.turns.insert("2".into());
        assert!(!approved.covers(&now));
        now.turns.clear();
        now.unknown = true;
        assert!(!approved.covers(&now));
    }
}
