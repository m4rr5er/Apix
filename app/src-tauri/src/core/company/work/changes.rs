//! Explicit plan transitions, dependency invalidation and reviewed reassignment.
use super::*;

impl CompanyStore {
    /// Atomically seal the exact plan revision the operator reviewed. No transient
    /// approval is left behind on disk after a failed write or a stale dialog.
    #[cfg(test)]
    pub fn accept_plan(&self,room:&str,id:&str,rev:i64,evidence:&str)->Result<(),String>{self.accept_packet(room,id,rev,evidence,None)}
    pub(super) fn accept_packet(&self, room: &str, id: &str, rev: i64, evidence: &str, digest:Option<&str>) -> Result<(), String> {
        let evidence = evidence.trim();
        if !short(evidence, 16000) || evidence.chars().count() > 4000 {
            return Err("Review evidence required".into());
        }
        let tx = self.conn.unchecked_transaction().map_err(db)?;
        let p = self.plan_row(room, id)?;
        if p.rev != rev || p.state != "active" || p.turns.is_empty() || !p.turns.iter().all(|t| t.as_ref().is_some_and(delivered)) {
            return Err("Task changed or incomplete".into());
        }
        if !p.prior_operations.is_empty() {
            return Err("Outstanding operations require review".into());
        }
        self.verify_review(&p)?;
        let room_record = self.get_room(room)?.filter(|r| !r.archived).ok_or("Room unavailable")?;
        for (index, t) in p.turns.iter().flatten().enumerate() {
            let leader_reviewer = p.plan.is_leader_reviewer(&room_record)
                && p.plan.is_reviewer(&t.employee_id);
            if (!room_record.employee_ids.contains(&t.employee_id) && !leader_reviewer)
                || !self.tool_receipts_complete(t)?
            {
                return Err("Unconfirmed attempt or unavailable member".into());
            }
            self.verify_delivery(&p, index, t)?;
        }
        if self
            .list_chain(id)?
            .iter()
            .any(|t| matches!(t.status, TurnStatus::Running | TurnStatus::Queued))
        {
            return Err("Task is still running".into());
        }
        let quality = self.quality_report(room, &p)?;
        if quality.as_ref().is_some_and(|q| !q.passed()) {
            return Err("Required artifact checks have not passed".into());
        }
        self.check_packet(room,&p,quality.as_ref(),digest)?;
        if let Some(report) = quality {
            tx.execute("INSERT INTO work_quality_acceptances(plan_id,rev,report) VALUES(?1,?2,?3)", params![id,rev,serde_json::to_string(&report).map_err(|e| e.to_string())?]).map_err(db)?;
        }
        let now = now_ms();
        tx.execute("INSERT INTO work_revisions(plan_id,rev,plan,changed_at) SELECT id,rev,plan,?1 FROM work_plans WHERE id=?2 AND room_id=?3 AND rev=?4 AND state='active'",params![now,id,room,rev]).map_err(db)?;
        tx.execute(
            "INSERT INTO work_acceptances(plan_id,rev,reviewer,evidence,accepted) VALUES(?1,?2,'owner',?3,?4)",
            params![id, rev, evidence, now],
        )
        .map_err(db)?;
        if tx
            .execute(
                "UPDATE work_plans SET state='accepted' WHERE id=?1 AND room_id=?2 AND rev=?3 AND state='active'",
                params![id, room, rev],
            )
            .map_err(db)?
            != 1
        {
            return Err("Stale task".into());
        }
        tx.commit().map_err(db)
    }
    pub fn acceptance(&self, room: &str, id: &str, rev: i64) -> Result<Option<Acceptance>, String> {
        use rusqlite::OptionalExtension;
        self.conn.query_row("SELECT a.evidence,a.accepted FROM work_acceptances a JOIN work_plans p ON p.id=a.plan_id AND p.rev=a.rev WHERE a.plan_id=?1 AND p.room_id=?2 AND a.rev=?3 AND p.state='accepted'",params![id,room,rev],|r|Ok(Acceptance{evidence:r.get(0)?,accepted:r.get(1)?})).optional().map_err(db)
    }
    pub fn control_plan(&self, room: &str, id: &str, rev: i64, action: &str) -> Result<(), String> {
        let tx = self.conn.unchecked_transaction().map_err(db)?;
        self.apply_control(room,id,rev,action)?;
        tx.commit().map_err(db)
    }
    pub(super) fn apply_control(&self,room:&str,id:&str,rev:i64,action:&str)->Result<(),String>{
        let tx=&self.conn;
        let p = self.plan_row(room, id)?;
        if p.rev != rev || !matches!(p.state.as_str(), "active" | "paused") {
            return Err("Stale task revision or state".into());
        }
        if action=="resume" && tx.query_row("SELECT EXISTS(SELECT 1 FROM work_rebuilds b JOIN turns t ON b.replacement=t.id WHERE t.chain_id=?1 AND t.room_id=?2 AND t.status='running')",params![id,room],|r|r.get::<_,bool>(0)).map_err(db)? {
            return Err("Wait for text recovery to finish".into());
        }
        let next = match action {
            "pause" if p.state == "active" => "paused",
            "resume" if p.state == "paused" && p.prior_operations.is_empty() => "active",
            "cancel" => "cancelled",
            _ => return Err("Transition not permitted".into()),
        };
        tx.execute(
            "UPDATE work_plans SET state=?1 WHERE id=?2 AND rev=?3",
            params![next, id, rev],
        )
        .map_err(db)?;
        if next != "active" {
            self.interrupt_help(id)?;
            tx.execute("UPDATE work_consults SET phase='interrupted' WHERE plan_id=?1 AND phase='asking'",[id]).map_err(db)?;
            tx.execute("DELETE FROM work_consults WHERE plan_id=?1 AND phase='ready'",[id]).map_err(db)?;
        }
        if next == "cancelled" {
            tx.execute(
                "UPDATE turns SET status='aborted',ended_at=?1 WHERE chain_id=?2 AND room_id=?3 AND status='queued'",
                params![now_ms(), id, room],
            )
            .map_err(db)?;
        }
        if next == "active" {
            let r = self.get_room(room)?.filter(|r| !r.archived).ok_or("room unavailable")?;
            self.enqueue_ready(&r, &self.plan_row(room, id)?)?;
        }
        Ok(())
    }
    /// In topological order, dirty inputs always precede their consumers. Only a
    /// previously confirmed, unaffected attempt can survive a node-only revision.
    pub fn revise_plan(&self, room: &str, rev: i64, next: Plan) -> Result<(), String> {
        self.amend_plan(room, rev, next, false).map(|_| ())
    }
    pub fn amend_plan(&self, room: &str, rev: i64, next: Plan, interrupt: bool) -> Result<Vec<Turn>, String> {
        self.amend_plan_inner(room, rev, next, interrupt, None)
    }

    pub(super) fn amend_plan_inner(&self, room: &str, rev: i64, next: Plan, interrupt: bool, rework: Option<(usize, &str)>) -> Result<Vec<Turn>, String> {
        let mut interrupted = Vec::new();
        let tx = self.conn.unchecked_transaction().map_err(db)?;
        let r = self.validate_plan(room, &next)?;
        let old = self.plan_row(room, &next.id)?;
        let reopen = old.state == "accepted";
        if old.rev != rev
            || (!matches!(old.state.as_str(), "active" | "paused") && !reopen)
            || (old.plan.delivery_owner.is_some() && next.delivery_owner.is_none())
            || old.plan.kind != next.kind
            || old.plan.allow_fallback != next.allow_fallback
            || old.plan.independent_review != next.independent_review
            || old.plan.allow_continuation != next.allow_continuation
            || old.plan.workspace_version != next.workspace_version
            || next.execution.help.is_some() || next.execution.grants().next().is_some()
            || old.plan.execution.device != next.execution.device
            || old.plan.execution.rework_limit != next.execution.rework_limit
            || (old.plan.execution.dispatch_limit != next.execution.dispatch_limit && !matches!((old.plan.execution.dispatch_limit, next.execution.dispatch_limit),(Some(a),Some(b)) if b>a))
            || (old.plan == next && rework.is_none())
        {
            return Err("Stale or unchanged plan".into());
        }
        if !old.knowledge_stale
            && old.turns.iter().flatten().any(|t| {
                (!interrupt && t.status == TurnStatus::Running)
                    || matches!(t.status, TurnStatus::Blocked | TurnStatus::Aborted | TurnStatus::Failed)
            })
        {
            return Err("Review outstanding operations before changing the plan".into());
        }
        if let Some((node, turn)) = rework {
            self.reserve_quality_rework(&old, node, turn)?;
        }
        let all = old.plan.knowledge != next.knowledge || old.plan.goal != next.goal || old.plan.criteria != next.criteria;
        let mut changed = vec![true; next.nodes.len()];
        for (i, n) in next.nodes.iter().enumerate() {
            changed[i] = (next.independent_review && i+1==next.nodes.len()) || rework.is_some_and(|(node, _)| node == i) || all || old.plan.nodes.get(i) != Some(n) || !old.plan.same_node_checks(&next, i) || n.after.iter().any(|k| changed[*k]);
        }
        if let Some((node, _)) = rework {
            self.archive_rejection(room, &old, &next, node, &changed)?;
        }
        let now = now_ms();
        tx.execute(
            "INSERT OR IGNORE INTO work_revisions(plan_id,rev,plan,changed_at) SELECT id,rev,plan,?1 FROM work_plans WHERE id=?2 AND rev=?3",
            params![now, next.id, rev],
        )
        .map_err(db)?;
        for (i, t) in old.turns.iter().enumerate() {
            if !changed.get(i).copied().unwrap_or(true) {
                continue;
            }
            let Some(t) = t else { continue };
            if t.status == TurnStatus::Running
                || (old.knowledge_stale && matches!(t.status, TurnStatus::Blocked | TurnStatus::Failed | TurnStatus::Aborted))
            {
                // Fence the old writer before asking pi to stop. Its late events
                // cannot publish a result or release a child on the new revision.
                tx.execute(
                    "INSERT INTO work_amendments(turn_id,plan_id,rev,ordinal) VALUES(?1,?2,?3,?4)",
                    params![t.id, next.id, rev, i],
                )
                .map_err(db)?;
                let mut blocked = t.clone();
                blocked.status = TurnStatus::Blocked;
                blocked.error = Some("Superseded during execution; reconcile outstanding actions".into());
                blocked.ended_at = Some(now);
                self.update_turn(&blocked)?;
                if t.status == TurnStatus::Running {
                    interrupted.push(t.clone());
                }
            }
            tx.execute(
                "INSERT INTO work_attempts(turn_id,plan_id,ordinal,rev,replaced_at) VALUES(?1,?2,?3,?4,?5)",
                params![t.id, next.id, i, rev, now],
            )
            .map_err(db)?;
            tx.execute(
                "UPDATE turns SET status='aborted', ended_at=?1 WHERE id=?2 AND status='queued'",
                params![now, t.id],
            )
            .map_err(db)?;
            tx.execute(
                "DELETE FROM work_nodes WHERE plan_id=?1 AND ordinal=?2 AND turn_id=?3",
                params![next.id, i, t.id],
            )
            .map_err(db)?;
        }
        let data = serde_json::to_string(&next).map_err(|e| e.to_string())?;
        if tx
            .execute(
                "UPDATE work_plans SET plan=?1,rev=rev+1,state=CASE WHEN ?5 THEN 'paused' WHEN ?6 THEN 'active' ELSE state END WHERE id=?2 AND room_id=?3 AND rev=?4",
                params![data, next.id, room, rev,interrupt || old.knowledge_stale, reopen],
            )
            .map_err(db)?
            != 1
        {
            return Err("Stale plan".into());
        }
        // Revision notices belong to the workbench history, not as chat noise.
        self.enqueue_ready(&r, &self.plan_row(room, &next.id)?)?;
        tx.commit().map_err(db)?;
        Ok(interrupted)
    }
    /// Reassign only an explicitly reviewed unsuccessful node. Paused plans stay paused.
    pub fn reassign(&self, room: &str, id: &str, rev: i64, turn: &str, owner: &str) -> Result<(), String> {
        let tx = self.conn.unchecked_transaction().map_err(db)?;
        self.replace_attempt(room, id, rev, turn, owner)?;
        tx.commit().map_err(db)
    }
    pub(super) fn replace_attempt(&self, room: &str, id: &str, rev: i64, turn: &str, owner: &str) -> Result<Turn, String> {
        let tx = &self.conn;
        let r = self.get_room(room)?.filter(|r| !r.archived).ok_or("Room unavailable")?;
        let mut p = self.plan_row(room, id)?;
        if p.rev != rev
            || !matches!(p.state.as_str(), "active" | "paused")
            || p.knowledge_stale
            || tx
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM work_directories WHERE turn_id=?1 AND phase IN ('live','held'))",
                    [turn],
                    |r| r.get::<_, bool>(0),
                )
                .map_err(db)?
            || owner == HR_EMPLOYEE_ID
            || !r.employee_ids.iter().any(|x| x == owner)
            || self.get_employee(owner)?.is_none_or(|e|!e.executor())
        {
            return Err("Invalid assignee or task version".into());
        }
        let idx = p
            .turns
            .iter()
            .position(|item| {
                item.as_ref().is_some_and(|t| {
                    t.id == turn && matches!(t.status, TurnStatus::Failed | TurnStatus::Blocked | TurnStatus::Aborted)
                })
            })
            .ok_or("Attempt is not eligible for reassignment")?;
        if p.plan
            .nodes
            .iter()
            .enumerate()
            .any(|(k, n)| n.after.contains(&idx) && p.turns[k].is_some())
        {
            return Err("Downstream work already started".into());
        }
        tx.execute(
            "INSERT INTO work_revisions(plan_id,rev,plan,changed_at) SELECT id,rev,plan,?1 FROM work_plans WHERE id=?2 AND rev=?3",
            params![now_ms(), id, rev],
        )
        .map_err(db)?;
        tx.execute(
            "INSERT INTO work_attempts(turn_id,plan_id,ordinal,rev,replaced_at) VALUES(?1,?2,?3,?4,?5)",
            params![turn, id, idx, rev, now_ms()],
        )
        .map_err(db)?;
        let mut t = p.turns[idx].take().ok_or("Missing attempt")?;
        t.id = Uuid::new_v4().to_string();
        t.employee_id = owner.to_owned();
        t.status = TurnStatus::Queued;
        t.output = None;
        t.error = None;
        t.session_id = None;
        t.tool_count = 0;
        t.tools.clear();
        t.duration_ms = None;
        t.started_at = None;
        t.ended_at = None;
        t.created_at = now_ms();
        let previous=std::mem::replace(&mut p.plan.nodes[idx].owner,owner.to_owned());
        if p.plan.delivery_owner.as_deref()==Some(&previous) && !p.plan.nodes.iter().any(|n|n.owner==previous){p.plan.delivery_owner=Some(owner.to_owned());}
        p.plan.execution.consult=None;
        p.plan.execution.consults.clear();
        p.plan.execution.help=None;
        p.plan.validate_review()?;
        let data = serde_json::to_string(&p.plan).map_err(|e| e.to_string())?;
        if tx
            .execute(
                "UPDATE work_plans SET plan=?1,rev=rev+1 WHERE room_id=?2 AND id=?3 AND rev=?4",
                params![data, room, id, rev],
            )
            .map_err(db)?
            != 1
        {
            return Err("Stale task revision".into());
        }
        self.insert_turn(&t)?;
        if tx
            .execute(
                "UPDATE work_nodes SET turn_id=?1 WHERE turn_id=?2 AND plan_id=?3 AND ordinal=?4",
                params![t.id, turn, id, idx],
            )
            .map_err(db)?
            != 1
        {
            return Err("Attempt changed".into());
        }
        Ok(t)
    }
}
