//! The workbench uses the same company service, dispatcher and pi sessions as room chat.
use crate::{
    core::company::work::{BoardPlan, Plan},
    ipc::AppState,
};
use std::sync::Arc;
use tauri::State;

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
pub async fn company_plan_revise(state: State<'_, Arc<AppState>>, room_id: String, rev: i64, plan: Plan) -> Result<(), String> {
    let _admission = state.work_admission.try_read().map_err(|_| "Exit in progress")?;
    if state.pihost.is_none() {
        return Err("pi unavailable".into());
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
) -> Result<(), String> {
    let _admission = state.work_admission.try_read().map_err(|_| "Exit in progress")?;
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
