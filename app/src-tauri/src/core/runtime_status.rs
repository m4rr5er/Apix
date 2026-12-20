//! Read-only runtime discovery. No caller-provided URLs, commands or packages.
pub mod install;
use super::pihost::locate::{host_script_path, locate_pi, node_available, node_npm_available};
pub use install::managed;
use semver::Version;
use serde::Serialize;
use std::{
    io::Read,
    path::Path,
    time::{Duration, Instant},
};

const NPM: &str = "https://registry.npmjs.org/@earendil-works%2fpi-coding-agent/latest";
const MIRROR: &str = "https://registry.npmmirror.com/@earendil-works%2fpi-coding-agent/latest";
const LIMIT: usize = 256 * 1024;

#[derive(Serialize)]
pub struct Line {
    route: &'static str,
    ms: Option<u64>,
    version: Option<String>,
}
#[derive(Serialize)]
pub struct Status {
    installed: Option<String>,
    invalid: bool,
    latest: Option<String>,
    newer: bool,
    selected: Option<&'static str>,
    lines: Vec<Line>,
    node: bool,
    npm: bool,
    host: bool,
}
fn version(bytes: &[u8]) -> Option<Version> {
    if bytes.len() > LIMIT {
        return None;
    }
    let value: serde_json::Value = serde_json::from_slice(bytes).ok()?;
    if value.get("name")?.as_str()? != "@earendil-works/pi-coding-agent" {
        return None;
    }
    let raw = value.get("version")?.as_str()?;
    if raw.len() > 80 {
        return None;
    }
    Version::parse(raw).ok()
}
fn installed(entry: &Path) -> Option<Version> {
    let path = entry.parent()?.parent()?.join("package.json");
    let mut data = Vec::new();
    std::fs::File::open(path)
        .ok()?
        .take((LIMIT + 1) as u64)
        .read_to_end(&mut data)
        .ok()?;
    version(&data)
}
#[cfg(windows)]
pub(crate) fn proxy_url() -> Option<String> {
    let key = windows_registry::CURRENT_USER
        .open(r"Software\Microsoft\Windows\CurrentVersion\Internet Settings")
        .ok()?;
    if key.get_u32("ProxyEnable").ok()? != 1 {
        return None;
    }
    let server = key.get_string("ProxyServer").ok()?;
    let host = if server.contains('=') {
        server
            .split(';')
            .find_map(|p| p.trim().strip_prefix("https="))?
    } else {
        server.trim()
    };
    if host.is_empty() || host.contains(['@', '/', '?', '#', '\\']) {
        return None;
    }
    Some(format!("http://{host}"))
}
#[cfg(not(windows))]
pub(crate) fn proxy_url() -> Option<String> {
    None
}
async fn fetch(route: &str, url: &str, limit: usize) -> Option<Vec<u8>> {
    let mut builder = reqwest::Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(if limit == LIMIT { 7 } else { 45 }))
        .redirect(reqwest::redirect::Policy::none());
    if route == "proxy" {
        builder = builder.proxy(reqwest::Proxy::https(proxy_url()?).ok()?);
    }
    let mut reply = builder.build().ok()?.get(url).send().await.ok()?;
    if !reply.status().is_success() {
        return None;
    }
    let mut body = Vec::new();
    while let Some(bytes) = reply.chunk().await.ok()? {
        if body.len() + bytes.len() > limit {
            return None;
        }
        body.extend_from_slice(&bytes);
    }
    Some(body)
}
async fn query(route: &str) -> Option<Version> {
    version(&fetch(route, if route == "mirror" { MIRROR } else { NPM }, LIMIT).await?)
}
async fn probe(route: &'static str, policy: &str) -> Option<Line> {
    if policy != "auto" && route != policy {
        return None;
    }
    let now = Instant::now();
    let version = query(route).await.map(|v| v.to_string());
    let ms = version.as_ref().map(|_| now.elapsed().as_millis() as u64);
    Some(Line { route, ms, version })
}
// A mirror is not an authority on whether a newer official release exists.
fn select(lines: &[Line]) -> Option<&Line> {
    let official = lines
        .iter()
        .find(|l| l.route != "mirror" && l.version.is_some());
    lines
        .iter()
        .filter(|l| {
            l.ms.is_some() && l.version.is_some() && official.is_none_or(|o| o.version == l.version)
        })
        .min_by_key(|l| l.ms)
}
#[tauri::command]
pub async fn runtime_pick_node_folder() -> Result<Option<String>, String> {
    let picked = tokio::task::spawn_blocking(|| {
        rfd::FileDialog::new()
            .set_title("选择 Node.js 文件夹")
            .pick_folder()
    })
    .await
    .map_err(|e| e.to_string())?;
    let Some(dir) = picked else { return Ok(None) };
    let node = tokio::task::spawn_blocking(move || {
        crate::core::pihost::locate::set_node_override(&dir)
    })
    .await
    .map_err(|e| e.to_string())??;
    Ok(Some(node.to_string_lossy().to_string()))
}

#[tauri::command]
pub fn runtime_clear_node_override() -> Result<(), String> {
    crate::core::pihost::locate::clear_node_override()
}

#[tauri::command]
pub async fn runtime_status(route: String, online: bool) -> Result<Status, String> {
    if !matches!(route.as_str(), "auto" | "direct" | "proxy" | "mirror") {
        return Err("invalid route".into());
    }
    let (local, invalid, node, npm, host) = tokio::task::spawn_blocking(|| {
        let node = node_available();
        let npm = node_npm_available();
        let host = host_script_path().is_some();
        let Some(pi) = locate_pi() else {
            return (None, false, node, npm, host);
        };
        let local = installed(Path::new(&pi.sdk_entry));
        let invalid = local.is_none();
        (local, invalid, node, npm, host)
    })
    .await
    .map_err(|_| "runtime lookup failed")?;
    let lines = if online {
        let (direct, proxy, mirror) = tokio::join!(
            probe("direct", &route),
            probe("proxy", &route),
            probe("mirror", &route)
        );
        [direct, proxy, mirror]
            .into_iter()
            .flatten()
            .collect::<Vec<_>>()
    } else {
        Vec::new()
    };
    let best = select(&lines);
    let latest = best.and_then(|line| line.version.clone());
    let newer = local
        .as_ref()
        .zip(latest.as_ref())
        .is_some_and(|(here, remote)| {
            Version::parse(remote).is_ok_and(|v| v.cmp_precedence(here).is_gt())
        });
    Ok(Status {
        installed: local.map(|v| v.to_string()),
        invalid,
        latest,
        newer,
        selected: best.map(|l| l.route),
        lines,
        node,
        npm,
        host,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn accepts_only_bounded_pi_metadata() {
        assert!(version(br#"{"name":"other","version":"9.0.0"}"#).is_none());
        assert!(
            version(br#"{"name":"@earendil-works/pi-coding-agent","version":"latest"}"#).is_none()
        );
        assert!(version(&vec![0; LIMIT + 1]).is_none());
        assert_eq!(
            version(br#"{"name":"@earendil-works/pi-coding-agent","version":"1.10.0"}"#).unwrap(),
            Version::new(1, 10, 0)
        );
    }
    #[test]
    fn fast_stale_mirror_cannot_win() {
        let mut lines = [
            Line {
                route: "direct",
                ms: Some(145),
                version: Some("2.0.0".into()),
            },
            Line {
                route: "mirror",
                ms: Some(5),
                version: Some("1.0.0".into()),
            },
        ];
        assert_eq!(select(&lines).unwrap().route, "direct");
        lines[1].version = lines[0].version.clone();
        assert_eq!(select(&lines).unwrap().route, "mirror");
        assert!(select(&[]).is_none());
    }
    #[test]
    fn settings_keep_native_grants_and_roll_back_failed_writes() {
        use super::super::settings::SettingsStore;
        let dir = tempfile::tempdir().unwrap();
        let mut store = SettingsStore::load(dir.path().into());
        let mut next = store.settings.clone();
        next.notebook_dir = Some(dir.path().into());
        next.hidden_models.push("provider/id".into());
        store.commit(next).unwrap();
        assert_eq!(store.settings.notebook_dir, None);
        assert_eq!(
            SettingsStore::load(dir.path().into()).settings,
            store.settings
        );
        let mut next = store.settings.clone();
        next.route = "foreign".into();
        assert!(store.commit(next.clone()).is_err());
        next.route = "direct".into();
        store.dir = dir.path().join("settings.json");
        assert!(store.commit(next).is_err());
        assert_eq!(store.settings.route, "auto");
    }
}
