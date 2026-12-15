//! The workbench uses the same company service, dispatcher and pi sessions as room chat.
use crate::core::company::work::knowledge::{KnowledgeBoard, KnowledgeEdit};
use crate::{
    core::company::work::{BoardPlan, Plan},
    ipc::AppState,
};
use std::sync::Arc;

#[tauri::command]
pub async fn company_knowledge(
    state: State<'_, Arc<AppState>>,
    room_id: String,
    project_id: String,
    edit: Option<KnowledgeEdit>,
) -> Result<KnowledgeBoard, String> {
    let _admission = state.work_admission.try_read().map_err(|_| "Exit in progress")?;
    let projects = state.projects.lock().await;
    projects
        .get(&project_id)
        .filter(|p| !p.archived)
        .ok_or("Project unavailable")?;
    state.company.knowledge(&room_id, &project_id, edit).await
}
use tauri::State;

/// Resolve both paths on the host and keep project archive/removal out of the operation.
#[tauri::command]
pub async fn company_scene(
    state: State<'_, Arc<AppState>>,
    room_id: String,
    request: crate::core::company::versions::scene::SceneAction,
) -> Result<serde_json::Value, String> {
    use crate::core::company::versions::scene::SceneAction;
    uuid::Uuid::parse_str(&room_id).map_err(|_| "Invalid room")?;
    // A refresh may arrive before the save that triggered it has returned.
    // Mutations take exclusive admission and revalidate on entry.
    let _reader = if matches!(&request, SceneAction::List | SceneAction::Preview { .. }) {
        Some(
            tokio::time::timeout(std::time::Duration::from_secs(10), state.work_admission.read())
                .await
                .map_err(|_| "Workspace busy")?,
        )
    } else {
        None
    };
    let _writer = if _reader.is_none() {
        Some(
            tokio::time::timeout(std::time::Duration::from_secs(5), state.work_admission.write())
                .await
                .map_err(|_| "Workspace busy")?,
        )
    } else {
        None
    };
    let project = state.company.get_room(&room_id)?.project_id.ok_or("No project")?;
    let projects = state.projects.lock().await;
    let registered = projects
        .get(&project)
        .filter(|p| !p.archived && p.id != crate::core::projects::CHAT_PROJECT_ID)
        .ok_or("Project unavailable")?;
    if matches!(&request, SceneAction::Apply { .. } | SceneAction::Recover { .. }) {
        if let Some(host) = &state.pihost {
            if !host.busy_sessions().await?.is_empty() {
                return Err("Wait for active sessions".into());
            }
        }
    }
    state
        .company
        .scene(&room_id, std::path::Path::new(&registered.path), request)
        .await
}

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
pub async fn company_lead_preview(state:State<'_,Arc<AppState>>, room_id:String,goal:String,model:String)->Result<crate::core::company::work::Brief,String>{
    let _guard=state.work_admission.try_read().map_err(|_|"Exit in progress")?;
    let host=state.pihost.as_ref().ok_or("pi unavailable")?;
    state.company.lead_preview(host,&room_id,goal,model).await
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
    actions: Option<Vec<crate::core::company::work::ActionReview>>,
    transfer: Option<String>,
) -> Result<(), String> {
    uuid::Uuid::parse_str(&room_id).map_err(|_| "Invalid room")?;
    uuid::Uuid::parse_str(&turn_id).map_err(|_| "Invalid attempt")?;
    let _guard = state.work_admission.try_read().map_err(|_| "Exit in progress")?;
    if transfer.is_some() && state.pihost.is_none() {
        return Err("pi unavailable".into());
    }
    state
        .company
        .review_resource(&room_id, &turn_id, &evidence, actions.as_deref().unwrap_or_default(),transfer.as_deref())
}
#[tauri::command]
pub async fn company_text_rebuild(
    state: State<'_, Arc<AppState>>,
    room_id: String,
    turn_id: String,
    rev: i64,
    manifest: String,
    next_step: String,
) -> Result<(), String> {
    uuid::Uuid::parse_str(&room_id).map_err(|_| "Invalid room")?;
    uuid::Uuid::parse_str(&turn_id).map_err(|_| "Invalid attempt")?;
    let host = state.pihost.as_ref().ok_or("pi unavailable")?;
    let ticket = {
        let _guard = state.work_admission.try_read().map_err(|_| "Exit in progress")?;
        state.company.begin_rebuild(&room_id, &turn_id, rev, &manifest, &next_step)?
    };
    state.company.finish_rebuild(host, ticket).await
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
pub async fn company_usage(state: State<'_, Arc<AppState>>, room_id:String, plan:Option<String>) -> Result<serde_json::Value,String> {
    state.company.company_usage(&room_id,plan.as_deref())
}
#[tauri::command]
pub async fn company_usage_limit(state: State<'_, Arc<AppState>>, room_id:String, expected:u64, tokens:u64) -> Result<(),String> {
    let _admission = state.work_admission.try_read().map_err(|_| "Exit in progress")?;
    state.company.set_usage_limit(&room_id,expected,tokens)
}
#[tauri::command]
pub async fn company_plans(state: State<'_, Arc<AppState>>, room_id: String) -> Result<Vec<BoardPlan>, String> {
    state.company.work_plans(&room_id)
}
#[tauri::command]
pub async fn company_help_decide(state:State<'_,Arc<AppState>>,room_id:String,request:String,approve:bool)->Result<(),String>{
    let _admission=state.work_admission.try_read().map_err(|_|"Exit in progress")?;
    state.company.decide_help(&room_id,&request,approve)
}
#[tauri::command]
pub async fn company_proposal_discard(state:State<'_,Arc<AppState>>,room_id:String,scope:String)->Result<(),String>{
    let _admission=state.work_admission.try_read().map_err(|_|"Exit in progress")?;
    state.company.discard_proposal(&room_id,&scope)
}
#[tauri::command]
pub async fn company_plan_start(state: State<'_, Arc<AppState>>, room_id: String, plan: Plan, lead_scope:Option<String>) -> Result<(), String> {
    let _admission = state.work_admission.try_read().map_err(|_| "Exit in progress")?;
    if state.pihost.is_none() {
        return Err("pi unavailable".into());
    }
    if plan.delivery_owner.is_none(){return Err("请选择参与执行的交付负责人".into())}
    if let Some(scope)=lead_scope{return state.company.start_reviewed(&room_id,plan,&scope);}
    state.company.start_plan(&room_id, plan)
}
#[tauri::command]
pub async fn company_plan_revise(
    state: State<'_, Arc<AppState>>,
    room_id: String,
    rev: i64,
    plan: Plan,
    interrupt: Option<bool>,
    lead_scope:Option<String>,
) -> Result<(), String> {
    let _admission = state.work_admission.try_read().map_err(|_| "Exit in progress")?;
    if state.pihost.is_none() {
        return Err("pi unavailable".into());
    }
    if let Some(token)=lead_scope {return state.company.revise_from_chat(&room_id,&token,rev,plan,interrupt==Some(true)).await;}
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
    digest: Option<String>,
) -> Result<(), String> {
    let _admission = state.work_admission.try_read().map_err(|_| "Exit in progress")?;
    if action == "reconcile" {
        return state
            .company
            .review_amendment(&room_id, &id, rev, evidence.as_deref().ok_or("Reconciliation required")?);
    }
    if action=="submit" && evidence.is_none(){
        return state.company.submit_delivery(&room_id,&id,rev,digest.as_deref().ok_or("Missing delivery digest")?);
    }
    if action == "accept" {
        return state
            .company
            .accept_plan(&room_id, &id, rev, evidence.as_deref().ok_or("Acceptance evidence required")?,digest.as_deref());
    }
    if evidence.is_some() {
        return Err("Evidence only applies to acceptance".into());
    }
    state.company.change_plan(&room_id, &id, rev, &action).await
}
#[tauri::command]
pub fn company_suggest_assignees(
    state: State<'_, Arc<AppState>>,
    room_id: String,
    query: String,
    exclude: Vec<String>,
) -> Result<Vec<crate::core::company::work::AssigneeSuggestion>, String> {
    state.company.suggest_assignees(&room_id, &query, &exclude)
}
#[tauri::command]
pub async fn company_quality_rework(
    state: State<'_, Arc<AppState>>,
    room_id: String,
    id: String,
    rev: i64,
    node: usize,
    turn_id: String,
    title: String,
) -> Result<(), String> {
    let _guard = state.work_admission.try_read().map_err(|_| "Exit in progress")?;
    if state.pihost.is_none() {
        return Err("pi unavailable".into());
    }
    state.company.rework_step(&room_id, &id, rev, node, &turn_id, &title)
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
