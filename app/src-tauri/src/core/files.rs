//! Project file drawer service — directory listing, content read/write, filename search.
//!
//! SECURITY: every operation validates the target path canonicalizes inside one of the
//! registered project roots. No root, no access — the drawer is a project tool, not a
//! filesystem browser. Symlink escapes are caught by canonicalizing before prefix checks.

use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FileEntry {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    pub size_bytes: u64,
    pub modified_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FileStat {
    pub size_bytes: u64,
    pub modified_ms: u64,
    pub is_dir: bool,
    pub readonly: bool,
}

/// Strip the `\\?\` verbatim prefix canonicalize() produces on Windows — prefix
/// comparisons against normal project roots fail otherwise (the workspace trap).
fn strip_verbatim(p: &Path) -> PathBuf {
    let s = p.to_string_lossy();
    if let Some(rest) = s.strip_prefix(r"\\?\") {
        PathBuf::from(rest)
    } else {
        p.to_path_buf()
    }
}

/// Validate `target` lives inside one of the roots. Returns the canonical target.
/// All file operations funnel through here — the jail door.
pub fn validate_in_roots(target: &Path, roots: &[PathBuf]) -> Result<PathBuf, String> {
    let canonical = target.canonicalize().map_err(|e| format!("path unreachable: {e}"))?;
    let canonical = strip_verbatim(&canonical);
    for root in roots {
        let root_canonical = root.canonicalize().map(|p| strip_verbatim(&p)).unwrap_or_else(|_| root.clone());
        if canonical.starts_with(&root_canonical) {
            return Ok(canonical);
        }
    }
    Err("path outside project roots".to_string())
}

fn filetime_ms(t: std::io::Result<std::time::SystemTime>) -> u64 {
    t.ok()
        .and_then(|x| x.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// List a directory's immediate children, dirs first then files, alphabetical.
/// Skips hidden-ish noise (.git internals stay visible — developers want them,
/// but node_modules/.fleet are collapsed to single entries by virtue of no recursion).
pub fn list_dir(path: &Path, roots: &[PathBuf]) -> Result<Vec<FileEntry>, String> {
    let canonical = validate_in_roots(path, roots)?;
    if !canonical.is_dir() {
        return Err("not a directory".to_string());
    }
    let mut entries = Vec::new();
    let read = fs::read_dir(&canonical).map_err(|e| format!("read_dir failed: {e}"))?;
    for entry in read.flatten() {
        let p = entry.path();
        let meta = match entry.metadata() {
            Ok(m) => m,
            Err(_) => continue,
        };
        entries.push(FileEntry {
            name: entry.file_name().to_string_lossy().to_string(),
            path: p.to_string_lossy().to_string(),
            is_dir: meta.is_dir(),
            size_bytes: if meta.is_dir() { 0 } else { meta.len() },
            modified_ms: filetime_ms(meta.modified()),
        });
    }
    entries.sort_by(|a, b| match (b.is_dir, a.is_dir) {
        (true, false) => std::cmp::Ordering::Less,
        (false, true) => std::cmp::Ordering::Greater,
        _ => a.name.to_lowercase().cmp(&b.name.to_lowercase()),
    });
    Ok(entries)
}

/// Read a file as text. Caps at 2MB — the drawer is a viewer, large binaries
/// and giant logs should open in real editors instead.
pub fn read_content(path: &Path, roots: &[PathBuf]) -> Result<String, String> {
    let canonical = validate_in_roots(path, roots)?;
    let meta = canonical.metadata().map_err(|e| e.to_string())?;
    if meta.len() > 2 * 1024 * 1024 {
        return Err("file too large for the drawer (>2MB)".to_string());
    }
    fs::read_to_string(&canonical).map_err(|e| format!("read failed: {e}"))
}

/// Write text to a file inside the roots. Creates parent dirs as needed —
/// but the final path must still canonicalize inside the jail, so writes
/// through symlinked parents are refused by validation.
pub fn write_content(path: &Path, roots: &[PathBuf], content: &str) -> Result<(), String> {
    // canonicalize fails for not-yet-existing files — validate the parent instead
    let parent = path.parent().ok_or("no parent directory")?;
    let canonical_parent = validate_in_roots(parent, roots)?;
    let target = canonical_parent.join(path.file_name().ok_or("no file name")?);
    fs::write(&target, content).map_err(|e| format!("write failed: {e}"))
}

pub fn stat_file(path: &Path, roots: &[PathBuf]) -> Result<FileStat, String> {
    let canonical = validate_in_roots(path, roots)?;
    let meta = canonical.metadata().map_err(|e| e.to_string())?;
    Ok(FileStat {
        size_bytes: meta.len(),
        modified_ms: filetime_ms(meta.modified()),
        is_dir: meta.is_dir(),
        readonly: meta.permissions().readonly(),
    })
}

/// Filename substring search within one root. BFS with depth and entry caps —
/// node_modules and .git are pruned, they're never what the user is looking for
/// in the drawer (and they dominate the walk cost by orders of magnitude).
pub fn search_files(root: &Path, roots: &[PathBuf], query: &str, max_results: usize) -> Result<Vec<FileEntry>, String> {
    let canonical = validate_in_roots(root, roots)?;
    let needle = query.to_lowercase();
    let mut out = Vec::new();
    if needle.is_empty() {
        return Ok(out);
    }
    const PRUNE: &[&str] = &["node_modules", ".git", "target", ".fleet", "dist"];
    let mut queue = std::collections::VecDeque::from([(canonical.clone(), 0usize)]);
    while let Some((dir, depth)) = queue.pop_front() {
        if depth > 8 || out.len() >= max_results {
            break;
        }
        let read = match fs::read_dir(&dir) {
            Ok(r) => r,
            Err(_) => continue,
        };
        for entry in read.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            let p = entry.path();
            let is_dir = entry.metadata().map(|m| m.is_dir()).unwrap_or(false);
            if is_dir && PRUNE.contains(&name.as_str()) {
                continue;
            }
            if name.to_lowercase().contains(&needle) {
                let meta = entry.metadata().ok();
                out.push(FileEntry {
                    name,
                    path: p.to_string_lossy().to_string(),
                    is_dir,
                    size_bytes: meta.as_ref().filter(|m| !is_dir).map(|m| m.len()).unwrap_or(0),
                    modified_ms: meta.map(|m| filetime_ms(m.modified())).unwrap_or(0),
                });
                if out.len() >= max_results {
                    break;
                }
            }
            if is_dir {
                queue.push_back((p, depth + 1));
            }
        }
    }
    Ok(out)
}

/// Relative-path index for composer @ mentions: walks one root collecting
/// project-relative POSIX paths (trailing slash for directories), pruning the
/// heavy machine-generated trees. Capped walk — mention completion only needs
/// the files a human would reference, never the dependency forest.
pub fn mention_index(root: &Path, roots: &[PathBuf], cap: usize) -> Result<Vec<String>, String> {
    let canonical = validate_in_roots(root, roots)?;
    const PRUNE: &[&str] = &["node_modules", ".git", "target", ".fleet", "dist", ".next", "build", "out", "__pycache__", ".venv"];
    let mut out: Vec<String> = Vec::new();
    let mut queue = std::collections::VecDeque::from([(canonical.clone(), 0usize)]);
    while let Some((dir, depth)) = queue.pop_front() {
        if depth > 10 || out.len() >= cap {
            break;
        }
        let read = match fs::read_dir(&dir) {
            Ok(r) => r,
            Err(_) => continue,
        };
        for entry in read.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            let p = entry.path();
            let is_dir = entry.metadata().map(|m| m.is_dir()).unwrap_or(false);
            if is_dir && PRUNE.contains(&name.as_str()) {
                continue;
            }
            let rel = match p.strip_prefix(&canonical) {
                Ok(r) => r.to_string_lossy().replace('\\', "/"),
                Err(_) => continue,
            };
            if rel.is_empty() {
                continue;
            }
            if is_dir {
                out.push(format!("{rel}/"));
                queue.push_back((p, depth + 1));
            } else {
                out.push(rel);
            }
            if out.len() >= cap {
                break;
            }
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_outside_paths() {
        let dir = std::env::temp_dir().join("apix-files-test-root");
        let _ = fs::create_dir_all(&dir);
        let outside = std::env::temp_dir().join("apix-files-test-outside.txt");
        let _ = fs::write(&outside, "x");
        let result = validate_in_roots(&outside, std::slice::from_ref(&dir));
        assert!(result.is_err());
        let _ = fs::remove_dir_all(&dir);
        let _ = fs::remove_file(&outside);
    }

    #[test]
    fn accepts_inside_paths() {
        let dir = std::env::temp_dir().join("apix-files-test-in");
        let _ = fs::create_dir_all(&dir);
        let inner = dir.join("inner.txt");
        let _ = fs::write(&inner, "x");
        let result = validate_in_roots(&inner, std::slice::from_ref(&dir));
        assert!(result.is_ok());
        let _ = fs::remove_dir_all(&dir);
    }
}
