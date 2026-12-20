//! A manually approved, side-by-side SDK. Activation is a pointer swap for
//! the next desktop launch, never a global npm update or a host restart.
use super::{fetch, installed, proxy_url, version, Version, LIMIT, NPM};
use crate::core::pihost::locate::{bundled_node, bundled_npm, bundled_npm_cmd, locate_pi, PiInstall};
use crate::ipc::AppState;
use base64::{engine::general_purpose::STANDARD, Engine};
use sha2::{Digest, Sha512};
use std::{
    path::{Path, PathBuf},
    process::Stdio,
    sync::Arc,
    time::Duration,
};
use tauri::State;
use uuid::Uuid;

const ENTRY: &str = "node_modules/@earendil-works/pi-coding-agent/dist/index.js";
const MAX_PACKAGE: usize = 64 * 1024 * 1024;
fn root() -> Option<PathBuf> {
    let base = crate::user_data_dir();
    base.is_absolute().then(|| base.join("runtime"))
}
fn under(root: &Path, file: &Path) -> Option<PathBuf> {
    let path = file.canonicalize().ok()?;
    path.starts_with(root.canonicalize().ok()?).then_some(path)
}
fn slot(root: &Path, id: &str) -> Option<PathBuf> {
    let name = Uuid::parse_str(id).ok()?.to_string();
    let dir = under(root, &root.join(name))?;
    let entry = dir.join(ENTRY);
    if !entry.is_file() {
        return None;
    }
    under(&dir, &entry)
}
pub fn managed() -> Option<PiInstall> {
    let dir = root()?;
    let pointer = under(&dir, &dir.join("active.json"))?;
    if pointer.metadata().ok()?.len() > 512 {
        return None;
    }
    let id: String = serde_json::from_slice(&std::fs::read(pointer).ok()?).ok()?;
    let entry = slot(&dir, &id)?;
    installed(&entry)?;
    Some(PiInstall {
        node_exe: bundled_node()?,
        sdk_entry: entry.to_str()?.to_owned(),
    })
}
fn verify(metadata: &[u8], wanted: &Version, bytes: &[u8]) -> bool {
    if version(metadata).as_ref() != Some(wanted) || bytes.is_empty() || bytes.len() > MAX_PACKAGE {
        return false;
    }
    let Ok(v) = serde_json::from_slice::<serde_json::Value>(metadata) else {
        return false;
    };
    let integrity = format!("sha512-{}", STANDARD.encode(Sha512::digest(bytes)));
    v.pointer("/dist/integrity").and_then(|s| s.as_str()) == Some(integrity.as_str())
}
async fn idle(state: &AppState) -> Result<(), String> {
    if !state.company.active_work()?.is_empty() {
        return Err("busy".into());
    }
    if let Some(host) = &state.pihost {
        let result = tokio::time::timeout(Duration::from_secs(3), host.busy_sessions())
            .await
            .map_err(|_| "busy")?
            .map_err(|_| "busy")?;
        if !result.is_empty() {
            return Err("busy".into());
        }
    }
    Ok(())
}
fn target(raw: &str, local: Option<&Version>) -> Option<Version> {
    let v = Version::parse(raw).ok()?;
    (raw.len() <= 64
        && v.pre.is_empty()
        && v.build.is_empty()
        && local.is_none_or(|old| v.cmp_precedence(old).is_gt()))
    .then_some(v)
}

type Cancellation = (String, tokio::sync::oneshot::Sender<()>);
static JOB: std::sync::Mutex<Option<Cancellation>> = std::sync::Mutex::new(None);

fn cancel(job: &mut Option<Cancellation>, ticket: &str) -> bool {
    if job.as_ref().is_none_or(|(id, _)| id != ticket) {
        return false;
    }
    job.take().is_some_and(|(_, tx)| tx.send(()).is_ok())
}
#[tauri::command]
pub fn runtime_cancel(ticket: String) -> bool {
    JOB.lock().is_ok_and(|mut job| cancel(&mut job, &ticket))
}
struct Registration;
impl Drop for Registration {
    fn drop(&mut self) {
        if let Ok(mut job) = JOB.lock() {
            *job = None;
        }
    }
}
#[tauri::command]
pub async fn runtime_install(
    state: State<'_, Arc<AppState>>,
    route: String,
    expected: String,
    previous: Option<String>,
    ticket: String,
) -> Result<(), String> {
    static INSTALL: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    let _single = INSTALL.try_lock().map_err(|_| "busy")?;
    if Uuid::parse_str(&ticket).is_err() {
        return Err("invalid ticket".into());
    }
    let (tx, rx) = tokio::sync::oneshot::channel();
    *JOB.lock().map_err(|_| "busy")? = Some((ticket.clone(), tx));
    let _registration = Registration;
    tokio::select! {
        biased;
        _=rx=>Err("cancelled".into()),
        result=stage(&state,route,expected,previous,ticket)=>result,
    }
}
async fn stage(
    state: &AppState,
    route: String,
    expected: String,
    previous: Option<String>,
    ticket: String,
) -> Result<(), String> {
    if !matches!(route.as_str(), "direct" | "proxy") {
        return Err("official route required".into());
    }
    let node = bundled_node().ok_or("node")?;
    let npm_cli = bundled_npm(&node);
    let npm_cmd = if npm_cli.is_none() { bundled_npm_cmd(&node) } else { None };
    if npm_cli.is_none() && npm_cmd.is_none() {
        return Err("node".into());
    }
    let local =
        tokio::task::spawn_blocking(|| locate_pi().map(|pi| installed(Path::new(&pi.sdk_entry))))
            .await
            .map_err(|_| "local")?;
    if local == Some(None)
        || local
            .as_ref()
            .and_then(|x| x.as_ref())
            .map(ToString::to_string)
            != previous
    {
        return Err("changed".into());
    }
    let wanted = target(&expected, local.flatten().as_ref()).ok_or("invalid version")?;
    idle(&state).await?;
    // Never use a mirror as the root of trust. A fresh registry response
    // binds the selected release to its SHA-512; metadata URLs are ignored.
    let meta = fetch(&route, NPM, LIMIT).await.ok_or("offline")?;
    if version(&meta) != Some(wanted.clone()) {
        return Err("changed".into());
    }
    let url = format!(
        "https://registry.npmjs.org/@earendil-works/pi-coding-agent/-/pi-coding-agent-{wanted}.tgz"
    );
    let bytes = fetch(&route, &url, MAX_PACKAGE).await.ok_or("offline")?;
    if !verify(&meta, &wanted, &bytes) {
        return Err("integrity".into());
    }
    let base = crate::user_data_dir();
    let dir = root().ok_or("directory")?;
    std::fs::create_dir_all(&dir).map_err(|_| "directory")?;
    under(&base, &dir).ok_or("directory")?;
    let id = Uuid::new_v4().to_string();
    let staging = tempfile::tempdir_in(&dir).map_err(|_| "directory")?;
    let work = staging.path();
    std::fs::write(work.join("package.json"), b"{\"private\":true}").map_err(|_| "directory")?;
    std::fs::write(work.join("sdk.tgz"), bytes).map_err(|_| "directory")?;
    // Isolate npm from the user's projects, configuration, hooks and registry
    // credentials. Do not pass through shell strings or run lifecycle scripts.
    let mut cmd = if let Some(cli) = &npm_cli {
        let mut c = tokio::process::Command::new(&node);
        c.arg(cli);
        c
    } else {
        // npm.cmd fallback: run through cmd.exe with an explicit args array
        // (never a constructed shell string) and a PATH containing only this
        // Node distribution plus Windows system folders.
        let mut c = tokio::process::Command::new("cmd.exe");
        c.args(["/D", "/C"]).arg(npm_cmd.as_ref().ok_or("node")?);
        c
    };
    cmd.env_clear().env("npm_config_cache", work.join("cache"));
    if npm_cli.is_none() {
        let system_root = std::path::PathBuf::from(std::env::var_os("SystemRoot").unwrap_or_else(|| r"C:\Windows".into()));
        let node_dir = node.parent().map(|p| p.to_path_buf()).unwrap_or_default();
        let path = format!(
            "{};{}",
            node_dir.display(),
            system_root.join("System32").display()
        );
        cmd.env("PATH", path).env("PATHEXT", ".COM;.EXE;.BAT;.CMD");
    }
    cmd.current_dir(&work)
        .kill_on_drop(true)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    for key in [
        "SystemRoot",
        "TEMP",
        "TMP",
        "LOCALAPPDATA",
        "APPDATA",
        "USERPROFILE",
    ] {
        if let Some(value) = std::env::var_os(key) {
            cmd.env(key, value);
        }
    }
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);
    if route == "proxy" {
        cmd.env("HTTPS_PROXY", proxy_url().ok_or("proxy")?);
    }
    cmd.args([
            "install",
            "--ignore-scripts",
            "--no-audit",
            "--no-fund",
            "--no-save",
            "--no-package-lock",
            "--engine-strict",
            "--registry=https://registry.npmjs.org/",
            "--userconfig=./empty.npmrc",
            "--globalconfig=./global.npmrc",
            "--fetch-retries=1",
            "--prefix",
            ".",
            "./sdk.tgz",
        ]);
    let result = tokio::time::timeout(Duration::from_secs(150), cmd.status())
        .await
        .map_err(|_| "timeout")?
        .map_err(|_| "npm")?;
    if !result.success() {
        return Err("npm".into());
    }
    let sdk = under(work, &work.join(ENTRY))
        .filter(|p| p.is_file())
        .ok_or("entry")?;
    if installed(&sdk) != Some(wanted) {
        return Err("integrity".into());
    }
    let _permit = state.work_admission.try_write().map_err(|_| "busy")?;
    idle(&state).await?;
    // End the cancellation window before publication. A late cancellation
    // cannot report success after the pointer is committed.
    {
        let mut job = JOB.lock().map_err(|_| "busy")?;
        if job.as_ref().is_none_or(|(id, _)| id != &ticket) {
            return Err("cancelled".into());
        }
        *job = None;
    }
    std::fs::rename(work, dir.join(&id)).map_err(|_| "directory")?;
    // Keep the previous SDK intact. Never follow an existing temporary file.
    let mut tmp = tempfile::NamedTempFile::new_in(&dir).map_err(|_| "directory")?;
    serde_json::to_writer(&mut tmp, &id).map_err(|_| "directory")?;
    tmp.as_file().sync_all().map_err(|_| "directory")?;
    tmp.persist(dir.join("active.json"))
        .map_err(|_| "directory")?;
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn cancellation_is_scoped_and_one_shot() {
        let (tx, mut rx) = tokio::sync::oneshot::channel();
        let mut slot = Some(("current".to_string(), tx));
        assert!(!cancel(&mut slot, "older"));
        assert!(cancel(&mut slot, "current"));
        assert!(rx.try_recv().is_ok());
        assert!(!cancel(&mut slot, "current"));
    }
    #[test]
    fn reject_unapproved_versions_and_bytes() {
        let wanted = Version::new(1, 10, 0);
        for v in ["1.2.0", "1.10.0", "2.0.0-beta", "latest", "../../x"] {
            assert!(target(v, Some(&wanted)).is_none());
        }
        let data = b"fixture";
        let meta=serde_json::to_vec(&serde_json::json!({"name":"@earendil-works/pi-coding-agent","version":"1.10.0","dist":{"integrity":format!("sha512-{}",STANDARD.encode(Sha512::digest(data)))}})).unwrap();
        assert!(verify(&meta, &wanted, data));
        assert!(!verify(&meta, &wanted, b"different"));
        assert!(!verify(&meta, &Version::new(2, 0, 0), data));
    }
    #[test]
    fn activation_accepts_only_an_existing_local_slot() {
        let root = tempfile::tempdir().unwrap();
        let id = Uuid::new_v4().to_string();
        let file = root.path().join(&id).join(ENTRY);
        assert!(slot(root.path(), "../../x").is_none());
        assert!(slot(root.path(), &id).is_none());
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        std::fs::write(file, b"fixture").unwrap();
        assert!(slot(root.path(), &id).is_some());
    }
}
