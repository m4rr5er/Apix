//! Bounded fallback search for Node installations outside common locations.
//!
//! Only runs when PATH/registry/standard/manager discovery found no Node. It
//! never walks the whole disk blindly: fixed drive roots only, skipped system
//! directories, a strict directory/time budget and likely-name prioritisation.

use super::registry;
use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

fn skip_dir(name: &str) -> bool {
    matches!(
        name,
        "windows"
            | "winsxs"
            | "$recycle.bin"
            | "system volume information"
            | "recovery"
            | "perflogs"
            | "msocache"
            | "node_modules"
            | ".git"
            | ".cache"
            | "cache"
            | "temp"
            | "tempdata"
            | "packages"
            | "microsoft"
            | "windowsapps"
            | "onedrivetemp"
            | "target"
    ) || name.starts_with('$')
}

fn likely(name: &str) -> bool {
    let n = name.to_lowercase();
    ["node", "nvm", "fnm", "volta", "scoop", "nvs", "nodist", "conda", "mamba", "program", "tool", "dev", "app", "software", "runtime", "bin"]
        .iter()
        .any(|k| n.contains(k))
}

/// Scan a manager-owned tree (nvm/fnm/Volta/nvs/conda) with a tight budget.
pub(super) fn scan_tree(root: &Path, max_depth: u8, max_dirs: usize, out: &mut Vec<PathBuf>) {
    if !root.is_dir() {
        return;
    }
    let mut queue = VecDeque::from([(root.to_path_buf(), 0u8)]);
    let mut visited = 0usize;
    while let Some((dir, depth)) = queue.pop_front() {
        if visited >= max_dirs {
            break;
        }
        visited += 1;
        if dir.join("node.exe").is_file() {
            if !out.iter().any(|p| p == &dir) {
                out.push(dir);
            }
            continue;
        }
        if depth >= max_depth {
            continue;
        }
        let Ok(entries) = std::fs::read_dir(&dir) else { continue };
        for entry in entries.flatten().take(64) {
            let Ok(kind) = entry.file_type() else { continue };
            if !kind.is_dir() || kind.is_symlink() {
                continue;
            }
            let name = entry.file_name().to_string_lossy().to_lowercase();
            if skip_dir(&name) {
                continue;
            }
            queue.push_back((entry.path(), depth + 1));
        }
    }
}

fn fallback_search() -> Vec<PathBuf> {
    let started = Instant::now();
    let mut out = Vec::new();
    let mut queue: VecDeque<(PathBuf, u8)> = VecDeque::new();
    for root in registry::fixed_drive_roots() {
        queue.push_back((root, 0));
    }
    let mut visited = 0usize;
    while let Some((dir, depth)) = queue.pop_front() {
        if visited >= 5000 || started.elapsed() > Duration::from_millis(1800) || out.len() >= 6 {
            break;
        }
        visited += 1;
        if dir.join("node.exe").is_file() {
            if !out.iter().any(|p| p == &dir) {
                out.push(dir);
            }
            continue;
        }
        if depth >= 7 {
            continue;
        }
        let Ok(entries) = std::fs::read_dir(&dir) else { continue };
        let mut children: Vec<PathBuf> = Vec::new();
        for entry in entries.flatten().take(256) {
            let Ok(kind) = entry.file_type() else { continue };
            if !kind.is_dir() || kind.is_symlink() {
                continue;
            }
            let name = entry.file_name().to_string_lossy().to_lowercase();
            if skip_dir(&name) {
                continue;
            }
            children.push(entry.path());
        }
        children.sort_by_key(|p| {
            let n = p.file_name().map(|v| v.to_string_lossy().to_lowercase()).unwrap_or_default();
            (!likely(&n)) as u8
        });
        for child in children {
            queue.push_back((child, depth + 1));
        }
    }
    out
}

/// Cached fallback result (short TTL) so repeated status checks don't repeat a
/// bounded drive scan while a user is still installing Node.
pub(super) fn fallback_node_dirs() -> Vec<PathBuf> {
    use std::sync::{Mutex, OnceLock};
    static CACHE: OnceLock<Mutex<Option<(Instant, Vec<PathBuf>)>>> = OnceLock::new();
    let lock = CACHE.get_or_init(|| Mutex::new(None));
    if let Ok(guard) = lock.lock() {
        if let Some((at, dirs)) = guard.as_ref() {
            if at.elapsed() < Duration::from_secs(5) {
                return dirs.clone();
            }
        }
    }
    let found = fallback_search();
    if let Ok(mut guard) = lock.lock() {
        *guard = Some((Instant::now(), found.clone()));
    }
    found
}
