//! A resource request is an already queued, approved work node, not a second
//! scheduler. Only an explicit review may give a specific local node priority.
use super::*;
use ledger::fingerprint;
use serde_json::Value;

impl CompanyStore {
    /// Project the same ordered queue used by claim_next. The fingerprint is an
    /// optimistic concurrency check, not a capability to unlock an arbitrary path.
    pub(in crate::core::company) fn device_queue(
        &self,
        r: &Room,
        source: &Turn,
        device: &str,
        updated: i64,
    ) -> Result<Vec<Value>, String> {
        let mut rows = vec![];
        if r.archived
            || r.kind != RoomKind::Group
            || r.team.is_none()
            || r.check_team_ready().is_err()
            || self.scene_pending(&r.id)?
        {
            return Ok(rows);
        }
        for t in self.dispatchable(&r.id)? {
            if !self.managed(&t.id)? {
                continue;
            }
            let p = self.plan_row(&r.id, &t.chain_id)?;
            if p.state != "active"
                || p.knowledge_stale
                || !p.prior_operations.is_empty()
                || !p
                    .plan
                    .execution
                    .device
                    .as_ref()
                    .is_some_and(|key| key.eq_ignore_ascii_case(device))
            {
                continue;
            }
            let Some(index) = p
                .turns
                .iter()
                .position(|row| row.as_ref().is_some_and(|v| v.id == t.id))
            else {
                continue;
            };
            let node = &p.plan.nodes[index];
            let Some(staff) = self.get_employee(&node.owner)? else {
                continue;
            };
            if node.owner != t.employee_id
                || !r.employee_ids.contains(&node.owner)
                || !staff.executor()
                || staff.status != EmployeeStatus::Idle
            {
                continue;
            }
            let used = self.dispatch_count(&t.chain_id)?;
            if p.plan
                .execution
                .dispatch_limit
                .is_some_and(|limit| used >= limit)
            {
                continue;
            }
            let input = self.trigger(&r.id, &t.trigger_message_id)?;
            if input.author_kind != AuthorKind::System
                || self.check_knowledge_input(&t, &input.body).is_err()
            {
                continue;
            }
            let epoch: i64 = self
                .conn
                .query_row(
                    "SELECT COALESCE((SELECT epoch FROM device_queue_epochs WHERE plan_id=?1),0)",
                    [&t.chain_id],
                    |r| r.get(0),
                )
                .map_err(db)?;
            let scope = fingerprint(
                &json!([
                    epoch,
                    staff.name,
                    staff.updated_at,
                    r.audience(),
                    source.id,
                    source.employee_id,
                    updated,
                    device,
                    t.id,
                    t.trigger_message_id,
                    index,
                    p.rev,
                    p.plan,
                    used,
                    self.recovery_scope(&t)?,
                    fingerprint(&input.body)
                ])
                .to_string(),
            );
            rows.push(json!({"turnId":t.id,"employeeId":t.employee_id,"node":index,"title":node.title,"goal":p.plan.goal.chars().take(100).collect::<String>(),"kind":p.plan.kind,"revision":p.rev,"scope":scope}));
        }
        Ok(rows)
    }

    /// Verify the queued consumer again *inside* the release transaction. A
    /// failed readback rolls back the old review and the new reservation together.
    pub(in crate::core::company) fn verify_transfer_target(
        &self,
        t: &Turn,
        device: &str,
    ) -> Result<i64, String> {
        let p = self.plan_row(&t.room_id, &t.chain_id)?;
        let i = p
            .turns
            .iter()
            .position(|row| {
                row.as_ref()
                    .is_some_and(|x| x.id == t.id && x.status == TurnStatus::Running)
            })
            .ok_or("Attempt changed")?;
        if p.state != "active"
            || p.knowledge_stale
            || !p.prior_operations.is_empty()
            || !p
                .plan
                .execution
                .device
                .as_deref()
                .is_some_and(|key| key.eq_ignore_ascii_case(device))
        {
            return Err("Task changed".into());
        }
        self.verify_execution_device(t)?;
        self.check_quality_dispatch(t)?;
        for &parent in &p.plan.nodes[i].after {
            let completed = p
                .turns
                .get(parent)
                .and_then(Option::as_ref)
                .ok_or("Missing predecessor")?;
            self.verify_delivery(&p, parent, completed)?;
        }
        Ok(p.rev)
    }

    pub(super) fn device_receipts(&self, room: &str, p: &mut BoardPlan) -> Result<(), String> {
        if p.plan.execution.device.is_none() {
            return Ok(());
        }
        let mut stmt=self.conn.prepare("SELECT a.employee_id,b.employee_id,h.recorded,h.revision,h.device FROM device_transfers h JOIN turns a ON a.id=h.source AND a.room_id=h.room JOIN turns b ON b.id=h.receiver AND b.room_id=h.room WHERE h.room=?1 AND (a.chain_id=?2 OR b.chain_id=?2) ORDER BY h.recorded DESC LIMIT 12").map_err(db)?;
        p.device_receipts=stmt.query_map(params![room,p.plan.id],|row|Ok(json!({"from":row.get::<_,String>(0)?,"to":row.get::<_,String>(1)?,"at":row.get::<_,u64>(2)?,"revision":row.get::<_,i64>(3)?,"device":row.get::<_,String>(4)?}))).map_err(db)?.collect::<Result<Vec<_>,_>>().map_err(db)?;
        Ok(())
    }
}
