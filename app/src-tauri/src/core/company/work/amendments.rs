//! A revision can invalidate a running attempt, but cannot roll back external
//! effects. Keep its outstanding receipts visible until explicit reconciliation.
use super::*;

#[derive(Serialize)]
pub struct PriorOperation {
    pub turn_id: String,
    pub rev: i64,
    pub ordinal: usize,
    pub started: usize,
    pub pending: usize,
}

impl CompanyStore {
    pub(super) fn prior_operations(&self, id: &str) -> Result<Vec<PriorOperation>, String> {
        let mut stmt = self
            .conn
            .prepare(
                "SELECT a.turn_id, a.rev, a.ordinal, count(b.seq), count(b.seq)-count(c.seq)
             FROM work_amendments a
             LEFT JOIN work_events b ON b.turn_id=a.turn_id AND b.kind='start'
             LEFT JOIN work_events c ON c.turn_id=b.turn_id AND c.ref=b.ref AND c.kind IN ('end','failed') AND c.seq>b.seq
             WHERE a.plan_id=?1 AND a.reviewed_rev IS NULL
             GROUP BY a.turn_id ORDER BY a.rev,a.ordinal",
            )
            .map_err(db)?;
        let rows = stmt
            .query_map([id], |r| {
                Ok(PriorOperation {
                    turn_id: r.get(0)?,
                    rev: r.get(1)?,
                    ordinal: r.get(2)?,
                    started: r.get(3)?,
                    pending: r.get(4)?,
                })
            })
            .map_err(db)?;
        rows.collect::<Result<_, _>>().map_err(db)
    }

    /// A later revision preserves unresolved operations from every earlier revision.
    /// A review is a human observation and never synthesizes a missing tool event.
    pub fn resume_reviewed(&self, room: &str, id: &str, rev: i64, evidence: &str) -> Result<(), String> {
        let evidence = evidence.trim();
        if !short(evidence, 16000) || evidence.chars().count() > 4000 {
            return Err("Reconciliation evidence required".into());
        }
        let tx = self.conn.unchecked_transaction().map_err(db)?;
        let r = self.get_room(room)?.filter(|r| !r.archived).ok_or("Room unavailable")?;
        let p = self.plan_row(room, id)?;
        if p.rev != rev
            || p.state != "paused"
            || p.prior_operations.is_empty()
            || p.turns.iter().flatten().any(|t| t.status == TurnStatus::Running)
        {
            return Err("Wait for outstanding work and recheck this revision".into());
        }
        // A directory review can wake eligible work. Never arm a revision before
        // the operator has reconciled its original writes and missing receipts.
        let unresolved: bool = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM work_amendments a
             JOIN work_directories d ON d.turn_id=a.turn_id
             WHERE a.plan_id=?1 AND a.reviewed_rev IS NULL AND d.phase IN ('live','held'))",
            [id], |row| row.get(0),
        ).map_err(db)?;
        if unresolved {
            return Err("Review the original workspace and outstanding actions first".into());
        }
        let n=tx.execute("UPDATE work_amendments SET reviewed_rev=?1,evidence=?2,reviewed_at=?3 WHERE plan_id=?4 AND reviewed_rev IS NULL AND rev<?1",params![rev,evidence,now_ms(),id]).map_err(db)?;
        if n != p.prior_operations.len()
            || tx
                .execute(
                    "UPDATE work_plans SET state='active' WHERE room_id=?1 AND id=?2 AND rev=?3 AND state='paused'",
                    params![room, id, rev],
                )
                .map_err(db)?
                != 1
        {
            return Err("Stale reconciliation".into());
        }
        self.enqueue_ready(&r, &self.plan_row(room, id)?)?;
        tx.commit().map_err(db)
    }
}

impl CompanyService {
    pub async fn interrupt_and_revise(self: &Arc<Self>, room: &str, rev: i64, plan: Plan) -> Result<(), String> {
        let old = self.lock().amend_plan(room, rev, plan, true)?;
        self.emit(json!({"kind":"messages","roomId":room}));
        // Only target the exact, disposable execution session that lost its node.
        // The dispatch pool keeps the slot until the runtime actually returns.
        for t in old {
            self.abort_replaced_attempt(&t).await;
        }
        Ok(())
    }
    pub fn review_amendment(self: &Arc<Self>, room: &str, id: &str, rev: i64, evidence: &str) -> Result<(), String> {
        {
            let store = self.lock();
            self.ensure_not_draining(&store, room, id)?;
            store.resume_reviewed(room, id, rev, evidence)?;
        }
        self.emit(json!({"kind":"messages","roomId":room}));
        self.pump(room.to_owned());
        Ok(())
    }
}
