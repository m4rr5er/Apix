//! Read identifiers only. Recheck in the transaction that freezes the queue.
use super::*;
use std::collections::{BTreeMap, BTreeSet};

#[derive(Default, Debug, Clone)]
pub(crate) struct WorkRisk {
    pub rooms: BTreeSet<String>,
    pub turns: BTreeSet<String>,
    pub sessions: BTreeSet<String>,
    pub stages: BTreeMap<String, String>,
    pub queued: usize,
    pub help: usize,
    pub handoffs: usize,
}
impl CompanyStore {
    pub(super) fn work_risk(&self) -> Result<WorkRisk, String> {
        let mut risk = WorkRisk::default();
        let mut stmt=self.conn.prepare("SELECT t.id,t.room_id,t.session_id,t.status,
          COALESCE(p.rev,0),COALESCE(q.epoch,0),
          (SELECT max(seq) FROM work_events WHERE turn_id=t.id),
          (SELECT phase FROM work_help WHERE turn_id=t.id AND phase IN ('reviewing','pending','approved','consulting')),
          (SELECT phase FROM work_consults WHERE turn_id=t.id AND phase IN ('asking','answered')),
          (SELECT phase FROM work_continuations WHERE turn_id=t.id),
          EXISTS(SELECT 1 FROM work_dispatches WHERE turn_id=t.id),
          EXISTS(SELECT 1 FROM work_settlements WHERE turn_id=t.id)
          FROM turns t LEFT JOIN work_plans p ON p.id=t.chain_id AND p.room_id=t.room_id
          LEFT JOIN device_queue_epochs q ON q.plan_id=p.id
          WHERE t.status='running' OR (t.status='queued' AND (p.id IS NULL OR p.state='active'))").map_err(db)?;
        let mut rows = stmt.query([]).map_err(db)?;
        while let Some(r) = rows.next().map_err(db)? {
            let id: String = r.get(0).map_err(db)?;
            let sid: Option<String> = r.get(2).map_err(db)?;
            let state: String = r.get(3).map_err(db)?;
            let help: Option<String> = r.get(7).map_err(db)?;
            let consult: Option<String> = r.get(8).map_err(db)?;
            let handoff: Option<String> = r.get(9).map_err(db)?;
            let stage = json!([
                sid,
                state,
                r.get::<_, i64>(4).map_err(db)?,
                r.get::<_, i64>(5).map_err(db)?,
                r.get::<_, Option<i64>>(6).map_err(db)?,
                help,
                consult,
                handoff,
                r.get::<_, bool>(10).map_err(db)?,
                r.get::<_, bool>(11).map_err(db)?
            ]);
            risk.stages
                .insert(id.clone(), ledger::fingerprint(&stage.to_string()));
            risk.rooms.insert(r.get(1).map_err(db)?);
            risk.turns.insert(id);
            risk.sessions.extend(sid);
            risk.queued += usize::from(state == "queued");
            risk.help += usize::from(help.is_some() || consult.is_some());
            risk.handoffs += usize::from(handoff.as_deref() == Some("prepared"));
        }
        Ok(risk)
    }
}
impl CompanyService {
    pub(crate) fn work_risk(&self) -> Result<WorkRisk, String> {
        self.lock().work_risk()
    }
    pub(crate) fn suspend_for_exit(
        &self,
        approved: &BTreeMap<String, String>,
    ) -> Result<bool, String> {
        let store = self.lock();
        if self.exiting.load(std::sync::atomic::Ordering::Acquire) {
            return Ok(false);
        }
        let tx = store.conn.unchecked_transaction().map_err(db)?;
        let current = store.work_risk()?;
        if current
            .stages
            .iter()
            .any(|(id, stamp)| approved.get(id) != Some(stamp))
        {
            return Ok(false);
        }
        store.quarantine_rows()?;
        tx.commit().map_err(db)?;
        self.exiting
            .store(true, std::sync::atomic::Ordering::Release);
        Ok(true)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::core::company::work_tests::fixture;
    #[test]
    fn restored_copy_detects_old_live_work_and_quarantines_only_once() {
        let s = fixture();
        let p=serde_json::from_value(json!({"id":"report","kind":"main","goal":"report","criteria":"offline","nodes":[{"owner":"chen","title":"outline","after":[]}]})).unwrap();
        s.create_plan("r", p).unwrap();
        let mut t = s.dispatchable("r").unwrap().remove(0);
        t.status = TurnStatus::Running;
        t.session_id = Some("session".into());
        s.update_turn(&t).unwrap();
        s.conn.execute("INSERT INTO work_directories(turn_id,room_id,directory,phase,updated) VALUES(?1,'r','fixture','live',0)",[&t.id]).unwrap();
        s.prepare_dispatch(&t, true).unwrap();
        s.conn
            .execute(
                "INSERT INTO work_continuations VALUES(?1,1,1,'prepared',0)",
                [&t.id],
            )
            .unwrap();
        let mut done = t.clone();
        done.status = TurnStatus::Done;
        done.chain_id = "history".into();
        for i in 0..501 {
            done.id = format!("history-{i}");
            done.created_at = t.created_at + 1 + i;
            s.insert_turn(&done).unwrap();
        }
        let dir = tempfile::tempdir().unwrap();
        let backup = dir.path().join("snapshot.sqlite");
        s.conn
            .execute("VACUUM INTO ?1", [backup.to_str().unwrap()])
            .unwrap();
        let restored = dir.path().join("restore.sqlite");
        std::fs::copy(&backup, &restored).unwrap();
        let copy = CompanyStore::open(&restored).unwrap();
        let risk = copy.work_risk().unwrap();
        assert_eq!(risk.turns.len(), 1);
        assert_eq!(risk.handoffs, 1);
        copy.quarantine_interrupted().unwrap();
        copy.quarantine_interrupted().unwrap();
        assert!(copy.dispatchable("r").unwrap().is_empty());
        for (table, status) in [
            ("work_continuations", "interrupted"),
            ("work_directories", "held"),
        ] {
            assert_eq!(
                copy.conn
                    .query_row(
                        &format!("SELECT phase FROM {table} WHERE turn_id=?1"),
                        [&t.id],
                        |r| r.get::<_, String>(0)
                    )
                    .unwrap(),
                status
            );
        }
        assert_eq!(s.work_risk().unwrap().handoffs, 1);
    }
    #[test]
    fn pause_resume_and_tool_boundaries_require_new_consent_and_disk_failure_rolls_back() {
        let s = fixture();
        let p=serde_json::from_value(json!({"id":"job","kind":"main","goal":"report","criteria":"offline","nodes":[{"owner":"chen","title":"outline","after":[]}]})).unwrap();
        s.create_plan("r", p).unwrap();
        let dir = tempfile::tempdir().unwrap();
        let svc = CompanyService::new(
            s,
            dir.path().join("m"),
            dir.path().join("w"),
            None,
            None,
            true,
        );
        let first = svc.work_risk().unwrap();
        assert_eq!(first.queued, 1);
        svc.lock().control_plan("r", "job", 1, "pause").unwrap();
        assert!(svc.work_risk().unwrap().turns.is_empty());
        svc.lock().control_plan("r", "job", 1, "resume").unwrap();
        assert!(!svc.suspend_for_exit(&first.stages).unwrap());
        let mut turn = svc.lock().dispatchable("r").unwrap().remove(0);
        turn.status = TurnStatus::Running;
        turn.session_id = Some("session".into());
        svc.lock().update_turn(&turn).unwrap();
        let running = svc.work_risk().unwrap();
        svc.lock().record_tool(&turn, "a", false, false).unwrap();
        assert!(!svc.suspend_for_exit(&running.stages).unwrap());
        let latest = svc.work_risk().unwrap();
        svc.lock().conn.execute_batch("CREATE TRIGGER fail_exit BEFORE UPDATE ON turns BEGIN SELECT RAISE(ABORT,'write failed'); END;").unwrap();
        assert!(svc.suspend_for_exit(&latest.stages).is_err());
        assert_eq!(svc.work_risk().unwrap().stages, latest.stages);
        svc.lock()
            .conn
            .execute_batch("DROP TRIGGER fail_exit")
            .unwrap();
        assert!(svc.suspend_for_exit(&latest.stages).unwrap());
        assert!(!svc.suspend_for_exit(&latest.stages).unwrap());
        assert!(svc.work_risk().unwrap().turns.is_empty());
        assert_eq!(
            svc.lock().get_turn(&turn.id).unwrap().unwrap().status,
            TurnStatus::Blocked
        );
    }
}
