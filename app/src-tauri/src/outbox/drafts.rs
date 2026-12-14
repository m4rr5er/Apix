//! Opt-in recovery. Each application run writes its own row. A new composer can
//! never replace a previous run's unsent draft before the user reviews it.
use super::*;
use rusqlite::TransactionBehavior;
use serde::Deserialize;
use uuid::Uuid;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Address {
    scope: String,
    session: String,
    binding: String,
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase", deny_unknown_fields)]
pub enum Action {
    Load,
    Save { rev: i64, item: Option<Value> },
    Discard { source: String, rev: i64 },
}

fn policy(root: &Path, enabled: Option<bool>) -> Result<Value, String> {
    if enabled.is_none() && !root.join("chat-outbox.db").try_exists().map_err(|e| e.to_string())? {
        return Ok(json!({"enabled":false,"epoch":0}));
    }
    let mut c = db(root)?;
    let tx = c
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(db_error)?;
    if let Some(next) = enabled {
        tx.execute(
            "UPDATE draft_policy SET enabled=?1,epoch=epoch+1 WHERE singleton=1 AND enabled<>?1",
            [next],
        )
        .map_err(db_error)?;
        if !next {
            tx.execute("DELETE FROM drafts", []).map_err(db_error)?;
        }
    }
    let (on, epoch): (bool, i64) = tx
        .query_row("SELECT enabled,epoch FROM draft_policy WHERE singleton=1", [], |r| {
            Ok((r.get(0)?, r.get(1)?))
        })
        .map_err(db_error)?;
    tx.commit().map_err(db_error)?;
    Ok(json!({"enabled":on,"epoch":epoch}))
}

fn record(root: &Path, key: &Address, epoch: i64, writer: &str, action: Action) -> Result<Value, String> {
    valid_session(&key.session)?;
    if !matches!(key.scope.as_str(), "chat" | "room")
        || key.binding.is_empty()
        || key.binding.len() > 16384
        || Uuid::parse_str(writer).is_err()
    {
        return Err("Invalid draft address".into());
    }
    let mut c = db(root)?;
    let tx = c
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(db_error)?;
    let allowed:bool=tx.query_row("SELECT EXISTS(SELECT 1 FROM draft_policy WHERE enabled=1 AND epoch=?1) AND (?2!='chat' OR NOT EXISTS(SELECT 1 FROM pending WHERE session=?3 AND removed=1))",params![epoch,key.scope,key.session],|r|r.get(0)).map_err(db_error)?;
    if !allowed {
        return Err("Draft permission expired".into());
    }
    let answer = match action {
        Action::Load => {
            let saved:Option<(String,i64,String,i64)>=tx.query_row("SELECT writer,rev,payload,updated FROM drafts WHERE scope=?1 AND session=?2 AND binding=?3 AND writer<>?4 AND payload<>'[]' ORDER BY updated DESC,rowid DESC LIMIT 1",params![key.scope,key.session,key.binding,writer],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?))).optional().map_err(db_error)?;
            if let Some((source, rev, raw, updated)) = saved {
                if raw.len() > MAX_BYTES {
                    return Err("Draft exceeds limit".into());
                }
                let rows: Vec<Value> = serde_json::from_str(&raw).map_err(|_| "Damaged draft")?;
                validate(&rows)?;
                if rows.len() != 1 {
                    return Err("Invalid draft".into());
                }
                json!({"source":source,"rev":rev,"updated":updated,"item":rows[0]})
            } else {
                Value::Null
            }
        }
        Action::Save { rev, item } => {
            if rev < 1 {
                return Err("Invalid draft revision".into());
            }
            let rows: Vec<_> = item.into_iter().collect();
            let body = validate(&rows)?;
            let count=tx.execute("INSERT INTO drafts(scope,session,binding,writer,rev,payload,updated) VALUES(?1,?2,?3,?4,?5,?6,?7) ON CONFLICT(scope,session,binding,writer) DO UPDATE SET rev=excluded.rev,payload=excluded.payload,updated=excluded.updated WHERE excluded.rev>drafts.rev",params![key.scope,key.session,key.binding,writer,rev,body,crate::core::company::store::now_ms()]).map_err(db_error)?;
            if count != 1 {
                return Err("Stale draft save".into());
            }
            json!(rev)
        }
        Action::Discard { source, rev } => {
            if source == writer
                || tx
                    .execute(
                        "DELETE FROM drafts WHERE scope=?1 AND session=?2 AND binding=?3 AND writer=?4 AND rev=?5",
                        params![key.scope, key.session, key.binding, source, rev],
                    )
                    .map_err(db_error)?
                    != 1
            {
                return Err("Draft already changed".into());
            }
            Value::Null
        }
    };
    tx.commit().map_err(db_error)?;
    Ok(answer)
}

#[tauri::command]
pub async fn draft_policy(state: State<'_, Arc<AppState>>, enabled: Option<bool>) -> Result<Value, String> {
    let _guard = state.work_admission.try_read().map_err(|_| "Exit in progress")?;
    let root = state.user_data_dir.clone();
    tokio::task::spawn_blocking(move || policy(&root, enabled))
        .await
        .map_err(|e| e.to_string())?
}
#[tauri::command]
pub async fn draft_record(
    state: State<'_, Arc<AppState>>,
    address: Address,
    epoch: i64,
    writer: String,
    request: Action,
) -> Result<Value, String> {
    let _guard = state.work_admission.try_read().map_err(|_| "Exit in progress")?;
    let root = state.user_data_dir.clone();
    let company = state.company.clone();
    tokio::task::spawn_blocking(move || {
        if address.scope == "room" {
            let r = company.get_room(&address.session)?;
            let expected = json!([r.project_id, r.employee_ids]);
            if r.archived || serde_json::from_str::<Value>(&address.binding).ok().as_ref() != Some(&expected) {
                return Err("Room audience changed".into());
            }
            if let Action::Save { item: Some(v), .. } = &request {
                let images = v["images"].as_array().ok_or("Invalid room draft")?;
                if images.len() > 1
                    || images.first().is_some_and(|i| {
                        i["mimeType"] != "image/png"
                            || i["data"].as_str().is_none_or(|s| s.len() > 4194304)
                            || i["id"]
                                .as_str()
                                .is_none_or(|s| s != "unassigned" && !r.employee_ids.iter().any(|id| id == s))
                    })
                {
                    return Err("Invalid recipient".into());
                }
            }
        }
        record(&root, &address, epoch, &writer, request)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    fn key() -> Address {
        Address {
            scope: "chat".into(),
            session: "s".into(),
            binding: "one".into(),
        }
    }
    fn save_rev(rev: i64) -> Action {
        Action::Save {
            rev,
            item: Some(json!({"id":"d","text":"private","createdAt":42,"images":[]})),
        }
    }
    #[test]
    fn disabling_revokes_inflight_saves_and_clears_old_records() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        let w = Uuid::new_v4().to_string();
        assert!(!policy(root, None).unwrap()["enabled"].as_bool().unwrap());
        assert!(record(root, &key(), 0, &w, save_rev(1)).is_err());
        policy(root, Some(true)).unwrap();
        record(root, &key(), 1, &w, save_rev(1)).unwrap();
        policy(root, Some(false)).unwrap();
        policy(root, Some(true)).unwrap();
        assert!(record(root, &key(), 1, &w, save_rev(2)).is_err());
        assert!(record(root, &key(), 3, &Uuid::new_v4().to_string(), Action::Load)
            .unwrap()
            .is_null());
    }
    #[test]
    fn edits_and_recovery_are_separate_and_deletion_is_final() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        let w = Uuid::new_v4().to_string();
        let new = Uuid::new_v4().to_string();
        policy(root, Some(true)).unwrap();
        record(root, &key(), 1, &w, save_rev(2)).unwrap();
        assert!(record(root, &key(), 1, &w, save_rev(1)).is_err());
        record(root, &key(), 1, &new, save_rev(1)).unwrap();
        assert_eq!(record(root, &key(), 1, &new, Action::Load).unwrap()["source"], w);
        for other in [
            Address {
                binding: "two".into(),
                ..key()
            },
            Address {
                scope: "room".into(),
                ..key()
            },
        ] {
            assert!(record(root, &other, 1, &new, Action::Load).unwrap().is_null());
        }
        assert!(record(
            root,
            &key(),
            1,
            &new,
            Action::Discard {
                source: w.clone(),
                rev: 1
            }
        )
        .is_err());
        record(root, &key(), 1, &new, Action::Discard { source: w, rev: 2 }).unwrap();
        assert!(record(root, &key(), 1, &new, Action::Load).unwrap().is_null());
        retire(root, "s").unwrap();
        assert!(record(root, &key(), 1, &new, save_rev(3)).is_err());
    }
}
