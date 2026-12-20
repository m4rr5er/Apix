//! core/sessions — pi session file scanning + catalog persistence.
//!
//! pi session layout: ~/.pi/agent/sessions/--<lossy-dash-encoded-cwd>--/<timestamp>_<uuid>.jsonl
//! Authoritative metadata lives in line 1: {"type":"session","version":N,"id","timestamp","cwd"}
//! — the dirname encoding is lossy (real dashes in path segments are ambiguous) and is only a fallback.
//! Performance gate: scan 1000 sessions in <500ms.

use std::fs;
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::time::SystemTime;

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScannedSession {
    pub id: String,
    pub path: PathBuf,
    /// Authoritative cwd from the session header; empty if header unreadable.
    pub cwd: String,
    pub created_ms: u64,
    pub modified_ms: u64,
    pub size_bytes: u64,
    /// First user message text, if cheaply readable (scanning stops early).
    pub first_user_text: Option<String>,
    /// Whether the file carries a proper session header.
    pub has_header: bool,
    /// Fleet machinery sessions (leader scratch, worker workspaces) belong
    /// to the war room, not the user's session list. UI hides them by default.
    #[serde(default)]
    pub legacy_internal: bool,
    /// User-renamed title from session-catalog.json — wins over first_user_text
    /// when present. Migrated verbatim from v1; never scan-derived.
    #[serde(default)]
    pub custom_title: Option<String>,
}

/// Load user-renamed session titles from the catalog (migrated from v1 verbatim).
/// Returns id -> title for entries with a locked/custom title.
pub fn load_catalog_titles(user_data_dir: &std::path::Path) -> std::collections::HashMap<String, String> {
    let mut map = std::collections::HashMap::new();
    let raw = match std::fs::read_to_string(user_data_dir.join("session-catalog.json")) {
        Ok(r) => r,
        Err(_) => return map,
    };
    let parsed: serde_json::Value = match serde_json::from_str(&raw) {
        Ok(v) => v,
        Err(_) => return map,
    };
    if let Some(sessions) = parsed.get("sessions").and_then(|v| v.as_array()) {
        for entry in sessions {
            let id = entry.get("id").and_then(|v| v.as_str()).unwrap_or("");
            let title = entry.get("title").and_then(|v| v.as_str()).unwrap_or("");
            if !id.is_empty() && !title.is_empty() {
                map.insert(id.to_string(), title.to_string());
            }
        }
    }
    map
}

/// A content-search hit: which session matched plus a snippet of the first hit.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SessionSearchHit {
    pub id: String,
    pub path: PathBuf,
    /// First matching line excerpt around the hit (plain text, not JSON).
    pub snippet: String,
    pub matches: usize,
}

/// Substring search across session JSONL files (case-insensitive).
/// Streams files line-by-line — memory stays flat regardless of file size.
/// Caps: 40 hits total, scanning skips files over 64MB (giants are usually
/// legacy machinery sessions; the cap keeps the UI responsive).
pub fn search_session_content(root: &Path, query: &str, max_hits: usize) -> Vec<SessionSearchHit> {
    let needle = query.to_lowercase();
    let mut hits = Vec::new();
    if needle.is_empty() {
        return hits;
    }
    let dirs = match fs::read_dir(root) {
        Ok(d) => d,
        Err(_) => return hits,
    };
    'outer: for entry in dirs.flatten() {
        let dir_path = entry.path();
        if !dir_path.is_dir() {
            continue;
        }
        let files = match fs::read_dir(&dir_path) {
            Ok(f) => f,
            Err(_) => continue,
        };
        for file in files.flatten() {
            let fpath = file.path();
            let fname = file.file_name().to_string_lossy().to_string();
            if !fname.ends_with(".jsonl") {
                continue;
            }
            let Some(id) = parse_session_filename(&fname) else { continue };
            if file.metadata().map(|m| m.len()).unwrap_or(0) > 64 * 1024 * 1024 {
                continue;
            }
            let content = match fs::read_to_string(&fpath) {
                Ok(c) => c,
                Err(_) => continue,
            };
            let lowered = content.to_lowercase();
            let matches = lowered.matches(&needle).count();
            if matches == 0 {
                continue;
            }
            // snippet: extract text around first hit. Byte indices must land on
            // char boundaries — multi-byte UTF-8 (CJK, ★) panics otherwise.
            // floor_char_boundary is unstable; round outward manually.
            let pos = lowered.find(&needle).unwrap_or(0);
            let mut start = pos.saturating_sub(60);
            while start > 0 && !content.is_char_boundary(start) {
                start -= 1;
            }
            let mut end = (pos + needle.len() + 60).min(content.len());
            while end < content.len() && !content.is_char_boundary(end) {
                end += 1;
            }
            let mut snippet: String = content[start..end].chars().filter(|c| !c.is_control() || *c == ' ').collect();
            snippet = snippet.replace('\\', " ");
            if snippet.len() > 140 {
                snippet = snippet.chars().take(140).collect::<String>() + "…";
            }
            hits.push(SessionSearchHit { id, path: fpath, snippet, matches });
            if hits.len() >= max_hits {
                break 'outer;
            }
        }
    }
    hits
}

/// pi's cwd → session-dir-name encoding (session-manager.js:294 verbatim):
/// strip one leading slash, replace every `/ \ :` with `-`, wrap in `--…--`.
/// Deterministic in the forward direction — re-encoding a header cwd always
/// reproduces the dir pi itself would use. (Decoding is lossy; never decode.)
pub fn pi_encode_cwd_dirname(cwd: &str) -> String {
    let stripped = cwd.strip_prefix(['/', '\\']).unwrap_or(cwd);
    let dashed: String = stripped.chars().map(|c| if c == '/' || c == '\\' || c == ':' { '-' } else { c }).collect();
    format!("--{dashed}--")
}

/// Archive a session: MOVES the JSONL to a sibling `sessions-archive/` dir
/// next to the sessions root — the file is preserved byte-for-byte, nothing
/// is deleted, and the scan no longer surfaces it (the archive dir is outside
/// the scanned root). The project subdirectory is preserved verbatim
/// (`sessions-archive/<same-encoded-dir>/<file>`) — one stone two birds:
/// the archive scans with the same two-level walker as the live root, and the
/// restore path is self-evident from the structure itself (no manifest).
/// The catalog entry (custom titles) is deliberately left in place.
/// Returns the archive destination path on success.
pub fn archive_session_file(path: &std::path::Path) -> Result<std::path::PathBuf, String> {
    if !path.exists() {
        return Err("session file does not exist".to_string());
    }
    let project_dir = path.parent().ok_or("session path has no parent dir")?;
    let project_dir_name = project_dir.file_name().ok_or("session parent dir has no name")?;
    // up TWO levels: <project-dir> → sessions root → agent dir. the archive is
    // a SIBLING of the sessions root, never nested inside it — nested would sit
    // one careless scan-depth change away from archived sessions rising back
    // into the live list (and the list/restore IPC reads the sibling location).
    let archive_dir = project_dir
        .parent()
        .and_then(|root| root.parent())
        .ok_or("sessions root has no parent")?
        .join("sessions-archive")
        .join(project_dir_name);
    std::fs::create_dir_all(&archive_dir).map_err(|e| format!("create archive dir failed: {e}"))?;
    let name = path.file_name().ok_or("session path has no file name")?;
    let dest = archive_dir.join(name);
    if dest.exists() {
        return Err("an archived session with this file name already exists".to_string());
    }
    std::fs::rename(path, &dest).map_err(|e| format!("archive move failed: {e}"))?;
    Ok(dest)
}

/// Restore an archived session: the exact inverse of archive_session_file.
/// The encoded project dir travels with the file, so home is self-evident:
/// `<sessions-root>/<same-encoded-dir>/<file>`. The target dir is recreated
/// if the project it belonged to no longer exists on disk — a restore must
/// never be held hostage by a deleted workspace. Refuses to overwrite a
/// same-named live file (a collision means the user re-created the session;
/// overwriting would silently bury the new one).
pub fn restore_session_file(path: &std::path::Path, sessions_root: &std::path::Path) -> Result<std::path::PathBuf, String> {
    if !path.exists() {
        return Err("archived session file does not exist".to_string());
    }
    let project_dir = path.parent().ok_or("archived path has no parent dir")?;
    let project_dir_name = project_dir.file_name().ok_or("archive parent dir has no name")?;
    let dest_dir = sessions_root.join(project_dir_name);
    std::fs::create_dir_all(&dest_dir).map_err(|e| format!("create restore dir failed: {e}"))?;
    let name = path.file_name().ok_or("archived path has no file name")?;
    let dest = dest_dir.join(name);
    if dest.exists() {
        return Err("a live session with this file name already exists — refusing to overwrite".to_string());
    }
    std::fs::rename(path, &dest).map_err(|e| format!("restore move failed: {e}"))?;
    Ok(dest)
}

/// One-shot self-healing for the pre-structure era: the first archive
/// implementation moved files FLAT into sessions-archive/, orphaning them
/// from any two-level scan. Sweep flat *.jsonl into per-project subdirs by
/// re-encoding their header cwd. Best-effort per file — a headerless file
/// stays flat (invisible to scans, but byte-preserved; nothing is ever
/// deleted here).
pub fn heal_flat_archive(archive_root: &std::path::Path) {
    let entries = match fs::read_dir(archive_root) {
        Ok(e) => e,
        Err(_) => return,
    };
    for entry in entries.flatten() {
        let fpath = entry.path();
        if !fpath.is_file() {
            continue;
        }
        let fname = entry.file_name().to_string_lossy().to_string();
        if !fname.ends_with(".jsonl") {
            continue;
        }
        let head = scan_head(&fpath, 4);
        let Some(cwd) = head.cwd.filter(|c| !c.is_empty()) else { continue };
        let dest_dir = archive_root.join(pi_encode_cwd_dirname(&cwd));
        if std::fs::create_dir_all(&dest_dir).is_err() {
            continue;
        }
        let dest = dest_dir.join(&fname);
        if !dest.exists() {
            let _ = std::fs::rename(&fpath, &dest);
        }
    }
}

/// Delete a session: removes the JSONL file and any catalog entry.
/// User-initiated through confirm dialog — permanent, no trash semantics (v1 parity).
/// Returns error if the file does not exist under the sessions root.
pub fn delete_session_file(path: &std::path::Path, session_id: &str, user_data_dir: &std::path::Path) -> Result<(), String> {
    if !path.exists() {
        return Err("session file does not exist".to_string());
    }
    std::fs::remove_file(path).map_err(|e| format!("delete failed: {e}"))?;
    // scrub catalog entry so a stale custom title never attaches to a recycled id
    let catalog = user_data_dir.join("session-catalog.json");
    if let Ok(raw) = std::fs::read_to_string(&catalog) {
        if let Ok(mut parsed) = serde_json::from_str::<serde_json::Value>(&raw) {
            if let Some(sessions) = parsed.get_mut("sessions").and_then(|v| v.as_array_mut()) {
                let before = sessions.len();
                sessions.retain(|entry| entry.get("id").and_then(|v| v.as_str()) != Some(session_id));
                if sessions.len() != before {
                    let tmp = catalog.with_extension("json.tmp");
                    if let Ok(body) = serde_json::to_string_pretty(&parsed) {
                        let _ = std::fs::write(&tmp, body);
                        let _ = std::fs::rename(&tmp, &catalog);
                    }
                }
            }
        }
    }
    Ok(())
}

/// Persist a renamed title into the catalog, preserving all other entries.
/// Atomic write discipline: tmp + rename (settings.rs pattern).
pub fn write_catalog_title(user_data_dir: &std::path::Path, session_id: &str, title: &str) -> Result<(), String> {
    let path = user_data_dir.join("session-catalog.json");
    let mut parsed: serde_json::Value = std::fs::read_to_string(&path)
        .ok()
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_else(|| serde_json::json!({"version": 1, "sessions": []}));
    if parsed.get("sessions").is_none() {
        parsed["sessions"] = serde_json::json!([]);
    }
    let sessions = parsed["sessions"].as_array_mut().ok_or("catalog sessions not array")?;
    let mut found = false;
    for entry in sessions.iter_mut() {
        if entry.get("id").and_then(|v| v.as_str()) == Some(session_id) {
            entry["title"] = serde_json::Value::String(title.to_string());
            entry["titleLocked"] = serde_json::Value::Bool(true);
            found = true;
            break;
        }
    }
    if !found {
        sessions.push(serde_json::json!({
            "id": session_id,
            "title": title,
            "titleLocked": true,
        }));
    }
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, serde_json::to_string_pretty(&parsed).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, &path).map_err(|e| e.to_string())?;
    Ok(())
}

/// 历史编排会话的 cwd 判定（编排系统已下线，只用于把老垃圾会话从列表里滤掉）：
/// leader scratch lives in temp/apix-leader-scratch,
/// worker sessions run inside project .fleet/<taskId> workspaces.
fn is_legacy_internal_cwd(cwd: &str) -> bool {
    let norm = cwd.replace(std::path::MAIN_SEPARATOR, "/").to_lowercase();
    norm.contains("apix-leader-scratch")
        || norm.contains(".fleet/")
        || norm.ends_with(".fleet")
        // HR 招聘助手和员工会话是公司域内部会话，cwd 在 <userData>/company 下，不进普通会话树
        || norm.ends_with("apixdata/company/hr")
        || norm.contains("apixdata/company/hr/")
        || norm.ends_with("apixdata/company/workspaces")
        || norm.contains("apixdata/company/workspaces/")
}

/// 历史编排会话的提示词签名是机器生成的常量（编排模块已删除）—
/// a session whose first user text starts with one is machinery, even when its
/// cwd is a real project dir (v1-era leaders and workers ran in project cwds, before
/// the scratch-cwd/.fleet-workspace discipline). Prefix match: protocol-error retries
/// append the failure detail to the same signature, and worker prompts embed the role.
/// Human prompts never take these exact shapes.
fn is_legacy_prompt_signature(first_user_text: &str) -> bool {
    const LEADER_SIGNATURES: [&str; 4] = ["请输出下一轮 JSON。", "请输出计划卡 JSON。", "请输出验收 JSON。", "请输出会诊 JSON。"];
    LEADER_SIGNATURES.iter().any(|sig| first_user_text.starts_with(sig))
        || first_user_text.starts_with("你是一支 AI 工作团队里的「")
}

fn filetime_ms(time: SystemTime) -> u64 {
    time.duration_since(SystemTime::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

/// Extract the session uuid from `<timestamp>_<uuid>.jsonl`.
fn parse_session_filename(name: &str) -> Option<String> {
    let stem = name.strip_suffix(".jsonl")?;
    let (_, uuid) = stem.rsplit_once('_')?;
    if uuid.len() >= 8 {
        Some(uuid.to_string())
    } else {
        None
    }
}

/// Cheap JSON string-field extraction without full parse: finds `"key":"value"` and unescapes.
/// Scanning 1000 sessions must stay under 500ms — full serde parse of every line is too slow.
fn extract_json_string(line: &str, key: &str) -> Option<String> {
    let needle = format!("\"{key}\":\"");
    let pos = line.find(&needle)?;
    let rest = &line[pos + needle.len()..];
    let mut out = String::new();
    let mut chars = rest.chars();
    while let Some(c) = chars.next() {
        match c {
            '\\' => match chars.next() {
                Some('n') => out.push('\n'),
                Some('t') => out.push('\t'),
                Some('r') => out.push('\r'),
                Some(other) => {
                    out.push(other);
                }
                None => break,
            },
            '"' => return Some(out),
            other => out.push(other),
        }
    }
    None
}

pub struct HeadScan {
    pub has_header: bool,
    pub cwd: Option<String>,
    pub first_user_text: Option<String>,
}

/// Cheap head scan: line 1 gives the session header (authoritative cwd);
/// subsequent lines scanned for first user message text. Stops early.
/// Strip the hidden per-turn employee identity envelope from displayed/scanned text.
fn strip_turn_identity(text: &str) -> String {
    const OPEN: &str = "<apix_turn_identity>";
    const CLOSE: &str = "</apix_turn_identity>";
    if !text.starts_with(OPEN) {
        return text.to_string();
    }
    match text[OPEN.len()..].find(CLOSE) {
        Some(offset) => text[OPEN.len() + offset + CLOSE.len()..]
            .trim_start_matches(['\r', '\n'])
            .to_string(),
        None => text.to_string(),
    }
}
fn scan_head(path: &Path, max_lines: usize) -> HeadScan {
    let mut result = HeadScan { has_header: false, cwd: None, first_user_text: None };
    let file = match fs::File::open(path) {
        Ok(f) => f,
        Err(_) => return result,
    };
    // 字节上限：会话文件可以到几十 MB（超长首条消息/粘贴），而这里只需要头部几行。
    // 不设上限时 `lines()` 会把整条超长行读进内存——303 个会话扫一遍就是几百 MB 的瞬时峰值。
    const HEAD_BYTE_CAP: u64 = 64 * 1024;
    let reader = BufReader::new(file).take(HEAD_BYTE_CAP);
    for (i, line) in reader.lines().enumerate() {
        if i >= max_lines || (result.has_header && result.first_user_text.is_some()) {
            break;
        }
        let line = match line {
            Ok(l) => l,
            Err(_) => break,
        };
        if line.is_empty() {
            continue;
        }
        if i == 0 && line.starts_with("{\"type\":\"session\"") {
            result.has_header = true;
            result.cwd = extract_json_string(&line, "cwd");
            continue;
        }
        if result.first_user_text.is_none() && line.contains("\"role\":\"user\"") {
            // content is an array of parts: [{"type":"text","text":"..."}] — first text part wins.
            if let Some(text) = extract_json_string(&line, "text") {
                let visible = strip_turn_identity(&text);
                if !visible.is_empty() {
                    result.first_user_text = Some(visible.chars().take(120).collect());
                }
            }
        }
    }
    result
}

/// Inverse of pi_encode_cwd_dirname — lossy in theory (a dash inside a real
/// directory name is indistinguishable from a separator), rescued in practice
/// by filesystem existence: greedy longest-merge, each segment must exist as
/// a real directory. headerless legacy sessions (pre-header pi format) carry
/// no cwd anywhere in the file — the folder name is the only witness, and
/// without this decode those sessions can browse but never resume.
pub fn pi_decode_cwd_dirname(dirname: &str) -> Option<String> {
    let stem = dirname.strip_prefix("--")?.strip_suffix("--")?;
    let bytes: Vec<char> = stem.chars().collect();
    if bytes.len() < 4 || !bytes[0].is_ascii_alphabetic() || bytes[1] != '-' || bytes[2] != '-' {
        return None;
    }
    let drive = bytes[0].to_ascii_uppercase();
    let rest: String = bytes[3..].iter().collect();
    if rest.is_empty() {
        return None;
    }
    let segs: Vec<&str> = rest.split('-').collect();
    let mut path = format!("{}:\\", drive);
    let mut i = 0;
    while i < segs.len() {
        let mut matched = false;
        for end in (i + 1..=segs.len()).rev() {
            let cand = segs[i..end].join("-");
            let test = format!("{}{}", path, cand);
            if std::path::Path::new(&test).is_dir() {
                path = format!("{}\\", test);
                i = end;
                matched = true;
                break;
            }
        }
        if !matched {
            return None;
        }
    }
    Some(path.trim_end_matches('\\').to_string())
}

/// Legacy headerless sessions (pre-header pi format) are browse-only: pi's own
/// resume validation requires the v3 header line, but these files start
/// directly with messages. everything the header needs is already known —
/// id+timestamp ride the filename, the cwd is the folder name (existence-
/// verified decode) — so the heal prepends exactly one line, byte-preserving
/// the rest. crash-safe through temp-file + rename; files whose cwd cannot
/// decode keep their honest browse-only state. proven against pi's live
/// validation: an injected session resumed and answered (2026-12-05).
pub fn heal_legacy_headers(root: &Path) {
    let dirs = match fs::read_dir(root) {
        Ok(d) => d,
        Err(_) => return,
    };
    for entry in dirs.flatten() {
        let dir_path = entry.path();
        if !dir_path.is_dir() {
            continue;
        }
        let dirname = entry.file_name().to_string_lossy().to_string();
        let files = match fs::read_dir(&dir_path) {
            Ok(f) => f,
            Err(_) => continue,
        };
        for file in files.flatten() {
            let fpath = file.path();
            let fname = file.file_name().to_string_lossy().to_string();
            if !fname.ends_with(".jsonl") {
                continue;
            }
            // header check is a 1-line read — cheap enough for every scan
            let first = {
                use std::io::BufRead;
                match fs::File::open(&fpath) {
                    Ok(f) => BufReader::new(f).lines().next().and_then(|l| l.ok()).unwrap_or_default(),
                    Err(_) => continue,
                }
            };
            if first.starts_with("{\"type\":\"session\"") || first.is_empty() {
                continue;
            }
            let Some(uuid) = parse_session_filename(&fname) else { continue };
            let Some(cwd) = pi_decode_cwd_dirname(&dirname) else { continue };
            // filename timestamp 2026-12-03T08-29-45-198Z → ISO 2026-12-03T08:29:45.198Z
            let Some(stem) = fname.strip_suffix(".jsonl") else { continue };
            let Some((ts_part, _)) = stem.rsplit_once('_') else { continue };
            let iso = match ts_part.split_once('T') {
                Some((date, time)) => {
                    let segs: Vec<&str> = time.trim_end_matches('Z').split('-').collect();
                    if segs.len() == 4 {
                        format!("{}T{}:{}:{}.{}Z", date, segs[0], segs[1], segs[2], segs[3])
                    } else {
                        continue;
                    }
                }
                None => continue,
            };
            let cwd_json = cwd.replace('\\', "\\\\").replace('"', "\\\"");
            let header = format!(
                "{{\"type\":\"session\",\"version\":3,\"id\":\"{}\",\"timestamp\":\"{}\",\"cwd\":\"{}\"}}\n",
                uuid, iso, cwd_json
            );
            // crash-safe: write sibling temp then rename over the original
            let tmp = fpath.with_extension("jsonl.healtmp");
            let written = (|| -> std::io::Result<()> {
                use std::io::{Read, Write};
                let mut src = fs::File::open(&fpath)?;
                let mut dst = fs::File::create(&tmp)?;
                dst.write_all(header.as_bytes())?;
                std::io::copy(&mut src, &mut dst)?;
                dst.flush()?;
                Ok(())
            })();
            if written.is_ok() {
                let _ = fs::rename(&tmp, &fpath);
            } else {
                let _ = fs::remove_file(&tmp);
            }
        }
    }
}

/// Scan a pi sessions root (`~/.pi/agent/sessions`) returning all session files, newest first.
pub fn scan_sessions(root: &Path) -> Vec<ScannedSession> {
    let dirs = match fs::read_dir(root) {
        Ok(d) => d,
        Err(_) => return Vec::new(),
    };
    let dir_paths = dirs.flatten().map(|e| e.path()).collect::<Vec<_>>();
    let mut seen: Vec<(std::ffi::OsString, PathBuf)> = dir_paths
        .into_iter()
        .filter(|p| p.is_dir())
        .map(|p| {
            let name = p.file_name().map(|n| n.to_os_string()).unwrap_or_default();
            (name, p)
        })
        .collect();
    // 稳定序：并行结果必须与串行一致（否则排序相等时行序抖动）
    seen.sort_by(|a, b| a.0.cmp(&b.0));

    let total = seen.len();
    let workers = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(4)
        .clamp(1, 8);
    let buckets = if total == 0 || workers <= 1 {
        1
    } else {
        total.min(workers)
    };

    // std::thread::scope：借用栈上的数据，不需要 Arc，也不需要收集 JoinHandle。
    // 每个 worker 写自己那份局部结果，最后统一合并——避免锁竞争（本地磁盘 IO 是瓶颈，
    // 但锁粒度按目录分片仍比全局锁便宜）。
    let mut parts: Vec<Vec<ScannedSession>> = Vec::with_capacity(buckets);
    std::thread::scope(|scope| {
        let mut handles = Vec::with_capacity(buckets);
        for b in 0..buckets {
            let slice: Vec<&(std::ffi::OsString, PathBuf)> =
                seen.iter().skip(b).step_by(buckets).collect();
            handles.push(scope.spawn(move || {
                let mut local = Vec::new();
                for (dirname, dir_path) in slice {
                    scan_one_dir(dirname, dir_path, &mut local);
                }
                local
            }));
        }
        for h in handles {
            if let Ok(v) = h.join() {
                parts.push(v);
            }
        }
    });

    let mut out: Vec<ScannedSession> = parts.into_iter().flatten().collect();
    out.sort_by(|a, b| b.modified_ms.cmp(&a.modified_ms));
    out
}

/// 扫一个会话目录。抽出来是为了让 `scan_sessions` 能按目录并行；
/// 注意它只做本地 IO，不改全局状态。
fn scan_one_dir(dirname: &std::ffi::OsString, dir_path: &Path, out: &mut Vec<ScannedSession>) {
    let files = match fs::read_dir(dir_path) {
        Ok(f) => f,
        Err(_) => return,
    };
    for file in files.flatten() {
        let fpath = file.path();
        let fname = file.file_name().to_string_lossy().to_string();
        if !fname.ends_with(".jsonl") {
            continue;
        }
        let Some(id) = parse_session_filename(&fname) else { continue };
        let meta = match file.metadata() {
            Ok(m) => m,
            Err(_) => continue,
        };
        let head = scan_head(&fpath, 40);
        let cwd = head.cwd.unwrap_or_else(|| {
            let dirname = dirname.to_string_lossy().to_string();
            pi_decode_cwd_dirname(&dirname).unwrap_or_default()
        });
        let legacy_internal = is_legacy_internal_cwd(&cwd)
            || head.first_user_text.as_deref().is_some_and(is_legacy_prompt_signature);
        out.push(ScannedSession {
            id,
            path: fpath,
            cwd,
            created_ms: meta.created().map(filetime_ms).unwrap_or(0),
            modified_ms: meta.modified().map(filetime_ms).unwrap_or(0),
            size_bytes: meta.len(),
            first_user_text: head.first_user_text,
            has_header: head.has_header,
            legacy_internal,
            custom_title: None,
        });
    }
}

/// Deep stats for a single session — exact message entry count.
/// Used on-demand, not in batch scan.
pub fn session_message_count(path: &Path) -> usize {
    let file = match fs::File::open(path) {
        Ok(f) => f,
        Err(_) => return 0,
    };
    BufReader::new(file)
        .lines()
        .filter(|l| l.as_ref().map(|s| s.contains("\"type\":\"message\"")).unwrap_or(false))
        .count()
}

/// One renderable timeline entry extracted from a pi session file.
/// Process-layer entries (thinking/tool) are v1's soul: the timeline shows the
/// work, not just the conversation.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind")]
pub enum HistoryEntry {
    #[serde(rename = "message")]
    Message {
        role: String,
        text: String,
        /// pi tree-entry id — the fork/navigate anchor. None for entries
        /// whose line lacked it (never in practice; pi always writes ids).
        #[serde(skip_serializing_if = "Option::is_none")]
        entry_id: Option<String>,
        /// ISO-8601 write time from the log line — drives the bubble timestamp.
        #[serde(skip_serializing_if = "Option::is_none")]
        timestamp: Option<String>,
        /// assistant-only: provider/model/level/duration from the file itself —
        /// the turn meta strip survives restarts because these ARE the record.
        #[serde(skip_serializing_if = "Option::is_none")]
        provider: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        model: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        level: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        duration_ms: Option<u64>,
        /// assistant messages that also emit toolCall blocks are interim
        /// narration inside the process group, never the final reply.
        #[serde(default)]
        has_tool_call: bool,
        #[serde(skip_serializing_if = "Option::is_none")]
        stop_reason: Option<String>,
    },
    /// The turn's full stop: the operator ended this themselves. dual-form
    /// detection below — structured fields only, never copy-matching alone.
    #[serde(rename = "aborted")]
    Aborted {},
    #[serde(rename = "thinking")]
    Thinking {
        text: String,
        /// live-persisted reasoning clock — pi's jsonl keeps no per-part time,
        /// so the host annotates durations into a sidecar as live rows settle
        /// and scan merges them back. absent means unknowable, never zero.
        #[serde(skip_serializing_if = "Option::is_none")]
        duration_ms: Option<u64>,
    },
    #[serde(rename = "tool")]
    Tool {
        id: String,
        name: String,
        /// Key argument summary — command for bash, path for file tools (truncated).
        summary: String,
        /// Tool arguments with long strings capped — the timeline needs them for
        /// semantic verbs (read/edit/bash phrasing) and inline diffs; the summary
        /// alone cannot reconstruct either. Strings beyond 8000 chars truncate.
        #[serde(skip_serializing_if = "Option::is_none")]
        args: Option<serde_json::Value>,
        result_text: Option<String>,
        is_error: bool,
        duration_ms: Option<u64>,
        /// The tool result carried image bytes (pi read of a png/jpg/…). the
        /// bytes themselves never ride bulk history — 55KB each would explode
        /// the IPC payload; sessions_read_tool_image ferries one lazily, so
        /// the badge can promise what the click will actually show
        #[serde(default)]
        has_image: bool,
    },
}

/// Lazily fetch one image payload out of a session jsonl: the exact bytes the
/// model saw at read time (the disk file has long been overwritten by the
/// next screencap — the jsonl is the only honest archive). returns
/// { data, mimeType } or None when the call never produced image bytes.
pub fn read_tool_image(path: &Path, tool_call_id: &str) -> Option<serde_json::Value> {
    let file = std::fs::File::open(path).ok()?;
    use std::io::BufRead;
    for line in BufReader::new(file).lines() {
        let line = match line {
            Ok(l) => l,
            Err(_) => break,
        };
        if !line.contains("\"type\":\"message\"") || !line.contains(tool_call_id) {
            continue;
        }
        let parsed: serde_json::Value = match serde_json::from_str(&line) {
            Ok(p) => p,
            Err(_) => continue,
        };
        let msg = parsed.get("message")?;
        if msg.get("role").and_then(|r| r.as_str()) != Some("toolResult") {
            continue;
        }
        if msg.get("toolCallId").and_then(|t| t.as_str()) != Some(tool_call_id) {
            continue;
        }
        if let Some(parts) = msg.get("content").and_then(|c| c.as_array()) {
            for part in parts {
                if part.get("type").and_then(|t| t.as_str()) == Some("image") {
                    let data = part.get("data").and_then(|d| d.as_str())?;
                    let mime = part.get("mimeType").and_then(|m| m.as_str()).unwrap_or("image/png");
                    return Some(serde_json::json!({ "data": data, "mimeType": mime }));
                }
            }
        }
    }
    None
}

fn extract_line_meta(line: &str) -> Option<(String, Option<String>)> {
    let mut id = extract_light_field(line, "id");
    let mut parent = extract_light_field(line, "parentId");
    if id.is_none() {
        // Extension-written custom lines serialize their data payload first;
        // metadata lives at the end, outside the fast prefix window.
        const PARSE_FALLBACK_CAP: usize = 8 * 1024 * 1024;
        if line.len() <= PARSE_FALLBACK_CAP {
            if let Ok(v) = serde_json::from_str::<serde_json::Value>(line) {
                id = v.get("id").and_then(|x| x.as_str()).map(|s| s.to_string());
                parent = v.get("parentId").and_then(|x| x.as_str()).map(|s| s.to_string());
            }
        }
    }
    let id = id?;
    if id.is_empty() {
        return None;
    }
    let parent = parent.filter(|p| !p.is_empty());
    Some((id, parent))
}

/// Rough output count for one JSONL message line, used only to decide how far
/// back the tail reader must go. Over/under-counting by a few entries is safe:
/// the final pass applies the exact `max` cap.
fn estimate_history_outputs(line: &str) -> usize {
    if !line.contains("\"type\":\"message\"") {
        return 0;
    }
    if line.contains("\"role\":\"toolResult\"") {
        return 0;
    }
    if line.contains("\"role\":\"assistant\"") {
        let mut n = line.matches("\"type\":\"toolCall\"").count()
            + line.matches("\"type\":\"thinking\"").count();
        if line.contains("\"type\":\"text\",\"text\":\"") && !line.contains("\"type\":\"text\",\"text\":\"\"") {
            n += 1;
        }
        if line.contains("\"stopReason\":\"aborted\"") {
            n += 1;
        }
        return n.max(if line.contains("\"content\":[]") { 0 } else { 1 });
    }
    if line.contains("\"role\":\"user\"") {
        return 1;
    }
    0
}

fn ingest_chunk_lines(
    region: &[u8],
    map: &mut std::collections::HashMap<String, (Option<String>, String)>,
    leaf: &mut Option<String>,
) {
    for raw in region.split(|&b| b == b'\n').rev() {
        let raw = if raw.last() == Some(&b'\n') { &raw[..raw.len() - 1] } else { raw };
        if raw.is_empty() {
            continue;
        }
        let Ok(text) = std::str::from_utf8(raw) else { continue };
        let Some((id, parent)) = extract_line_meta(text) else { continue };
        if leaf.is_none() {
            *leaf = Some(id.clone());
        }
        map.entry(id).or_insert((parent, text.to_string()));
    }
}

fn history_cache() -> &'static std::sync::Mutex<std::collections::HashMap<(PathBuf, usize), (u64, Option<SystemTime>, Vec<HistoryEntry>)>> {
    static CACHE: std::sync::OnceLock<std::sync::Mutex<std::collections::HashMap<(PathBuf, usize), (u64, Option<SystemTime>, Vec<HistoryEntry>)>>> =
        std::sync::OnceLock::new();
    CACHE.get_or_init(|| std::sync::Mutex::new(std::collections::HashMap::new()))
}

/// Read timeline entries from a session JSONL: user/assistant text, thinking
/// blocks, and tool calls paired with their results.
///
/// Files grow to tens of MB+ in real usage. Walk the active parent chain
/// backwards from the tail in 4MB chunks and stop once enough output potential
/// is collected, then parse only those tail chain lines forward — giant old
/// history never gets re-read or re-parsed on every session switch.
pub fn read_session_history(path: &Path, max: usize) -> Vec<HistoryEntry> {
    #[derive(Deserialize)]
    struct Line {
        message: Option<Msg>,
    }
    #[derive(Deserialize)]
    struct Msg {
        role: Option<String>,
        content: Option<serde_json::Value>,
        // toolResult pairing fields live on the message itself
        #[serde(rename = "toolCallId")]
        tool_call_id: Option<String>,
        #[serde(rename = "isError")]
        is_error: Option<bool>,
        #[serde(rename = "durationMs")]
        duration_ms: Option<u64>,
        // assistant turn provenance — present only on assistant messages, the
        // file's own record of which model spoke, at what level, how long it took
        provider: Option<String>,
        model: Option<String>,
        #[serde(rename = "thinkingLevel")]
        thinking_level: Option<String>,
        #[serde(rename = "stopReason")]
        stop_reason: Option<String>,
        #[serde(rename = "errorMessage")]
        error_message: Option<String>,
    }

    if max == 0 {
        return Vec::new();
    }
    let meta = match fs::metadata(path) {
        Ok(m) => m,
        Err(_) => return Vec::new(),
    };
    let file_len = meta.len();
    if file_len == 0 {
        return Vec::new();
    }
    let file_modified = meta.modified().ok();
    let cache_key = (path.to_path_buf(), max);
    if let Ok(cache) = history_cache().lock() {
        if let Some((cached_len, cached_modified, entries)) = cache.get(&cache_key) {
            if *cached_len == file_len && *cached_modified == file_modified {
                return entries.clone();
            }
        }
    }
    let mut file = match fs::File::open(path) {
        Ok(f) => f,
        Err(_) => return Vec::new(),
    };

    // Reverse tail read: active branch = parent chain of the last line.
    // Collect tail lines in chunks until the chain yields enough potential
    // output entries (max + small margin), then parse just this chain tail.
    const TAIL_CHUNK: u64 = 4 * 1024 * 1024;
    const OUTPUT_MARGIN: usize = 32;
    let max_outputs = max.saturating_add(OUTPUT_MARGIN);
    let mut line_map: std::collections::HashMap<String, (Option<String>, String)> =
        std::collections::HashMap::new();
    let mut leaf: Option<String> = None;
    let mut carry: Vec<u8> = Vec::new();
    let mut pos = file_len;
    let mut cursor: Option<String> = None;
    let mut started = false;
    let mut potential = 0usize;
    let mut chain_rev: Vec<String> = Vec::new();
    while pos > 0 {
        let start = pos.saturating_sub(TAIL_CHUNK);
        let mut buf = vec![0u8; (pos - start) as usize];
        if file.seek(SeekFrom::Start(start)).is_err() || file.read_exact(&mut buf).is_err() {
            break;
        }
        if !carry.is_empty() {
            buf.extend_from_slice(&carry);
            carry.clear();
        }
        if start > 0 {
            if let Some(nl) = buf.iter().position(|&b| b == b'\n') {
                carry = buf[..nl].to_vec();
                ingest_chunk_lines(&buf[nl + 1..], &mut line_map, &mut leaf);
            } else {
                carry = buf;
            }
        } else {
            ingest_chunk_lines(&buf, &mut line_map, &mut leaf);
        }
        pos = start;
        if !started {
            if let Some(id) = leaf.clone() {
                cursor = Some(id);
                started = true;
            }
        }
        if started {
            let mut seen: std::collections::HashSet<String> = std::collections::HashSet::new();
            while potential < max_outputs {
                let Some(id) = cursor.clone() else { break };
                if !seen.insert(id.clone()) {
                    // corrupt parent cycle — stop safely
                    cursor = None;
                    break;
                }
                let Some((parent, raw)) = line_map.get(&id) else { break };
                let raw = raw.clone();
                let parent = parent.clone();
                potential += estimate_history_outputs(&raw);
                chain_rev.push(raw);
                cursor = parent;
            }
            if cursor.is_none() || potential >= max_outputs {
                break;
            }
        }
    }
    if chain_rev.is_empty() {
        return Vec::new();
    }
    chain_rev.reverse();
    let mut out: Vec<HistoryEntry> = Vec::new();
    // toolCall id → index in `out`, for pairing results into their call entry.
    let mut tool_index: std::collections::HashMap<String, usize> = std::collections::HashMap::new();
    for line in chain_rev {
        if !line.contains("\"type\":\"message\"") {
            continue;
        }
        let id = extract_light_field(&line, "id").unwrap_or_default();
        let ts = extract_light_field(&line, "timestamp");
        let parsed: Line = match serde_json::from_str(&line) {
            Ok(p) => p,
            Err(_) => continue,
        };
        let Some(msg) = parsed.message else { continue };
        let Some(role) = msg.role.clone() else { continue };

        if role == "toolResult" {
            // Pair into the originating tool call entry.
            let pair_idx = msg.tool_call_id.as_ref().and_then(|id| tool_index.get(id)).copied();
            if let Some(idx) = pair_idx {
                if let Some(HistoryEntry::Tool { result_text, is_error, duration_ms, has_image, .. }) = out.get_mut(idx) {
                    let mut text = String::new();
                    if let Some(serde_json::Value::Array(parts)) = msg.content {
                        for part in parts {
                            if let Some(t) = part.get("text").and_then(|t| t.as_str()) {
                                if !text.is_empty() {
                                    text.push('\n');
                                }
                                text.push_str(t);
                            }
                            if part.get("type").and_then(|t| t.as_str()) == Some("image") {
                                *has_image = true;
                            }
                        }
                    }
                    const RESULT_CAP: usize = 4000;
                    if text.len() > RESULT_CAP {
                        // char-boundary-safe truncation: String::truncate panics when the
                        // byte index lands inside a multi-byte UTF-8 character — with
                        // CJK tool output that is the common case, and it was the root
                        // cause of the 0xc0000409 crash-loop incident (2026-12-04).
                        let mut end = RESULT_CAP;
                        while !text.is_char_boundary(end) {
                            end -= 1;
                        }
                        text.truncate(end);
                        text.push_str("…");
                    }
                    *result_text = if text.trim().is_empty() { None } else { Some(text) };
                    *is_error = msg.is_error.unwrap_or(false);
                    *duration_ms = msg.duration_ms;
                }
            }
            continue;
        }

        if role != "user" && role != "assistant" {
            continue;
        }

        let mut text = String::new();
        // Tool calls of one assistant message are appended after the message text
        // (thinking -> interim text -> tools) so a reloaded mid-turn file keeps the
        // same order as the live stream instead of rendering tool rows before text.
        let mut pending_tools: Vec<(String, HistoryEntry)> = Vec::new();
        let mut has_tool_call = false;
        if let Some(serde_json::Value::Array(parts)) = msg.content {
            for part in parts {
                let ptype = part.get("type").and_then(|t| t.as_str()).unwrap_or("");
                match ptype {
                    "text" => {
                        if let Some(t) = part.get("text").and_then(|t| t.as_str()) {
                            if !text.is_empty() {
                                text.push('\n');
                            }
                            text.push_str(t);
                        }
                    }
                    "thinking" => {
                        if role == "assistant" {
                            if let Some(t) = part.get("thinking").and_then(|t| t.as_str()).or_else(|| part.get("text").and_then(|t| t.as_str())) {
                                if !t.trim().is_empty() {
                                    out.push(HistoryEntry::Thinking { text: t.to_string(), duration_ms: None });
                                }
                            }
                        }
                    }
                    "toolCall" => {
                        has_tool_call = true;
                        let id = part.get("id").and_then(|t| t.as_str()).unwrap_or("").to_string();
                        let name = part.get("name").and_then(|t| t.as_str()).unwrap_or("tool").to_string();
                        let args = part.get("arguments").cloned().unwrap_or(serde_json::Value::Null);
                        let summary = summarize_tool_args(&name, &args);
                        pending_tools.push((id.clone(), HistoryEntry::Tool {
                            id,
                            name,
                            summary,
                            args: cap_tool_args(&args),
                            result_text: None,
                            is_error: false,
                            duration_ms: None,
                            has_image: false,
                        }));
                    }
                    _ => {}
                }
            }
        }
        let is_assistant = role == "assistant";
        let stop_reason = msg.stop_reason.clone();
        if !text.trim().is_empty() {
            out.push(HistoryEntry::Message {
                provider: msg.provider.clone(),
                model: msg.model.clone(),
                level: msg.thinking_level.clone(),
                duration_ms: msg.duration_ms,
                role,
                text,
                entry_id: if id.is_empty() { None } else { Some(id) },
                timestamp: ts,
                has_tool_call,
                stop_reason,
            });
        }
        for (tool_id, entry) in pending_tools {
            let idx = out.len();
            out.push(entry);
            if !tool_id.is_empty() {
                tool_index.insert(tool_id, idx);
            }
        }
        // aborted-turn marker — dual-form for pi version drift: modern pi
        // writes stopReason "aborted"; 2026-11 era wrote "error" with the
        // abort evidence inside errorMessage. structured fields are the
        // evidence, the copy is only corroboration — a genuine model error
        // must never wear the badge of the operator's own intent.
        if is_assistant {
            let is_abort = msg.stop_reason.as_deref() == Some("aborted")
                || (msg.stop_reason.as_deref() == Some("error")
                    && msg.error_message.as_deref().is_some_and(|m| m.contains("aborted")));
            if is_abort {
                out.push(HistoryEntry::Aborted {});
            }
        }
    }
    // Tail-biased cap AFTER pairing: dropping entries during the loop would
    // leave tool_index pointing at shifted rows and lose late tool results.
    if out.len() > max {
        let drop = out.len() - max;
        out.drain(0..drop);
    }
    // sidecar merge: live-settled thinking durations keyed by fnv1a(text).
    // the sidecar is OUR annotation, never pi's data — co-located so it
    // travels with the session file it describes
    let sidecar = sidecar_path_for(path);
    if let Ok(raw) = std::fs::read_to_string(&sidecar) {
        if let Ok(map) = serde_json::from_str::<std::collections::HashMap<String, u64>>(&raw) {
            for entry in out.iter_mut() {
                if let HistoryEntry::Thinking { text, duration_ms } = entry {
                    if let Some(ms) = map.get(&fnv1a_hex(text)) {
                        *duration_ms = Some(*ms);
                    }
                }
            }
        }
    }
    if let Ok(mut cache) = history_cache().lock() {
        if cache.len() >= 16 {
            cache.clear();
        }
        cache.insert(cache_key, (file_len, file_modified, out.clone()));
    }
    out
}

/// One jsonl line's tree metadata — the only data needed to reconstruct chain
/// membership, extracted from the line prefix without JSON-parsing megabyte
/// tool results or base64 image payloads.
struct LightLine {
    id: String,
    parent: Option<String>,
}

/// Extract a top-level `"field":"value"` pair from a jsonl line's first bytes.
/// pi writes type/id/parentId before any heavy payload, so scanning the prefix
/// is sufficient; falls back further into the line only when absent upfront.
fn extract_light_field(line: &str, field: &str) -> Option<String> {
    let needle = format!("\"{}\":\"", field);
    // char-boundary-safe prefix: hard slicing panics mid-UTF8 on CJK content,
    // and a panicking command task leaves the invoke promise hanging forever
    let search_window = line.get(..512).unwrap_or(line);
    let start = search_window.find(&needle)? + needle.len();
    let rest = &search_window[start..];
    let end = rest.find('"')?;
    Some(rest[..end].to_string())
}

fn scan_line_light(path: &Path) -> Vec<LightLine> {
    let file = match fs::File::open(path) {
        Ok(f) => f,
        Err(_) => return Vec::new(),
    };
    let mut out = Vec::new();
    for line in BufReader::new(file).lines() {
        let line = match line {
            Ok(l) => l,
            Err(_) => break,
        };
        if !line.contains("\"id\":\"") {
            continue;
        }
        let mut id = extract_light_field(&line, "id");
        let mut parent = extract_light_field(&line, "parentId");
        if id.is_none() {
            // pi proper writes type/id/parentId first, but extension-written
            // custom lines ("type":"custom", e.g. apix-todo) serialize the
            // heavy data payload FIRST and the tree metadata at the line end —
            // outside any fixed prefix window. skipping such lines severs the
            // parent chain and silently amputates all older history, so fall
            // back to a bounded full parse: rare enough to stay cheap, and the
            // only authoritative answer for arbitrary key orders.
            const PARSE_FALLBACK_CAP: usize = 8 * 1024 * 1024;
            if line.len() <= PARSE_FALLBACK_CAP {
                if let Ok(v) = serde_json::from_str::<serde_json::Value>(&line) {
                    id = v.get("id").and_then(|x| x.as_str()).map(|s| s.to_string());
                    parent = v.get("parentId").and_then(|x| x.as_str()).map(|s| s.to_string());
                }
            }
        }
        let Some(id) = id else { continue };
        if id.is_empty() {
            continue;
        }
        let parent = parent.filter(|p| !p.is_empty());
        out.push(LightLine { id, parent });
    }
    out
}

/// Cap tool argument strings for timeline transport: diff reconstruction needs
/// real content (write/edit bodies), but unbounded args would bloat the IPC
/// payload — a 1 MiB write is pi-truncated anyway. 8000 chars covers realistic
/// edit hunks; longer values truncate with a marker so the UI never lies.
fn cap_tool_args(args: &serde_json::Value) -> Option<serde_json::Value> {
    const CAP: usize = 8000;
    let obj = args.as_object()?;
    let mut out = serde_json::Map::new();
    for (k, v) in obj {
        let capped = match v {
            serde_json::Value::String(s) if s.len() > CAP => {
                let mut t = s.chars().take(CAP).collect::<String>();
                t.push_str("…[truncated]");
                serde_json::Value::String(t)
            }
            other => other.clone(),
        };
        out.insert(k.clone(), capped);
    }
    Some(serde_json::Value::Object(out))
}

/// Key argument summary for the collapsed tool row: command for shell tools,
/// path for file tools, otherwise the first string value — truncated hard.
fn summarize_tool_args(name: &str, args: &serde_json::Value) -> String {
    let pick = match name {
        "bash" | "shell" | "cmd" | "powershell" => args.get("command"),
        "read" | "write" | "edit" | "ls" | "glob" | "grep" => args.get("path").or_else(|| args.get("file_path")),
        _ => None,
    };
    let raw = pick
        .and_then(|v| v.as_str())
        .map(|s| s.to_string())
        .or_else(|| {
            args.as_object().and_then(|obj| obj.values().find_map(|v| v.as_str())).map(|s| s.to_string())
        })
        .unwrap_or_default();
    let one_line = raw.replace('\n', " ⏎ ");
    const CAP: usize = 120;
    if one_line.len() > CAP {
        let mut s = one_line.chars().take(CAP).collect::<String>();
        s.push('…');
        s
    } else {
        one_line
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Instant;

    #[test]
    fn parses_session_filenames() {
        assert_eq!(
            parse_session_filename("2026-11-28T16-18-04-270Z_01a222f3-0f6d-743c-9b2a-7fd9195439f0.jsonl"),
            Some("01a222f3-0f6d-743c-9b2a-7fd9195439f0".to_string())
        );
        assert_eq!(parse_session_filename("garbage.jsonl"), None);
    }

    #[test]
    fn company_workspace_sessions_stay_out_of_the_user_session_list() {
        let nanos = SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
        let root = std::env::temp_dir().join(format!("apix-company-session-{nanos}"));
        let dir = root.join("--C--tmp--ApixData--company--workspaces--room--");
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("2026-01-01T00-00-00-000Z_00000000-0000-0000-0000-000000000001.jsonl");
        fs::write(&path, concat!(
            r#"{"type":"session","version":3,"id":"x","timestamp":"2026-01-01T00:00:00.000Z","cwd":"C:/Users/x/AppData/Roaming/ApixData/company/workspaces/room-1"}"#,
            "\n",
            r#"{"type":"message","message":{"role":"user","content":[{"type":"text","text":"hello"}]}}"#,
            "\n"
        )).unwrap();
        let sessions = scan_sessions(&root);
        assert_eq!(sessions.len(), 1);
        assert!(sessions[0].legacy_internal);
        assert!(is_legacy_internal_cwd("C:\\Users\\x\\AppData\\Roaming\\ApixData\\company\\workspaces\\room-1"));
        assert!(!is_legacy_internal_cwd("C:\\projects\\normal"));
        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn extracts_json_strings_with_escapes() {
        let line = r#"{"type":"session","cwd":"C:\\projects\\Apix"}"#;
        assert_eq!(extract_json_string(line, "cwd"), Some("C:\\projects\\Apix".to_string()));
        assert_eq!(extract_json_string(line, "missing"), None);
    }

    #[test]
    fn scans_real_sessions_fast() {
        let Some(profile) = std::env::var_os("USERPROFILE") else {
            return; // environment-dependent, skip silently on CI
        };
        let root = PathBuf::from(profile).join(".pi").join("agent").join("sessions");
        if !root.exists() {
            return;
        }
        let start = Instant::now();
        let sessions = scan_sessions(&root);
        let elapsed = start.elapsed();
        println!("scanned {} sessions in {:?}", sessions.len(), elapsed);
        assert!(!sessions.is_empty());
        // Real sessions must carry authoritative cwd from headers.
        let with_cwd = sessions.iter().filter(|s| !s.cwd.is_empty()).count();
        assert!(with_cwd > 0, "no session headers decoded");
        // Perf gate proxy: full scan should stay far below 500ms even at scale.
        assert!(elapsed.as_millis() < 500, "scan too slow: {:?}", elapsed);
    }

    #[test]
    fn synthetic_thousand_sessions_benchmark() {
        // Build a synthetic sessions tree: 20 dirs × 50 files = 1000 sessions.
        let nanos = SystemTime::now().duration_since(SystemTime::UNIX_EPOCH).unwrap().as_nanos();
        let root = std::env::temp_dir().join(format!("apix-bench-{nanos}"));
        for d in 0..20 {
            let dir = root.join(format!("--C--projects-bench{d}--"));
            fs::create_dir_all(&dir).unwrap();
            for f in 0..50 {
                let content = concat!(
                    "{\"type\":\"session\",\"version\":3,\"id\":\"x\",\"timestamp\":\"2026-01-01T00:00:00.000Z\",\"cwd\":\"C:\\\\projects\\\\bench\"}\n",
                    "{\"type\":\"message\",\"message\":{\"role\":\"user\",\"content\":[{\"type\":\"text\",\"text\":\"hello bench\"}]}}\n"
                );
                fs::write(
                    dir.join(format!("2026-01-01T00-00-00-000Z_00000000-0000-0000-0000-{d:02}{f:02}0000000f.jsonl")),
                    content,
                )
                .unwrap();
            }
        }
        let start = Instant::now();
        let sessions = scan_sessions(&root);
        let elapsed = start.elapsed();
        println!("synthetic 1000 sessions scanned in {:?}", elapsed);
        assert_eq!(sessions.len(), 1000);
        assert!(sessions.iter().all(|s| s.cwd == "C:\\projects\\bench"));
        assert!(sessions.iter().all(|s| s.first_user_text.as_deref() == Some("hello bench")));
        // The Phase 2 performance gate.
        assert!(elapsed.as_millis() < 500, "1000-session scan blew budget: {:?}", elapsed);
        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn history_marks_interim_tooluse_text_and_keeps_it_before_the_tool() {
        let nanos = SystemTime::now().duration_since(SystemTime::UNIX_EPOCH).unwrap().as_nanos();
        let dir = std::env::temp_dir().join(format!("apix-history-order-{nanos}"));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("2026-01-01T00-00-00-000Z_00000000-0000-0000-0000-000000000002.jsonl");
        let content = concat!(
            "{\"type\":\"session\",\"version\":3,\"id\":\"s\",\"timestamp\":\"2026-01-01T00:00:00.000Z\",\"cwd\":\"C:\\x\"}
",
            "{\"type\":\"message\",\"id\":\"u1\",\"parentId\":null,\"timestamp\":\"2026-01-01T00:00:01.000Z\",\"message\":{\"role\":\"user\",\"content\":[{\"type\":\"text\",\"text\":\"go\"}]}}
",
            "{\"type\":\"message\",\"id\":\"a1\",\"parentId\":\"u1\",\"timestamp\":\"2026-01-01T00:00:02.000Z\",\"message\":{\"role\":\"assistant\",\"provider\":\"p\",\"model\":\"m\",\"stopReason\":\"toolUse\",\"content\":[{\"type\":\"thinking\",\"thinking\":\"hmm\"},{\"type\":\"text\",\"text\":\"wait a round\"},{\"type\":\"toolCall\",\"id\":\"t1\",\"name\":\"bash\",\"arguments\":{\"command\":\"sleep 1\"}}]}}
",
        );
        fs::write(&path, content).unwrap();
        let entries = read_session_history(&path, 2000);
        assert_eq!(entries.len(), 4, "user + thinking + message + tool, got {:?}", entries);
        assert!(matches!(&entries[0], HistoryEntry::Message { role, .. } if role == "user"));
        assert!(matches!(&entries[1], HistoryEntry::Thinking { text, .. } if text == "hmm"));
        assert!(matches!(
            &entries[2],
            HistoryEntry::Message { role, text, has_tool_call, stop_reason, duration_ms, .. }
                if role == "assistant" && text == "wait a round" && *has_tool_call
                    && stop_reason.as_deref() == Some("toolUse") && duration_ms.is_none()
        ));
        assert!(matches!(&entries[3], HistoryEntry::Tool { id, name, .. } if id == "t1" && name == "bash"));
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn tail_history_keeps_last_max_and_pairs_tool_results() {
        let nanos = SystemTime::now().duration_since(SystemTime::UNIX_EPOCH).unwrap().as_nanos();
        let dir = std::env::temp_dir().join(format!("apix-tail-history-{nanos}"));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("2026-01-01T00-00-00-000Z_00000000-0000-0000-0000-000000000003.jsonl");
        let mut body = String::new();
        body.push_str("{\"type\":\"session\",\"version\":3,\"id\":\"s\",\"timestamp\":\"2026-01-01T00:00:00.000Z\",\"cwd\":\"C:\\x\"}
");
        let mut parent = "s".to_string();
        for i in 0..12 {
            let uid = format!("u{i}");
            body.push_str(&format!(
                "{{\"type\":\"message\",\"id\":\"{uid}\",\"parentId\":\"{parent}\",\"timestamp\":\"2026-01-01T00:00:{:02}.000Z\",\"message\":{{\"role\":\"user\",\"content\":[{{\"type\":\"text\",\"text\":\"question {i}\"}}]}}}}
",
                i * 3
            ));
            let aid = format!("a{i}");
            body.push_str(&format!(
                "{{\"type\":\"message\",\"id\":\"{aid}\",\"parentId\":\"{uid}\",\"timestamp\":\"2026-01-01T00:00:{:02}.000Z\",\"message\":{{\"role\":\"assistant\",\"provider\":\"p\",\"model\":\"m\",\"stopReason\":\"toolUse\",\"content\":[{{\"type\":\"toolCall\",\"id\":\"t{i}\",\"name\":\"bash\",\"arguments\":{{\"command\":\"echo {i}\"}}}}]}}}}
",
                i * 3 + 1
            ));
            let tid = format!("r{i}");
            body.push_str(&format!(
                "{{\"type\":\"message\",\"id\":\"{tid}\",\"parentId\":\"{aid}\",\"timestamp\":\"2026-01-01T00:00:{:02}.000Z\",\"message\":{{\"role\":\"toolResult\",\"toolCallId\":\"t{i}\",\"content\":[{{\"type\":\"text\",\"text\":\"out {i}\"}}]}}}}
",
                i * 3 + 2
            ));
            parent = tid;
        }
        fs::write(&path, body).unwrap();
        let entries = read_session_history(&path, 10);
        assert!(entries.len() <= 10 && entries.len() >= 4, "tail cap: {}", entries.len());
        let last_tool = entries.iter().rev().find_map(|e| match e {
            HistoryEntry::Tool { id, result_text, .. } => Some((id.clone(), result_text.clone())),
            _ => None,
        });
        assert_eq!(last_tool, Some(("t11".to_string(), Some("out 11".to_string()))));
        // cached second call returns identical output without changing file
        let again = read_session_history(&path, 10);
        assert_eq!(again.len(), entries.len());
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn chain_survives_extension_custom_lines() {
        // Regression: extension-written custom lines serialize their data
        // payload BEFORE id/parentId, outside the light extractor's prefix
        // window. when such a line sits mid-chain, the walk must not die
        // there — every message before it would silently vanish otherwise.
        let nanos = SystemTime::now().duration_since(SystemTime::UNIX_EPOCH).unwrap().as_nanos();
        let dir = std::env::temp_dir().join(format!("apix-chaintest-{nanos}"));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("2026-01-01T00-00-00-000Z_00000000-0000-0000-0000-000000000001.jsonl");
        // key order in the custom line mirrors the real writer: type/customType/
        // data first, id/parentId/timestamp at the END, beyond 512 bytes.
        let fat_data = "x".repeat(600);
        let content = format!(
            "{}\n{}\n{}\n{}\n{}\n",
            "{\"type\":\"session\",\"version\":3,\"id\":\"s\",\"timestamp\":\"2026-01-01T00:00:00.000Z\",\"cwd\":\"C:\\\\x\"}",
            "{\"type\":\"message\",\"id\":\"u1\",\"parentId\":null,\"timestamp\":\"2026-01-01T00:00:01.000Z\",\"message\":{\"role\":\"user\",\"content\":[{\"type\":\"text\",\"text\":\"first question\"}]}}",
            format!("{{\"type\":\"custom\",\"customType\":\"apix-todo\",\"data\":{{\"pad\":\"{fat_data}\"}},\"id\":\"c1\",\"parentId\":\"u1\",\"timestamp\":\"2026-01-01T00:00:02.000Z\"}}"),
            "{\"type\":\"message\",\"id\":\"a1\",\"parentId\":\"c1\",\"timestamp\":\"2026-01-01T00:00:03.000Z\",\"message\":{\"role\":\"assistant\",\"content\":[{\"type\":\"text\",\"text\":\"answer one\"}]}}",
            "{\"type\":\"message\",\"id\":\"u2\",\"parentId\":\"a1\",\"timestamp\":\"2026-01-01T00:00:04.000Z\",\"message\":{\"role\":\"user\",\"content\":[{\"type\":\"text\",\"text\":\"second question\"}]}}",
        );
        fs::write(&path, content).unwrap();
        let entries = read_session_history(&path, 2000);
        let users: Vec<&str> = entries
            .iter()
            .filter_map(|e| match e {
                HistoryEntry::Message { role, text, .. } if role == "user" => Some(text.as_str()),
                _ => None,
            })
            .collect();
        assert_eq!(users, vec!["first question", "second question"], "chain broke at the custom line: {:?}", users);
        fs::remove_dir_all(&dir).ok();
    }


}


/// fnv1a-64 over utf-8 — the cross-language key both the live annotator (js)
/// and this scanner must agree on byte-for-byte
fn fnv1a_hex(text: &str) -> String {
    let mut h: u64 = 0xcbf29ce484222325;
    for b in text.as_bytes() {
        h ^= *b as u64;
        h = h.wrapping_mul(0x100000001b3);
    }
    format!("{:016x}", h)
}

pub fn sidecar_path_for(session_path: &Path) -> std::path::PathBuf {
    let mut p = session_path.as_os_str().to_os_string();
    p.push(".thinkdur.json");
    std::path::PathBuf::from(p)
}

/// merge-write live thinking durations into the session's sidecar file
pub fn write_thinking_durations(session_path: &Path, entries: &[(String, u64)]) -> Result<(), String> {
    let sidecar = sidecar_path_for(session_path);
    let mut map: std::collections::HashMap<String, u64> = std::fs::read_to_string(&sidecar)
        .ok()
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_default();
    for (k, v) in entries {
        map.insert(k.clone(), *v);
    }
    let out = serde_json::to_string(&map).map_err(|e| e.to_string())?;
    std::fs::write(&sidecar, out).map_err(|e| e.to_string())
}


#[cfg(test)]
mod turn_identity_scan_tests {
    use super::strip_turn_identity;

    #[test]
    fn strip_turn_identity_removes_identity_envelope() {
        let raw = "<apix_turn_identity>\n你是「注册链分析师」\n</apix_turn_identity>\n\n你好";
        assert_eq!(strip_turn_identity(raw), "你好");
        assert_eq!(strip_turn_identity("普通消息"), "普通消息");
    }
}
