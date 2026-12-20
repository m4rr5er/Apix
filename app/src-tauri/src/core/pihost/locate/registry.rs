//! Windows registry discovery for Node/npm/pi runtimes.
//!
//! The Tauri process may inherit a stale PATH (Node installed after Explorer
//! started, or environment variables only written to the registry). Read the
//! live user/system registry environment, App Paths and uninstall metadata as
//! bounded read-only fallbacks. Never touches credentials or arbitrary keys.

use std::path::PathBuf;

#[cfg(windows)]
fn expand(raw: &str) -> String {
    let mut out = String::new();
    let chars: Vec<char> = raw.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        if chars[i] == '%' {
            if let Some(end) = chars[i + 1..].iter().position(|c| *c == '%').map(|p| p + i + 1) {
                let name: String = chars[i + 1..end].iter().collect();
                let value = std::env::var_os(&name)
                    .map(|v| v.to_string_lossy().to_string())
                    .or_else(|| env_value(&name));
                if let Some(v) = value {
                    out.push_str(&v);
                    i = end + 1;
                    continue;
                }
            }
        }
        out.push(chars[i]);
        i += 1;
    }
    out
}

#[cfg(windows)]
fn read_string(key: &windows_registry::Key, name: &str) -> Option<String> {
    key.get_string(name).ok().map(|v| v.trim().to_string()).filter(|v| !v.is_empty())
}

/// Latest registry environment value (user overrides machine). Falls back to
/// the process environment only if the registry cannot be read.
pub(super) fn env_value(name: &str) -> Option<String> {
    #[cfg(windows)]
    {
        for (root, path) in [
            (windows_registry::CURRENT_USER, "Environment"),
            (windows_registry::LOCAL_MACHINE, r"SYSTEM\CurrentControlSet\Control\Session Manager\Environment"),
        ] {
            if let Ok(key) = root.open(path) {
                if let Some(value) = read_string(&key, name) {
                    return Some(expand(&value));
                }
            }
        }
        std::env::var(name).ok()
    }
    #[cfg(not(windows))]
    {
        let _ = name;
        None
    }
}

#[cfg(windows)]
fn push_path_entries(raw: &str, out: &mut Vec<PathBuf>) {
    for part in raw.split(';') {
        let trimmed = part.trim().trim_matches('"');
        if trimmed.is_empty() {
            continue;
        }
        let expanded = expand(trimmed);
        let path = PathBuf::from(expanded.trim_matches('"'));
        if !path.as_os_str().is_empty() && !out.iter().any(|p| p == &path) {
            out.push(path);
        }
    }
}

/// Current user + machine PATH from the registry, merged because a process can
/// carry a stale environment after Node/nvm was installed or PATH edited.
pub(super) fn path_entries() -> Vec<PathBuf> {
    let mut out = Vec::new();
    #[cfg(windows)]
    {
        for (root, path) in [
            (windows_registry::LOCAL_MACHINE, r"SYSTEM\CurrentControlSet\Control\Session Manager\Environment"),
            (windows_registry::CURRENT_USER, "Environment"),
        ] {
            if let Ok(key) = root.open(path) {
                if let Some(raw) = read_string(&key, "Path") {
                    push_path_entries(&raw, &mut out);
                }
            }
        }
    }
    out
}

fn clean_registry_path(raw: &str) -> Option<PathBuf> {
    let trimmed = raw.trim().trim_matches('"');
    // DisplayIcon may be `"C:\...\node.exe",0` or `C:\...\nodejs\`.
    let head = trimmed.split(',').next().unwrap_or("").trim().trim_matches('"');
    if head.is_empty() || head.contains('\0') {
        return None;
    }
    let expanded = if cfg!(windows) { expand(head) } else { head.to_string() };
    Some(PathBuf::from(expanded))
}

#[cfg(windows)]
fn scan_install_location(location: &str, out: &mut Vec<PathBuf>) {
    let Some(dir) = clean_registry_path(location) else {
        return;
    };
    if dir.join("node.exe").is_file() {
        if !out.iter().any(|p| p == &dir) {
            out.push(dir);
        }
        return;
    }
    if !dir.is_dir() {
        return;
    }
    // nvm / fnm / Volta / nvs homes contain version children.
    let mut stack = vec![(dir, 0u8)];
    let mut visited = 0usize;
    while let Some((current, depth)) = stack.pop() {
        if visited >= 128 {
            break;
        }
        visited += 1;
        if current.join("node.exe").is_file() {
            if !out.iter().any(|p| p == &current) {
                out.push(current.clone());
            }
            continue;
        }
        if depth >= 3 {
            continue;
        }
        if let Ok(entries) = std::fs::read_dir(&current) {
            for entry in entries.flatten().take(64) {
                if entry.file_type().map(|t| t.is_dir() && !t.is_symlink()).unwrap_or(false) {
                    let name = entry.file_name().to_string_lossy().to_lowercase();
                    if matches!(name.as_str(), "node_modules" | ".git" | "cache" | "temp" | "defaults") {
                        continue;
                    }
                    stack.push((entry.path(), depth + 1));
                }
            }
        }
    }
}

/// Registry hints: App Paths\node.exe and uninstall entries for Node.js and
/// common Windows version managers. Returned directories are validated by the
/// caller (`node.exe` must exist), so a stale registry entry is harmless.
pub(super) fn node_dirs() -> Vec<PathBuf> {
    let mut out = Vec::new();
    #[cfg(windows)]
    {
        use windows_registry::{CURRENT_USER, LOCAL_MACHINE};
        for root in [LOCAL_MACHINE, CURRENT_USER] {
            for sub in [
                r"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\node.exe",
                r"SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\App Paths\node.exe",
            ] {
                if let Ok(key) = root.open(sub) {
                    for value in ["", "Path"] {
                        if let Some(raw) = read_string(&key, value) {
                            if let Some(mut p) = clean_registry_path(&raw) {
                                if p.is_file() {
                                    if let Some(parent) = p.parent() {
                                        p = parent.to_path_buf();
                                    }
                                }
                                if !out.iter().any(|x| x == &p) {
                                    out.push(p);
                                }
                            }
                        }
                    }
                }
            }
            for sub in [
                r"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall",
                r"SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall",
            ] {
                let Ok(key) = root.open(sub) else { continue };
                let Ok(children) = key.keys() else { continue };
                for child in children.take(800) {
                    let Ok(entry) = key.open(&child) else { continue };
                    let name = read_string(&entry, "DisplayName").unwrap_or_default().to_lowercase();
                    let publisher = read_string(&entry, "Publisher").unwrap_or_default().to_lowercase();
                    let hay = format!("{name} {publisher}");
                    if !(hay.contains("node.js")
                        || hay.contains("nodejs")
                        || hay.contains("nvm")
                        || hay.contains("fnm")
                        || hay.contains("volta")
                        || hay.contains("nodist")
                        || hay.contains("nvs")
                        || hay.contains("scoop")
                        || hay.contains("conda"))
                    {
                        continue;
                    }
                    if let Some(location) = read_string(&entry, "InstallLocation") {
                        scan_install_location(&location, &mut out);
                    }
                    if let Some(icon) = read_string(&entry, "DisplayIcon") {
                        if let Some(path) = clean_registry_path(&icon) {
                            if path
                                .file_name()
                                .and_then(|n| n.to_str())
                                .is_some_and(|n| n.eq_ignore_ascii_case("node.exe"))
                            {
                                if let Some(parent) = path.parent() {
                                    if parent.join("node.exe").is_file() && !out.iter().any(|p| p == &parent.to_path_buf()) {
                                        out.push(parent.to_path_buf());
                                    }
                                }
                            } else if let Some(parent) = path.parent() {
                                scan_install_location(&parent.to_string_lossy(), &mut out);
                            }
                        }
                    }
                }
            }
            if let Ok(key) = root.open(r"SOFTWARE\Node.js") {
                for value in ["InstallPath", "InstallLocation"] {
                    if let Some(location) = read_string(&key, value) {
                        scan_install_location(&location, &mut out);
                    }
                }
            }
        }
    }
    out
}

/// Fixed drive roots for the bounded fallback search. Only existing roots are
/// returned; network drives are skipped to avoid blocking.
pub(super) fn fixed_drive_roots() -> Vec<PathBuf> {
    let mut out = Vec::new();
    for letter in 'C'..='Z' {
        let root = PathBuf::from(format!("{letter}:\\"));
        if root.is_dir() {
            out.push(root);
        }
    }
    out
}
