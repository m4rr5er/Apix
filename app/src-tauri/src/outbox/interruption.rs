//! Metadata only. An interrupted send is never converted into a queued prompt.
use super::*;

pub(crate) fn recover(root: &Path) -> Result<(), String> {
    if root
        .join("chat-outbox.db")
        .try_exists()
        .map_err(|e| e.to_string())?
    {
        db(root)?
            .execute("UPDATE chat_operations SET held=1 WHERE held=0", [])
            .map_err(db_error)?;
    }
    Ok(())
}

pub(crate) fn begin(root: &Path, session: &str, operation: &str) -> Result<(), String> {
    valid_session(session)?;
    let c = db(root)?;
    let changed = c
        .execute(
            "INSERT INTO chat_operations(session,operation,accepted,held) SELECT ?1,?2,0,0
        WHERE NOT EXISTS(SELECT 1 FROM pending WHERE session=?1 AND removed=1)
        AND NOT EXISTS(SELECT 1 FROM chat_operations WHERE session=?1 AND held=1)",
            params![session, operation],
        )
        .map_err(db_error)?;
    if changed != 1 {
        return Err("Review interrupted messages before sending".into());
    }
    Ok(())
}

pub(crate) fn receipt(root: &Path, operation: &str, phase: &str) -> Result<(), String> {
    if uuid::Uuid::parse_str(operation).is_err() {
        return Err("Invalid send identity".into());
    }
    let sql = match phase {
        "accepted" => "UPDATE chat_operations SET accepted=1 WHERE operation=?1 AND held=0",
        "settled" | "absent" => "DELETE FROM chat_operations WHERE operation=?1 AND held=0",
        "unknown" => "UPDATE chat_operations SET held=1 WHERE operation=?1",
        _ => return Err("Unknown send state".into()),
    };
    db(root)?.execute(sql, [operation]).map_err(db_error)?;
    Ok(())
}

pub(crate) fn observe_result(root: &Path, session: &str, op: &str, result: &Result<Value, String>) {
    let phase = match result {
        Ok(v) if v["status"] == "handled" => "settled",
        Ok(v) if v["accepted"] == true || v["steered"] == true => "accepted",
        Err(err) if *err == format!("unknown session: {session}") => "absent",
        _ => "unknown",
    };
    if receipt(root, op, phase).is_err() {
        eprintln!("Unable to record delivery status");
    }
}
fn review(root: &Path, session: &str, expected: Option<Vec<String>>) -> Result<Value, String> {
    valid_session(session)?;
    if !root
        .join("chat-outbox.db")
        .try_exists()
        .map_err(|e| e.to_string())?
    {
        return Ok(json!({"ids":[],"accepted":0}));
    }
    let mut c = db(root)?;
    let tx = c.transaction().map_err(db_error)?;
    let mut ids = vec![];
    let mut accepted = 0;
    {
        let mut stmt=tx.prepare("SELECT operation,accepted FROM chat_operations WHERE session=?1 AND held=1 ORDER BY operation LIMIT 256").map_err(db_error)?;
        let mut rows = stmt.query([session]).map_err(db_error)?;
        while let Some(row) = rows.next().map_err(db_error)? {
            ids.push(row.get::<_, String>(0).map_err(db_error)?);
            accepted += row.get::<_, i64>(1).map_err(db_error)?;
        }
    }
    if let Some(expected) = expected {
        if ids.is_empty() || ids != expected {
            return Err("Interrupted sends changed".into());
        }
        for id in ids {
            tx.execute(
                "DELETE FROM chat_operations WHERE session=?1 AND operation=?2 AND held=1",
                params![session, id],
            )
            .map_err(db_error)?;
        }
        tx.commit().map_err(db_error)?;
        return review(root, session, None);
    }
    Ok(json!({"ids":ids,"accepted":accepted}))
}

#[tauri::command]
pub async fn chat_interruptions(
    state: State<'_, Arc<AppState>>,
    session_id: String,
    expected: Option<Vec<String>>,
) -> Result<Value, String> {
    let _guard = state
        .work_admission
        .try_read()
        .map_err(|_| "Exit in progress")?;
    let root = state.user_data_dir.clone();
    tokio::task::spawn_blocking(move || review(&root, &session_id, expected))
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    fn op() -> String {
        uuid::Uuid::new_v4().to_string()
    }
    #[tokio::test]
    async fn child_loss_freezes_accepted_sends_and_idle_inspection_never_spawns() {
        use crate::core::pihost::{PiHostConfig, PiHostManager};
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let script = root.join("interrupted.mjs");
        std::fs::write(&script, r#"
import {createInterface} from 'node:readline';
createInterface({input:process.stdin}).on('line',line=>{
 const {cmd,id}=JSON.parse(line);
 if(cmd==='disconnect') process.exit(3);
 const data=cmd==='host_status'?{busySessionIds:['chat'],operations:['live'],approvals:['ask']}:{accepted:true};
 console.log(JSON.stringify({id,ok:true,data}));
});"#).unwrap();
        let host = PiHostManager::new(PiHostConfig {
            host_script: script,
            node_exe: "node".into(),
            pi_sdk_path: String::new(),
            idle_timeout: Duration::from_secs(30),
            hr_config_path: None,
        });
        let path = root.to_owned();
        host.on_chat_receipt(move |v| {
            if v["hostLost"] == true {
                recover(&path).unwrap();
            }
        });
        assert!(host
            .exit_activity()
            .await
            .unwrap()
            .busy_session_ids
            .is_empty());
        let id = op();
        begin(root, "chat", &id).unwrap();
        let result = host
            .call_with_timeout(
                json!({"cmd":"prompt","operation":id}),
                Duration::from_secs(5),
            )
            .await;
        assert!(result.is_ok());
        observe_result(root, "chat", &id, &result);
        let snapshot = host.exit_activity().await.unwrap();
        assert_eq!(snapshot.operations, ["live"]);
        assert_eq!(snapshot.approvals, ["ask"]);
        assert!(host
            .call_with_timeout(json!({"cmd":"disconnect"}), Duration::from_secs(5))
            .await
            .is_err());
        assert_eq!(review(root, "chat", None).unwrap()["accepted"], 1);
        assert!(begin(root, "chat", &op()).is_err());
        let guard = host.freeze_submissions().unwrap();
        assert!(host
            .exit_activity()
            .await
            .unwrap()
            .busy_session_ids
            .is_empty());
        host.close_submissions();
        drop(guard);
        assert!(host.call(json!({"cmd":"prompt"})).await.is_err());
    }
    #[test]
    fn corrupt_outbox_is_never_overwritten_or_unlocked_by_startup() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let path = root.join("chat-outbox.db");
        let garbage = b"this is not a sqlite database";
        std::fs::write(&path, garbage).unwrap();
        assert!(recover(root).is_err());
        assert!(begin(root, "chat", &op()).is_err());
        assert_eq!(std::fs::read(&path).unwrap(), garbage);
    }
    #[test]
    fn newer_outbox_is_never_initialized_or_overwritten() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let conn = Connection::open(root.join("chat-outbox.db")).unwrap();
        conn.execute_batch("PRAGMA user_version=9;").unwrap();
        assert!(recover(root).is_err());
        assert!(begin(root, "chat", &op()).is_err());
        assert_eq!(
            conn.query_row(
                "SELECT count(*) FROM sqlite_master WHERE type='table'",
                [],
                |r| r.get::<_, usize>(0)
            )
            .unwrap(),
            0
        );
    }
    #[test]
    fn restart_and_late_ack_never_replay_or_clear_an_uncertain_send() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let (a, b, c) = (op(), op(), op());
        begin(root, "a", &a).unwrap();
        begin(root, "a", &b).unwrap();
        begin(root, "b", &c).unwrap();
        receipt(root, &b, "accepted").unwrap();
        receipt(root, &c, "settled").unwrap();
        receipt(root, &c, "accepted").unwrap();
        recover(root).unwrap();
        recover(root).unwrap();
        receipt(root, &a, "settled").unwrap();
        assert!(begin(root, "a", &op()).is_err());
        let held = review(root, "a", None).unwrap();
        assert_eq!(held["accepted"], 1);
        assert_eq!(held["ids"].as_array().unwrap().len(), 2);
        assert_eq!(review(root, "b", None).unwrap()["ids"], json!([]));
        assert_eq!(load(root, "a").unwrap()["items"], json!([]));
        assert!(review(root, "a", Some(vec![a])).is_err());
        let ids: Vec<String> = serde_json::from_value(held["ids"].clone()).unwrap();
        assert!(review(root, "b", Some(ids.clone())).is_err());
        assert_eq!(
            review(root, "a", Some(ids.clone())).unwrap()["ids"],
            json!([])
        );
        assert!(review(root, "a", Some(ids)).is_err());
        begin(root, "a", &op()).unwrap();
        retire(root, "a").unwrap();
        recover(root).unwrap();
        assert!(begin(root, "a", &op()).is_err());
        assert_eq!(review(root, "a", None).unwrap()["ids"], json!([]));
    }
}
