//! core/pihost/locate — pi installation discovery, v2 simplification of PiLocator.
//! Blueprint scope: win32 global npm paths only, WSL cut. Probe order is deterministic;
//! `npm root -g` fallback covers exotic installs at the cost of one slowish spawn.

use std::path::PathBuf;

pub struct PiInstall {
    pub node_exe: PathBuf,
    /// Path to pi-coding-agent's dist/index.js — host.mjs imports it.
    pub sdk_entry: String,
}

impl PiInstall {
    /// Resolve the pi CLI entry (the bin target, e.g. dist/bundle/cli.js).
    ///
    /// sdk_entry is dist/index.js — a pure library re-export; `node dist/index.js
    /// --list-models` runs silently and exits 0 with no output (verified against
    /// pi 1.6.0). CLI invocations (qoder setup's --list-models / install) need the
    /// real bin entry: read package.json `bin.pi` first, then probe known layouts.
    pub fn cli_entry(&self) -> Option<String> {
        let sdk = PathBuf::from(&self.sdk_entry);
        // <pkg>/dist/index.js → package root is two levels up.
        let pkg_root = sdk.parent()?.parent()?;
        if let Ok(body) = std::fs::read_to_string(pkg_root.join("package.json")) {
            if let Ok(parsed) = serde_json::from_str::<serde_json::Value>(&body) {
                let bin = parsed.get("bin");
                let rel = bin
                    .and_then(|b| b.get("pi"))
                    .and_then(|v| v.as_str())
                    .or_else(|| bin.and_then(|b| b.as_str()));
                if let Some(rel) = rel {
                    let candidate = pkg_root.join(rel.replace('/', std::path::MAIN_SEPARATOR_STR));
                    if candidate.exists() {
                        return Some(candidate.to_string_lossy().to_string());
                    }
                }
            }
        }
        for rel in ["dist/bundle/cli.js", "dist/cli.js"] {
            let candidate = pkg_root.join(rel.replace('/', std::path::MAIN_SEPARATOR_STR));
            if candidate.exists() {
                return Some(candidate.to_string_lossy().to_string());
            }
        }
        None
    }
}

/// Probe well-known node installations, then fall back to `npm root -g`.
pub fn locate_pi() -> Option<PiInstall> {
    if let Some(managed) = crate::core::runtime_status::managed() { return Some(managed); }
    locate_global()
}

pub(crate) fn bundled_node() -> Option<PathBuf> {
    node_candidates().into_iter().map(|p| p.join("node.exe"))
        .find(|file| file.is_file() && file.with_file_name("node_modules/npm/bin/npm-cli.js").is_file())
}

fn locate_global() -> Option<PiInstall> {
    for node_dir in node_candidates() {
        let node_exe = node_dir.join("node.exe");
        let sdk = node_dir.join("node_modules").join("@earendil-works").join("pi-coding-agent").join("dist").join("index.js");
        if node_exe.exists() && sdk.exists() {
            return Some(PiInstall { node_exe, sdk_entry: sdk.to_string_lossy().to_string() });
        }
    }
    locate_via_npm()
}

fn node_candidates() -> Vec<PathBuf> {
    let mut out = vec![PathBuf::from(r"C:\nvm4w\nodejs"), PathBuf::from(r"C:\Program Files\nodejs")];
    if let Ok(appdata) = std::env::var("APPDATA") {
        out.push(PathBuf::from(appdata).join("npm"));
        // nvm-windows style: %APPDATA%\nvm\<version> is the symlinked current — the symlink
        // itself lives at NVM_HOME current; probe the symlink dir directly.
        out.push(PathBuf::from(r"C:\nvm4w\nodejs"));
    }
    out
}

/// Last resort: ask npm where global modules live. Slowish (~200ms) but authoritative.
fn locate_via_npm() -> Option<PiInstall> {
    let mut cmd = std::process::Command::new("npm");
    #[cfg(windows)] {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    let mut child=cmd.args(["root", "-g"]).stdout(std::process::Stdio::piped())
        .stdin(std::process::Stdio::null()).stderr(std::process::Stdio::null()).spawn().ok()?;
    let now=std::time::Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(_))=>break,
            Ok(None) if now.elapsed().as_secs()<3=>std::thread::sleep(std::time::Duration::from_millis(20)),
            _=>{let _=child.kill();let _=child.wait();return None;}
        }
    }
    let output=child.wait_with_output().ok()?;
    if !output.status.success() {
        return None;
    }
    let root = String::from_utf8_lossy(&output.stdout).trim().to_string();
    if root.is_empty() {
        return None;
    }
    let sdk = PathBuf::from(&root).join("@earendil-works").join("pi-coding-agent").join("dist").join("index.js");
    if !sdk.exists() {
        return None;
    }
    // npm root is typically inside the node install dir — node.exe is its parent or grandparent.
    let root_path = PathBuf::from(&root);
    for candidate in [root_path.parent().map(|p| p.to_path_buf()), root_path.parent().and_then(|p| p.parent()).map(|p| p.to_path_buf())].into_iter().flatten() {
        let node_exe = candidate.join("node.exe");
        if node_exe.exists() {
            return Some(PiInstall { node_exe, sdk_entry: sdk.to_string_lossy().to_string() });
        }
    }
    // Bare fallback: node on PATH exists but we can't prove location — still usable.
    Some(PiInstall { node_exe: PathBuf::from("node.exe"), sdk_entry: sdk.to_string_lossy().to_string() })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn locate_finds_real_install_on_dev_machine() {
        // Environment-coupled test: the dev machine has pi installed globally.
        // On machines without pi this returns None — both are valid outcomes;
        // what must hold is no panic and consistent shape.
        if let Some(install) = locate_pi() {
            assert!(install.sdk_entry.ends_with("index.js"), "sdk entry shape: {}", install.sdk_entry);
        }
    }
}
