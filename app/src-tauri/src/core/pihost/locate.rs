//! core/pihost/locate — Windows Node/npm/pi discovery.
//!
//! Real installations vary: nodejs.org installer (per-machine, global prefix in
//! %APPDATA%\npm), nvm-windows (NVM_SYMLINK or NVM_HOME/version), Volta, Scoop,
//! fnm, portable folders on PATH, etc. Discovery is read-only, bounded and
//! deterministic; Node from PATH or standard install dirs is paired with pi
//! found in its own node_modules, %APPDATA%\npm\node_modules, or `npm root -g`.
//! Never downloads or executes caller-provided URLs or commands.

use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::{Duration, Instant};

mod discover;
mod registry;

pub struct PiInstall {
    pub node_exe: PathBuf,
    /// Path to pi-coding-agent's dist/index.js — host.mjs imports it.
    pub sdk_entry: String,
}

const SDK_REL: [&str; 4] = ["@earendil-works", "pi-coding-agent", "dist", "index.js"];

impl PiInstall {
    /// Resolve the pi CLI entry (the bin target, e.g. dist/bundle/cli.js).
    pub fn cli_entry(&self) -> Option<String> {
        let sdk = PathBuf::from(&self.sdk_entry);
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

const NODE_OVERRIDE_FILE: &str = "runtime-node.json";

fn override_file(base: &Path) -> PathBuf {
    base.join(NODE_OVERRIDE_FILE)
}

fn read_override_node(base: &Path) -> Option<PathBuf> {
    let path = override_file(base);
    let meta = std::fs::metadata(&path).ok()?;
    if meta.len() > 2048 || !meta.is_file() {
        return None;
    }
    let value: serde_json::Value = serde_json::from_slice(&std::fs::read(&path).ok()?).ok()?;
    let raw = value.get("nodeDir")?.as_str()?;
    if raw.is_empty() || raw.len() > 1024 || raw.contains('\0') {
        return None;
    }
    let dir = PathBuf::from(raw);
    if !dir.is_absolute() {
        return None;
    }
    let node = dir.join("node.exe");
    let canonical = node.canonicalize().ok()?;
    canonical.is_file().then_some(canonical)
}

/// A user-selected Node folder (Settings -> choose Node folder) is validated
/// and persisted locally as a small override; discovery stays read-only.
pub(crate) fn override_node() -> Option<PathBuf> {
    read_override_node(&crate::user_data_dir())
}

pub(crate) fn set_node_override(dir: &Path) -> Result<PathBuf, String> {
    set_node_override_at(&crate::user_data_dir(), dir)
}

fn set_node_override_at(base: &Path, dir: &Path) -> Result<PathBuf, String> {
    let canonical = dir
        .canonicalize()
        .map_err(|_| "invalid node folder".to_string())?;
    if !canonical.is_dir() {
        return Err("invalid node folder".into());
    }
    let candidate = if canonical.join("node.exe").is_file() {
        canonical.join("node.exe")
    } else if canonical.join("bin").join("node.exe").is_file() {
        canonical.join("bin").join("node.exe")
    } else {
        return Err("node.exe not found".into());
    };
    let node = candidate
        .canonicalize()
        .map_err(|_| "node.exe not found".to_string())?;
    if !node.is_file() {
        return Err("node.exe not found".into());
    }
    let node_dir = node.parent().ok_or_else(|| "invalid node folder".to_string())?;
    if npm_cli_for(&node).is_none() && !node_dir.join("npm.cmd").is_file() {
        return Err("npm not found".into());
    }
    std::fs::create_dir_all(base).map_err(|e| e.to_string())?;
    let dir_text = node_dir
        .to_str()
        .ok_or_else(|| "invalid node path".to_string())?;
    crate::core::settings::write_json_atomic(
        &override_file(base),
        &serde_json::json!({ "nodeDir": dir_text }),
    )?;
    Ok(node)
}

pub(crate) fn clear_node_override() -> Result<(), String> {
    clear_node_override_at(&crate::user_data_dir())
}

fn clear_node_override_at(base: &Path) -> Result<(), String> {
    let path = override_file(base);
    match std::fs::remove_file(&path) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e.to_string()),
    }
}

/// Probe managed runtime first, then global Node/npm/pi installations.
pub fn locate_pi() -> Option<PiInstall> {
    if let Some(managed) = crate::core::runtime_status::managed() {
        return Some(managed);
    }
    locate_global()
}

fn push_unique(out: &mut Vec<PathBuf>, path: PathBuf) {
    if path.as_os_str().is_empty() {
        return;
    }
    if !out.iter().any(|p| p == &path) {
        out.push(path);
    }
}

fn env_path_dirs() -> Vec<PathBuf> {
    let mut out = Vec::new();
    if let Some(path) = std::env::var_os("PATH") {
        for entry in std::env::split_paths(&path) {
            // PATH entries occasionally keep surrounding double quotes on Windows.
            let raw = entry.to_string_lossy();
            let trimmed = raw.trim().trim_matches('"');
            if !trimmed.is_empty() {
                push_unique(&mut out, PathBuf::from(trimmed));
            }
        }
    }
    // GUI processes can inherit a stale PATH from Explorer. Merge the live
    // registry PATH (machine + user) so Node/npm installed after login appear.
    for entry in registry::path_entries() {
        push_unique(&mut out, entry);
    }
    out
}

fn push_if_node(out: &mut Vec<PathBuf>, dir: PathBuf) {
    if dir.join("node.exe").is_file() {
        push_unique(out, dir);
    }
}

fn scan_child_nodes(out: &mut Vec<PathBuf>, parent: &Path, max: usize) {
    let Ok(entries) = std::fs::read_dir(parent) else {
        return;
    };
    let mut dirs: Vec<PathBuf> = entries
        .flatten()
        .take(max)
        .map(|e| e.path())
        .filter(|p| p.is_dir() && p.join("node.exe").is_file())
        .collect();
    // Prefer newer version directory names (v22 > v20) first.
    dirs.sort_by(|a, b| b.file_name().cmp(&a.file_name()));
    for dir in dirs {
        push_unique(out, dir);
    }
}

fn env_dir(key: &str) -> Option<PathBuf> {
    std::env::var_os(key)
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .or_else(|| {
            registry::env_value(key)
                .filter(|v| !v.trim().is_empty())
                .map(PathBuf::from)
        })
}

/// Directories that contain or may contain node.exe. PATH is authoritative first.
fn node_dirs() -> Vec<PathBuf> {
    let mut out = Vec::new();

    // 0. Explicit user-selected Node folder from Settings takes precedence.
    if let Some(node) = override_node() {
        if let Some(dir) = node.parent() {
            push_if_node(&mut out, dir.to_path_buf());
        }
    }

    // 1. PATH entries containing node.exe.
    for dir in env_path_dirs() {
        push_if_node(&mut out, dir);
    }

    // 2. Standard machine/user locations.
    let mut fixed = vec![
        PathBuf::from(r"C:\nvm4w\nodejs"),
        PathBuf::from(r"C:\Program Files\nodejs"),
        PathBuf::from(r"C:\Program Files (x86)\nodejs"),
        PathBuf::from(r"C:\nodejs"),
    ];
    if let Some(appdata) = env_dir("APPDATA") {
        fixed.push(appdata.join("nvm").join("current"));
    }
    if let Some(local) = env_dir("LOCALAPPDATA") {
        fixed.push(local.join("Programs").join("nodejs"));
        fixed.push(local.join("Programs").join("node"));
        fixed.push(local.join("nodejs"));
        fixed.push(local.join("Volta").join("bin"));
        fixed.push(local.join("Volta").join("tools").join("image").join("node"));
        fixed.push(local.join("fnm").join("aliases").join("default"));
        fixed.push(local.join("fnm").join("current"));
    }
    if let Some(program_files) = env_dir("ProgramFiles") {
        fixed.push(program_files.join("nodejs"));
    }
    if let Some(user) = env_dir("USERPROFILE") {
        fixed.push(user.join("scoop").join("apps").join("nodejs").join("current"));
        fixed.push(user.join("scoop").join("apps").join("nodejs-lts").join("current"));
        fixed.push(user.join("scoop").join("apps").join("nodejs22").join("current"));
        fixed.push(user.join("scoop").join("apps").join("nodejs20").join("current"));
    }
    for dir in fixed {
        push_if_node(&mut out, dir);
    }

    // 3. nvm-windows: explicit symlink, then version directories under NVM_HOME.
    if let Some(symlink) = env_dir("NVM_SYMLINK") {
        push_if_node(&mut out, symlink);
    }
    if let Some(nvm_home) = env_dir("NVM_HOME") {
        push_if_node(&mut out, nvm_home.clone());
        scan_child_nodes(&mut out, &nvm_home, 64);
    }

    // 3b. fnm: explicit FNM_DIR, aliases and version folders.
    if let Some(fnm) = env_dir("FNM_DIR").or_else(|| env_dir("APPDATA").map(|p| p.join("fnm"))) {
        push_if_node(&mut out, fnm.join("aliases").join("default"));
        push_if_node(&mut out, fnm.join("current"));
        for rel in [["node-versions"], ["versions"]] {
            let parent = rel.iter().fold(fnm.clone(), |p, part| p.join(part));
            scan_child_nodes(&mut out, &parent, 32);
            if let Ok(entries) = std::fs::read_dir(&parent) {
                for entry in entries.flatten().take(32) {
                    push_if_node(&mut out, entry.path().join("installation"));
                }
            }
        }
    }

    // 4. Volta: tools/image/node/<version>/node.exe.
    let volta = env_dir("VOLTA_HOME").or_else(|| env_dir("LOCALAPPDATA").map(|p| p.join("Volta")));
    if let Some(volta) = volta {
        push_if_node(&mut out, volta.join("bin"));
        let image = volta.join("tools").join("image").join("node");
        push_if_node(&mut out, image.clone());
        scan_child_nodes(&mut out, &image, 32);
    }

    // 5. Scoop: enumerate nodejs* apps if user has a nonstandard bucket app.
    if let Some(user) = env_dir("USERPROFILE") {
        let apps = user.join("scoop").join("apps");
        if let Ok(entries) = std::fs::read_dir(&apps) {
            for entry in entries.flatten().take(128) {
                let name = entry.file_name().to_string_lossy().to_lowercase();
                if name.starts_with("nodejs") {
                    push_if_node(&mut out, entry.path().join("current"));
                }
            }
        }
    }
    for key in ["SCOOP", "SCOOP_GLOBAL", "ChocolateyInstall", "N_PREFIX"] {
        if let Some(base) = env_dir(key) {
            push_if_node(&mut out, base.join("bin"));
            push_if_node(&mut out, base.join("apps").join("nodejs").join("current"));
            push_if_node(&mut out, base.join("apps").join("nodejs-lts").join("current"));
        }
    }
    push_if_node(&mut out, PathBuf::from(r"C:\ProgramData\chocolatey\bin"));

    // 6. Other Windows version managers / portable trees. Trees are scanned
    // with small fixed budgets so a custom drive/prefix is still found.
    let mut manager_roots: Vec<PathBuf> = Vec::new();
    if let Some(appdata) = env_dir("APPDATA") {
        manager_roots.push(appdata.join("nvm"));
        manager_roots.push(appdata.join("nvmd"));
        manager_roots.push(appdata.join("nodist"));
        manager_roots.push(appdata.join("nvs"));
    }
    if let Some(local) = env_dir("LOCALAPPDATA") {
        manager_roots.push(local.join("nvm"));
        manager_roots.push(local.join("nvmd"));
        manager_roots.push(local.join("nvs"));
        manager_roots.push(local.join("nodist"));
        manager_roots.push(local.join("fnm"));
        manager_roots.push(local.join("Programs").join("Nodist"));
        manager_roots.push(local.join("miniconda3"));
        manager_roots.push(local.join("anaconda3"));
        manager_roots.push(local.join("miniforge3"));
    }
    if let Some(user) = env_dir("USERPROFILE") {
        manager_roots.push(user.join(".nvm"));
        manager_roots.push(user.join(".nvmd"));
        manager_roots.push(user.join(".nodist"));
        manager_roots.push(user.join("miniconda3"));
        manager_roots.push(user.join("anaconda3"));
        manager_roots.push(user.join("miniforge3"));
        manager_roots.push(user.join("mambaforge"));
    }
    if let Some(program_files) = env_dir("ProgramFiles") {
        manager_roots.push(program_files.join("nodejs"));
    }
    if let Some(program_files_x86) = env_dir("ProgramFiles(x86)") {
        manager_roots.push(program_files_x86.join("Nodist"));
        manager_roots.push(program_files_x86.join("nodejs"));
    }
    if let Some(conda) = env_dir("CONDA_PREFIX") {
        manager_roots.push(conda.join("Library").join("bin"));
    }
    if let Some(program_data) = env_dir("ProgramData") {
        manager_roots.push(program_data.join("nvm"));
        manager_roots.push(program_data.join("scoop").join("apps"));
    }
    if let Some(base) = env_dir("NVMD_HOME") {
        manager_roots.push(base);
    }
    for root in manager_roots {
        if root.join("node.exe").is_file() {
            push_if_node(&mut out, root);
            continue;
        }
        if root.is_dir() {
            discover::scan_tree(&root, 4, 192, &mut out);
        }
        // Conda puts node.exe under Library/bin; vol/managers may have bin/.
        let nested = root.join("Library").join("bin");
        if nested.join("node.exe").is_file() {
            push_if_node(&mut out, nested);
        }
    }

    // 7. Registry App Paths + uninstall metadata (Node.js, nvm, Volta, ...).
    for dir in registry::node_dirs() {
        if dir.join("node.exe").is_file() {
            push_if_node(&mut out, dir);
        } else if dir.is_dir() {
            discover::scan_tree(&dir, 3, 128, &mut out);
        }
    }

    // 8. Bounded fallback scan only when nothing above found Node.
    if out.is_empty() {
        for dir in discover::fallback_node_dirs() {
            push_if_node(&mut out, dir);
        }
    }

    out
}

pub(crate) fn npm_cli_for(node_exe: &Path) -> Option<PathBuf> {
    let dir = node_exe.parent()?;
    let mut bases = vec![dir.to_path_buf()];
    if let Some(parent) = dir.parent() {
        bases.push(parent.to_path_buf());
    }
    for base in bases {
        for rel in [
            &["node_modules", "npm", "bin", "npm-cli.js"][..],
            &["lib", "node_modules", "npm", "bin", "npm-cli.js"][..],
            &["Library", "lib", "node_modules", "npm", "bin", "npm-cli.js"][..],
            &["lib", "node_modules", "npm", "bin", "npm-cli.js"][..],
        ] {
            let candidate = rel.iter().fold(base.clone(), |p, part| p.join(part));
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    None
}

fn first_node() -> Option<PathBuf> {
    node_dirs().into_iter().map(|d| d.join("node.exe")).find(|f| f.is_file())
}

/// Node + bundled npm, used for managed runtime installation and status.
pub(crate) fn bundled_node() -> Option<PathBuf> {
    node_dirs()
        .into_iter()
        .map(|d| d.join("node.exe"))
        .find(|node| node.is_file() && npm_cli_for(node).is_some())
}

pub(crate) fn bundled_npm(node_exe: &Path) -> Option<PathBuf> {
    npm_cli_for(node_exe)
}

/// Fallback npm launcher beside Node (`npm.cmd` / `npm.exe`) for installations
/// whose npm layout differs from the standard node_modules package folder.
pub(crate) fn bundled_npm_cmd(node_exe: &Path) -> Option<PathBuf> {
    if let Some(dir) = node_exe.parent() {
        for name in ["npm.cmd", "npm.exe"] {
            let candidate = dir.join(name);
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    for dir in env_path_dirs().into_iter().take(200) {
        let candidate = dir.join("npm.cmd");
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

pub(crate) fn node_available() -> bool {
    first_node().is_some()
}

pub(crate) fn node_npm_available() -> bool {
    if bundled_node().is_some() {
        return true;
    }
    let dirs = node_dirs();
    for dir in &dirs {
        for name in ["npm.cmd", "npm.exe", "npm"] {
            if dir.join(name).is_file() {
                return true;
            }
        }
    }
    for dir in env_path_dirs().into_iter().take(200) {
        for name in ["npm.cmd", "npm.exe", "npm"] {
            if dir.join(name).is_file() {
                return true;
            }
        }
    }
    false
}

fn direct_roots(nodes: &[PathBuf]) -> Vec<PathBuf> {
    let mut roots = Vec::new();
    for node in nodes {
        if let Some(dir) = node.parent() {
            push_unique(&mut roots, dir.join("node_modules"));
        }
    }
    // Custom npm prefixes on PATH (for example an npm bin folder):
    // look at the prefix itself, its parent and lib/node_modules.
    for dir in env_path_dirs().into_iter().take(200) {
        push_unique(&mut roots, dir.join("node_modules"));
        if let Some(parent) = dir.parent() {
            push_unique(&mut roots, parent.join("node_modules"));
            push_unique(&mut roots, parent.join("lib").join("node_modules"));
        }
    }
    for key in ["APPDATA", "LOCALAPPDATA"] {
        if let Some(base) = env_dir(key) {
            push_unique(&mut roots, base.join("npm").join("node_modules"));
        }
    }
    if let Some(user) = env_dir("USERPROFILE") {
        push_unique(&mut roots, user.join(".npm-global").join("lib").join("node_modules"));
    }
    roots
}

fn sdk_in(root: &Path) -> Option<String> {
    let sdk = SDK_REL.iter().fold(root.to_path_buf(), |p, part| p.join(part));
    sdk.is_file().then(|| sdk.to_string_lossy().to_string())
}

/// Pair a discovered Node executable with a global root containing pi.
/// Prefer a Node whose own node_modules holds pi, then a Node with bundled npm,
/// then the first available Node paired with external roots (for example APPDATA/npm).
fn find_install(node_dirs: &[PathBuf], roots: &[PathBuf]) -> Option<PiInstall> {
    let valid: Vec<&PathBuf> = node_dirs.iter().filter(|d| d.join("node.exe").is_file()).collect();
    for dir in &valid {
        let root = dir.join("node_modules");
        if let Some(sdk_entry) = sdk_in(&root) {
            return Some(PiInstall { node_exe: dir.join("node.exe"), sdk_entry });
        }
    }
    let preferred = valid
        .iter()
        .find(|d| npm_cli_for(&d.join("node.exe")).is_some())
        .or_else(|| valid.first())
        .copied()?;
    let node = preferred.join("node.exe");
    for root in roots {
        if let Some(sdk_entry) = sdk_in(root) {
            return Some(PiInstall { node_exe: node.clone(), sdk_entry });
        }
    }
    None
}

fn locate_global() -> Option<PiInstall> {
    let dirs = node_dirs();
    let nodes: Vec<PathBuf> = dirs
        .iter()
        .map(|d| d.join("node.exe"))
        .filter(|f| f.is_file())
        .collect();
    let roots = direct_roots(&nodes);
    if let Some(found) = find_install(&dirs, &roots) {
        return Some(found);
    }
    // Last resort: ask the bundled npm CLI (not npm.cmd) for the real global root.
    if let Some(root) = npm_global_root(&nodes) {
        let mut roots = roots;
        push_unique(&mut roots, root);
        return find_install(&dirs, &roots);
    }
    None
}

fn run_npm_root(node: &Path, npm_cli: &Path) -> Option<PathBuf> {
    let mut cmd = std::process::Command::new(node);
    cmd.arg(npm_cli).args(["root", "-g"]);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    let mut child = cmd.spawn().ok()?;
    let started = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) if started.elapsed() < Duration::from_secs(4) => {
                std::thread::sleep(Duration::from_millis(20));
            }
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
        }
    }
    let output = child.wait_with_output().ok()?;
    if !output.status.success() || output.stdout.len() > 4096 {
        return None;
    }
    let root = String::from_utf8_lossy(&output.stdout).trim().to_string();
    if root.is_empty() || root.contains('\0') || root.len() > 1024 {
        return None;
    }
    Some(PathBuf::from(root))
}

fn npm_global_root(nodes: &[PathBuf]) -> Option<PathBuf> {
    for node in nodes {
        if let Some(cli) = npm_cli_for(node) {
            if let Some(root) = run_npm_root(node, &cli) {
                return Some(root);
            }
        }
    }
    // Fallback: an explicit npm.cmd on PATH, invoked through cmd.exe. This is
    // bounded and only asks for the global root path — never installs anything.
    let path_dirs = env_path_dirs();
    let npm_cmd = path_dirs.into_iter().map(|d| d.join("npm.cmd")).find(|f| f.is_file())?;
    let mut cmd = std::process::Command::new("cmd.exe");
    cmd.args(["/C", "call"]).arg(&npm_cmd).args(["root", "-g"]);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    let mut child = cmd.spawn().ok()?;
    let started = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) if started.elapsed() < Duration::from_secs(4) => {
                std::thread::sleep(Duration::from_millis(20));
            }
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
        }
    }
    let output = child.wait_with_output().ok()?;
    if !output.status.success() || output.stdout.len() > 4096 {
        return None;
    }
    let root = String::from_utf8_lossy(&output.stdout).trim().to_string();
    (!root.is_empty() && !root.contains('\0') && root.len() <= 1024).then(|| PathBuf::from(root))
}

/// Resolve the bundled pi-host script.
///
/// Packaged layout ships `pi-host` beside the executable (or under resources);
/// development falls back to the crate's sibling directory. Returns None when
/// neither exists so the UI can explain a raw-exe copy instead of silently
/// failing later with an unrelated Node error.
pub fn host_script_path() -> Option<PathBuf> {
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            for cand in [
                dir.join("pi-host").join("host.mjs"),
                dir.join("resources").join("pi-host").join("host.mjs"),
            ] {
                if cand.is_file() {
                    return Some(cand);
                }
            }
        }
    }
    let dev = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("pi-host")
        .join("host.mjs");
    if !dev.is_file() {
        return None;
    }
    let canonical = dev.canonicalize().unwrap_or(dev);
    // Strip \\?\ verbatim prefix: Node.js cannot parse it as a script argument.
    let s = canonical.to_string_lossy();
    Some(match s.strip_prefix(r"\\?\") {
        Some(stripped) => PathBuf::from(stripped),
        None => canonical,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tempdir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "apix-locate-{tag}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn locate_finds_real_install_on_dev_machine() {
        // Environment-coupled sanity check; absence is valid on CI machines.
        if let Some(install) = locate_pi() {
            assert!(install.sdk_entry.ends_with("index.js"));
            assert!(install.node_exe.is_file() || install.node_exe == Path::new("node.exe"));
        }
    }

    #[test]
    fn pairs_node_install_with_global_npm_prefix_elsewhere() {
        // nodejs.org installer layout: node.exe in Program Files, global package in %APPDATA%\npm\node_modules.
        let root = tempdir("split-prefix");
        let node_dir = root.join("ProgramFiles").join("nodejs");
        let appdata_global = root.join("Roaming").join("npm").join("node_modules");
        let sdk_dir = appdata_global.join("@earendil-works").join("pi-coding-agent").join("dist");
        std::fs::create_dir_all(&node_dir).unwrap();
        std::fs::create_dir_all(&sdk_dir).unwrap();
        std::fs::write(node_dir.join("node.exe"), b"fixture").unwrap();
        std::fs::write(sdk_dir.join("index.js"), b"export {}").unwrap();
        let found = find_install(&[node_dir.clone()], &[appdata_global.clone()]).expect("pi should be found");
        assert_eq!(found.node_exe, node_dir.join("node.exe"));
        assert!(found.sdk_entry.starts_with(&appdata_global.to_string_lossy().to_string()));
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn discovers_npm_cli_next_to_node_and_requires_it_for_bundled_node() {
        let root = tempdir("npm-cli");
        let node_dir = root.join("nodejs");
        let cli = node_dir.join("node_modules").join("npm").join("bin").join("npm-cli.js");
        std::fs::create_dir_all(cli.parent().unwrap()).unwrap();
        std::fs::write(node_dir.join("node.exe"), b"fixture").unwrap();
        std::fs::write(&cli, b"// npm cli").unwrap();
        assert_eq!(npm_cli_for(&node_dir.join("node.exe")), Some(cli));
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn nested_manager_tree_scan_finds_versioned_node() {
        let root = tempdir("nested-tree");
        let node_dir = root.join("node-versions").join("v22.22.2").join("installation");
        std::fs::create_dir_all(&node_dir).unwrap();
        std::fs::write(node_dir.join("node.exe"), b"fixture").unwrap();
        let mut found = Vec::new();
        discover::scan_tree(&root, 4, 64, &mut found);
        assert_eq!(found, vec![node_dir]);
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn node_override_can_be_validated_and_removed() {
        let root = tempdir("override");
        let node_dir = root.join("custom-node");
        let npm = node_dir.join("node_modules").join("npm").join("bin").join("npm-cli.js");
        std::fs::create_dir_all(npm.parent().unwrap()).unwrap();
        std::fs::write(node_dir.join("node.exe"), b"fixture").unwrap();
        std::fs::write(npm, b"// npm").unwrap();
        let base = root.join("data");
        std::fs::create_dir_all(&base).unwrap();
        let resolved = set_node_override_at(&base, &node_dir).unwrap();
        assert_eq!(resolved, node_dir.join("node.exe").canonicalize().unwrap());
        assert_eq!(read_override_node(&base), Some(node_dir.join("node.exe").canonicalize().unwrap()));
        clear_node_override_at(&base).unwrap();
        assert_eq!(read_override_node(&base), None);
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn host_script_resolves_for_dev_or_packaged_layout() {
        if let Some(path) = host_script_path() {
            assert!(path.ends_with("host.mjs"));
            assert!(path.is_file());
        }
    }
}
