//! Single native gate for title-bar, OS close and explicit tray quit. Only IDs leave the process.
use crate::ipc::AppState;
use serde::{Deserialize, Serialize};
use std::{collections::BTreeSet, sync::Arc, time::Duration};
use tauri::{AppHandle, Emitter, Manager, State};

#[derive(Debug, Serialize, Deserialize, PartialEq, Eq, Default)]
pub struct Activity {
    pub rooms: BTreeSet<String>,
    pub normal: BTreeSet<String>,
    pub unknown: bool,
    pub turns: BTreeSet<String>,
}
impl Activity {
    fn covers(&self, now: &Activity) -> bool {
        (!now.unknown || self.unknown)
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
    let mut a = Activity::default();
    let mut rooms_by_session = std::collections::HashMap::new();
    for t in s.company.active_work()? {
        a.turns.insert(t.id);
        if let Some(sid) = t.session_id {
            rooms_by_session.insert(sid, t.room_id.clone());
        }
        a.rooms.insert(t.room_id);
    }
    if let Some(h) = s.pihost.as_ref() {
        match tokio::time::timeout(Duration::from_secs(3), h.busy_sessions()).await {
            Ok(Ok(ids)) => {
                for sid in ids {
                    if !rooms_by_session.contains_key(&sid) {
                        a.normal.insert(sid);
                    }
                }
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
pub async fn app_exit_finish(app: AppHandle, state: State<'_, Arc<AppState>>, approved: Activity) -> Result<bool, String> {
    let Ok(_guard) = state.work_admission.try_write() else {
        return Ok(false);
    };
    if !approved.covers(&inspect(&state).await?) {
        return Ok(false);
    }
    if !state.company.suspend_for_exit(&approved.turns)? {
        return Ok(false);
    }
    if let Some(host) = state.pihost.as_ref() {
        // Stop the shared child only after confirmation; never spawn it just to exit.
        let _ = tokio::time::timeout(Duration::from_secs(3), host.shutdown()).await;
    }
    app.exit(0);
    Ok(true)
}
#[cfg(test)]
mod tests {
    use super::*;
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
