//! The workbench uses the same company service, dispatcher and pi sessions as room chat.
use crate::{
    core::company::work::{BoardPlan, Plan},
    ipc::AppState,
};
use std::sync::Arc;
use tauri::State;

#[tauri::command]
pub async fn company_file_version(
    state: State<'_, Arc<AppState>>,
    room_id: String,
    request: crate::core::company::versions::VersionAction,
) -> Result<serde_json::Value, String> {
    use crate::core::company::versions::VersionAction;
    uuid::Uuid::parse_str(&room_id).map_err(|_| "Invalid room")?;
    let project = state.company.get_room(&room_id)?.project_id.ok_or("Missing project")?;
    if !state
        .projects
        .lock()
        .await
        .get(&project)
        .is_some_and(|p| !p.archived && p.id != crate::core::projects::CHAT_PROJECT_ID)
    {
        return Err("Project unavailable".into());
    }
    if matches!(&request, VersionAction::Restore { .. }) {
        let _guard = state
            .work_admission
            .try_write()
            .map_err(|_| "Another operation is in progress")?;
        if let Some(host) = &state.pihost {
            if !host.busy_sessions().await?.is_empty() {
                return Err("Wait for active sessions to finish before restoring".into());
            }
        }
        return state.company.file_action(&room_id, request).await;
    }
    let _guard = state.work_admission.try_read().map_err(|_| "Exit in progress")?;
    state.company.file_action(&room_id, request).await
}
#[tauri::command]
pub async fn company_project_baseline(
    state: State<'_, Arc<AppState>>,
    project_id: String,
) -> Result<crate::core::company::workspace::Baseline, String> {
    let path = state
        .projects
        .lock()
        .await
        .get(&project_id)
        .filter(|p| !p.archived && p.id != crate::core::projects::CHAT_PROJECT_ID)
        .ok_or("Project unavailable")?
        .path
        .clone();
    crate::core::company::workspace::inspect(std::path::Path::new(&path)).await
}
#[tauri::command]
pub async fn company_picture(
    state: State<'_, Arc<AppState>>,
    room_id: String,
    message_id: String,
) -> Result<Option<String>, String> {
    state.company.picture(&room_id, &message_id)
}
#[tauri::command]
pub async fn company_plan_preview(
    state: State<'_, Arc<AppState>>,
    room_id: String,
    plan: Plan,
    planner: String,
) -> Result<Plan, String> {
    let _guard = state.work_admission.try_read().map_err(|_| "Exit in progress")?;
    let host = state.pihost.as_ref().ok_or("pi unavailable")?;
    state.company.suggest_plan(host, &room_id, plan, &planner).await
}
/// Resolve the directory from the room. A client cannot supply a path to unlock.
#[tauri::command]
pub async fn company_directory_status(state: State<'_, Arc<AppState>>, room_id: String) -> Result<serde_json::Value, String> {
    uuid::Uuid::parse_str(&room_id).map_err(|_| "Invalid room")?;
    state.company.directory_status(&room_id)
}
#[tauri::command]
pub async fn company_directory_review(
    state: State<'_, Arc<AppState>>,
    room_id: String,
    turn_id: String,
    evidence: String,
) -> Result<(), String> {
    uuid::Uuid::parse_str(&room_id).map_err(|_| "Invalid room")?;
    uuid::Uuid::parse_str(&turn_id).map_err(|_| "Invalid attempt")?;
    let _guard = state.work_admission.try_read().map_err(|_| "Exit in progress")?;
    state.company.review_directory(&room_id, &turn_id, &evidence)
}
#[tauri::command]
pub async fn company_attempt_evidence(
    state: State<'_, Arc<AppState>>,
    room_id: String,
    turn_id: String,
) -> Result<serde_json::Value, String> {
    state.company.attempt_evidence(&room_id, &turn_id)
}
#[tauri::command]
pub async fn company_plans(state: State<'_, Arc<AppState>>, room_id: String) -> Result<Vec<BoardPlan>, String> {
    state.company.work_plans(&room_id)
}
#[tauri::command]
pub async fn company_plan_start(state: State<'_, Arc<AppState>>, room_id: String, plan: Plan) -> Result<(), String> {
    let _admission = state.work_admission.try_read().map_err(|_| "Exit in progress")?;
    if state.pihost.is_none() {
        return Err("pi unavailable".into());
    }
    state.company.start_plan(&room_id, plan)
}
#[tauri::command]
pub async fn company_plan_revise(
    state: State<'_, Arc<AppState>>,
    room_id: String,
    rev: i64,
    plan: Plan,
    interrupt: Option<bool>,
) -> Result<(), String> {
    let _admission = state.work_admission.try_read().map_err(|_| "Exit in progress")?;
    if state.pihost.is_none() {
        return Err("pi unavailable".into());
    }
    if interrupt == Some(true) {
        return state.company.interrupt_and_revise(&room_id, rev, plan).await;
    }
    state.company.revise(&room_id, rev, plan)
}
#[tauri::command]
pub async fn company_plan_control(
    state: State<'_, Arc<AppState>>,
    room_id: String,
    id: String,
    rev: i64,
    action: String,
    evidence: Option<String>,
) -> Result<(), String> {
    let _admission = state.work_admission.try_read().map_err(|_| "Exit in progress")?;
    if action == "reconcile" {
        return state
            .company
            .review_amendment(&room_id, &id, rev, evidence.as_deref().ok_or("Reconciliation required")?);
    }
    if action == "accept" {
        return state
            .company
            .accept_plan(&room_id, &id, rev, evidence.as_deref().ok_or("Acceptance evidence required")?);
    }
    if evidence.is_some() {
        return Err("Evidence only applies to acceptance".into());
    }
    state.company.change_plan(&room_id, &id, rev, &action).await
}
#[tauri::command]
pub async fn company_plan_reassign(
    state: State<'_, Arc<AppState>>,
    room_id: String,
    id: String,
    rev: i64,
    turn_id: String,
    owner: String,
) -> Result<(), String> {
    let _admission = state.work_admission.try_read().map_err(|_| "Exit in progress")?;
    if state.pihost.is_none() {
        return Err("pi unavailable".into());
    }
    state.company.reassign_step(&room_id, &id, rev, &turn_id, &owner)
}
#[tauri::command]
pub async fn company_project_notes(
    state: State<'_, Arc<AppState>>,
    room_id: String,
    employee_id: String,
    project_id: String,
    edit: Option<(String, bool)>,
) -> Result<Vec<String>, String> {
    let projects = state.projects.lock().await;
    projects
        .get(&project_id)
        .filter(|p| !p.archived)
        .ok_or("Project unavailable")?;
    state.company.notes(&room_id, &employee_id, &project_id, edit)
}
