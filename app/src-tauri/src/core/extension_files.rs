//! Shared bounded, optimistic file writes for extension configuration. Never accept a renderer-supplied path.
use serde_json::{json, Value};
use std::{
    fs,
    io::{Read, Write},
    path::Path,
};

pub fn read(path: &Path, limit: usize) -> Result<Option<String>, String> {
    let meta = match path.symlink_metadata() {
        Ok(m) => m,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e.to_string()),
    };
    if !meta.is_file() || meta.len() > limit as u64 {
        return Err("Invalid file or size limit exceeded".into());
    }
    let mut s = String::new();
    fs::File::open(path)
        .and_then(|f| f.take(limit as u64 + 1).read_to_string(&mut s))
        .map_err(|e| e.to_string())?;
    if s.len() > limit {
        return Err("File too large".into());
    }
    Ok(Some(s))
}
pub fn write(path: &Path, old: Option<&str>, value: &str, limit: usize) -> Result<(), String> {
    if value.len() > limit {
        return Err("File too large".into());
    }
    let dir = path.parent().ok_or("Invalid directory")?;
    fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let mut tmp = tempfile::NamedTempFile::new_in(dir).map_err(|e| e.to_string())?;
    tmp.write_all(value.as_bytes())
        .and_then(|_| tmp.as_file().sync_all())
        .map_err(|e| e.to_string())?;
    if read(path, limit)?.as_deref() != old {
        return Err("File changed; refresh and retry".into());
    }
    if old.is_some() {
        tmp.persist(path)
    } else {
        tmp.persist_noclobber(path)
    }
    .map_err(|e| e.to_string())?;
    Ok(())
}
pub const MAX_CONFIG: usize = 2 * 1024 * 1024;
pub fn config(path: &Path) -> Result<(Option<String>, Value), String> {
    let raw = read(path, MAX_CONFIG)?;
    let data: Value = match &raw {
        None => json!({}),
        Some(s) => serde_json::from_str(s).map_err(|_| "Invalid JSON; no changes made")?,
    };
    if !data.is_object() {
        return Err("Expected a JSON object".into());
    }
    Ok((raw, data))
}
pub fn save_config(path: &Path, old: Option<&str>, value: &Value) -> Result<(), String> {
    write(
        path,
        old,
        &serde_json::to_string_pretty(value).map_err(|e| e.to_string())?,
        MAX_CONFIG,
    )
}
