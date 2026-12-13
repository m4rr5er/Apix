//! ipc — Tauri command surface + event bridge. The assembly layer: core domains are
//! pure logic, this module wires them into managed state and exposes them to the UI.
//!
//! Event channels (mirroring v1 desktopApi shape to lower UI porting friction):
//! - `pihost://event` — pi session events (payload: sessionId + pi event)
//! - `terminal://output` — batched terminal output (payload: id + data)

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, State};
use tokio::sync::{mpsc, Mutex};

use crate::core::pihost::locate::locate_pi;
use crate::core::pihost::{PiHostConfig, PiHostEvent, PiHostManager};
use crate::core::projects::ProjectStore;
use crate::core::sessions::scan_sessions;
use crate::core::settings::SettingsStore;
use crate::core::terminal::TerminalManager;

pub struct AppState {
    pub work_admission: tokio::sync::RwLock<()>,
    pub _work_lock: std::fs::File,
    pub user_data_dir: PathBuf,
    pub settings: Mutex<SettingsStore>,
    pub notebook_io: Mutex<()>,
    pub extension_io: Mutex<()>,
    pub channels: crate::core::channels::Channels,
    pub projects: Mutex<ProjectStore>,
    /// None when pi is not installed — commands needing it fail with a clean error,
    /// the shell itself must still boot (pi-less machines can browse/migrate).
    pub pihost: Option<Arc<PiHostManager>>,
    pub terminal: Arc<TerminalManager>,
    /// Cwds of sessions seen in scans — a session file's existence is proof the
    /// operator works in that directory, so file features jail-allow it even when
    /// it was never registered as a project (migrated/legacy/test sessions).
    pub session_cwds: Mutex<std::collections::HashSet<PathBuf>>,
    /// 数字员工：房间 / 回合 / 记忆（旧 fleet 任务台账已下线）。
    pub company: Arc<crate::core::company::CompanyService>,
    /// HR 招聘写工具的本地端点；起不来就是 None（HR 照常能聊，只是没有招聘工具）
    pub hr_endpoint: Option<Arc<crate::core::company::hr_endpoint::HrEndpoint>>,
}

impl AppState {
    fn require_host(&self) -> Result<&Arc<PiHostManager>, String> {
        self.pihost.as_ref().ok_or_else(|| "pi installation not found — install pi-coding-agent globally".to_string())
    }
}

/// Assemble the full application state. Called once at startup; migration must already
/// have run (see main entry) so stores read post-migration data.
/// Default security policy written on first boot. Semantics mirror v1's standard level:
/// file tools free inside the workspace, bash free except dangerous patterns (ask),
/// sensitive paths (.env/.git/keys) denied outright, outside-workspace writes ask.
/// The operator edits levels in settings; the gate hot-reloads this file on mtime.
const DEFAULT_SECURITY_POLICY: &str = r##"{
  "schemaVersion": 1,
  "enabled": true,
  "defaultLevelId": "standard",
  "sessionLevels": {},
  "levels": [
    {
      "id": "standard",
      "name": "标准",
      "description": "工作区内自由，危险命令与越界写入需确认，敏感文件拒绝",
      "builtin": true,
      "toolActions": { "read": "allow", "grep": "allow", "find": "allow", "ls": "allow", "write": "allow", "edit": "allow" },
      "denyBashPatterns": ["rm\\s+-[rfRF]", "sudo\\s", "chmod\\s+777", "git\\s+push\\s+.*--force", "dd\\s+if=", "mkfs", "format\\s+[a-zA-Z]:"],
      "pathPolicy": "unrestricted",
      "customAllowDirs": [],
      "denyDirs": [],
      "protectSensitivePaths": true,
      "defaultAction": "allow"
    },
    {
      "id": "strict",
      "name": "严格",
      "description": "一切写入与 bash 需确认，文件访问限工作区",
      "builtin": true,
      "toolActions": { "read": "allow", "grep": "allow", "find": "allow", "ls": "allow", "write": "ask", "edit": "ask", "bash": "ask", "ask_question": "allow" },
      "denyBashPatterns": ["rm\\s+-[rfRF]", "sudo\\s", "chmod\\s+777", "dd\\s+if=", "mkfs"],
      "pathPolicy": "workspace",
      "customAllowDirs": [],
      "denyDirs": [],
      "protectSensitivePaths": true,
      "defaultAction": "deny"
    },
    {
      "id": "off",
      "name": "关闭",
      "description": "安全管理停用，全部放行",
      "builtin": true,
      "toolActions": {},
      "denyBashPatterns": [],
      "pathPolicy": "unrestricted",
      "customAllowDirs": [],
      "denyDirs": [],
      "protectSensitivePaths": false,
      "defaultAction": "allow"
    }
  ]
}"##;

/// Write the default security policy snapshot if none exists — never clobber operator edits.
fn ensure_security_policy(user_data_dir: &Path) {
    let path = user_data_dir.join("security-policy.json");
    if path.exists() {
        return;
    }
    if let Err(e) = std::fs::write(&path, DEFAULT_SECURITY_POLICY) {
        eprintln!("security policy write failed: {e}");
    }
}

pub fn assemble(user_data_dir: PathBuf, app: AppHandle) -> Result<Arc<AppState>, String> {
    ensure_security_policy(&user_data_dir);

    let mut projects = ProjectStore::new(&user_data_dir);
    projects.load()?;

    let pihost = locate_pi().map(|install| {
        PiHostManager::new(PiHostConfig {
            host_script: host_script_path(),
            node_exe: install.node_exe,
            pi_sdk_path: install.sdk_entry,
            idle_timeout: Duration::from_secs(300),
            hr_config_path: Some(crate::core::company::hr_endpoint::HrEndpoint::config_path(&user_data_dir)),
        })
    });

    // 数字员工：库在 <userData>/company/company.db；记忆跟着 experience 目录走。
    let company_db = user_data_dir.join("company").join("company.db");
    // Recovery must not block another live instance's work. Acquire ownership before opening the HR writer.
    std::fs::create_dir_all(user_data_dir.join("company")).map_err(|e|e.to_string())?;
    let work_lock=std::fs::OpenOptions::new().create(true).truncate(false).read(true).write(true)
        .open(user_data_dir.join("company").join("work-owner.lock")).map_err(|e|e.to_string())?;
    work_lock.try_lock().map_err(|e|format!("Company workspace is in use: {e}"))?;
    let company_store = crate::core::company::CompanyStore::open(&company_db)?;
    company_store.quarantine_interrupted()?;
    // HR 招聘写工具的本地端点（只承载 hire_employee 一条写路由）；起不来只是没工具
    let hr_endpoint = match crate::core::company::hr_endpoint::start(&company_db, &user_data_dir) {
        Ok(ep) => Some(ep),
        Err(err) => {
            eprintln!("[hr] endpoint disabled: {err}");
            None
        }
    };
    let memory_root = crate::core::company::experience_root();
    let boundary = SettingsStore::load(user_data_dir.clone()).settings.boundary_constraint;
    let company = crate::core::company::CompanyService::new(
        company_store,
        memory_root,
        user_data_dir.join("company").join("workspaces"),
        pihost.clone(),
        Some(app.clone()),
        boundary,
    );

    // 记忆索引补齐 + 空闲会话回收（都是「开机一次、后台常驻」的维护任务）
    // 内置 HR 必须在册（幂等）：它是「招人 / 改员工」的唯一入口
    if let Err(err) = company.ensure_hr() {
        eprintln!("[company] HR seed failed: {err}");
    }
    company.backfill_memory_index();
    company.backfill_room_cwd();
    company.start_idle_reaper();

    let state = Arc::new(AppState {
        work_admission: tokio::sync::RwLock::new(()),
        _work_lock: work_lock,
        settings: Mutex::new(SettingsStore::load(user_data_dir.clone())),
        notebook_io: Mutex::new(()),
        extension_io: Mutex::new(()),
        channels: crate::core::channels::Channels::new(&user_data_dir),
        projects: Mutex::new(projects),
        pihost,
        terminal: Arc::new(TerminalManager::new()),
        session_cwds: Mutex::new(std::collections::HashSet::new()),
        company,
        hr_endpoint,
        user_data_dir,
    });

    if let Err(error) = state.channels.load(&app) {
        eprintln!("[extensions] channel initialization failed: {error}");
    }
    Ok(state)
}

/// Consume worker terminal events → settlement. Every settled worker can flip task state,
/// so each one is followed by a consult-queue drain (rework cascades may unblock checks).

fn host_script_path() -> PathBuf {
    // Packaged layout: pi-host ships inside the installer's resource payload
    // (bundle.resources maps ../pi-host -> pi-host) and lands beside the exe.
    // Probe the plausible resource roots FIRST — the dev path is only a
    // fallback, so a field install never depends on a compile-time machine path.
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            for cand in [
                dir.join("pi-host").join("host.mjs"),
                dir.join("resources").join("pi-host").join("host.mjs"),
            ] {
                if cand.exists() {
                    return cand;
                }
            }
        }
    }
    // Dev layout: v2/pi-host/host.mjs relative to the crate.
    let dev = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..").join("pi-host").join("host.mjs");
    let canonical = dev.canonicalize().unwrap_or(dev);
    // canonicalize() on Windows yields \\?\ verbatim paths which node.js cannot
    // parse as a script argument (fails with EISDIR on 'C:') — strip the prefix.
    let s = canonical.to_string_lossy();
    match s.strip_prefix(r"\\?\") {
        Some(stripped) => PathBuf::from(stripped),
        None => canonical,
    }
}

// ---- settings commands ----

#[tauri::command]
pub async fn settings_get(state: State<'_, Arc<AppState>>) -> Result<Value, String> {
    let store = state.settings.lock().await;
    serde_json::to_value(&store.settings).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn settings_set(app: tauri::AppHandle, state: State<'_, Arc<AppState>>, settings: Value) -> Result<(), String> {
    let mut parsed: crate::core::settings::Settings = serde_json::from_value(settings).map_err(|e| e.to_string())?;
    crate::apply_autostart(&app, parsed.autostart);
    let mut store = state.settings.lock().await;
    // Only the native picker can grant a new notebook directory.
    parsed.notebook_dir = store.settings.notebook_dir.clone();
    store.settings = parsed;
    let saved = store.save();
    drop(store);
    saved
}

// ---- projects commands ----

#[tauri::command]
pub async fn projects_list(state: State<'_, Arc<AppState>>) -> Result<Value, String> {
    let store = state.projects.lock().await;
    serde_json::to_value(store.list()).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn projects_add(state: State<'_, Arc<AppState>>, path: String, name: Option<String>) -> Result<Value, String> {
    // create-if-missing: the composer's new-workspace flow types a path that often
    // does not exist yet — creating an empty directory is harmless and reversible,
    // while a file sitting at that path is a genuine operator error worth reporting
    let p = Path::new(&path);
    if p.exists() && !p.is_dir() {
        return Err("路径已存在且不是目录".into());
    }
    if !p.exists() {
        std::fs::create_dir_all(p).map_err(|e| format!("创建目录失败：{e}"))?;
    }
    let mut store = state.projects.lock().await;
    let project = store.add(&path, name.as_deref())?;
    serde_json::to_value(project).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn projects_remove(state: State<'_, Arc<AppState>>, id: String) -> Result<bool, String> {
    let mut store = state.projects.lock().await;
    store.remove(&id)
}

#[tauri::command]
pub async fn projects_set_archived(state: State<'_, Arc<AppState>>, id: String, archived: bool) -> Result<(), String> {
    let mut store = state.projects.lock().await;
    store.set_archived(&id, archived)
}

#[tauri::command]
pub async fn projects_rename(state: State<'_, Arc<AppState>>, id: String, name: String) -> Result<(), String> {
    let mut store = state.projects.lock().await;
    store.rename(&id, &name)
}

#[tauri::command]
pub async fn projects_set_pinned(state: State<'_, Arc<AppState>>, id: String, pinned: bool) -> Result<(), String> {
    let mut store = state.projects.lock().await;
    store.set_pinned(&id, pinned)
}

// ---- sessions commands ----

/// Scan pi sessions. Root defaults to the global pi sessions dir (~/.pi/agent/sessions).
#[tauri::command]
pub async fn sessions_scan(state: State<'_, Arc<AppState>>, root: Option<String>) -> Result<Value, String> {
    let is_default_root = root.is_none();
    let root = root.map(PathBuf::from).unwrap_or_else(default_sessions_root);
    let root_clone = root.clone();
    let sessions = tokio::task::spawn_blocking(move || {
        // legacy headerless files are browse-only until the one-line header
        // heal makes them resumable — live root only: archives are dead
        // storage and custom roots are not ours to mutate
        if is_default_root {
            crate::core::sessions::heal_legacy_headers(&root_clone);
        }
        let mut scanned = scan_sessions(&root_clone);
        let user_data = crate::user_data_dir();
        let titles = crate::core::sessions::load_catalog_titles(&user_data);
        for session in scanned.iter_mut() {
            if let Some(title) = titles.get(&session.id) {
                session.custom_title = Some(title.clone());
            }
        }
        scanned
    })
    .await
    .map_err(|e| e.to_string())?;
    {
        let mut cwds = state.session_cwds.lock().await;
        for session in &sessions {
            if !session.cwd.is_empty() {
                cwds.insert(PathBuf::from(&session.cwd));
            }
        }
    }
    serde_json::to_value(sessions).map_err(|e| e.to_string())
}

/// Rename a session: persists into session-catalog.json (atomic write).
/// The catalog wins over scan-derived titles on the next scan.
#[tauri::command]
pub async fn sessions_rename(session_id: String, title: String) -> Result<(), String> {
    let title = title.trim().to_string();
    if title.is_empty() {
        return Err("title must not be empty".to_string());
    }
    if title.chars().count() > 120 {
        return Err("title too long".to_string());
    }
    let user_data = crate::user_data_dir();
    tokio::task::spawn_blocking(move || crate::core::sessions::write_catalog_title(&user_data, &session_id, &title))
        .await
        .map_err(|e| e.to_string())?
}

/// Content search across all session files. Returns hits with snippets.
#[tauri::command]
pub async fn sessions_search(root: Option<String>, query: String) -> Result<Value, String> {
    let query = query.trim().to_string();
    if query.chars().count() < 2 {
        return Err("query too short".to_string());
    }
    let root = root.map(PathBuf::from).unwrap_or_else(default_sessions_root);
    let hits = tokio::task::spawn_blocking(move || crate::core::sessions::search_session_content(&root, &query, 40))
        .await
        .map_err(|e| e.to_string())?;
    serde_json::to_value(hits).map_err(|e| e.to_string())
}

/// Delete a session permanently: removes the JSONL + catalog entry.
/// The UI confirms before invoking; legacy fleet-internal sessions are refused
/// (their lifecycle belongs to the war room, not the user's list).
#[tauri::command]
pub async fn sessions_delete(path: String, session_id: String) -> Result<(), String> {
    let user_data = crate::user_data_dir();
    tokio::task::spawn_blocking(move || {
        let p = std::path::PathBuf::from(&path);
        crate::core::sessions::delete_session_file(&p, &session_id, &user_data)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Archive a session: moves the JSONL aside into `sessions-archive/`.
/// Nothing is deleted — the file is fully recoverable by moving it back.
#[tauri::command]
pub async fn sessions_archive(path: String) -> Result<String, String> {
    tokio::task::spawn_blocking(move || {
        let p = std::path::PathBuf::from(&path);
        crate::core::sessions::archive_session_file(&p).map(|d| d.to_string_lossy().into_owned())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// List archived sessions: scan the archive root with the same two-level
/// walker as the live root (structure-preserving archives make this free).
/// Flat pre-structure leftovers are healed into per-project subdirs first —
/// best-effort, byte-preserving, nothing is ever deleted by the heal.
/// Deliberately does NOT feed session_cwds: archive contents are dead storage,
/// not file-operation jurisdiction.
#[tauri::command]
pub async fn sessions_list_archived() -> Result<Value, String> {
    let archive_root = default_sessions_root().parent().map(|p| p.join("sessions-archive")).unwrap_or_else(|| PathBuf::from("sessions-archive"));
    let sessions = tokio::task::spawn_blocking(move || {
        crate::core::sessions::heal_flat_archive(&archive_root);
        let mut scanned = scan_sessions(&archive_root);
        let user_data = crate::user_data_dir();
        let titles = crate::core::sessions::load_catalog_titles(&user_data);
        for session in scanned.iter_mut() {
            if let Some(title) = titles.get(&session.id) {
                session.custom_title = Some(title.clone());
            }
        }
        scanned
    })
    .await
    .map_err(|e| e.to_string())?;
    serde_json::to_value(sessions).map_err(|e| e.to_string())
}

/// Restore an archived session back into the live sessions root.
/// Structure self-evident: the encoded project dir travels with the file.
#[tauri::command]
pub async fn sessions_restore_archived(path: String) -> Result<String, String> {
    let sessions_root = default_sessions_root();
    tokio::task::spawn_blocking(move || {
        let p = std::path::PathBuf::from(&path);
        crate::core::sessions::restore_session_file(&p, &sessions_root).map(|d| d.to_string_lossy().into_owned())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn git_push(cwd: String) -> Result<(), String> {
    crate::core::git::GitService::push(Path::new(&cwd)).await
}

#[tauri::command]
pub async fn git_pull(cwd: String) -> Result<(), String> {
    crate::core::git::GitService::pull(Path::new(&cwd)).await
}

#[tauri::command]
pub async fn git_fetch(cwd: String) -> Result<(), String> {
    crate::core::git::GitService::fetch(Path::new(&cwd)).await
}

#[tauri::command]
pub async fn git_discard(cwd: String, group: String, file_path: String) -> Result<(), String> {
    crate::core::git::GitService::discard(Path::new(&cwd), &group, &file_path).await
}

// ---- file drawer commands ----

/// Collect the project roots that jail file operations (project paths + chat workspace).
async fn project_roots(state: &State<'_, Arc<AppState>>) -> Vec<PathBuf> {
    let projects = state.projects.lock().await;
    let mut roots: Vec<PathBuf> = projects
        .list()
        .iter()
        .map(|p| PathBuf::from(&p.path))
        .collect();
    drop(projects);
    let cwds = state.session_cwds.lock().await;
    roots.extend(cwds.iter().cloned());
    drop(cwds);
    // 数字员工的房间工作目录（`company/workspaces/<roomId>`）也是「用户自己机器上的工作区」，
    // 文件抽屉要能列、能打开；否则员工在这个目录里产出的东西在 UI 里根本看不见。
    roots.push(state.user_data_dir.join("company").join("workspaces"));
    roots
}

#[tauri::command]
pub async fn files_list(state: State<'_, Arc<AppState>>, path: String) -> Result<Value, String> {
    let roots = project_roots(&state).await;
    let entries = tokio::task::spawn_blocking(move || crate::core::files::list_dir(Path::new(&path), &roots))
        .await
        .map_err(|e| e.to_string())??;
    serde_json::to_value(entries).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn files_read(state: State<'_, Arc<AppState>>, path: String) -> Result<String, String> {
    let roots = project_roots(&state).await;
    tokio::task::spawn_blocking(move || crate::core::files::read_content(Path::new(&path), &roots))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn files_write(state: State<'_, Arc<AppState>>, path: String, content: String) -> Result<(), String> {
    let roots = project_roots(&state).await;
    tokio::task::spawn_blocking(move || crate::core::files::write_content(Path::new(&path), &roots, &content))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn files_stat(state: State<'_, Arc<AppState>>, path: String) -> Result<Value, String> {
    let roots = project_roots(&state).await;
    let stat = tokio::task::spawn_blocking(move || crate::core::files::stat_file(Path::new(&path), &roots))
        .await
        .map_err(|e| e.to_string())??;
    serde_json::to_value(stat).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn files_search(state: State<'_, Arc<AppState>>, root: String, query: String) -> Result<Value, String> {
    let query = query.trim().to_string();
    if query.is_empty() {
        return Err("query must not be empty".to_string());
    }
    let roots = project_roots(&state).await;
    let entries = tokio::task::spawn_blocking(move || crate::core::files::search_files(Path::new(&root), &roots, &query, 60))
        .await
        .map_err(|e| e.to_string())??;
    serde_json::to_value(entries).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn files_mention_index(state: State<'_, Arc<AppState>>, root: String) -> Result<Value, String> {
    let roots = project_roots(&state).await;
    let paths = tokio::task::spawn_blocking(move || crate::core::files::mention_index(Path::new(&root), &roots, 4000))
        .await
        .map_err(|e| e.to_string())??;
    serde_json::to_value(paths).map_err(|e| e.to_string())
}

// ---- arsenal command (extensions center) ----

/// Read-only scan of the pi arsenal: skills, prompt templates, npm packages.
#[tauri::command]
pub async fn arsenal_scan() -> Result<Value, String> {
    let scan = crate::core::arsenal::scan_arsenal(&crate::core::arsenal::pi_agent_dir());
    serde_json::to_value(scan).map_err(|e| e.to_string())
}

// ---- provider commands (pi models.json / auth.json — contract: docs/providers-ipc-contract.md) ----

/// Snapshot of pi provider configuration: models.json providers merged with
/// auth.json key-presence flags, qoder exposed separately (no subprocess here —
/// the fresh qoder probe is qoder_status's job).
#[tauri::command]
pub async fn providers_list() -> Result<Value, String> {
    let snapshot = tokio::task::spawn_blocking(crate::core::providers::list_providers)
        .await
        .map_err(|e| e.to_string())??;
    serde_json::to_value(snapshot).map_err(|e| e.to_string())
}

/// Upsert one provider into models.json (rename when originalName differs);
/// a non-empty apiKey writes through to auth.json. File mutations serialize
/// through a shared lock so concurrent saves can't drop each other's edits.
#[tauri::command]
pub async fn provider_save(input: Value) -> Result<(), String> {
    let parsed: crate::core::providers::ProviderSaveInput = serde_json::from_value(input).map_err(|e| format!("invalid provider save input: {e}"))?;
    let _guard = crate::core::providers::mutation_lock().lock().await;
    tokio::task::spawn_blocking(move || crate::core::providers::save_provider(&parsed))
        .await
        .map_err(|e| e.to_string())?
}

/// Remove a provider from models.json AND auth.json.
#[tauri::command]
pub async fn provider_delete(name: String) -> Result<(), String> {
    let _guard = crate::core::providers::mutation_lock().lock().await;
    tokio::task::spawn_blocking(move || crate::core::providers::delete_provider(&name))
        .await
        .map_err(|e| e.to_string())?
}

/// OpenAI-compatible GET {baseUrl}/models, Bearer auth when a key is present, 20s timeout.
#[tauri::command]
pub async fn provider_fetch_models(base_url: String, api_key: Option<String>, api: Option<String>) -> Result<Value, String> {
    let models = crate::core::providers::fetch_models(&base_url, api_key.as_deref(), api.as_deref()).await?;
    serde_json::to_value(models).map_err(|e| e.to_string())
}

/// Qoder PAT login + model discovery (international/global region only).
/// Faithful port of v1: list → install provider package when missing → retry list.
/// Failure is a VALUE ({ok:false, error}) not an Err — the install/list output
/// tail is the actionable detail the UI must show.
#[tauri::command]
pub async fn qoder_setup(pat: String) -> Result<Value, String> {
    let result = crate::core::providers::qoder_setup(&pat).await;
    serde_json::to_value(result).map_err(|e| e.to_string())
}

/// Qoder configuration status: auth.json key presence + fresh --list-models probe.
#[tauri::command]
pub async fn qoder_status(refresh: Option<bool>) -> Result<Value, String> {
    let status = crate::core::providers::qoder_status(refresh.unwrap_or(false)).await;
    serde_json::to_value(status).map_err(|e| e.to_string())
}

/// Token usage accounting over pi session files, windowed by mtime (default 30 days).
#[tauri::command]
pub async fn usage_scan(window_days: Option<u64>, force: Option<bool>) -> Result<Value, String> {
    // full-file line scans of a month of sessions take seconds — never block the runtime.
    // TTL cache: usage is historical accounting — a 5-minute stale window is invisible
    // in practice, and the page's manual rescan passes force=true for a fresh read.
    use std::sync::{Mutex, OnceLock};
    use std::time::Instant;
    static CACHE: OnceLock<Mutex<std::collections::HashMap<u64, (Instant, Value)>>> = OnceLock::new();
    const TTL_SECS: u64 = 300;
    let window = window_days.unwrap_or(30);
    let cache = CACHE.get_or_init(|| Mutex::new(std::collections::HashMap::new()));
    if force != Some(true) {
        if let Some((at, cached)) = cache.lock().map_err(|e| e.to_string())?.get(&window) {
            if at.elapsed().as_secs() < TTL_SECS {
                return Ok(cached.clone());
            }
        }
    }
    let report = tokio::task::spawn_blocking(move || crate::core::usage::scan_usage(&default_sessions_root(), window))
        .await
        .map_err(|e| e.to_string())?;
    let value = serde_json::to_value(report).map_err(|e| e.to_string())?;
    cache.lock().map_err(|e| e.to_string())?.insert(window, (Instant::now(), value.clone()));
    Ok(value)
}

fn default_sessions_root() -> PathBuf {
    let home = std::env::var("USERPROFILE").or_else(|_| std::env::var("HOME")).unwrap_or_else(|_| ".".into());
    PathBuf::from(home).join(".pi").join("agent").join("sessions")
}

/// Scan a single session file (legacy fleet worker transcripts are not in the catalog).
#[tauri::command]
pub async fn sessions_scan_one(path: String) -> Result<Value, String> {
    let file = std::path::PathBuf::from(&path);
    let Some(parent) = file.parent() else { return Ok(Value::Null) };
    let target = path.replace('/', "\\").to_lowercase();
    let found = crate::core::sessions::scan_sessions(parent)
        .into_iter()
        .find(|s| s.path.to_string_lossy().replace('/', "\\").to_lowercase() == target);
    match found {
        Some(session) => serde_json::to_value(session).map_err(|e| e.to_string()),
        None => Ok(Value::Null),
    }
}

/// Read user/assistant text history from a session file for the detail timeline.
#[tauri::command]
pub async fn sessions_read_history(path: String, max: Option<usize>) -> Result<Value, String> {
    let messages = crate::core::sessions::read_session_history(&PathBuf::from(&path), max.unwrap_or(500));
    serde_json::to_value(messages).map_err(|e| e.to_string())
}

/// Lazy single-image ferry for the timeline lightbox — see read_tool_image.
#[tauri::command]
pub async fn sessions_read_tool_image(path: String, tool_call_id: String) -> Result<Value, String> {
    Ok(crate::core::sessions::read_tool_image(&PathBuf::from(&path), &tool_call_id).unwrap_or(Value::Null))
}

// ---- paste-file vault (long-clipboard transcription) ----

#[tauri::command]
pub async fn paste_file_write(content: String) -> Result<Value, String> {
    tokio::task::spawn_blocking(move || crate::core::pastefiles::write_paste(&content))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn paste_file_read(path: String) -> Result<String, String> {
    tokio::task::spawn_blocking(move || crate::core::pastefiles::read_paste(&path))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn paste_file_delete(path: String) -> Result<(), String> {
    tokio::task::spawn_blocking(move || crate::core::pastefiles::delete_paste(&path))
        .await
        .map_err(|e| e.to_string())?
}

/// Persist live-settled thinking durations into the session sidecar.
/// entries arrive as [fnv1a(text), ms] pairs already hashed by the caller.
#[tauri::command]
pub async fn thinking_durations_write(session_path: String, entries: Vec<(String, u64)>) -> Result<(), String> {
    let path = PathBuf::from(session_path);
    tokio::task::spawn_blocking(move || crate::core::sessions::write_thinking_durations(&path, &entries))
        .await
        .map_err(|e| e.to_string())?
}

/// Turn telemetry sink for the live-process-row investigation — the webview
/// records what it processed and when, flushed here at settle. plain appending
/// text so the operator can hand the file back untouched.
#[tauri::command]
pub async fn debug_append_ui_log(state: State<'_, Arc<AppState>>, session_id: String, lines: Vec<String>) -> Result<(), String> {
    let dir = state.user_data_dir.clone();
    tokio::task::spawn_blocking(move || {
        use std::io::Write;
        let path = dir.join("ui-debug.log");
        // rotate crudely past 4 MiB — the log is diagnostic, not an archive
        if let Ok(meta) = std::fs::metadata(&path) {
            if meta.len() > 4 * 1024 * 1024 {
                let _ = std::fs::rename(&path, dir.join("ui-debug.prev.log"));
            }
        }
        let mut f = std::fs::OpenOptions::new().create(true).append(true).open(&path).map_err(|e| e.to_string())?;
        let millis = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0);
        writeln!(f, "---- turn session={} wallMs={} ----", session_id, millis).map_err(|e| e.to_string())?;
        for line in &lines {
            writeln!(f, "{}", line).map_err(|e| e.to_string())?;
        }
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

// ---- 数字员工（company）----

#[tauri::command]
pub async fn company_list_employees(state: State<'_, Arc<AppState>>) -> Result<Value, String> {
    let list = state.company.list_employees()?;
    serde_json::to_value(list).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn company_upsert_employee(state: State<'_, Arc<AppState>>, employee: Value) -> Result<Value, String> {
    let e: crate::core::company::types::Employee =
        serde_json::from_value(employee).map_err(|e| format!("employee 参数非法：{e}"))?;
    if e.name.trim().is_empty() {
        return Err("员工必须有名字".into());
    }
    serde_json::to_value(state.company.upsert_employee(e)?).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn company_delete_employee(state: State<'_, Arc<AppState>>, employee_id: String) -> Result<(), String> {
    // 内置员工（HR）不允许删除：它是招聘入口，删了就没法再招人
    if employee_id == crate::core::company::types::HR_EMPLOYEE_ID {
        return Err("内置员工不能移除".to_string());
    }
    state.company.delete_employee(&employee_id)
}

#[tauri::command]
pub async fn company_set_avatar(state: State<'_, Arc<AppState>>, employee_id: String, avatar: Value) -> Result<Value, String> {
    let a: crate::core::company::types::AgentAvatar =
        serde_json::from_value(avatar).map_err(|e| format!("avatar 参数非法：{e}"))?;
    serde_json::to_value(state.company.set_avatar(&employee_id, a)?).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn company_room_cover(state: State<'_, Arc<AppState>>, room_id: String, version: String) -> Result<Option<String>, String> {
    Ok(state.company.room_cover(&room_id, &version)?.map(crate::core::company::cover::encode))
}

#[tauri::command]
pub async fn company_set_room_cover(state: State<'_, Arc<AppState>>, room_id: String, image: Option<String>) -> Result<Option<String>, String> {
    let png = image.as_deref().map(crate::core::company::cover::decode).transpose()?;
    state.company.set_room_cover(&room_id, png)
}

#[tauri::command]
pub async fn company_list_rooms(state: State<'_, Arc<AppState>>, include_archived: Option<bool>) -> Result<Value, String> {
    let rooms = state.company.list_rooms(include_archived.unwrap_or(false))?;
    serde_json::to_value(rooms).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn company_create_room(state: State<'_, Arc<AppState>>, input: Value) -> Result<Value, String> {
    let _admission=state.work_admission.try_read().map_err(|_|"Exit in progress")?;
    let reviewed=input.get("worktreeHead").filter(|v|!v.is_null()).map(|v|v.as_str().map(str::to_owned).ok_or("Invalid baseline")).transpose()?;
    let parsed: crate::core::company::service::CreateRoomInput =
        serde_json::from_value(input).map_err(|e| format!("room 参数非法：{e}"))?;
    if let Some(id)=parsed.project_id.as_deref(){
        if id==crate::core::projects::CHAT_PROJECT_ID || parsed.employee_ids.iter().any(|e|e==crate::core::company::types::HR_EMPLOYEE_ID) || !state.projects.lock().await.get(id).is_some_and(|p|!p.archived){return Err("Project unavailable".into())}
    }
    let room=if let Some(head)=reviewed {
        let id=parsed.project_id.as_deref().ok_or("Project required")?;
        let project=state.projects.lock().await.get(id).filter(|p|!p.archived).ok_or("Project unavailable")?.path.clone();
        state.company.create_project_room(parsed,std::path::Path::new(&project),&head).await?
    } else {state.company.create_room(parsed)?};
    serde_json::to_value(room).map_err(|e|e.to_string())
}

#[tauri::command]
pub async fn company_update_room(state: State<'_, Arc<AppState>>, room_id: String, patch: Value) -> Result<Value, String> {
    let parsed: crate::core::company::service::RoomPatch =
        serde_json::from_value(patch).map_err(|e| format!("patch 参数非法：{e}"))?;
    serde_json::to_value(state.company.update_room(&room_id, parsed)?).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn company_archive_room(state: State<'_, Arc<AppState>>, room_id: String, archived: bool) -> Result<(), String> {
    state.company.archive_room(&room_id, archived)
}

#[tauri::command]
pub async fn company_list_messages(state: State<'_, Arc<AppState>>, room_id: String, before_seq: Option<i64>, limit: Option<i64>) -> Result<Value, String> {
    let msgs = state.company.list_messages(&room_id, before_seq, limit.unwrap_or(50))?;
    serde_json::to_value(msgs).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn company_list_turns(state: State<'_, Arc<AppState>>, room_id: String) -> Result<Value, String> {
    serde_json::to_value(state.company.list_turns(&room_id)?).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn company_list_employee_turns(state: State<'_, Arc<AppState>>, employee_id: String) -> Result<Value, String> {
    serde_json::to_value(state.company.list_turns_by_employee(&employee_id)?).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn company_send(
    state: State<'_, Arc<AppState>>,
    room_id: String,
    text: String,
    mentions: Option<Vec<Value>>,
    image:Option<crate::core::company::pictures::Picture>,
) -> Result<Value, String> {
    let _admission = state.work_admission.try_read().map_err(|_| "Exit in progress")?;
    let parsed: Vec<crate::core::company::types::Mention> = mentions
        .unwrap_or_default()
        .into_iter()
        .filter_map(|v| serde_json::from_value(v).ok())
        .collect();
    let outcome = state.company.clone().send_picture(&room_id,&text,Some(parsed),image).await?;
    serde_json::to_value(outcome).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn company_retry_turn(state: State<'_, Arc<AppState>>, turn_id: String) -> Result<String, String> {
    let _admission = state.work_admission.try_read().map_err(|_| "Exit in progress")?;
    state.company.clone().retry_turn(&turn_id)
}

#[tauri::command]
pub async fn company_stop(state: State<'_, Arc<AppState>>, room_id: String, turn_id: Option<String>) -> Result<(), String> {
    state.company.clone().stop(&room_id, turn_id).await
}

#[tauri::command]
pub async fn company_mark_read(state: State<'_, Arc<AppState>>, room_id: String) -> Result<(), String> {
    state.company.mark_read(&room_id)
}

#[tauri::command]
pub async fn company_pending_memories(state: State<'_, Arc<AppState>>) -> Result<Value, String> {
    serde_json::to_value(state.company.pending_memories()?).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn company_patch_profile(state: State<'_, Arc<AppState>>, employee_id: String, patch: Value) -> Result<Value, String> {
    let patch = serde_json::from_value(patch).map_err(|e| e.to_string())?;
    serde_json::to_value(state.company.patch_profile(&employee_id, patch)?).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn company_memory_counts(state: State<'_, Arc<AppState>>) -> Result<Value, String> {
    let pairs = state.company.memory_counts()?;
    let map: std::collections::HashMap<String, u32> = pairs.into_iter().collect();
    serde_json::to_value(map).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn company_memory(state: State<'_, Arc<AppState>>, employee_id: String) -> Result<Value, String> {
    serde_json::to_value(state.company.memory_snapshot(&employee_id)?).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn company_memory_write(state: State<'_, Arc<AppState>>, employee_id: String, text: String) -> Result<Value, String> {
    serde_json::to_value(state.company.memory_write(&employee_id, &text)?).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn company_archive_facts(state: State<'_, Arc<AppState>>, employee_id: String, change: Option<(String, bool)>) -> Result<Vec<String>, String> {
    state.company.archive_facts(&employee_id, change)
}

#[tauri::command]
pub async fn company_memory_delete(state: State<'_, Arc<AppState>>, employee_id: String, index: usize) -> Result<Value, String> {
    serde_json::to_value(state.company.memory_delete(&employee_id, index)?).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn company_memory_accept(state: State<'_, Arc<AppState>>, pending_id: String, accept: bool) -> Result<(), String> {
    state.company.memory_accept(&pending_id, accept)
}

// ---- HR（招聘助手）----

/// HR 会话的固定 id / 工作目录。它是内置会话，不是员工：不进名册。
const HR_SESSION_ID: &str = "apix-hr";

/// 招聘助手的人格：三件事问清楚 → 一句话确认 → 调一次 hire_employee。
/// 技能清单来自现有员工，保证标签一致；模型链只在操作者点名时填写。
fn hr_persona(skills: &[String]) -> String {
    let catalog = if skills.is_empty() {
        "（还没有员工挂过技能，按岗位自己起短标签，2–6 个字）".to_string()
    } else {
        skills.join(" / ")
    };
    format!(
        "你是这家公司的 HR，负责把老板的一句需求变成一名数字员工。

工作方式：
1. 先问清楚三件事，缺一件就不要建档：① 这个人做什么（一句话）② 长期跟着项目还是只做这一件事 ③ 要挂哪些技能。
2. 问清楚后，用**一段话**把岗位说明复述给老板确认（姓名 / 岗位 / 职责 / 人格 / 技能），老板点头再动手。
3. 建档只调一次 `hire_employee` 工具，参数就是确认过的岗位卡；一轮只招一个人。
4. 招完用一句话回报（谁入职了、挂了哪几项技能），不要继续问下一个需求，等老板开口。

约束：
- 不要编造老板没提过的职责；不确定的就问。
- 技能优先复用现有标签：{catalog}。确实需要新技能时，起 2–6 个字的中文短标签。
- 模型链只在老板点名要求时填写（provider/model），否则留空跟随默认通道。
- 人格层（persona）写这个人**怎么做事**的一条准则即可，不要写长篇设定。
- 不要自己改库、不要建议老板手动填表 —— 建档就是你的工作。"
    )
}

/// 确保 HR 会话存在（幂等）。返回 sessionId，UI 用它发消息、订阅事件。
#[tauri::command]
pub async fn company_hr_ensure(state: State<'_, Arc<AppState>>) -> Result<Value, String> {
    let host = state.require_host()?;
    let cwd = state.user_data_dir.join("company").join("hr");
    std::fs::create_dir_all(&cwd).map_err(|e| e.to_string())?;
    let boundary = state.settings.lock().await.settings.boundary_constraint;
    let persona = hr_persona(&state.company.skill_catalog());
    match host
        .spawn_session_ex(HR_SESSION_ID, &cwd.to_string_lossy(), None, Some(&persona), None, None, None, boundary, true)
        .await
    {
        Ok(_) => Ok(json!({ "sessionId": HR_SESSION_ID, "hrTool": true })),
        // 已经起过：host 对重复 spawn 直接报错，这里当成「已在运行」
        Err(err) if err.contains("already exists") => Ok(json!({ "sessionId": HR_SESSION_ID, "hrTool": true })),
        Err(err) => Err(err),
    }
}

// ---- pi session interaction commands ----

#[tauri::command]
pub async fn pi_spawn_session(state: State<'_, Arc<AppState>>, session_id: String, cwd: String, session_file: Option<String>, model: Option<String>, system_prompt: Option<String>, thinking_level: Option<String>) -> Result<Value, String> {
    // the scope doctrine is a settings-level contract, not a per-call choice —
    // read it fresh at spawn so mid-session settings changes apply to the
    // next spawn without any frontend threading
    let boundary = state.settings.lock().await.settings.boundary_constraint;
    state.require_host()?.spawn_session_full(&session_id, &cwd, session_file.as_deref(), system_prompt.as_deref(), model.as_deref(), None, thinking_level.as_deref(), boundary).await
}

#[tauri::command]
pub async fn pi_prompt(app: AppHandle, state: State<'_, Arc<AppState>>, session_id: String, message: String, images: Option<Vec<Value>>) -> Result<Value, String> {
    let _admission = state.work_admission.try_read().map_err(|_| "Exit in progress")?;
    let host = state.require_host()?;

    // ---- send-with-retry state machine -------------------------------------
    // The host acks a prompt within milliseconds when healthy (preflightResult
    // semantics — see host.mjs). A timeout therefore means something is genuinely
    // wrong, but NOT necessarily that the prompt never landed — the ack itself
    // may be the only casualty. Blindly retrying would double-send the user's
    // message, so every retry is gated on a get_state probe: idle host ⇒ the
    // prompt provably never registered ⇒ safe to resend; streaming host ⇒ the
    // prompt almost certainly DID land ⇒ reconcile as success and let the event
    // stream carry the turn. Only a wedged host (probe also times out) burns a
    // retry attempt on backoff.
    const ACK_CEILING: Duration = Duration::from_secs(25); // in-host ack timer is 15s; margin for transport
    const PROBE_CEILING: Duration = Duration::from_secs(6);
    const MAX_ATTEMPTS: u32 = 3;
    const TIMEOUT_ERR: &str = "pi-host response timeout";

    let mut cmd = json!({"cmd": "prompt", "sessionId": session_id, "message": message});
    if let Some(imgs) = images.as_ref().filter(|i| !i.is_empty()) {
        cmd["images"] = json!(imgs);
    }

    let emit_status = |phase: &str, extra: Value| {
        let mut payload = json!({"type": "send_status", "phase": phase});
        if let (Some(p), Some(e)) = (payload.as_object_mut(), extra.as_object()) {
            for (k, v) in e {
                p.insert(k.clone(), v.clone());
            }
        }
        let _ = app.emit("pihost://event", json!({"sessionId": session_id, "payload": payload}));
    };

    let started = std::time::Instant::now();
    let elapsed = move || started.elapsed().as_millis() as u64;

    // fast path — the overwhelmingly common case: healthy host acks at once.
    match host.call_with_timeout(cmd.clone(), ACK_CEILING).await {
        Ok(v) => return Ok(v),
        Err(e) if e == TIMEOUT_ERR => {
            emit_status("timeout_detected", json!({"elapsedMs": elapsed()}));
        }
        // validation/auth/compaction errors surface synchronously and are real
        // failures — retrying them would fail identically. pass through.
        Err(e) => return Err(e),
    }

    let epoch_at_start = prompt_epochs()
        .lock()
        .ok()
        .and_then(|e| e.get(&session_id).copied())
        .unwrap_or(0);
    let cancelled = |session_id: &str| {
        prompt_epochs()
            .lock()
            .ok()
            .and_then(|e| e.get(session_id).copied())
            .unwrap_or(0)
            != epoch_at_start
    };

    let mut attempt = 0u32;
    loop {
        if cancelled(&session_id) {
            emit_status("cancelled", json!({"elapsedMs": elapsed()}));
            return Err("发送已取消".to_string());
        }
        if attempt >= MAX_ATTEMPTS {
            // final failure — user ruling: declare total failure, terminate the
            // turn (best-effort abort; a wedged host may not even hear it).
            let _ = host.abort(&session_id).await;
            emit_status("failed", json!({"elapsedMs": elapsed(), "reason": "retry_exhausted"}));
            return Err("pi-host 无响应：重试 3 次均失败，已终止本轮".to_string());
        }
        attempt += 1;
        emit_status("retrying", json!({"attempt": attempt, "maxAttempts": MAX_ATTEMPTS, "elapsedMs": elapsed()}));

        let probe = host
            .call_with_timeout(json!({"cmd": "get_state", "sessionId": session_id}), PROBE_CEILING)
            .await;
        match probe {
            Ok(state) => {
                let streaming = state.get("isStreaming").and_then(|v| v.as_bool()).unwrap_or(false);
                if streaming {
                    // prompt almost certainly landed — do NOT double-send.
                    emit_status("reconciled", json!({"elapsedMs": elapsed()}));
                    return Ok(json!({"accepted": true, "status": "reconciled"}));
                }
                // host alive + idle ⇒ prompt never registered ⇒ safe resend.
                match host.call_with_timeout(cmd.clone(), ACK_CEILING).await {
                    Ok(v) => {
                        emit_status("success", json!({"attempt": attempt, "elapsedMs": elapsed()}));
                        return Ok(v);
                    }
                    Err(e) if e == TIMEOUT_ERR => continue,
                    Err(e) => {
                        emit_status("failed", json!({"elapsedMs": elapsed(), "reason": e}));
                        return Err(e);
                    }
                }
            }
            Err(_) => {
                // host wedged — resending into a frozen host is meaningless;
                // burn the attempt on backoff and let the loop probe again.
                let backoff = match attempt {
                    1 => Duration::from_secs(5),
                    2 => Duration::from_secs(10),
                    _ => Duration::from_secs(20),
                };
                tokio::time::sleep(backoff).await;
                continue;
            }
        }
    }
}

#[tauri::command]
pub async fn pi_abort(state: State<'_, Arc<AppState>>, session_id: String) -> Result<Value, String> {
    // bump the send-retry epoch FIRST — an in-flight pi_prompt retry loop for
    // this session must observe the user's stop intent before its next probe,
    // otherwise "probe idle ⇒ prompt never landed ⇒ resend" resurrects the
    // very message the user just aborted. epoch check is cheap insurance.
    {
        let mut epochs = prompt_epochs().lock().map_err(|e| e.to_string())?;
        *epochs.entry(session_id.clone()).or_insert(0) += 1;
    }
    state.require_host()?.abort(&session_id).await
}

#[tauri::command]
pub async fn pi_steer(state: State<'_, Arc<AppState>>, session_id: String, message: String, images: Option<Vec<Value>>) -> Result<Value, String> {
    let _admission = state.work_admission.try_read().map_err(|_| "Exit in progress")?;
    // deliberately outside the pi_prompt retry state machine: steer either
    // queues instantly or degrades into an ack-fast prompt — a timeout here is
    // a wedged host, and the honest error beats a stealth resend of a message
    // whose timing intent ("into the running turn") has already expired.
    state.require_host()?.steer(&session_id, &message, images.unwrap_or_default()).await
}

/// Per-session abort epoch — the cancellation channel between pi_abort and the
/// pi_prompt retry state machine. std Mutex (never held across await).
fn prompt_epochs() -> &'static std::sync::Mutex<std::collections::HashMap<String, u64>> {
    static EPOCHS: std::sync::OnceLock<std::sync::Mutex<std::collections::HashMap<String, u64>>> = std::sync::OnceLock::new();
    EPOCHS.get_or_init(|| std::sync::Mutex::new(std::collections::HashMap::new()))
}

/// Inspect a live session's runtime state (streaming/idle/model/message count).
#[tauri::command]
pub async fn pi_get_state(state: State<'_, Arc<AppState>>, session_id: String) -> Result<Value, String> {
    state.require_host()?.call(serde_json::json!({"cmd": "get_state", "sessionId": session_id})).await
}

/// Identity adoption: a draft spawns under a provisional client uuid, pi assigns
/// the file's real uuid at creation — rekey retires the provisional key so scan
/// identity == runtime identity == event identity (no duplicate tabs, no split brain).
#[tauri::command]
pub async fn pi_rekey_session(state: State<'_, Arc<AppState>>, old_id: String, new_id: String) -> Result<Value, String> {
    state.require_host()?.call(serde_json::json!({"cmd": "rekey_session", "oldId": old_id, "newId": new_id})).await
}

/// Operator decision on a security ask — allow or deny the gated tool call.
#[tauri::command]
pub async fn pi_security_answer(state: State<'_, Arc<AppState>>, ask_id: String, allowed: bool) -> Result<Value, String> {
    let out = state.require_host()?.security_answer(&ask_id, allowed).await;
    // The approval layer and the decision card are two doors to the same ask.
    out
}

/// Export a live session to a standalone HTML file. Returns the written path.
#[tauri::command]
pub async fn pi_export_html(state: State<'_, Arc<AppState>>, session_id: String) -> Result<Value, String> {
    state.require_host()?.export_html(&session_id).await
}

#[tauri::command]
pub async fn pi_import_scan(state: State<'_, Arc<AppState>>, source: String, project_path: String) -> Result<Value, String> {
    state.require_host()?.import_scan(&source, &project_path).await
}

#[tauri::command]
pub async fn pi_import_run(state: State<'_, Arc<AppState>>, source: String, project_path: String, source_paths: Vec<String>) -> Result<Value, String> {
    state.require_host()?.import_run(&source, &project_path, source_paths).await
}

/// Session statistics for the detail footer: tokens/cost/context usage./// Session statistics for the detail footer: tokens/cost/context usage.
#[tauri::command]
pub async fn pi_get_stats(state: State<'_, Arc<AppState>>, session_id: String) -> Result<Value, String> {
    state.require_host()?.get_stats(&session_id).await
}

/// Navigate the session tree backwards — the revert/delete primitive.
/// Passthrough to the host; the branch-aware history scan hides the
/// abandoned branch from the reloaded timeline.
#[tauri::command]
pub async fn pi_navigate_tree(state: State<'_, Arc<AppState>>, session_id: String, entry_id: String) -> Result<Value, String> {
    state
        .require_host()?
        .call(serde_json::json!({"cmd": "navigate_tree", "sessionId": session_id, "entryId": entry_id}))
        .await
}

/// Resolve a user message's tree entry by text — the anchor fallback for
/// freshly-sent messages whose entryId never reached the UI.
#[tauri::command]
pub async fn pi_resolve_user_entry(state: State<'_, Arc<AppState>>, session_id: String, text: String) -> Result<Value, String> {
    state
        .require_host()?
        .call(serde_json::json!({"cmd": "resolve_user_entry", "sessionId": session_id, "text": text}))
        .await
}

/// Fork the session at an entry into a new independent session file.
/// Returns { forkedSessionId, path, text } — text is the anchor message's
/// content for composer refill (v1 fork-before semantics).
#[tauri::command]
pub async fn pi_fork_session(state: State<'_, Arc<AppState>>, session_id: String, entry_id: String) -> Result<Value, String> {
    state
        .require_host()?
        .call(serde_json::json!({"cmd": "fork_session", "sessionId": session_id, "entryId": entry_id}))
        .await
}

/// One-shot prompt enhancement through pi-host — the rough draft leaves, a
/// sharper one returns. Passthrough to the host's enhance command; model is
/// optional (provider/model spec), the host falls back to any available model.
#[tauri::command]
pub async fn pi_enhance(state: State<'_, Arc<AppState>>, text: String, model: Option<String>) -> Result<Value, String> {
    state.require_host()?.call(serde_json::json!({"cmd": "enhance", "text": text, "model": model})).await
}

/// Hot-switch the model of a live session without restarting it.
#[tauri::command]
pub async fn pi_set_model(state: State<'_, Arc<AppState>>, session_id: String, model: String, thinking_level: Option<String>) -> Result<Value, String> {
    let model = model.trim().to_string();
    if model.is_empty() {
        return Err("model must not be empty".to_string());
    }
    state.require_host()?.set_model(&session_id, &model, thinking_level.as_deref()).await
}

#[tauri::command]
pub async fn pi_destroy_session(state: State<'_, Arc<AppState>>, session_id: String) -> Result<Value, String> {
    state.require_host()?.destroy_session(&session_id).await
}

// ---- terminal commands ----

#[tauri::command]
pub async fn terminal_spawn(app: AppHandle, state: State<'_, Arc<AppState>>, cwd: String, shell: Option<String>, cols: Option<u16>, rows: Option<u16>) -> Result<Value, String> {
    let candidates = crate::core::terminal::shell_candidates();
    let chosen = shell
        .and_then(|s| candidates.iter().find(|c| c.shell == s || c.command == s).cloned())
        .or_else(|| candidates.iter().find(|c| c.available).cloned())
        .ok_or("no available shell found")?;
    let session = state.terminal.spawn(&PathBuf::from(&cwd), &chosen.command, &chosen.args, cols.unwrap_or(80), rows.unwrap_or(24))?;
    // Forward this session's batched output into the webview. Backend owns batching
    // (16ms/64k); the VT handshake reply obligation stays in xterm.js on the UI side
    // (documented in core/terminal.rs — the backend passes bytes through untouched).
    let id = session.id.clone();
    let mut rx = session.output_tx.subscribe();
    let app_clone = app.clone();
    let id_for_emit = id.clone();
    tokio::spawn(async move {
        loop {
            match rx.recv().await {
                Ok(data) => {
                    let _ = app_clone.emit("terminal://output", json!({"id": id_for_emit, "data": data}));
                }
                Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
                Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
            }
        }
    });
    Ok(json!({"id": id, "shell": chosen.shell}))
}

#[tauri::command]
pub async fn terminal_write(state: State<'_, Arc<AppState>>, id: String, data: String) -> Result<(), String> {
    state.terminal.get(&id).ok_or("terminal session not found")?.write(&data)
}

#[tauri::command]
pub async fn terminal_resize(state: State<'_, Arc<AppState>>, id: String, cols: u16, rows: u16) -> Result<(), String> {
    state.terminal.get(&id).ok_or("terminal session not found")?.resize(cols, rows)
}

#[tauri::command]
pub async fn terminal_close(state: State<'_, Arc<AppState>>, id: String) -> Result<(), String> {
    state.terminal.close(&id)
}

#[tauri::command]
pub async fn git_is_repo(cwd: String) -> Result<bool, String> {
    Ok(crate::core::git::GitService::is_repo(std::path::Path::new(&cwd)).await)
}

#[tauri::command]
pub async fn git_branches(cwd: String) -> Result<Value, String> {
    let info = crate::core::git::GitService::branches(std::path::Path::new(&cwd)).await?;
    serde_json::to_value(info).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn git_status(cwd: String) -> Result<Value, String> {
    let entries = crate::core::git::GitService::status(std::path::Path::new(&cwd)).await?;
    serde_json::to_value(entries).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn git_log(cwd: String, max_entries: Option<usize>) -> Result<Value, String> {
    let entries = crate::core::git::GitService::log(std::path::Path::new(&cwd), max_entries.unwrap_or(60), None, false).await?;
    serde_json::to_value(entries).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn git_diff_file(cwd: String, group: String, file_path: String) -> Result<String, String> {
    crate::core::git::GitService::diff_file(std::path::Path::new(&cwd), &group, &file_path).await
}

#[tauri::command]
pub async fn git_stage(cwd: String, paths: Vec<String>) -> Result<(), String> {
    crate::core::git::GitService::stage(std::path::Path::new(&cwd), &paths).await
}

#[tauri::command]
pub async fn git_unstage(cwd: String, paths: Vec<String>) -> Result<(), String> {
    crate::core::git::GitService::unstage(std::path::Path::new(&cwd), &paths).await
}

#[tauri::command]
pub async fn git_commit(cwd: String, message: String) -> Result<(), String> {
    crate::core::git::GitService::commit(std::path::Path::new(&cwd), &message).await
}

#[tauri::command]
pub async fn git_checkout(cwd: String, branch: String) -> Result<(), String> {
    crate::core::git::GitService::checkout(std::path::Path::new(&cwd), &branch).await
}

#[tauri::command]
pub async fn git_create_branch(cwd: String, name: String) -> Result<(), String> {
    crate::core::git::GitService::create_branch(std::path::Path::new(&cwd), &name).await
}

/// Emit a synthetic pihost event — decisive probe for the emit→listen pipe.
#[tauri::command]
pub async fn debug_emit_test(app: AppHandle) -> Result<(), String> {
    app.emit("pihost://event", json!({"sessionId": "debug", "payload": {"type": "debug_ping"}})).map_err(|e| e.to_string())
}

// ---- event bridge ----

/// Forward pi-host events + terminal output into the webview. Started once at setup.
pub fn start_event_bridge(app: AppHandle, state: Arc<AppState>) {
    if let Some(host) = &state.pihost {
        let mut rx = host.subscribe();
        let app_clone = app.clone();
        let state_bridge = Arc::clone(&state);
        tokio::spawn(async move {
            loop {
                match rx.recv().await {
                    Ok(PiHostEvent::SessionEvent { session_id, payload }) => {
                        #[cfg(debug_assertions)]
                        {
                            use std::io::Write;
                            if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(std::env::temp_dir().join("apix-pihost-stderr.log")) {
                                let _ = writeln!(f, "[bridge] event type={} sid={}", payload.get("type").and_then(|t| t.as_str()).unwrap_or("?"), session_id);
                            }
                        }
                        let _ = app_clone.emit("pihost://event", json!({"sessionId": session_id, "payload": payload}));
                    }
                    Ok(PiHostEvent::SecurityAsk { session_id, ask_id, tool, detail, level }) => {
                        #[cfg(debug_assertions)]
                        {
                            use std::io::Write;
                            if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(std::env::temp_dir().join("apix-pihost-stderr.log")) {
                                let _ = writeln!(f, "[bridge] SECURITY-ASK tool={} sid={}", tool, session_id);
                            }
                        }
                        // 审批只走全局浮层：ask 阻塞到人回答，allow/deny 由 security_answer 送回 host
                        let _ = app_clone.emit(
                            "pihost://security-ask",
                            json!({"sessionId": session_id, "askId": ask_id, "tool": tool, "detail": detail, "level": level}),
                        );
                    }
                    Ok(PiHostEvent::SecurityAskExpired { session_id, ask_id }) => {
                        let _ = app_clone.emit("pihost://security-ask-expired", json!({"sessionId": session_id, "askId": ask_id}));
                    }
                    Ok(PiHostEvent::HostExited { clean }) => {
                        let _ = app_clone.emit("pihost://event", json!({"type": "host_exited", "clean": clean}));
                    }
                    Ok(PiHostEvent::Log { level, message }) => {
                        let _ = app_clone.emit("pihost://event", json!({"type": "host_log", "level": level, "message": message}));
                    }
                    Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
                    Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
                }
            }
        });
    }

}

/// Security level switching — the composer mode control. The policy file is the
/// single source of truth; the pi-host gate hot-reloads it on mtime change (2s
/// throttle), so a write here propagates to every live session without restart.
/// Global semantics: the switch sets defaultLevelId — sessions without an explicit
/// per-session override follow it immediately, which matches the operator's mental
/// model of "the mode I picked is the mode that's running".
#[tauri::command]
pub async fn security_get_level(state: State<'_, Arc<AppState>>) -> Result<Value, String> {
    let path = state.user_data_dir.join("security-policy.json");
    let text = std::fs::read_to_string(&path).map_err(|e| e.to_string())?;
    let config: Value = serde_json::from_str(&text).map_err(|e| e.to_string())?;
    let level = config
        .get("defaultLevelId")
        .and_then(|v| v.as_str())
        .unwrap_or("standard")
        .to_string();
    let levels: Vec<Value> = config
        .get("levels")
        .and_then(|l| l.as_array())
        .map(|arr| {
            arr.iter()
                .map(|l| serde_json::json!({
                    "id": l.get("id").and_then(|i| i.as_str()).unwrap_or(""),
                    "name": l.get("name").and_then(|i| i.as_str()).unwrap_or(""),
                    "description": l.get("description").and_then(|i| i.as_str()).unwrap_or(""),
                }))
                .collect()
        })
        .unwrap_or_default();
    Ok(serde_json::json!({ "level": level, "levels": levels }))
}

#[tauri::command]
pub async fn security_set_level(state: State<'_, Arc<AppState>>, level: String) -> Result<(), String> {
    let path = state.user_data_dir.join("security-policy.json");
    let text = std::fs::read_to_string(&path).map_err(|e| e.to_string())?;
    let mut config: Value = serde_json::from_str(&text).map_err(|e| e.to_string())?;
    // validate against the policy's own level table — a typo must not silently
    // fall back to standard inside the gate
    let known = config
        .get("levels")
        .and_then(|l| l.as_array())
        .map(|arr| arr.iter().any(|l| l.get("id").and_then(|i| i.as_str()) == Some(level.as_str())))
        .unwrap_or(false);
    if !known {
        return Err(format!("unknown security level: {level}"));
    }
    let obj = config.as_object_mut().ok_or("security policy is not an object")?;
    obj.insert("defaultLevelId".into(), Value::String(level));
    let out = serde_json::to_string_pretty(&config).map_err(|e| e.to_string())?;
    std::fs::write(&path, out).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn reveal_path(state: State<'_, Arc<AppState>>, path: String) -> Result<(), String> {
    let roots = project_roots(&state).await;
    tokio::task::spawn_blocking(move || {
        let p = std::path::PathBuf::from(&path);
        // same sandbox discipline as file reads — project-rooted paths only
        let canon = p.canonicalize().map_err(|e| e.to_string())?;
        // canonicalize the roots too — on Windows canonicalize() emits
        // verbatim \?\ paths, and a verbatim path never starts_with a
        // plain root. a root that doesn't exist falls back to its raw form
        let canon_roots: Vec<std::path::PathBuf> = roots
            .iter()
            .map(|r| r.canonicalize().unwrap_or_else(|_| r.clone()))
            .collect();
        let allowed = canon_roots.iter().any(|r| canon.starts_with(r));
        if !allowed {
            return Err("path outside project roots".to_string());
        }
        #[cfg(target_os = "windows")]
        {
            std::process::Command::new("explorer.exe")
                .arg(format!("/select,{}", canon.display()))
                .spawn()
                .map_err(|e| e.to_string())?;
        }
        #[cfg(target_os = "macos")]
        {
            std::process::Command::new("open")
                .arg("-R")
                .arg(&canon)
                .spawn()
                .map_err(|e| e.to_string())?;
        }
        #[cfg(all(unix, not(target_os = "macos")))]
        {
            let parent = canon.parent().ok_or("no parent")?;
            std::process::Command::new("xdg-open")
                .arg(parent)
                .spawn()
                .map_err(|e| e.to_string())?;
        }
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Open a file with its default associated application (double-click semantics).
/// Same sandbox discipline as reveal_path — project-rooted paths only.
#[tauri::command]
pub async fn open_path(state: State<'_, Arc<AppState>>, path: String) -> Result<(), String> {
    let roots = project_roots(&state).await;
    tokio::task::spawn_blocking(move || {
        let p = std::path::PathBuf::from(&path);
        let canon = p.canonicalize().map_err(|e| e.to_string())?;
        // canonicalize the roots too — on Windows canonicalize() emits
        // verbatim \?\ paths, and a verbatim path never starts_with a
        // plain root. a root that doesn't exist falls back to its raw form
        let canon_roots: Vec<std::path::PathBuf> = roots
            .iter()
            .map(|r| r.canonicalize().unwrap_or_else(|_| r.clone()))
            .collect();
        let allowed = canon_roots.iter().any(|r| canon.starts_with(r));
        if !allowed {
            return Err("path outside project roots".to_string());
        }
        #[cfg(target_os = "windows")]
        {
            // explorer with a bare file argument launches the association —
            // the same resolution shell-execute uses for a double-click
            std::process::Command::new("explorer.exe")
                .arg(&canon)
                .spawn()
                .map_err(|e| e.to_string())?;
        }
        #[cfg(target_os = "macos")]
        {
            std::process::Command::new("open")
                .arg(&canon)
                .spawn()
                .map_err(|e| e.to_string())?;
        }
        #[cfg(all(unix, not(target_os = "macos")))]
        {
            std::process::Command::new("xdg-open")
                .arg(&canon)
                .spawn()
                .map_err(|e| e.to_string())?;
        }
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn pick_folder() -> Result<Option<String>, String> {
    tokio::task::spawn_blocking(|| {
        rfd::FileDialog::new()
            .set_title("选择工作区文件夹")
            .pick_folder()
            .map(|p| p.display().to_string())
    })
    .await
    .map_err(|e| e.to_string())
}
