//! Durable snapshots of ordinary-chat queue items. No automatic replay on boot.
//! This is a separate database; neither company memories nor pi history contain drafts.
pub mod drafts;
pub mod interruption;
use crate::ipc::AppState;
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use std::{path::Path, sync::Arc, time::Duration};
use tauri::State;

const MAX_BYTES: usize = 48 * 1024 * 1024;
fn db_error(e: rusqlite::Error) -> String {
    format!("Outbox database: {e}")
}
fn db(root: &Path) -> Result<Connection, String> {
    let c = Connection::open(root.join("chat-outbox.db")).map_err(db_error)?;
    c.busy_timeout(Duration::from_secs(3)).map_err(db_error)?;
    if c.query_row("PRAGMA user_version",[],|r|r.get::<_,i64>(0)).map_err(db_error)? > 0 {
        return Err("Unsupported outbox version".into());
    }
    c.execute_batch("PRAGMA synchronous=FULL;PRAGMA secure_delete=ON;
 CREATE TABLE IF NOT EXISTS draft_policy(singleton INTEGER PRIMARY KEY CHECK(singleton=1),enabled INTEGER NOT NULL,epoch INTEGER NOT NULL);
 INSERT OR IGNORE INTO draft_policy VALUES(1,0,0);
 CREATE TABLE IF NOT EXISTS drafts(scope TEXT NOT NULL,session TEXT NOT NULL,binding TEXT NOT NULL,writer TEXT NOT NULL,rev INTEGER NOT NULL,payload TEXT NOT NULL,updated INTEGER NOT NULL,PRIMARY KEY(scope,session,binding,writer));
 CREATE TABLE IF NOT EXISTS chat_operations(operation TEXT PRIMARY KEY,session TEXT NOT NULL,accepted INTEGER NOT NULL,held INTEGER NOT NULL);
 CREATE INDEX IF NOT EXISTS ops_by_session ON chat_operations(session,held);
 CREATE TABLE IF NOT EXISTS pending(session TEXT PRIMARY KEY, rev INTEGER NOT NULL, payload TEXT NOT NULL, removed INTEGER NOT NULL DEFAULT 0);").map_err(db_error)?;
    Ok(c)
}
fn valid_session(s: &str) -> Result<(), String> {
    if s.trim().is_empty() || s.len() > 256 || s.chars().any(char::is_control) || s.starts_with("company-") {
        return Err("Invalid outbox session".into());
    }
    Ok(())
}
fn validate(rows: &[Value]) -> Result<String, String> {
    if rows.len() > 256 {
        return Err("Outbox item limit exceeded".into());
    }
    let mut ids = std::collections::HashSet::new();
    for v in rows {
        let id = v["id"].as_str().ok_or("Missing message id")?;
        if id.is_empty() || id.len() > 128 || !ids.insert(id) || !v["text"].is_string() || !v["createdAt"].is_u64() {
            return Err("Invalid queue item".into());
        }
        for img in v["images"].as_array().ok_or("Missing image array")? {
            if !img["data"].is_string()
                || !img["id"].is_string()
                || !img["mimeType"].as_str().is_some_and(|m| m.starts_with("image/"))
            {
                return Err("Invalid queue image".into());
            }
        }
        if let Some(pastes) = v.get("pastes") {
            for p in pastes.as_array().ok_or("Invalid pastes")? {
                if !p["content"].is_string() || !p["id"].is_string() {
                    return Err("Invalid queue paste".into());
                }
            }
        }
    }
    let body = serde_json::to_string(rows).map_err(|e| e.to_string())?;
    if body.len() > MAX_BYTES {
        return Err("Outbox exceeds 48 MiB".into());
    }
    Ok(body)
}
fn load(root: &Path, id: &str) -> Result<Value, String> {
    valid_session(id)?;
    let file = root.join("chat-outbox.db");
    if !file.try_exists().map_err(|e| e.to_string())? {
        return Ok(json!({"rev":0,"items":[]}));
    }
    let c = db(root)?;
    let saved: Option<(i64, String, i64)> = c
        .query_row("SELECT rev,payload,removed FROM pending WHERE session=?1", [id], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?))
        })
        .optional()
        .map_err(db_error)?;
    let Some((rev, raw, removed)) = saved else {
        return Ok(json!({"rev":0,"items":[]}));
    };
    if removed != 0 || raw.len() > MAX_BYTES {
        return Err("Outbox unavailable".into());
    }
    let rows: Vec<Value> = serde_json::from_str(&raw).map_err(|_| "Invalid outbox data")?;
    validate(&rows)?;
    Ok(json!({"rev":rev,"items":rows}))
}
fn save(root: &Path, id: &str, rev: i64, rows: &[Value]) -> Result<i64, String> {
    valid_session(id)?;
    let body = validate(rows)?;
    let c = db(root)?;
    let n = if rev == 0 {
        c.execute(
            "INSERT OR IGNORE INTO pending(session,rev,payload) VALUES(?1,1,?2)",
            params![id, body],
        )
    } else {
        c.execute(
            "UPDATE pending SET rev=rev+1,payload=?1 WHERE session=?2 AND rev=?3 AND removed=0",
            params![body, id, rev],
        )
    }
    .map_err(db_error)?;
    if n != 1 {
        return Err("Stale outbox revision".into());
    }
    Ok(rev + 1)
}
/// Tombstone a deleted session so a late save cannot resurrect private contents.
pub(crate) fn retire(root: &Path, id: &str) -> Result<(), String> {
    valid_session(id)?;
    let mut c = db(root)?;
    let tx = c.transaction().map_err(db_error)?;
    tx.execute("INSERT INTO pending(session,rev,payload,removed) VALUES(?1,1,'[]',1) ON CONFLICT(session) DO UPDATE SET rev=rev+1,payload='[]',removed=1",[id]).map_err(db_error)?;
    tx.execute("DELETE FROM chat_operations WHERE session=?1",[id]).map_err(db_error)?;
    tx.execute("DELETE FROM drafts WHERE scope='chat' AND session=?1", [id])
        .map_err(db_error)?;
    tx.commit().map_err(db_error)?;
    Ok(())
}
#[tauri::command]
pub async fn chat_outbox_load(state: State<'_, Arc<AppState>>, session_id: String) -> Result<Value, String> {
    let root = state.user_data_dir.clone();
    tokio::task::spawn_blocking(move || load(&root, &session_id))
        .await
        .map_err(|e| e.to_string())?
}
#[tauri::command]
pub async fn chat_outbox_save(
    state: State<'_, Arc<AppState>>,
    session_id: String,
    rev: i64,
    items: Vec<Value>,
) -> Result<i64, String> {
    let _permit = state.work_admission.try_read().map_err(|_| "Exit in progress")?;
    let root = state.user_data_dir.clone();
    tokio::task::spawn_blocking(move || save(&root, &session_id, rev, &items))
        .await
        .map_err(|e| e.to_string())?
}
#[cfg(test)]
mod tests {
    use super::*;
    fn item() -> Value {
        json!({"id":"a","createdAt":42,"text":"draft","images":[{"id":"img","data":"AA==","mimeType":"image/png"}],"pastes":[{"id":"paste","content":"sample"}]})
    }
    #[test]
    fn isolated_reopen_and_deletion_fence() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        assert_eq!(save(root, "alpha", 0, &[item()]).unwrap(), 1);
        assert_eq!(load(root, "alpha").unwrap()["items"][0], item());
        assert_eq!(load(root, "beta").unwrap()["items"], json!([]));
        assert!(save(root, "alpha", 0, &[]).is_err());
        assert_eq!(load(root, "alpha").unwrap()["items"][0], item());
        retire(root, "alpha").unwrap();
        assert!(save(root, "alpha", 1, &[item()]).is_err());
        assert!(load(root, "alpha").is_err());
    }
    #[test]
    fn duplicate_and_invalid_items_do_not_overwrite() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        save(root, "q", 0, &[item()]).unwrap();
        assert!(save(root, "q", 1, &[item(), item()]).is_err());
        assert!(save(root, "company-private", 0, &[item()]).is_err());
        assert_eq!(load(root, "q").unwrap()["rev"], 1);
        assert_eq!(save(root, "q", 1, &[]).unwrap(), 2);
        assert_eq!(load(root, "q").unwrap()["items"], json!([]));
    }
}
