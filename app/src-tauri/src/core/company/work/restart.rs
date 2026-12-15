//! Reconstruct a paused text step in a fresh tool-free request. Never resend the
//! old prompt to a tool-enabled session, or let a crash replay this request.
use super::*;
use crate::core::pihost::PiHostManager;
use ledger::fingerprint;
use serde_json::Value;
use std::time::Duration;

#[cfg(test)]
#[path = "restart_tests.rs"]
mod tests;

pub(crate) struct Rebuild {
    pub(in crate::core::company) turn: Turn,
    owner: Option<Arc<CompanyService>>,
    ticket: String,
    input: String,
    model: String,
    scope: String,
    rev: i64,
    source: String,
    source_manifest: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Answer {
    ticket: String,
    text: String,
    complete: bool,
}

impl CompanyStore {
    /// Session ids are allocated later. Reuse only across equivalent audiences,
    /// grants and employee profiles, even after a remove/add cycle.
    pub(in crate::core::company) fn runtime_scope(&self,t:&Turn,room:&Room,employee:&Employee)->Result<String,String>{
        let current=self.get_room(&t.room_id)?.ok_or("Room unavailable")?;
        let owner=self.get_employee(&t.employee_id)?.ok_or("Employee unavailable")?;
        current.check_team_ready()?;
        if current.archived || current.audience()!=room.audience() || current.cwd!=room.cwd
            || owner.id!=employee.id || owner.name!=employee.name || owner.role!=employee.role
            || owner.staff_kind!=employee.staff_kind || owner.purpose!=employee.purpose
            || owner.system_prompt!=employee.system_prompt || owner.model_chain!=employee.model_chain
            || owner.skills!=employee.skills || owner.status==EmployeeStatus::Paused {
            return Err("Employee context changed".into());
        }
        let mut identity=t.clone();
        identity.session_id=None;
        self.recovery_scope(&identity)
    }
    /// Do not include mutable status, display names of other members or raw persona in the manifest.
    pub(in crate::core::company) fn recovery_scope(&self, t: &Turn) -> Result<String, String> {
        let r = self.get_room(&t.room_id)?.ok_or("Missing room")?;
        let e = self.get_employee(&t.employee_id)?.ok_or("Missing employee")?;
        let epoch: i64 = self
            .conn
            .query_row(
                "SELECT COALESCE((SELECT epoch FROM knowledge_epochs WHERE room=?1),0)",
                [&r.id],
                |r| r.get(0),
            )
            .map_err(db)?;
        let tree: Option<String> = self
            .conn
            .query_row(
                "SELECT (SELECT json_array(project,base,state) FROM work_trees WHERE room_id=?1)",
                [&r.id],
                |r| r.get(0),
            )
            .map_err(db)?;
        let project_active = r.project_id.as_deref().map(|id|self.project_enabled(id)).transpose()?;
        Ok(fingerprint(
            &json!([
                project_active,
                r.id,
                r.kind,
                r.archived,
                r.project_id,
                r.cwd,
                r.employee_ids,
                r.team.as_ref().map(|team| (&team.leader,team.generation,team.pending)),
                epoch,
                tree,
                e.id,
                e.builtin,
                e.staff_kind,
                self.context_epoch(&e.id)?,
                e.name,
                e.role,
                e.purpose,
                e.system_prompt,
                e.skills,
                e.model_chain,
                t.session_id
            ])
            .to_string(),
        ))
    }
    pub(super) fn receipt_hash(&self, id: &str) -> Result<String, String> {
        self.receipt_prefix(id, -1)
    }
    /// A later start/end is a delta. Every event already covered by the snapshot must match.
    pub(super) fn receipt_prefix(&self, id: &str, count: i64) -> Result<String, String> {
        let mut stmt = self
            .conn
            .prepare("SELECT seq,kind,ref,recorded FROM work_events WHERE turn_id=?1 ORDER BY seq LIMIT ?2")
            .map_err(db)?;
        let mut hash = fingerprint(id);
        for event in stmt
            .query_map(params![id, count], |row| {
                Ok((
                    row.get::<_, i64>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, i64>(3)?,
                ))
            })
            .map_err(db)?
        {
            hash = fingerprint(&json!([hash, event.map_err(db)?]).to_string());
        }
        Ok(hash)
    }
    fn unchanged_instructions(&self, t: &Turn) -> Result<(), String> {
        let ok:bool=self.conn.query_row("SELECT EXISTS(SELECT 1 FROM messages m WHERE m.id=?1 AND m.room_id=?2 AND m.author_kind='system' AND NOT EXISTS(SELECT 1 FROM messages WHERE room_id=m.room_id AND author_kind='owner' AND seq>m.seq))",params![t.trigger_message_id,t.room_id],|row|row.get(0)).map_err(db)?;
        if !ok {
            return Err("Review newer instructions before continuing".into());
        }
        Ok(())
    }
    /// A preview is a compare-and-swap token for exactly the reviewed evidence.
    pub(super) fn rebuild_preview(&self, t: &Turn) -> Result<Value, String> {
        if t.status != TurnStatus::Blocked {
            return Err("Not interrupted".into());
        }
        let p = self.plan_row(&t.room_id, &t.chain_id)?;
        if p.state != "paused"
            || p.knowledge_stale
            || p.plan.workspace_version.is_some()
            || !p.prior_operations.is_empty()
            || p.plan.is_reviewer(&t.employee_id)
            || p.turns.iter().flatten().any(|a| a.status == TurnStatus::Running)
        {
            return Err("Task not eligible".into());
        }
        let room = self.validate_plan(&t.room_id, &p.plan)?;
        if let Some(project) = room.project_id {
            if !self.project_enabled(&project)? {
                return Err("Project unavailable".into());
            }
        }
        self.unchanged_instructions(t)?;
        let v = self.verified_checkpoint(t)?.ok_or("Missing checkpoint")?;
        let ordinal = v["ordinal"].as_u64().ok_or("Missing assignment")? as usize;
        if v["version"] != 2
            || v["rev"] != p.rev
            || v["scope"] != self.recovery_scope(t)?
            || p.turns.get(ordinal).and_then(Option::as_ref).is_none_or(|a| a.id != t.id)
        {
            return Err("Checkpoint scope changed".into());
        }
        for &idx in &p.plan.nodes[ordinal].after {
            self.verify_delivery(&p, idx, p.turns[idx].as_ref().ok_or("Missing parent")?)?;
        }
        let reviewed:bool=self.conn.query_row("SELECT EXISTS(SELECT 1 FROM work_directories WHERE turn_id=?1 AND room_id=?2 AND phase='reviewed' AND length(trim(evidence))>0)",params![t.id,t.room_id],|r|r.get(0)).map_err(db)?;
        if !reviewed {
            return Err("Review the workspace first".into());
        }
        let events = self.action_log(&t.id)?;
        if events.len() > 512 || events.iter().any(|a| a["status"] != "end" && a["decision"].is_null()) {
            return Err("Unreviewed actions".into());
        }
        let model = self
            .selected_model(t, &self.get_employee(&t.employee_id)?.ok_or("Missing owner")?)?
            .ok_or("Explicit model required")?;
        let manifest = self.source_manifest(t, &v, &p.plan, &model, &events)?;
        Ok(json!({"manifest":manifest,"model":model,"checkpoint":v["seq"],"rev":p.rev}))
    }
    fn source_manifest(&self, t: &Turn, v: &Value, p: &Plan, model: &str, events: &[Value]) -> Result<String, String> {
        let evidence: String = self
            .conn
            .query_row(
                "SELECT evidence FROM work_directories WHERE turn_id=?1 AND room_id=?2 AND phase='reviewed'",
                params![t.id, t.room_id],
                |r| r.get(0),
            )
            .map_err(db)?;
        Ok(fingerprint(
            &json!([v, p, model, events, self.receipt_hash(&t.id)?, evidence]).to_string(),
        ))
    }
    /// Re-read the archived assignment, original snapshot and operator decision
    /// before publishing. The node now points at the replacement attempt.
    fn check_rebuild_source(&self, job: &Rebuild) -> Result<(), String> {
        let t = &job.turn;
        let (raw,digest,plan,next):(String,String,String,String)=self.conn.query_row(
            "SELECT s.body,s.digest,p.plan,b.next_step FROM work_rebuilds b
             JOIN work_snapshots s ON s.turn_id=b.original AND s.seq=b.checkpoint
             JOIN work_revisions p ON p.plan_id=s.plan_id AND p.rev=s.rev
             JOIN work_directories d ON d.turn_id=b.original AND d.evidence=b.evidence AND d.phase='reviewed'
             WHERE b.original=?1 AND b.replacement=?2 AND s.room=?3 AND s.employee=?4 AND s.plan_id=?5 AND s.rev=?6 AND b.manifest=?7",
            params![job.source,t.id,t.room_id,t.employee_id,t.chain_id,job.rev-1,job.source_manifest],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?))).map_err(db)?;
        let old = self.get_turn(&job.source)?.ok_or("Source attempt missing")?;
        let v: Value = serde_json::from_str(&raw).map_err(|_| "Invalid archived checkpoint")?;
        let original: Plan = serde_json::from_str(&plan).map_err(|_| "Invalid archived contract")?;
        if fingerprint(&raw) != digest
            || v["scope"] != self.recovery_scope(&old)?
            || v["input"] != t.trigger_message_id
            || self.source_manifest(&old, &v, &original, &job.model, &self.action_log(&old.id)?)? != job.source_manifest
            || fingerprint(&json!([job.source_manifest, next, t.id, job.scope]).to_string()) != job.ticket
        {
            return Err("Recovery evidence changed".into());
        }
        Ok(())
    }
    fn reserve_rebuild(&self, room: &str, turn: &str, rev: i64, manifest: &str, next: &str) -> Result<Rebuild, String> {
        if !short(next, 2400) || next.chars().count() > 600 {
            return Err("Describe the remaining text step".into());
        }
        let tx = self.conn.unchecked_transaction().map_err(db)?;
        let old = self
            .get_turn(turn)?
            .filter(|t| t.room_id == room)
            .ok_or("Attempt unavailable")?;
        let preview = self.rebuild_preview(&old)?;
        if preview["manifest"] != manifest || preview["rev"] != rev {
            return Err("Stale recovery preview".into());
        }
        let model = preview["model"].as_str().ok_or("Model unavailable")?.to_owned();
        let checkpoint = self.verified_checkpoint(&old)?.ok_or("Checkpoint missing")?;
        let original = self.trigger(room, &old.trigger_message_id)?;
        self.check_knowledge_input(&old, &original.body)?;
        let mut t = self.replace_attempt(room, &old.chain_id, rev, turn, &old.employee_id)?;
        t.status = TurnStatus::Running;
        t.started_at = Some(now_ms());
        self.update_turn(&t)?;
        let scope = self.recovery_scope(&t)?;
        let ticket = fingerprint(&json!([manifest, next, t.id, scope]).to_string());
        let input=json!({"ticket":ticket,"assignment":original.body,"savedExcerpt":checkpoint["progress"],"nextTextStep":next,"recoveryMode":"text-only; no external actions, never replay prior operations"}).to_string();
        if input.len() > 32768 {
            return Err("Recovery input exceeds budget".into());
        }
        tx.execute("INSERT INTO work_rebuilds(original,replacement,checkpoint,manifest,evidence,next_step,created) SELECT ?1,?2,?3,?4,evidence,?5,?6 FROM work_directories WHERE turn_id=?1 AND phase='reviewed'",params![turn,t.id,checkpoint["seq"].as_i64(),manifest,next,now_ms()]).map_err(db)?;
        self.charge_dispatch(&t, "rebuild", 1)?;
        self.checkpoint(&t, "rebuild", next)?;
        tx.commit().map_err(db)?;
        Ok(Rebuild {
            turn: t,
            owner: None,
            ticket,
            input,
            model,
            scope,
            rev: rev + 1,
            source: turn.into(),
            source_manifest: manifest.into(),
        })
    }
    fn complete_rebuild(&self, job: &Rebuild, raw: &str) -> Result<(), String> {
        if !short(raw, 32768) {
            return Err("Missing or oversized response".into());
        }
        let result: Answer = serde_json::from_str(raw).map_err(|_| "Invalid recovery response")?;
        self.check_rebuild_source(job)?;
        let mut t = job.turn.clone();
        let p = self.plan_row(&t.room_id, &t.chain_id)?;
        if !result.complete
            || !short(&result.text, 24000)
            || result.ticket != job.ticket
            || p.state != "paused"
            || p.rev != job.rev
            || p.knowledge_stale
            || job.scope != self.recovery_scope(&t)?
        {
            return Err("Recovery incomplete or authorization changed".into());
        }
        self.unchanged_instructions(&t)?;
        let v = self.verified_checkpoint(&t)?.ok_or("Missing recovery checkpoint")?;
        if v["phase"] != "rebuild" || v["scope"] != job.scope {
            return Err("Recovery checkpoint changed".into());
        }
        t.output = Some(result.text);
        t.status = TurnStatus::Done;
        t.ended_at = Some(now_ms());
        if !self.settle_managed(&t)? {
            return Err("Attempt superseded".into());
        }
        Ok(())
    }
}
impl Drop for Rebuild {
    fn drop(&mut self) {
        if let Some(owner) = self.owner.take() {
            owner.release_rebuild(&self.turn);
        }
    }
}
impl CompanyService {
    pub(crate) fn begin_rebuild(
        self: &Arc<Self>,
        room: &str,
        turn: &str,
        rev: i64,
        manifest: &str,
        next: &str,
    ) -> Result<Rebuild, String> {
        let job = {
            let s = self.lock();
            let t = s.get_turn(turn)?.filter(|t| t.room_id == room).ok_or("Missing attempt")?;
            self.ensure_not_draining(&s, room, &t.chain_id)?;
            let mut job = self.admit_rebuild(&s, &t, || s.reserve_rebuild(room, turn, rev, manifest, next))?;
            job.owner = Some(self.clone());
            job
        };
        self.emit(json!({"kind":"turns","roomId":room}));
        Ok(job)
    }
    pub(crate) async fn finish_rebuild(&self, host: &PiHostManager, job: Rebuild) -> Result<(), String> {
        let response = self.metered_call(host, &job.turn.room_id, Some(&job.turn), &job.turn.employee_id, "rebuild",
                json!({"cmd":"company_text_rebuild","model":job.model,"text":job.input}),
                Duration::from_secs(45),
            )
            .await;
        let result = {
            let s = self.lock();
            let result = response.and_then(|v| s.complete_rebuild(&job, v["text"].as_str().unwrap_or_default()));
            if result.is_err() {
                s.conn.execute("UPDATE turns SET status='blocked',ended_at=?2,error='Text recovery incomplete; review required' WHERE id=?1 AND status='running'",params![job.turn.id,now_ms()]).map_err(db)?;
            }
            result
        };
        self.emit(json!({"kind":"messages","roomId":job.turn.room_id}));
        result
    }
}
