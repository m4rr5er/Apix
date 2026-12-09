//! core/fleet/policy — per-session security levels for fleet workers.
//!
//! The security gate in `pi-host/security-gate.mjs` already resolves
//! `config.sessionLevels[sessionId] ?? config.defaultLevelId`, so a worker can be
//! constrained without touching the gate: we register one built-in level
//! (`fleet-worker`) in `security-policy.json` and pin each worker session to it.
//!
//! The policy file is operator-owned — every write here reads, merges and writes
//! back atomically, preserving levels and fields this module does not understand.

use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

use serde_json::{json, Value};

pub const WORKER_LEVEL_ID: &str = "fleet-worker";

fn write_lock() -> &'static Mutex<()> {
    static LOCK: OnceLock<Mutex<()>> = OnceLock::new();
    LOCK.get_or_init(|| Mutex::new(()))
}

pub fn policy_path(user_data_dir: &Path) -> PathBuf {
    user_data_dir.join("security-policy.json")
}

/// The worker level. `pathPolicy: "workspace"` keeps file writes inside the
/// session cwd (the fleet workspace); `defaultAction: "allow"` lets ordinary
/// tools run, while dangerous bash falls through to "ask" — which the fleet
/// bridge answers with an immediate deny (unattended runs must never wait five
/// minutes for a human).
fn worker_level() -> Value {
    json!({
        "id": WORKER_LEVEL_ID,
        "name": "多智能体工人",
        "description": "工人只能在自己的工作区内读写；高危命令一律拒绝（无人值守，不做交互确认）",
        "builtin": true,
        "toolActions": {
            "read": "allow",
            "grep": "allow",
            "find": "allow",
            "ls": "allow",
            "write": "allow",
            "edit": "allow",
            "ask_question": "deny"
        },
        "denyBashPatterns": [
            "rm\\s+-[rfRF]",
            "sudo\\s",
            "chmod\\s+777",
            "git\\s+push",
            "git\\s+.*--force",
            "npm\\s+publish",
            "dd\\s+if=",
            "mkfs",
            "format\\s+[a-zA-Z]:",
            "curl[^|]*\\|\\s*(ba)?sh",
            "iwr[^|]*\\|",
            "Invoke-WebRequest[^|]*\\|"
        ],
        "pathPolicy": "workspace",
        "customAllowDirs": [],
        "denyDirs": [],
        "protectSensitivePaths": true,
        "defaultAction": "allow"
    })
}

fn read_policy(path: &Path) -> Value {
    std::fs::read_to_string(path)
        .ok()
        .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
        // A missing/corrupt policy must not degrade into "no levels" — the gate
        // would then resolve nothing and let everything through. Fall back to a
        // file that contains the worker level as its default.
        .unwrap_or_else(|| {
            json!({
                "schemaVersion": 1,
                "enabled": true,
                "defaultLevelId": WORKER_LEVEL_ID,
                "sessionLevels": {},
                "levels": [worker_level()]
            })
        })
}

fn write_policy(path: &Path, value: &Value) -> Result<(), String> {
    crate::core::settings::write_json_atomic(path, value)
}

/// Register (or refresh) the `fleet-worker` level. Idempotent: an existing level
/// with the same id is replaced by the shipped definition, everything else in the
/// file is left untouched.
pub fn ensure_worker_level(user_data_dir: &Path) -> Result<(), String> {
    let _guard = write_lock().lock().map_err(|e| e.to_string())?;
    let path = policy_path(user_data_dir);
    let mut policy = read_policy(&path);
    let Some(obj) = policy.as_object_mut() else { return Ok(()) };
    let levels = obj.entry("levels").or_insert_with(|| json!([]));
    let Some(arr) = levels.as_array_mut() else { return Ok(()) };
    arr.retain(|l| l.get("id").and_then(|v| v.as_str()) != Some(WORKER_LEVEL_ID));
    arr.push(worker_level());
    write_policy(&path, &policy)
}

/// Drop every `fw-` session pin — after a crash the sessions are gone but the
/// pins linger, and a recycled id would inherit a stale level.
pub fn purge_worker_sessions(user_data_dir: &Path) -> Result<usize, String> {
    let _guard = write_lock().lock().map_err(|e| e.to_string())?;
    let path = policy_path(user_data_dir);
    if !path.exists() {
        return Ok(0);
    }
    let mut policy = read_policy(&path);
    let mut removed = 0;
    if let Some(map) = policy.get_mut("sessionLevels").and_then(|v| v.as_object_mut()) {
        let stale: Vec<String> = map.keys().filter(|k| k.starts_with("fw-")).cloned().collect();
        removed = stale.len();
        for key in stale {
            map.remove(&key);
        }
    }
    if removed > 0 {
        write_policy(&path, &policy)?;
    }
    Ok(removed)
}

/// Pin one worker session to a level. Missing policy file is created from the
/// minimal shape so a fresh install still gets a constrained worker.
pub fn set_session_level(user_data_dir: &Path, session_id: &str, level_id: &str) -> Result<(), String> {
    if session_id.is_empty() || level_id.is_empty() {
        return Ok(());
    }
    let _guard = write_lock().lock().map_err(|e| e.to_string())?;
    let path = policy_path(user_data_dir);
    let mut policy = read_policy(&path);
    let Some(obj) = policy.as_object_mut() else { return Ok(()) };
    let map = obj.entry("sessionLevels").or_insert_with(|| json!({}));
    if let Some(m) = map.as_object_mut() {
        m.insert(session_id.to_string(), json!(level_id));
    }
    write_policy(&path, &policy)
}

/// Drop a worker's level once its session is gone — stale ids accumulate
/// otherwise, and a recycled id would inherit the wrong level.
pub fn clear_session_level(user_data_dir: &Path, session_id: &str) -> Result<(), String> {
    if session_id.is_empty() {
        return Ok(());
    }
    let _guard = write_lock().lock().map_err(|e| e.to_string())?;
    let path = policy_path(user_data_dir);
    let mut policy = read_policy(&path);
    let Some(obj) = policy.as_object_mut() else { return Ok(()) };
    if let Some(m) = obj.get_mut("sessionLevels").and_then(|v| v.as_object_mut()) {
        m.remove(session_id);
    }
    write_policy(&path, &policy)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("apix-policy-{tag}-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn ensures_level_without_clobbering_operator_fields() {
        let dir = temp_dir("ensure");
        let path = policy_path(&dir);
        std::fs::write(
            &path,
            r#"{"schemaVersion":1,"enabled":true,"defaultLevelId":"standard","sessionLevels":{"keep":"strict"},"levels":[{"id":"standard","name":"标准","toolActions":{},"denyBashPatterns":[],"pathPolicy":"unrestricted","customAllowDirs":[],"denyDirs":[],"protectSensitivePaths":true,"defaultAction":"allow"}],"operatorNote":"mine"}"#,
        )
        .unwrap();

        ensure_worker_level(&dir).unwrap();
        let policy: Value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(policy["operatorNote"], "mine");
        assert_eq!(policy["sessionLevels"]["keep"], "strict");
        let levels = policy["levels"].as_array().unwrap();
        assert!(levels.iter().any(|l| l["id"] == "standard"));
        let worker = levels.iter().find(|l| l["id"] == WORKER_LEVEL_ID).unwrap();
        assert_eq!(worker["pathPolicy"], "workspace");
        assert_eq!(worker["defaultAction"], "allow");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn ensure_is_idempotent() {
        let dir = temp_dir("idem");
        ensure_worker_level(&dir).unwrap();
        ensure_worker_level(&dir).unwrap();
        let policy: Value = serde_json::from_str(&std::fs::read_to_string(policy_path(&dir)).unwrap()).unwrap();
        let count = policy["levels"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|l| l["id"] == WORKER_LEVEL_ID)
            .count();
        assert_eq!(count, 1, "repeated ensure must not duplicate the level");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn session_level_set_and_clear() {
        let dir = temp_dir("session");
        ensure_worker_level(&dir).unwrap();
        set_session_level(&dir, "fw-1", WORKER_LEVEL_ID).unwrap();
        set_session_level(&dir, "fw-2", WORKER_LEVEL_ID).unwrap();
        let policy: Value = serde_json::from_str(&std::fs::read_to_string(policy_path(&dir)).unwrap()).unwrap();
        assert_eq!(policy["sessionLevels"]["fw-1"], WORKER_LEVEL_ID);
        clear_session_level(&dir, "fw-1").unwrap();
        let policy: Value = serde_json::from_str(&std::fs::read_to_string(policy_path(&dir)).unwrap()).unwrap();
        assert!(policy["sessionLevels"].get("fw-1").is_none());
        assert_eq!(policy["sessionLevels"]["fw-2"], WORKER_LEVEL_ID);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
