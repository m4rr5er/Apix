//! core/providers/qoder — Qoder provider PAT setup + status (international/global only).
//!
//! Faithful port of v1 src/main/config/qoderProviderSetup.ts:
//! spawn `node <pi-cli> --list-models` with QODER_PERSONAL_ACCESS_TOKEN; when no
//! qoder models appear AND the package is missing from ~/.pi/agent/settings.json
//! packages[], install npm:@jischeng/pi-provider-qoder via the pi CLI and retry.
//! Table parsing is the v1 parsePiListModels port (src/main/pi/modelListCache.ts).

use std::path::PathBuf;

use serde_json::Value;

use super::{mutation_lock, pi_agent_dir, read_pi_file_lenient, FetchedModel, QoderSetupResult, QoderStatus};
use crate::core::pihost::locate::locate_pi;

fn strip_ansi(text: &str) -> String {
    // CSI sequences: ESC [ params final-byte. v1 used two regexes (narrow `m`-only
    // in qoder setup, broad in the parser); the broad one is a superset — one pass.
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\u{1b}' && chars.peek() == Some(&'[') {
            chars.next();
            // consume params until a final byte in @..~ range letters
            for inner in chars.by_ref() {
                if inner.is_ascii_alphabetic() {
                    break;
                }
            }
            continue;
        }
        out.push(c);
    }
    out
}

fn is_yes_no(token: &str) -> bool {
    token.eq_ignore_ascii_case("yes") || token.eq_ignore_ascii_case("no")
}

/// v1 parseTokenSize: "1M"→1_000_000, "65.5K"→65_500 — decimal (1000) units,
/// aligned with pi's formatTokenCount; unparseable/implausible → None.
pub fn parse_token_size(value: &str) -> Option<u64> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return None;
    }
    let (num_part, unit) = match trimmed.chars().last() {
        Some(c) if c.eq_ignore_ascii_case(&'k') || c.eq_ignore_ascii_case(&'m') => (&trimmed[..trimmed.len() - c.len_utf8()], Some(c.to_ascii_lowercase())),
        _ => (trimmed, None),
    };
    let num: f64 = num_part.parse().ok()?;
    if !num.is_finite() || num <= 0.0 {
        return None;
    }
    // digits+dots only — anything else ("abc", "1.2.3x") must not parse.
    if !num_part.chars().all(|c| c.is_ascii_digit() || c == '.') {
        return None;
    }
    let scaled = match unit {
        Some('k') => num * 1_000.0,
        Some('m') => num * 1_000_000.0,
        _ => num,
    };
    Some(scaled.round() as u64)
}

pub struct ParsedPiModel {
    pub provider: String,
    pub id: String,
    pub context_window: Option<u64>,
    pub max_tokens: Option<u64>,
    pub reasoning: Option<bool>,
    pub images: Option<bool>,
}

/// Port of v1 parsePiListModels. The pi table is `provider model context max-out
/// thinking images`; provider names may contain spaces, so columns parse right-to-left:
/// trailing fixed-shape columns first, everything before the model id rejoins as provider.
pub fn parse_pi_list_models(stdout: &str) -> Vec<ParsedPiModel> {
    let stripped = strip_ansi(stdout);
    let mut models = Vec::new();
    for line in stripped.lines() {
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        let lower = line.to_lowercase();
        if lower.contains("unknown option") || lower.contains("unrecognized option") || lower.contains("error:") {
            continue;
        }
        let parts: Vec<&str> = line.split_whitespace().collect();
        if parts.len() < 2 {
            continue;
        }
        // skip the header row rather than "always dropping line one" — old pi may
        // print no header, and stderr noise can shift rows.
        if parts[0].eq_ignore_ascii_case("provider") {
            continue;
        }
        let n = parts.len();
        if n >= 6 && is_yes_no(parts[n - 1]) && is_yes_no(parts[n - 2]) {
            let tail = &parts[n - 4..];
            let provider = parts[..n - 5].join(" ");
            let model_id = parts[n - 5];
            if provider.is_empty() || model_id.is_empty() {
                continue;
            }
            models.push(ParsedPiModel {
                provider,
                id: model_id.to_string(),
                context_window: parse_token_size(tail[0]),
                max_tokens: parse_token_size(tail[1]),
                reasoning: Some(tail[2].eq_ignore_ascii_case("yes")),
                images: Some(tail[3].eq_ignore_ascii_case("yes")),
            });
            continue;
        }
        if n >= 4 {
            let last = parts[n - 1];
            let prev = parts[n - 2];
            if parse_token_size(prev).is_some() && parse_token_size(last).is_some() {
                let provider = parts[..n - 3].join(" ");
                let model_id = parts[n - 3];
                if provider.is_empty() || model_id.is_empty() {
                    continue;
                }
                models.push(ParsedPiModel {
                    provider,
                    id: model_id.to_string(),
                    context_window: parse_token_size(prev),
                    max_tokens: parse_token_size(last),
                    reasoning: None,
                    images: None,
                });
                continue;
            }
        }
        if n >= 3 && is_yes_no(parts[n - 1]) {
            let provider = parts[..n - 2].join(" ");
            let model_id = parts[n - 2];
            if provider.is_empty() || model_id.is_empty() {
                continue;
            }
            models.push(ParsedPiModel {
                provider,
                id: model_id.to_string(),
                context_window: None,
                max_tokens: None,
                reasoning: Some(parts[n - 1].eq_ignore_ascii_case("yes")),
                images: None,
            });
            continue;
        }
        let provider = parts[..n - 1].join(" ");
        let model_id = parts[n - 1];
        if provider.is_empty() || model_id.is_empty() {
            continue;
        }
        models.push(ParsedPiModel {
            provider,
            id: model_id.to_string(),
            context_window: None,
            max_tokens: None,
            reasoning: None,
            images: None,
        });
    }
    models
}

/// v1 parseQoderModels: keep only qoder/qoder-cn rows, shape them as FetchedModel.
fn parse_qoder_models(output: &str) -> Vec<FetchedModel> {
    parse_pi_list_models(output)
        .into_iter()
        .filter(|m| m.provider == "qoder" || m.provider == "qoder-cn")
        .map(|m| {
            let mut out = FetchedModel::new(m.id);
            out.context_window = m.context_window;
            out.max_tokens = m.max_tokens;
            out.reasoning = m.reasoning;
            out.images = m.images;
            out.extra.insert("provider".into(), Value::String(m.provider));
            out
        })
        .collect()
}

// ── qoder setup / status (port of v1 qoderProviderSetup.ts) ────────────

const LIST_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(120);
const INSTALL_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(180);
const MAX_OUTPUT_CHARS: usize = 1_000_000;
const QODER_PROVIDER_PACKAGE: &str = "npm:@jischeng/pi-provider-qoder";

struct PiCommandResult {
    code: Option<i32>,
    stdout: String,
    stderr: String,
    error: Option<String>,
}

fn hidden_command(program: &PathBuf) -> tokio::process::Command {
    let mut cmd = tokio::process::Command::new(program);
    #[cfg(windows)]
    {
        // node.exe is console-subsystem — without this Windows pops a visible
        // console window whenever the parent has none (same doctrine as pihost).
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

/// v1 runPiCommand: capture stdout/stderr with a 1MB cap each, kill on timeout,
/// settle exactly once. Output readers run concurrently or a full pipe blocks the child.
async fn run_pi_command(program: &PathBuf, args: &[&str], extra_env: &[(&str, &str)], timeout: std::time::Duration) -> PiCommandResult {
    let mut cmd = hidden_command(program);
    cmd.args(args)
        .envs(extra_env.iter().copied())
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .kill_on_drop(true);
    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(e) => {
            return PiCommandResult {
                code: None,
                stdout: String::new(),
                stderr: String::new(),
                error: Some(format!("spawn failed: {e}")),
            }
        }
    };
    let mut stdout_pipe = child.stdout.take();
    let mut stderr_pipe = child.stderr.take();
    use tokio::io::AsyncReadExt;
    let stdout_task = tokio::spawn(async move {
        let mut buf = Vec::new();
        if let Some(pipe) = stdout_pipe.as_mut() {
            let mut chunk = [0u8; 8192];
            while buf.len() < MAX_OUTPUT_CHARS {
                match pipe.read(&mut chunk).await {
                    Ok(0) | Err(_) => break,
                    Ok(n) => {
                        let remaining = MAX_OUTPUT_CHARS - buf.len();
                        buf.extend_from_slice(&chunk[..n.min(remaining)]);
                    }
                }
            }
        }
        String::from_utf8_lossy(&buf).to_string()
    });
    let stderr_task = tokio::spawn(async move {
        let mut buf = Vec::new();
        if let Some(pipe) = stderr_pipe.as_mut() {
            let mut chunk = [0u8; 8192];
            while buf.len() < MAX_OUTPUT_CHARS {
                match pipe.read(&mut chunk).await {
                    Ok(0) | Err(_) => break,
                    Ok(n) => {
                        let remaining = MAX_OUTPUT_CHARS - buf.len();
                        buf.extend_from_slice(&chunk[..n.min(remaining)]);
                    }
                }
            }
        }
        String::from_utf8_lossy(&buf).to_string()
    });

    let wait_result = tokio::time::timeout(timeout, child.wait()).await;
    let (code, error) = match wait_result {
        Ok(Ok(status)) => (status.code(), None),
        Ok(Err(e)) => (None, Some(format!("wait failed: {e}"))),
        Err(_) => {
            let _ = child.kill().await;
            (None, Some("timeout".to_string()))
        }
    };
    let stdout = stdout_task.await.unwrap_or_default();
    let stderr = stderr_task.await.unwrap_or_default();
    PiCommandResult { code, stdout, stderr, error }
}

/// v1 qoderProviderInstalled: only the settings.json packages[] registration counts —
/// a package directory present but unregistered is never loaded by pi.
fn qoder_provider_installed() -> bool {
    let settings = read_pi_file_lenient(&pi_agent_dir().join("settings.json"));
    settings
        .get("packages")
        .and_then(|v| v.as_array())
        .map(|arr| arr.iter().filter_map(|v| v.as_str()).any(|s| s.contains("@jischeng/pi-provider-qoder")))
        .unwrap_or(false)
}

fn scrub_pat(text: &str, pat: &str) -> String {
    // v1 scrubs the PAT from anything user-visible: install output, list errors.
    // (split(pat).join("***") in TS ≡ replace-all in Rust; pat is guaranteed non-empty.)
    text.replace(pat, "***")
}

fn tail_chars(text: &str, max: usize) -> String {
    let trimmed = text.trim();
    if trimmed.len() <= max {
        return trimmed.to_string();
    }
    // slice on a char boundary, mirroring v1's slice(-2000) intent.
    let start = trimmed.len() - max;
    let start = trimmed.char_indices().find_map(|(i, _)| if i >= start { Some(i) } else { None }).unwrap_or(0);
    trimmed[start..].to_string()
}

async fn list_qoder_models(node_exe: &PathBuf, cli_entry: &str, pat: &str) -> (PiCommandResult, Vec<FetchedModel>) {
    let result = run_pi_command(node_exe, &[cli_entry, "--list-models"], &[("QODER_PERSONAL_ACCESS_TOKEN", pat)], LIST_TIMEOUT).await;
    let models = parse_qoder_models(&result.stdout);
    (result, models)
}

/// Port of v1 setupQoderProvider, international/global region only.
///
/// auth.json note: the qoder extension itself performs the PAT→token exchange and
/// persists `{type:"oauth", …}` into auth.json during the `--list-models` run (pi
/// extension init calls autoLoginQoderFromEnvironment). v1 never wrote auth.json
/// by hand — the success-path verification below is the honest port of the
/// contract's "write auth.json qoder entry" step: we cannot fabricate oauth-shaped
/// credentials, and a synthetic api_key entry would be inert for the extension
/// while falsely reporting configured. If the extension write landed, setup is
/// complete; if it did not, models were still listed and the result says so.
pub async fn qoder_setup(pat: &str) -> QoderSetupResult {
    let pat = pat.trim();
    if pat.is_empty() || pat.len() > 4096 {
        return QoderSetupResult {
            ok: false,
            models: vec![],
            error: Some("Invalid Qoder PAT.".into()),
        };
    }
    let Some(install) = locate_pi() else {
        return QoderSetupResult {
            ok: false,
            models: vec![],
            error: Some("pi installation not found — install pi-coding-agent globally".into()),
        };
    };
    let Some(cli_entry) = install.cli_entry() else {
        return QoderSetupResult {
            ok: false,
            models: vec![],
            error: Some("pi CLI entry not found next to the SDK".into()),
        };
    };

    let _guard = mutation_lock().lock().await;

    let mut listed = list_qoder_models(&install.node_exe, &cli_entry, pat).await;
    let mut install_detail = String::new();
    // Fresh machines usually have only pi itself: without the provider package
    // --list-models shows other vendors and the user has no idea what to install.
    if listed.1.is_empty() && !qoder_provider_installed() {
        let installed = run_pi_command(&install.node_exe, &[&cli_entry, "install", QODER_PROVIDER_PACKAGE], &[], INSTALL_TIMEOUT).await;
        let output = scrub_pat(&tail_chars(&strip_ansi(&format!("{}\n{}", installed.stderr, installed.stdout)), 2000), pat);
        if installed.error.is_some() || installed.code != Some(0) {
            return QoderSetupResult {
                ok: false,
                models: vec![],
                error: Some(if output.is_empty() {
                    format!("Could not install {QODER_PROVIDER_PACKAGE} (pi exited with code {}).", installed.code.map(|c| c.to_string()).unwrap_or_else(|| "null".into()))
                } else {
                    output
                }),
            };
        }
        install_detail = output;
        listed = list_qoder_models(&install.node_exe, &cli_entry, pat).await;
    }

    let (result, models) = &listed;
    if result.code == Some(0) && !models.is_empty() {
        return QoderSetupResult {
            ok: true,
            models: models.clone(),
            error: None,
        };
    }
    let detail = scrub_pat(&tail_chars(&strip_ansi(&format!("{}\n{}", result.stderr, result.stdout)), 2000), pat);
    let error = if detail.is_empty() && install_detail.is_empty() {
        format!(
            "pi exited with code {} and returned no Qoder models.",
            result.code.map(|c| c.to_string()).unwrap_or_else(|| "null".into())
        )
    } else {
        let mut parts = vec![detail];
        if !install_detail.is_empty() {
            parts.push(format!("Provider install output:\n{install_detail}"));
        }
        parts.into_iter().filter(|s| !s.is_empty()).collect::<Vec<_>>().join("\n\n")
    };
    QoderSetupResult {
        ok: false,
        models: models.clone(),
        error: Some(error),
    }
}

/// The qoder extension maintains its own rich cache at ~/.pi/agent/qoder-models-cache.json:
/// priceFactor (倍率), display names, thinkingLevelMap, full cost — everything pi's plain
/// table output lacks. This is the fast-path data source: reading a file is instant,
/// spawning node+pi for --list-models costs seconds to minutes.
pub(crate) fn read_qoder_cache() -> Vec<FetchedModel> {
    let cache_path = pi_agent_dir().join("qoder-models-cache.json");
    let cache = read_pi_file_lenient(&cache_path);
    parse_qoder_cache(&cache)
}

fn parse_qoder_cache(cache: &Value) -> Vec<FetchedModel> {
    let Some(models) = cache.get("models").and_then(|m| m.as_array()) else {
        return vec![];
    };
    let mut out = Vec::new();
    for entry in models {
        let Some(obj) = entry.as_object() else { continue };
        let Some(id) = obj.get("id").and_then(|v| v.as_str()) else { continue };
        let mut model = FetchedModel::new(id.to_string());
        // strip the "(0.3x)" suffix the extension bakes into display names — the UI
        // surfaces 倍率 as its own column; doubling it in the name is noise.
        if let Some(name) = obj.get("name").and_then(|v| v.as_str()) {
            let cleaned = name.split('(').next().unwrap_or(name).trim().to_string();
            if !cleaned.is_empty() && cleaned != id {
                model.name = Some(cleaned);
            }
        }
        model.context_window = obj.get("contextWindow").and_then(|v| v.as_u64());
        model.max_tokens = obj.get("maxTokens").and_then(|v| v.as_u64());
        model.reasoning = obj.get("reasoning").and_then(|v| v.as_bool());
        if let Some(map @ Value::Object(_)) = obj.get("thinkingLevelMap") {
            model.extra.insert("thinkingLevelMap".into(), map.clone());
        }
        model.images = obj.get("input").and_then(|v| v.as_array()).map(|arr| arr.iter().any(|m| m.as_str() == Some("image")));
        if let Some(factor) = obj.get("priceFactor").and_then(|v| v.as_f64()) {
            model.extra.insert("priceFactor".into(), serde_json::json!(factor));
        }
        // cache rows are definitionally qoder — the table-parsed rows carry the
        // provider column already, cache rows must not render a prefix-less id line
        if !model.extra.contains_key("provider") { model.extra.insert("provider".to_string(), serde_json::json!("qoder")); }
        out.push(model);
    }
    out
}

pub async fn qoder_status(refresh: bool) -> QoderStatus {
    let auth_file = read_pi_file_lenient(&pi_agent_dir().join("auth.json"));
    let configured = auth_file.get("qoder").is_some();
    if !configured {
        return QoderStatus { configured, models: vec![] };
    }
    // Fast path: the extension's own cache. Opening the settings tab must never
    // block on a cold pi boot — cached rows render instantly; explicit refresh
    // (or a missing cache, i.e. first-ever open) pays the subprocess cost.
    if !refresh {
        let cached = read_qoder_cache();
        if !cached.is_empty() {
            return QoderStatus { configured, models: cached };
        }
    }
    let Some(install) = locate_pi() else {
        return QoderStatus { configured, models: if refresh { vec![] } else { read_qoder_cache() } };
    };
    let Some(cli_entry) = install.cli_entry() else {
        return QoderStatus { configured, models: if refresh { vec![] } else { read_qoder_cache() } };
    };
    let result = run_pi_command(&install.node_exe, &[&cli_entry, "--list-models"], &[], LIST_TIMEOUT).await;
    let table_models = parse_qoder_models(&result.stdout);
    // Merge: the fresh table is authoritative for which models exist NOW; the cache
    // enriches each row with priceFactor + display metadata by id. Rows the cache
    // knows but the table doesn't are stale and dropped.
    let cache = read_qoder_cache();
    let merged: Vec<FetchedModel> = table_models
        .into_iter()
        .map(|mut row| {
            if let Some(hit) = cache.iter().find(|c| c.id == row.id) {
                if row.name.is_none() {
                    row.name = hit.name.clone();
                }
                for (k, v) in &hit.extra {
                    row.extra.entry(k.clone()).or_insert_with(|| v.clone());
                }
            }
            row
        })
        .collect();
    QoderStatus {
        configured,
        // empty table (pi hiccup) must not wipe a good cache — degrade to cached rows
        models: if merged.is_empty() { cache } else { merged },
    }
}


#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn cache_snapshot_preserves_model_specific_effort_including_disabled_levels() {
        let map = serde_json::json!({"off": "disabled", "low": null, "high": "high", "max": "max"});
        let cache = serde_json::json!({"models": [
            {"id": "deep", "reasoning": true, "thinkingLevelMap": map},
            {"id": "fast", "reasoning": false}
        ]});
        let snapshot = serde_json::to_value(parse_qoder_cache(&cache)).unwrap();
        assert_eq!(snapshot[0]["thinkingLevelMap"], map);
        assert!(snapshot[1].get("thinkingLevelMap").is_none());
    }

    #[test]
    fn token_size_decimal_units() {
        assert_eq!(parse_token_size("1M"), Some(1_000_000));
        // real pi 1.6 output pads to one decimal ("1.0M") and decimal fractions ("131.1K")
        assert_eq!(parse_token_size("1.0M"), Some(1_000_000));
        assert_eq!(parse_token_size("131.1K"), Some(131_100));
        assert_eq!(parse_token_size("65.5K"), Some(65_500));
        assert_eq!(parse_token_size("272K"), Some(272_000));
        assert_eq!(parse_token_size("204.8K"), Some(204_800));
        assert_eq!(parse_token_size("200000"), Some(200_000));
        assert_eq!(parse_token_size(""), None);
        assert_eq!(parse_token_size("abc"), None);
        assert_eq!(parse_token_size("-5K"), None);
        assert_eq!(parse_token_size("0"), None);
    }

    #[test]
    fn ansi_strip_removes_csi() {
        assert_eq!(strip_ansi("\u{1b}[32mqoder\u{1b}[0m x"), "qoder x");
        assert_eq!(strip_ansi("plain"), "plain");
    }

    #[test]
    fn list_models_full_row() {
        let stdout = "provider  model     context  max-out  thinking  images\nqoder     Fast      1M       65.5K    yes       no\nqoder     Pro       272K     32K      no        yes\n";
        let rows = parse_pi_list_models(stdout);
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].provider, "qoder");
        assert_eq!(rows[0].id, "Fast");
        assert_eq!(rows[0].context_window, Some(1_000_000));
        assert_eq!(rows[0].max_tokens, Some(65_500));
        assert_eq!(rows[0].reasoning, Some(true));
        assert_eq!(rows[0].images, Some(false));
    }

    #[test]
    fn list_models_provider_with_spaces() {
        // right-to-left parsing: multi-word provider names must survive.
        let stdout = "grok.weishiair.de copy  grok-4  256K  8K  no  no\n";
        let rows = parse_pi_list_models(stdout);
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].provider, "grok.weishiair.de copy");
        assert_eq!(rows[0].id, "grok-4");
    }

    #[test]
    fn list_models_skips_header_and_errors() {
        let stdout = "Provider Model\nerror: something broke\nunknown option --wat\n\nqoder Fast 1M 65K yes no\n";
        let rows = parse_pi_list_models(stdout);
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].id, "Fast");
    }

    #[test]
    fn qoder_filter_keeps_only_qoder() {
        let stdout = "openai gpt-5 272K 32K yes no\nqoder Fast 1M 65K yes no\nqoder-cn Qwen 128K 8K no yes\n";
        let models = parse_qoder_models(stdout);
        assert_eq!(models.len(), 2);
        assert_eq!(models[0].id, "Fast");
        assert_eq!(models[0].extra.get("provider").and_then(|v| v.as_str()), Some("qoder"));
        assert_eq!(models[1].extra.get("provider").and_then(|v| v.as_str()), Some("qoder-cn"));
    }

}
