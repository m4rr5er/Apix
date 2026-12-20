//! core/app_update — Apix version metadata + GitHub Releases update check.
//!
//! Read-only: queries the fixed public repository release endpoint with bounded
//! responses and strict URL allowlists. Never installs, restarts, downloads an
//! executable or executes caller-provided URLs.

use crate::core::runtime_status::proxy_url;
use semver::Version;
use serde::Serialize;
use std::{process::Command, time::Duration};

const RELEASES_PAGE: &str = "https://github.com/m4rr5er/Apix/releases";
const LATEST_API: &str = "https://api.github.com/repos/m4rr5er/Apix/releases/latest";
const RELEASE_PREFIX: &str = "https://github.com/m4rr5er/Apix/releases/";
const DOWNLOAD_PREFIX: &str = "https://github.com/m4rr5er/Apix/releases/download/";
const LIMIT: usize = 256 * 1024;

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AppUpdateStatus {
    /// Installed application version (from Cargo/tauri manifest).
    pub current: String,
    pub latest: Option<String>,
    pub newer: bool,
    pub tag: Option<String>,
    pub name: Option<String>,
    pub url: Option<String>,
    pub download: Option<String>,
    pub published_at: Option<String>,
    pub notes: Option<String>,
}

fn current_version() -> Version {
    Version::parse(env!("CARGO_PKG_VERSION")).unwrap_or_else(|_| Version::new(0, 0, 0))
}

fn valid_release_url(raw: &str) -> bool {
    let lower = raw.to_ascii_lowercase();
    raw.len() <= 400
        && (lower == RELEASES_PAGE.to_ascii_lowercase() || lower.starts_with(&RELEASE_PREFIX.to_ascii_lowercase()))
        && raw.chars().all(|c| !c.is_whitespace() && !c.is_control() && !matches!(c, '"' | '\'' | '<' | '>' | '`' | '\\'))
}

fn valid_download_url(raw: &str) -> bool {
    let lower = raw.to_ascii_lowercase();
    raw.len() <= 500
        && lower.starts_with(&DOWNLOAD_PREFIX.to_ascii_lowercase())
        && raw.chars().all(|c| !c.is_whitespace() && !c.is_control() && !matches!(c, '"' | '\'' | '<' | '>' | '`' | '\\'))
}

fn bounded_text(value: &serde_json::Value, key: &str, max_chars: usize) -> Option<String> {
    let text = value.get(key)?.as_str()?.trim();
    if text.is_empty() {
        return None;
    }
    Some(text.chars().take(max_chars).collect())
}

/// Parse a GitHub release payload against a known current version.
/// Drafts and prereleases never announce an update.
pub(crate) fn parse_release(bytes: &[u8], current: &Version) -> Option<AppUpdateStatus> {
    if bytes.is_empty() || bytes.len() > LIMIT {
        return None;
    }
    let value: serde_json::Value = serde_json::from_slice(bytes).ok()?;
    if value.get("draft").and_then(|v| v.as_bool()).unwrap_or(false)
        || value.get("prerelease").and_then(|v| v.as_bool()).unwrap_or(false)
    {
        return None;
    }
    let tag = value.get("tag_name")?.as_str()?.trim().to_string();
    if tag.is_empty() || tag.len() > 80 {
        return None;
    }
    let raw = tag.strip_prefix('v').or_else(|| tag.strip_prefix('V')).unwrap_or(&tag);
    let latest = Version::parse(raw).ok()?;
    if !latest.pre.is_empty() || !latest.build.is_empty() {
        return None;
    }
    let html = value.get("html_url").and_then(|v| v.as_str()).unwrap_or("");
    let url = valid_release_url(html).then(|| html.to_string()).or_else(|| Some(RELEASES_PAGE.to_string()));
    let download = value
        .get("assets")
        .and_then(|v| v.as_array())
        .and_then(|assets| {
            assets.iter().take(128).find_map(|asset| {
                let name = asset.get("name")?.as_str()?;
                let ok_name = name.starts_with("Apix_") && name.ends_with("_x64-setup.exe") && name.len() <= 120;
                let raw = asset.get("browser_download_url")?.as_str()?;
                (ok_name && valid_download_url(raw)).then(|| raw.to_string())
            })
        });
    let published_at = bounded_text(&value, "published_at", 64);
    let notes = bounded_text(&value, "body", 4000);
    Some(AppUpdateStatus {
        current: current.to_string(),
        latest: Some(latest.to_string()),
        newer: latest.cmp_precedence(current).is_gt(),
        tag: Some(tag),
        name: bounded_text(&value, "name", 160),
        url,
        download,
        published_at,
        notes,
    })
}

async fn fetch_latest(route: &str) -> Option<Vec<u8>> {
    let mut builder = reqwest::Client::builder()
        .timeout(Duration::from_secs(7))
        .redirect(reqwest::redirect::Policy::none());
    if route == "proxy" {
        builder = builder.proxy(reqwest::Proxy::https(&proxy_url()?).ok()?);
    } else {
        builder = builder.no_proxy();
    }
    let mut reply = builder
        .build()
        .ok()?
        .get(LATEST_API)
        .header("Accept", "application/vnd.github+json")
        .header("X-GitHub-Api-Version", "2022-11-28")
        .header("User-Agent", format!("Apix/{}", env!("CARGO_PKG_VERSION")))
        .send()
        .await
        .ok()?;
    if !reply.status().is_success() {
        return None;
    }
    let mut body = Vec::new();
    while let Some(chunk) = reply.chunk().await.ok()? {
        if body.len() + chunk.len() > LIMIT {
            return None;
        }
        body.extend_from_slice(&chunk);
    }
    Some(body)
}

async fn fetch_with_route(route: &str) -> Option<Vec<u8>> {
    match route {
        "direct" => fetch_latest("direct").await,
        "proxy" => fetch_latest("proxy").await,
        _ => {
            let direct = fetch_latest("direct");
            let via_proxy = async {
                if proxy_url().is_some() {
                    fetch_latest("proxy").await
                } else {
                    None
                }
            };
            let (a, b) = tokio::join!(direct, via_proxy);
            a.or(b)
        }
    }
}

#[tauri::command]
pub fn app_version() -> String {
    env!("CARGO_PKG_VERSION").to_string()
}

#[tauri::command]
pub async fn app_update_check(route: String, online: bool) -> Result<AppUpdateStatus, String> {
    if !matches!(route.as_str(), "auto" | "direct" | "proxy" | "mirror") {
        return Err("invalid route".into());
    }
    let current = current_version();
    let current_text = env!("CARGO_PKG_VERSION").to_string();
    if !online {
        return Ok(AppUpdateStatus {
            current: current_text,
            latest: None,
            newer: false,
            tag: None,
            name: None,
            url: Some(RELEASES_PAGE.to_string()),
            download: None,
            published_at: None,
            notes: None,
        });
    }
    let bytes = fetch_with_route(&route)
        .await
        .ok_or_else(|| "github unavailable".to_string())?;
    let mut status = parse_release(&bytes, &current).ok_or_else(|| "invalid release".to_string())?;
    status.current = current_text;
    Ok(status)
}

fn launch_url(url: &str) -> Result<(), String> {
    if !valid_release_url(url) && !valid_download_url(url) {
        return Err("invalid release url".into());
    }
    if url.chars().any(|c| matches!(c, '&' | '|' | '<' | '>' | '^' | '%' | '!')) {
        return Err("invalid release url".into());
    }
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        Command::new("rundll32.exe")
            .args(["url.dll,FileProtocolHandler", url])
            .creation_flags(0x0800_0000)
            .spawn()
            .map(|_| ())
            .map_err(|e| e.to_string())?;
        return Ok(());
    }
    #[cfg(target_os = "macos")]
    {
        Command::new("open").arg(url).spawn().map(|_| ()).map_err(|e| e.to_string())?;
        return Ok(());
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        Command::new("xdg-open").arg(url).spawn().map(|_| ()).map_err(|e| e.to_string())?;
        return Ok(());
    }
    #[allow(unreachable_code)]
    Err("unsupported platform".into())
}

#[tauri::command]
pub fn app_open_release(url: String) -> Result<(), String> {
    launch_url(&url)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture(tag: &str, draft: bool, prerelease: bool) -> Vec<u8> {
        serde_json::json!({
            "tag_name": tag,
            "name": "Apix 0.2.0",
            "draft": draft,
            "prerelease": prerelease,
            "html_url": "https://github.com/m4rr5er/Apix/releases/tag/v0.2.0",
            "published_at": "2026-12-21T00:00:00Z",
            "body": "Release notes",
            "assets": [{
                "name": "Apix_0.2.0_x64-setup.exe",
                "browser_download_url": "https://github.com/m4rr5er/Apix/releases/download/v0.2.0/Apix_0.2.0_x64-setup.exe"
            }]
        })
        .to_string()
        .into_bytes()
    }

    #[test]
    fn compares_semver_and_extracts_valid_installer_asset() {
        let current = Version::new(0, 1, 0);
        let status = parse_release(&fixture("v0.2.0", false, false), &current).unwrap();
        assert_eq!(status.current, "0.1.0");
        assert_eq!(status.latest.as_deref(), Some("0.2.0"));
        assert!(status.newer);
        assert_eq!(status.name.as_deref(), Some("Apix 0.2.0"));
        assert!(status.download.as_deref().unwrap().ends_with("Apix_0.2.0_x64-setup.exe"));
        let same = parse_release(&fixture("v0.1.0", false, false), &current).unwrap();
        assert!(!same.newer);
        let older = parse_release(&fixture("v0.0.9", false, false), &current).unwrap();
        assert!(!older.newer);
        assert!(parse_release(&fixture("v0.2.0", true, false), &current).is_none());
        assert!(parse_release(&fixture("v0.2.0", false, true), &current).is_none());
        assert!(parse_release(&fixture("latest", false, false), &current).is_none());
        assert!(parse_release(&vec![0; LIMIT + 1], &current).is_none());
    }

    #[test]
    fn rejects_foreign_urls_and_shell_metacharacters() {
        assert!(valid_release_url("https://github.com/m4rr5er/Apix/releases/tag/v0.2.0"));
        assert!(valid_release_url("https://github.com/M4RR5ER/APIX/releases/tag/v0.2.0"));
        assert!(!valid_release_url("https://github.com/other/repo/releases/tag/v0.2.0"));
        assert!(!valid_release_url("javascript:alert(1)"));
        assert!(!valid_release_url("https://github.com/m4rr5er/Apix/releases/tag/a b"));
        assert!(valid_download_url("https://github.com/m4rr5er/Apix/releases/download/v0.2.0/Apix_0.2.0_x64-setup.exe"));
        assert!(!valid_download_url("https://evil.example/Apix_0.2.0_x64-setup.exe"));
        assert!(launch_url("https://evil.example/x").is_err());
        assert!(launch_url("https://github.com/m4rr5er/Apix/releases/tag/v0.2.0&calc").is_err());
    }

    #[test]
    fn ignores_bad_asset_urls_instead_of_returning_them() {
        let current = Version::new(0, 1, 0);
        let mut value: serde_json::Value = serde_json::from_slice(&fixture("v0.2.0", false, false)).unwrap();
        value["assets"][0]["browser_download_url"] = serde_json::json!("https://evil.example/setup.exe");
        let status = parse_release(serde_json::to_vec(&value).unwrap().as_slice(), &current).unwrap();
        assert!(status.download.is_none());
        assert_eq!(status.url.as_deref(), Some("https://github.com/m4rr5er/Apix/releases/tag/v0.2.0"));
    }

    #[test]
    fn manifest_version_is_expected_release_version() {
        assert_eq!(app_version(), "0.1.1");
    }
}
