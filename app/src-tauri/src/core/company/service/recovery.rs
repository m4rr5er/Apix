//! Directory reservations survive the runtime that created them. A missing tool
//! receipt is never a reason to repeat the action or assume the path is free.
use super::{
    dispatch::{overlap, resolve_directory},
    *,
};
use rusqlite::{params, OptionalExtension};
use std::path::Path;

fn db(e: rusqlite::Error) -> String {
    e.to_string()
}

impl CompanyStore {
    /// Called inside the claim transaction. Keep the resolved path even if a
    /// symlink is later retargeted or the room's settings change.
    pub(super) fn reserve_directory(&self, turn: &Turn, dir: &Path) -> Result<(), String> {
        let path = dir.to_str().ok_or("Invalid workspace path")?;
        self.conn
            .execute(
                "INSERT INTO work_directories(turn_id,room_id,directory,phase,updated) VALUES(?1,?2,?3,'live',?4)",
                params![turn.id, turn.room_id, path, now_ms()],
            )
            .map_err(db)?;
        Ok(())
    }
    /// The held path can be an ancestor or a descendant. Never do a SQL string
    /// prefix match: e.g. a lock for app must not stop app-test.
    pub(in crate::core::company) fn directory_held(&self, dir: &Path) -> Result<bool, String> {
        let mut stmt = self
            .conn
            .prepare("SELECT directory FROM work_directories WHERE phase='held'")
            .map_err(db)?;
        let rows = stmt.query_map([], |r| r.get::<_, String>(0)).map_err(db)?;
        for path in rows {
            let path = PathBuf::from(path.map_err(db)?);
            if !path.is_absolute() || overlap(dir, &path) {
                return Ok(true);
            }
        }
        Ok(false)
    }
    pub(super) fn has_unresolved_directory(&self, room: &str) -> Result<bool, String> {
        self.conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM work_directories WHERE room_id=?1 AND phase IN ('live','held'))",
                [room],
                |r| r.get(0),
            )
            .map_err(db)
    }
    /// A successful or failed terminal event closes only its own call. Multiple
    /// parallel tools can leave different outcomes in the same attempt.
    fn outstanding(&self, turn: &str) -> Result<i64, String> {
        self.conn
            .query_row(
                "SELECT count(*) FROM work_events s WHERE s.turn_id=?1 AND s.kind='start' AND NOT EXISTS(
            SELECT 1 FROM work_events e WHERE e.turn_id=s.turn_id AND e.ref=s.ref AND e.seq>s.seq AND e.kind IN ('end','failed'))",
                [turn],
                |r| r.get(0),
            )
            .map_err(db)
    }
    /// Session allocation alone cannot run a prompt. Reserve the dispatch after
    /// local validation and before stdio, atomically with the task input digest.
    pub(in crate::core::company) fn prepare_dispatch(
        &self,
        t: &Turn,
        managed: bool,
    ) -> Result<(), String> {
        let tx = self.conn.unchecked_transaction().map_err(db)?;
        let count = tx
            .execute(
                "INSERT INTO work_dispatches(turn_id,recorded)
            SELECT t.id,?2 FROM turns t JOIN work_directories d ON d.turn_id=t.id AND d.room_id=t.room_id
            WHERE t.id=?1 AND t.room_id=?3 AND t.session_id=?4 AND t.employee_id=?5 AND t.chain_id=?6
            AND t.status='running' AND d.phase='live'",
                params![t.id, now_ms(), t.room_id, t.session_id, t.employee_id, t.chain_id],
            )
            .map_err(db)?;
        if count != 1 {
            return Err("Attempt is no longer eligible for dispatch".into());
        }
        if managed {
            self.verify_execution_device(t)?;
            self.check_quality_dispatch(t)?;
            self.charge_dispatch(t, "prompt", 1)?;
            self.checkpoint(t, "dispatch", "")?;
        }
        tx.commit().map_err(db)
    }
    /// A dispatched session may have reached pi even if the first tool event was lost.
    /// Preserve the dispatch until the final SDK settlement, including retries.
    fn outcome_unknown(&self, turn: &str) -> Result<bool, String> {
        self.conn
            .query_row(
                "SELECT (EXISTS(SELECT 1 FROM work_dispatches WHERE turn_id=?1)
            OR EXISTS(SELECT 1 FROM work_snapshots WHERE turn_id=?1 AND phase='dispatch'))
            AND NOT EXISTS(SELECT 1 FROM work_settlements WHERE turn_id=?1)",
                [turn],
                |r| r.get(0),
            )
            .map_err(db)
    }
    pub(in crate::core::company) fn record_settlement(&self, t: &Turn) -> Result<(), String> {
        // Aborted attempts can settle while the worker drains. Once a claim
        // has been quarantined, a late host event must never clear the hold.
        let count = self
            .conn
            .execute(
                "INSERT INTO work_settlements(turn_id,recorded)
             SELECT t.id,?2 FROM turns t
             JOIN work_dispatches p ON p.turn_id=t.id
             JOIN work_directories d ON d.turn_id=t.id AND d.room_id=t.room_id
             WHERE t.id=?1 AND t.room_id=?3 AND t.session_id=?4 AND t.employee_id=?5
               AND t.chain_id=?6 AND d.phase='live'",
                params![
                    t.id,
                    now_ms(),
                    t.room_id,
                    t.session_id,
                    t.employee_id,
                    t.chain_id
                ],
            )
            .map_err(db)?;
        if count != 1 {
            return Err("Settlement does not match this execution".into());
        }
        Ok(())
    }
    /// Used during teardown or as part of the interrupted-work transaction.
    /// Do not touch held or reviewed rows on a second shutdown or startup.
    pub(in crate::core::company) fn retire_directory(&self, turn: &str) -> Result<(), String> {
        let device_risk: bool = self.conn.query_row("SELECT EXISTS(SELECT 1 FROM execution_device_leases WHERE turn_id=?1) AND EXISTS(SELECT 1 FROM work_dispatches WHERE turn_id=?1)", [turn], |r| r.get(0)).map_err(db)?;
        if device_risk || self.outstanding(turn)? > 0 || self.outcome_unknown(turn)? {
            self.conn
                .execute(
                    "UPDATE work_directories SET phase='held', updated=?2 WHERE turn_id=?1 AND phase='live'",
                    params![turn, now_ms()],
                )
                .map_err(db)?;
        } else {
            self.conn.execute("DELETE FROM execution_device_leases WHERE turn_id=?1 AND EXISTS(SELECT 1 FROM work_directories WHERE turn_id=?1 AND phase='live')",[turn]).map_err(db)?;
            self.conn
                .execute(
                    "DELETE FROM work_directories WHERE turn_id=?1 AND phase='live'",
                    [turn],
                )
                .map_err(db)?;
        }
        Ok(())
    }
    pub(in crate::core::company) fn recover_directories(&self) -> Result<(), String> {
        let mut stmt = self
            .conn
            .prepare("SELECT turn_id FROM work_directories WHERE phase='live'")
            .map_err(db)?;
        let live = stmt
            .query_map([], |r| r.get::<_, String>(0))
            .map_err(db)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(db)?;
        for turn in live {
            self.retire_directory(&turn)?;
        }
        Ok(())
    }
}
impl CompanyService {
    /// Only the original room can inspect its attempts. A different room
    /// sharing this path gets one boolean and no foreign IDs, paths or names.
    pub fn directory_status(&self, room: &str) -> Result<serde_json::Value, String> {
        let store = self.lock();
        let record = store.get_room(room)?.ok_or("Room unavailable")?;
        let mut stmt = store
            .conn
            .prepare(
                "SELECT turn_id,updated FROM work_directories WHERE room_id=?1 AND phase='held' ORDER BY updated,turn_id LIMIT 32",
            )
            .map_err(db)?;
        let rows = stmt
            .query_map([room], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?))
            })
            .map_err(db)?;
        let mut holds = Vec::new();
        for row in rows {
            let (id, updated) = row.map_err(db)?;
            let t = store
                .get_turn(&id)?
                .filter(|t| t.room_id == room)
                .ok_or("Missing operation")?;
            let device: Option<String> = store
                .conn
                .query_row(
                    "SELECT device FROM execution_device_leases WHERE turn_id=?1",
                    [&id],
                    |r| r.get(0),
                )
                .optional()
                .map_err(db)?;
            let missing = store.outstanding(&id)?;
            let unknown = store.outcome_unknown(&id)?;
            let mut queue = Vec::new();
            if let Some(key) = device
                .as_deref()
                .filter(|_| !unknown && missing == 0 && t.status == TurnStatus::Done)
            {
                queue = store.device_queue(&record, &t, key, updated)?;
            }
            holds.push(json!({"queue":queue,"device":device,"turnId":id,"updated":updated,"employeeId":t.employee_id,"actions":store.action_log(&id)?,"hire":store.hire_result(&t)?,"missing":missing,"unknown":unknown}));
        }
        let blocked = if !holds.is_empty() {
            true
        } else if record.cwd.is_some() {
            store.directory_held(&resolve_directory(&self.workspace_root, &record)?)?
        } else {
            false
        };
        Ok(json!({"blocked":blocked,"holds":holds}))
    }
    /// Review releases one reservation, never completes a tool, resumes a
    /// paused plan or resubmits its original prompt. Wake eligible rooms only.
    #[cfg(test)]
    pub fn review_directory(
        self: &Arc<Self>,
        room: &str,
        turn: &str,
        evidence: &str,
        actions: &[super::super::work::ActionReview],
    ) -> Result<(), String> {
        self.review_resource(room, turn, evidence, actions, None)
    }
    pub fn review_resource(
        self: &Arc<Self>,
        room: &str,
        turn: &str,
        evidence: &str,
        actions: &[super::super::work::ActionReview],
        transfer: Option<&str>,
    ) -> Result<(), String> {
        let evidence = evidence.trim();
        if evidence.is_empty()
            || evidence.contains('\0')
            || evidence.len() > 16000
            || evidence.chars().count() > 4000
        {
            return Err("Record the actions you checked".into());
        }
        let (pending, claim) = {
            let store = self.lock();
            let tx = store.conn.unchecked_transaction().map_err(db)?;
            let t = store
                .get_turn(turn)?
                .filter(|t| t.room_id == room)
                .ok_or("Operation unavailable")?;
            let mut pool = self.running.lock().map_err(|_| "Runtime unavailable")?;
            if t.status == TurnStatus::Running || pool.contains_key(turn) {
                return Err("Wait for the original operation to stop".into());
            }
            let target = if let Some(scope) = transfer {
                if scope.len() != 64
                    || t.status != TurnStatus::Done
                    || store.outstanding(turn)? != 0
                    || store.outcome_unknown(turn)?
                {
                    return Err("原操作未结算，不能直接转交".into());
                }
                let (key,updated,directory):(String,i64,String)=tx.query_row("SELECT l.device,d.updated,d.directory FROM execution_device_leases l JOIN work_directories d ON l.turn_id=d.turn_id JOIN work_settlements s ON s.turn_id=d.turn_id WHERE d.room_id=?1 AND d.turn_id=?2 AND d.phase='held'",params![room,turn],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?))).map_err(|_|"设备占用已变化，请重新核对")?;
                let record = store.get_room(room)?.ok_or("Missing room")?;
                let row = store
                    .device_queue(&record, &t, &key, updated)?
                    .into_iter()
                    .find(|row| row["scope"] == scope)
                    .ok_or("转交对象已变化，请重新核对")?;
                let receiver = row["turnId"]
                    .as_str()
                    .ok_or("Missing recipient")?
                    .to_owned();
                Some((receiver, key, scope, PathBuf::from(directory)))
            } else {
                None
            };
            store.reconcile_actions(turn, actions)?;
            let n=tx.execute("UPDATE work_directories SET phase='reviewed',evidence=?3,updated=?4 WHERE room_id=?1 AND turn_id=?2 AND phase='held'",params![room,turn,evidence,now_ms()]).map_err(db)?;
            if n != 1 {
                return Err("Directory hold changed".into());
            }
            tx.execute(
                "DELETE FROM execution_device_leases WHERE turn_id=?1",
                [turn],
            )
            .map_err(db)?;
            let claim = if let Some((receiver, key, scope, original)) = target {
                let (next, dir) = self
                    .select_claim(&store, &pool, room, Some(&receiver))?
                    .ok_or("暂时无法转交，原占用已保留")?;
                if original != dir || next.id != receiver {
                    return Err("转交对象已变化，请重新核对".into());
                }
                let rev = store.verify_transfer_target(&next, &key)?;
                tx.execute("INSERT INTO device_transfers(source,receiver,room,device,revision,scope,recorded) VALUES(?1,?2,?3,?4,?5,?6,?7)",params![turn,receiver,room,key,rev,scope,now_ms()]).map_err(db)?;
                Some((next, dir))
            } else {
                None
            };
            let pending = store.pending_rooms()?;
            tx.commit().map_err(db)?;
            if let Some((t, dir)) = &claim {
                Self::register_claim(&mut pool, t, dir);
            }
            (pending, claim)
        };
        if let Some((t, dir)) = claim {
            self.start_claim(t, dir);
        }
        self.emit(json!({"kind":"turns","roomId":room}));
        for id in pending {
            self.pump(id.clone());
            self.emit(json!({"kind":"turns","roomId":id}));
        }
        Ok(())
    }
}
