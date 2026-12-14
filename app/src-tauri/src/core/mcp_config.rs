//! Global MCP configuration: never project credentials, headers, arguments or raw errors to the webview.
use super::{extension_files as files, pihost::locate::locate_pi};
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{path::Path, process::Stdio, time::Duration};
use tokio::{io::AsyncReadExt, process::Command};

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase", deny_unknown_fields)]
pub enum Change {
    Add {
        transport: String,
        target: String,
        args: Vec<String>,
        description: String,
    },
    Edit {
        description: String,
        target: Option<String>,
        args: Vec<String>,
    },
    Enable {
        enabled: bool,
    },
    Tools {
        names: Vec<String>,
        enabled: bool,
    },
    Remove,
}
fn version(value: &Value) -> String {
    Sha256::digest(value.to_string().as_bytes())
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}
fn name_ok(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 128
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}
fn display_target(v: &Value) -> String {
    if let Some(url) = v["url"].as_str() {
        return reqwest::Url::parse(url)
            .ok()
            .filter(|u| matches!(u.scheme(), "https" | "http"))
            .map(|u| u.origin().ascii_serialization())
            .unwrap_or_default();
    }
    v["command"]
        .as_str()
        .and_then(|s| Path::new(s).file_name())
        .and_then(|s| s.to_str())
        .filter(|s| !s.contains(char::is_whitespace))
        .unwrap_or("stdio")
        .to_string()
}
fn read(path: &Path) -> Result<(Option<String>, Value), String> {
    let (old, mut data) = files::config(path)?;
    if data.get("mcpServers").is_none() {
        data["mcpServers"] = json!({})
    }
    if !data["mcpServers"].is_object() {
        return Err("Invalid mcpServers".into());
    }
    Ok((old, data))
}
pub fn list(path: &Path) -> Result<Vec<Value>, String> {
    let (_, data) = read(path)?;
    Ok(data["mcpServers"].as_object().unwrap().iter().map(|(name,val)|json!({
 "name":name,"transport":if val.get("url").is_some(){"HTTP"}else{"stdio"},
 "target":display_target(val),"description":val["description"].as_str().unwrap_or(""),"enabled":val["enabled"]!=false,
 "version":version(val),"exposure":val["exposure"].as_str().unwrap_or("codemode"),
 "tools":val["toolExposure"].as_object().map(|obj|obj.keys().collect::<Vec<_>>()).unwrap_or_default(),
 "hidden":val["toolExposure"].as_object().map(|obj|obj.iter().filter_map(|(k,v)|(v=="hidden").then_some(k)).collect::<Vec<_>>()).unwrap_or_default()
 })).collect())
}
fn target_fields(
    v: &mut Value,
    transport: &str,
    target: &str,
    args: Vec<String>,
) -> Result<(), String> {
    if target.trim().is_empty()
        || target.len() > 2048
        || target.contains(char::is_control)
        || args.len() > 128
        || args
            .iter()
            .any(|s| s.len() > 2048 || s.contains(char::is_control))
    {
        return Err("Invalid MCP target".into());
    }
    match transport {
        "HTTP" => {
            let url = reqwest::Url::parse(target).map_err(|_| "Invalid URL")?;
            if !matches!(url.scheme(), "http" | "https")
                || !url.username().is_empty()
                || url.password().is_some()
                || url.query().is_some()
                || url.fragment().is_some()
                || !args.is_empty()
            {
                return Err(
                    "Use an HTTP(S) endpoint without credentials or query parameters".into(),
                );
            }
            v["url"] = json!(target)
        }
        "stdio" => {
            v["command"] = json!(target);
            v["args"] = json!(args)
        }
        _ => return Err("Unsupported transport".into()),
    }
    Ok(())
}
pub fn update(
    path: &Path,
    name: &str,
    expected: Option<String>,
    change: Change,
) -> Result<(), String> {
    if !name_ok(name) {
        return Err("Invalid MCP name".into());
    }
    let (old, mut data) = read(path)?;
    let servers = data["mcpServers"].as_object_mut().unwrap();
    if expected != servers.get(name).map(version) {
        return Err("MCP configuration changed; refresh and retry".into());
    }
    if let Change::Add {
        transport,
        target,
        args,
        description,
    } = change
    {
        if description.len() > 1024
            || servers
                .keys()
                .any(|k| k.replace('-', "_") == name.replace('-', "_"))
        {
            return Err("Invalid or duplicate service name".into());
        }
        // Adding a definition must never execute it. Enable explicitly after reviewing the command.
        let mut v = json!({"enabled":false,"description":description});
        target_fields(&mut v, &transport, &target, args)?;
        servers.insert(name.into(), v);
    } else {
        let v = servers
            .get_mut(name)
            .filter(|v| v.is_object())
            .ok_or("MCP server not found")?;
        match change {
            Change::Edit {
                description,
                target,
                args,
            } => {
                if description.len() > 1024 {
                    return Err("Description too long".into());
                }
                v["description"] = json!(description);
                if let Some(target) = target {
                    // Never forward credentials previously bound to a different endpoint or process.
                    if ["headers", "auth", "oauth", "env", "cwd"]
                        .iter()
                        .any(|k| v.get(*k).is_some())
                    {
                        return Err("Protected endpoint; create a new entry instead".into());
                    }
                    let transport = if v.get("url").is_some() {
                        "HTTP"
                    } else {
                        "stdio"
                    };
                    target_fields(v, transport, &target, args)?;
                    v["enabled"] = json!(false);
                }
            }
            Change::Enable { enabled } => v["enabled"] = json!(enabled),
            Change::Tools { names, enabled } => {
                if names.is_empty()
                    || names.len() > 1024
                    || names.iter().any(|n| {
                        n.is_empty()
                            || n.len() > 256
                            || n.contains(char::is_control)
                            || n.contains('*')
                    })
                {
                    return Err("Invalid tool name".into());
                }
                let exposure = match v["exposure"].as_str() {
                    Some("direct") => "direct",
                    Some("deferred") => "deferred",
                    _ => "codemode",
                };
                if v.get("toolExposure").is_none() {
                    v["toolExposure"] = json!({})
                }
                let overrides = v["toolExposure"]
                    .as_object_mut()
                    .ok_or("Invalid overrides")?;
                for tool in names {
                    overrides.insert(tool, json!(if enabled { exposure } else { "hidden" }));
                }
            }
            Change::Remove => {
                servers.shift_remove(name);
            }
            Change::Add { .. } => unreachable!(),
        }
    }
    files::save_config(path, old.as_deref(), &data)
}

fn report(raw: &[u8]) -> Result<Vec<Value>, String> {
    let value: Value =
        serde_json::from_slice(raw).map_err(|_| "Pi did not return a valid MCP report")?;
    let rows = value["servers"].as_array().ok_or("Missing MCP report")?;
    if value["errors"].as_array().is_some_and(|a| !a.is_empty()) {
        return Err("Pi reported invalid MCP configuration".into());
    }
    Ok(rows.iter().filter(|v|v["scope"]=="global").map(|v|json!({"name":v["name"],"state":v["state"],"tools":v["tools"],"hidden":v["tools"].as_array().into_iter().flatten().filter_map(|tool|{
        let name=tool.as_str()?;
        let exposure=v["toolExposure"].get(name).unwrap_or(&v["exposure"]);
        (exposure=="hidden").then_some(name)
    }).collect::<Vec<_>>()})).collect())
}
/// Explicit user action only. The fixed pi CLI performs handshakes and closes the temporary clients.
pub async fn check(agent: &Path) -> Result<Vec<Value>, String> {
    let install = locate_pi().ok_or("Pi not found")?;
    let cli = install.cli_entry().ok_or("Pi CLI not found")?;
    let scratch = tempfile::tempdir().map_err(|e| e.to_string())?;
    let mut cmd = Command::new(&install.node_exe);
    cmd.current_dir(scratch.path())
        .arg(cli)
        .args(["mcp", "list", "--json"])
        .env_clear()
        .env("PI_CODING_AGENT_DIR", agent);
    for key in [
        "PATH",
        "USERPROFILE",
        "HOME",
        "SystemRoot",
        "APPDATA",
        "LOCALAPPDATA",
        "TEMP",
        "TMP",
        "COMSPEC",
        "PATHEXT",
        "LANG",
        "HTTPS_PROXY",
        "HTTP_PROXY",
        "NO_PROXY",
    ] {
        if let Some(value) = std::env::var_os(key) {
            cmd.env(key, value);
        }
    }
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);
    let mut child = cmd
        .kill_on_drop(true)
        .stdout(Stdio::piped())
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| "Cannot start pi")?;
    let mut out = child
        .stdout
        .take()
        .ok_or("Pi output unavailable")?
        .take(2 * 1024 * 1024 + 1);
    let mut bytes = Vec::new();
    let result = tokio::time::timeout(Duration::from_secs(25), async {
        out.read_to_end(&mut bytes).await?;
        if bytes.len() > 2 * 1024 * 1024 {
            return Err(std::io::Error::other("report too large"));
        }
        child.wait().await
    })
    .await;
    if !matches!(result, Ok(Ok(_))) {
        let _ = child.kill().await;
        return Err("MCP check timed out or failed".into());
    }
    report(&bytes)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn preserve_other_servers_and_hide_private_fields() {
        let d = tempfile::tempdir().unwrap();
        let path = d.path().join("mcp.json");
        let original = json!({"mcpServers":{"one":{"url":"https://example.invalid/private","headers":{"A":"private"}},"two":{"command":"test","args":["private"]}},"future":1});
        files::save_config(&path, None, &original).unwrap();
        let rows = list(&path).unwrap();
        assert!(!json!(rows).to_string().contains("private"));
        let v = Some(version(&original["mcpServers"]["one"]));
        update(
            &path,
            "one",
            v.clone(),
            Change::Tools {
                names: vec!["get".into()],
                enabled: false,
            },
        )
        .unwrap();
        assert!(update(&path, "one", v, Change::Remove).is_err());
        let (_, saved) = read(&path).unwrap();
        assert_eq!(saved["future"], 1);
        assert_eq!(saved["mcpServers"]["two"], original["mcpServers"]["two"]);
        assert_eq!(saved["mcpServers"]["one"]["toolExposure"]["get"], "hidden");
    }
    #[test]
    fn hidden_server_only_counts_exposed_overrides() {
        let data = json!({"servers":[{"name":"a","scope":"global","state":"connected","exposure":"hidden","tools":["one","two"],"toolExposure":{"two":"direct"}}]});
        assert_eq!(
            report(data.to_string().as_bytes()).unwrap()[0]["hidden"],
            json!(["one"])
        );
    }
    #[test]
    fn reports_never_return_stderr_or_auth() {
        let data = json!({"servers":[{"name":"a","scope":"global","state":"error","tools":[],"error":"private","source":"private"}]});
        let rows = report(data.to_string().as_bytes()).unwrap();
        assert_eq!(rows.len(), 1);
        assert!(!json!(rows).to_string().contains("private"));
    }
    #[test]
    fn new_server_is_disabled_until_consent() {
        let d = tempfile::tempdir().unwrap();
        let path = d.path().join("mcp.json");
        update(
            &path,
            "docs",
            None,
            Change::Add {
                transport: "HTTP".into(),
                target: "https://example.invalid/mcp".into(),
                args: vec![],
                description: "".into(),
            },
        )
        .unwrap();
        assert_eq!(list(&path).unwrap()[0]["enabled"], false);
    }
}
