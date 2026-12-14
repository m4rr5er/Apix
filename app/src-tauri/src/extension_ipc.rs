//! Native boundaries for the extensions center. Config changes are serialized; checks require an explicit command.
use crate::{
    core::{arsenal, channels::Route, github_authors, mcp_config, skill_library},
    ipc::AppState,
};
use serde_json::Value;
use std::sync::Arc;
use tauri::State;

type App<'a> = State<'a, Arc<AppState>>;
#[tauri::command]
pub async fn skill_action(
    state: App<'_>,
    id: String,
    action: skill_library::Action,
) -> Result<String, String> {
    let _guard = state.extension_io.lock().await;
    tokio::task::spawn_blocking(move || skill_library::run(&arsenal::pi_agent_dir(), &id, action))
        .await
        .map_err(|e| e.to_string())?
}
#[tauri::command]
pub async fn skill_assign(
    state: App<'_>,
    id: String,
    employees: Vec<String>,
) -> Result<(), String> {
    let _guard = state.extension_io.lock().await;
    let skill = skill_library::find(&arsenal::pi_agent_dir(), &id)?;
    state
        .company
        .assign_skill(&skill.dir_name, &skill.name, &employees)
}
#[tauri::command]
pub async fn mcp_list_configs() -> Result<Vec<Value>, String> {
    mcp_config::list(&arsenal::pi_agent_dir().join("mcp.json"))
}
#[tauri::command]
pub async fn mcp_change(
    state: App<'_>,
    name: String,
    version: Option<String>,
    change: mcp_config::Change,
) -> Result<(), String> {
    let _guard = state.extension_io.lock().await;
    mcp_config::update(
        &arsenal::pi_agent_dir().join("mcp.json"),
        &name,
        version,
        change,
    )
}
#[tauri::command]
pub async fn mcp_check(state: App<'_>) -> Result<Vec<Value>, String> {
    let _guard = state
        .extension_io
        .try_lock()
        .map_err(|_| "An operation is already running")?;
    mcp_config::check(&arsenal::pi_agent_dir()).await
}
#[tauri::command]
pub async fn github_author_list(state: App<'_>) -> Result<github_authors::Registry, String> {
    github_authors::list(&state.user_data_dir)
}
#[tauri::command]
pub async fn github_author_lookup(
    state: App<'_>,
    login: String,
) -> Result<github_authors::Profile, String> {
    let generation = state.github_preview.lock().await.begin();
    let profile = github_authors::lookup(&login).await?;
    state
        .github_preview
        .lock()
        .await
        .finish(generation, profile)
}
#[tauri::command]
pub async fn github_author_change(
    state: App<'_>,
    revision: u64,
    save: Option<github_authors::Profile>,
    remove: Option<String>,
) -> Result<github_authors::Registry, String> {
    if save.is_some() == remove.is_some() {
        return Err("Invalid author action".into());
    }
    let confirmed = match save {
        Some(p) => Some(state.github_preview.lock().await.consume(p)?),
        None => None,
    };
    let _guard = state.extension_io.lock().await;
    github_authors::change(&state.user_data_dir, revision, confirmed, remove)
}
#[tauri::command]
pub async fn channels_list(state: App<'_>) -> Result<Value, String> {
    state.channels.snapshot()
}
#[tauri::command]
pub async fn channels_url(state: App<'_>) -> Result<String, String> {
    state.channels.url()
}
#[tauri::command]
pub async fn channels_change(
    app: tauri::AppHandle,
    state: App<'_>,
    id: String,
    route: Option<Route>,
) -> Result<(), String> {
    if let Some(r) = &route {
        if r.enabled
            && !state
                .company
                .list_employees()?
                .iter()
                .any(|e| e.id == r.owner)
        {
            return Err("Employee no longer exists".into());
        }
    }
    state.channels.configure(&id, route, &app)
}
#[tauri::command]
pub async fn channels_dismiss(state: App<'_>, id: String) -> Result<(), String> {
    state.channels.dismiss(&id)
}
