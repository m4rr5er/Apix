//! Paste-file vault — long clipboard texts transcribed to managed files so
//! the composer stays clean. Files live in `<userData>/paste-files/`, never
//! in project directories (v1's lesson: in-project drops pollute git status).
//!
//! Security discipline: read/delete must resolve INSIDE the managed dir —
//! the renderer may never reach arbitrary paths through these commands.

use serde_json::{json, Value};
use std::path::{Path, PathBuf};

/// sick-clipboard guard — beyond this the paste is refused outright
const MAX_WRITE_BYTES: usize = 25 * 1024 * 1024;
/// rolling retention — orphans (app restart with live chips) can't pile up
const RETENTION_SECS: u64 = 7 * 24 * 3600;

pub fn paste_dir() -> PathBuf {
    crate::user_data_dir().join("paste-files")
}

/// rolling cleanup — invoked on every write (cheap: one dir scan), so the
/// vault self-maintains without a startup task.
fn sweep(dir: &Path) {
    let now = std::time::SystemTime::now();
    if let Ok(rd) = std::fs::read_dir(dir) {
        for ent in rd.flatten() {
            let p = ent.path();
            if p.extension().and_then(|e| e.to_str()) != Some("md") {
                continue;
            }
            if let Ok(meta) = ent.metadata() {
                if let Ok(modified) = meta.modified() {
                    if now.duration_since(modified).map(|d| d.as_secs() > RETENTION_SECS).unwrap_or(false) {
                        let _ = std::fs::remove_file(&p);
                    }
                }
            }
        }
    }
}

/// write clipboard text into the vault; returns {path, bytes}.
pub fn write_paste(content: &str) -> Result<Value, String> {
    let bytes = content.len();
    if bytes > MAX_WRITE_BYTES {
        return Err(format!("粘贴内容过大（{} 字节，上限 25MiB）", bytes));
    }
    let dir = paste_dir();
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let ts = chrono_timestamp();
    let id8 = &uuid::Uuid::new_v4().simple().to_string()[..8];
    let name = format!("paste-{}-{}.md", ts, id8);
    let path = dir.join(&name);
    std::fs::write(&path, content).map_err(|e| e.to_string())?;
    sweep(&dir);
    Ok(json!({ "path": path.to_string_lossy(), "bytes": bytes }))
}

/// guard: canonicalized target must live inside the canonicalized vault dir
fn guarded(path: &str) -> Result<PathBuf, String> {
    let dir = paste_dir();
    let canon_dir = std::fs::canonicalize(&dir).unwrap_or(dir.clone());
    let target = PathBuf::from(path);
    let canon_target = std::fs::canonicalize(&target).map_err(|e| e.to_string())?;
    if !canon_target.starts_with(&canon_dir) {
        return Err("path outside the paste vault".into());
    }
    Ok(canon_target)
}

pub fn read_paste(path: &str) -> Result<String, String> {
    let p = guarded(path)?;
    std::fs::read_to_string(p).map_err(|e| e.to_string())
}

pub fn delete_paste(path: &str) -> Result<(), String> {
    let p = guarded(path)?;
    match std::fs::remove_file(p) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e.to_string()),
    }
}

/// `20261205-193000` — sortable, filename-safe
fn chrono_timestamp() -> String {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs();
    // civil-from-days conversion, no external crate needed for a filename
    let days = (now / 86400) as i64;
    let secs = now % 86400;
    let (y, m, d) = civil_from_days(days);
    format!(
        "{:04}{:02}{:02}-{:02}{:02}{:02}",
        y,
        m,
        d,
        secs / 3600,
        (secs % 3600) / 60,
        secs % 60
    )
}

fn civil_from_days(z: i64) -> (i64, i64, i64) {
    let z = z + 719468;
    let era = if z >= 0 { z } else { z - 146096 } / 146097;
    let doe = z - era * 146097;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    (if m <= 2 { y + 1 } else { y }, m, d)
}
