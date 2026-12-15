//! One optional lead review per new plan. Approval is scoped to the exact public
//! question and named recipient. It confers no file access or execution rights.
use super::*;
use collaboration::public_line;
use ledger::fingerprint;
use rusqlite::OptionalExtension;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct HelpGrant {
    pub leader: String,
    pub model: String,
}
#[derive(Serialize)]
pub struct HelpStatus {
    pub phase: String,
    pub request: String,
    pub node: usize,
    pub question: String,
    pub peer: Option<String>,
    pub model: Option<String>,
    pub reason: Option<String>,
    pub expires: Option<u64>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Recommendation {
    employee: String,
    reason: String,
}
pub(in crate::core::company) struct ReviewJob {
    pub leader: String,
    pub request: String,
    pub input: String,
    pub model: String,
    pub candidates: Vec<String>,
}

impl CompanyStore {
    fn help_scope(&self, r: &Room, p: &Plan) -> Result<(String, Employee), String> {
        let grant = p.execution.help.as_ref().ok_or("No review permission")?;
        let team = r.team.as_ref().ok_or("Missing team")?;
        r.check_team_ready()?;
        let lead = self.manager(&team.leader)?;
        if r.kind != RoomKind::Group
            || r.archived
            || lead.id != grant.leader
            || lead.model_chain.first() != Some(&grant.model)
            || !grant.model.contains('/')
            || !short(&grant.model, 256)
            || !p.knowledge.is_empty()
            || r.employee_ids.len() > 128
        {
            return Err("Invalid help scope".into());
        }
        let epoch:i64=self.conn.query_row("SELECT COALESCE((SELECT epoch FROM knowledge_epochs WHERE room=?1),0) WHERE NOT EXISTS(SELECT 1 FROM knowledge_blocked WHERE project=?2)",params![r.id,r.project_id],|row|row.get(0)).map_err(db)?;
        let mut staff = Vec::new();
        for id in &r.employee_ids {
            let e = self
                .get_employee(id)?
                .filter(|e| e.executor())
                .ok_or("Missing team member")?;
            staff.push(json!([
                id,
                e.name,
                e.role,
                e.skills,
                e.model_chain,
                e.system_prompt
            ]));
        }
        Ok((
            fingerprint(
                &json!([
                    r.id,
                    r.cwd,
                    r.project_id,
                    epoch,
                    team.generation,
                    lead.id,
                    lead.role,
                    lead.system_prompt,
                    lead.model_chain,
                    staff,
                    p
                ])
                .to_string(),
            ),
            lead,
        ))
    }
    pub(super) fn allow_help(&self, r: &Room, p: &Plan) -> Result<(), String> {
        if p.execution.help.is_none() {
            return Ok(());
        }
        let (scope, _) = self.help_scope(r, p)?;
        self.conn
            .execute(
                "INSERT INTO work_help(plan_id,room,scope,phase) VALUES(?1,?2,?3,'ready')",
                params![p.id, r.id, scope],
            )
            .map_err(db)?;
        Ok(())
    }
    pub(super) fn interrupt_help(&self, plan: &str) -> Result<(), String> {
        self.conn.execute("UPDATE work_help SET phase='interrupted' WHERE plan_id=?1 AND phase IN ('ready','reviewing','pending','approved','consulting')",[plan]).map_err(db)?;
        Ok(())
    }
    fn help_context(&self, t: &Turn, phase: &str) -> Result<(BoardPlan, usize, Employee), String> {
        let p = self.plan_row(&t.room_id, &t.chain_id)?;
        let i = p
            .turns
            .iter()
            .position(|v| {
                v.as_ref().is_some_and(|x| {
                    x.id == t.id
                        && x.employee_id == t.employee_id
                        && x.trigger_message_id == t.trigger_message_id
                        && x.session_id == t.session_id
                        && x.status == TurnStatus::Running
                })
            })
            .ok_or("Attempt changed")?;
        if p.rev != 1
            || p.state != "active"
            || p.knowledge_stale
            || p.plan.is_reviewer(&t.employee_id)
            || p.plan.execution.grants().any(|g| g.node == i)
            || self
                .get_employee(&t.employee_id)?
                .is_none_or(|e| e.status == EmployeeStatus::Paused)
        {
            return Err("Task changed".into());
        }
        let r = self.get_room(&t.room_id)?.ok_or("Missing room")?;
        let (scope, lead) = self.help_scope(&r, &p.plan)?;
        let ok:bool=self.conn.query_row("SELECT EXISTS(SELECT 1 FROM work_help WHERE plan_id=?1 AND room=?2 AND scope=?3 AND phase=?4 AND (phase='ready' OR (turn_id=?5 AND ordinal=?6))) AND NOT EXISTS(SELECT 1 FROM messages WHERE room_id=?2 AND author_kind='owner' AND seq>(SELECT seq FROM messages WHERE id=?7))",params![t.chain_id,r.id,scope,phase,t.id,i,t.trigger_message_id],|row|row.get(0)).map_err(db)?;
        if !ok {
            return Err("Stale review".into());
        }
        Ok((p, i, lead))
    }
    pub(in crate::core::company) fn can_request_help(&self, t: &Turn) -> bool {
        self.help_context(t, "ready").is_ok()
    }
    pub(in crate::core::company) fn help_leader(&self, t: &Turn) -> Result<String, String> {
        Ok(self.help_context(t, "ready")?.2.id)
    }
    pub(in crate::core::company) fn begin_help(
        &self,
        t: &Turn,
        call: &str,
        text: &str,
    ) -> Result<ReviewJob, String> {
        if !public_line(text) || !short(call, 1024) {
            return Err("Invalid question".into());
        }
        let tx = self.conn.unchecked_transaction().map_err(db)?;
        let (p, i, lead) = self.help_context(t, "ready")?;
        let call_ref = fingerprint(call);
        let valid:bool=tx.query_row("SELECT EXISTS(SELECT 1 FROM work_action_names a JOIN work_dispatches d ON a.turn_id=d.turn_id WHERE a.turn_id=?1 AND a.ref=?2 AND a.name='request_help') AND NOT EXISTS(SELECT 1 FROM work_events WHERE turn_id=?1 AND ref=?2 AND kind!='start') AND NOT EXISTS(SELECT 1 FROM work_settlements WHERE turn_id=?1)",params![t.id,call_ref],|r|r.get(0)).map_err(db)?;
        if !valid || lead.status != EmployeeStatus::Idle {
            return Err("Review unavailable".into());
        }
        let mut candidates = Vec::new();
        let mut people = Vec::new();
        for person in self.lead_scope(&t.room_id)?.1 {
            let Some(id) = person["owner"].as_str() else {
                continue;
            };
            if id == t.employee_id || p.plan.is_reviewer(id) || person["canAdvise"] != true {
                continue;
            }
            candidates.push(id.to_owned());
            people.push(person);
        }
        if candidates.is_empty() {
            return Err("No available advisor".into());
        }
        let input = json!({"role":lead.role,"question":text,"people":people}).to_string();
        if input.len() > 24576 {
            return Err("Review exceeds limit".into());
        }
        self.verify_execution_device(t)?;
        self.charge_dispatch(t, "help-review", 1)?;
        let sender = self.get_employee(&t.employee_id)?.ok_or("Missing sender")?;
        let request = self.post_peer(t, &sender, &lead, text)?;
        if tx.execute("UPDATE work_help SET phase='reviewing',ordinal=?1,turn_id=?2,call_ref=?3,request_id=?4,question=?5 WHERE plan_id=?6 AND phase='ready'",params![i,t.id,call_ref,request,text,t.chain_id]).map_err(db)?!=1{return Err("Already reviewed".into())}
        tx.commit().map_err(db)?;
        Ok(ReviewJob {
            leader: lead.id,
            request,
            input,
            model: lead.model_chain[0].clone(),
            candidates,
        })
    }
    pub(in crate::core::company) fn recommend_help(
        &self,
        t: &Turn,
        job: &ReviewJob,
        raw: &str,
    ) -> Result<bool, String> {
        if raw.len() > 2048 {
            return Err("Invalid recommendation".into());
        }
        let r: Recommendation = serde_json::from_str(raw).map_err(|_| "Invalid recommendation")?;
        if !public_line(&r.reason) {
            return Err("Invalid reason".into());
        }
        let tx = self.conn.unchecked_transaction().map_err(db)?;
        let (p, _, lead) = self.help_context(t, "reviewing")?;
        let (phase, model) = if r.employee.is_empty() {
            ("declined", None)
        } else {
            if !job.candidates.contains(&r.employee)
                || p.plan.is_reviewer(&r.employee)
                || r.employee == t.employee_id
            {
                return Err("Invalid advisor".into());
            }
            let peer = self
                .get_employee(&r.employee)?
                .filter(|e| e.executor() && e.status == EmployeeStatus::Idle)
                .ok_or("Advisor busy")?;
            (
                "pending",
                Some(
                    peer.model_chain
                        .first()
                        .filter(|s| s.contains('/'))
                        .ok_or("Missing model")?
                        .clone(),
                ),
            )
        };
        let sender = self
            .get_employee(&t.employee_id)?
            .ok_or("Missing requester")?;
        self.post_peer(t, &lead, &sender, &r.reason)?;
        if tx.execute("UPDATE work_help SET phase=?1,peer=NULLIF(?2,''),model=?3,reason=?4,expires=?5 WHERE turn_id=?6 AND request_id=?7 AND phase='reviewing'",params![phase,r.employee,model,r.reason,now_ms()+90000,t.id,job.request]).map_err(db)?!=1{return Err("Stale request".into())}
        tx.commit().map_err(db)?;
        Ok(phase == "pending")
    }
    pub(super) fn help_status(
        &self,
        room: &str,
        p: &BoardPlan,
    ) -> Result<Option<HelpStatus>, String> {
        if p.rev != 1 || p.plan.execution.help.is_none() {
            return Ok(None);
        }
        self.conn.query_row("SELECT phase,request_id,ordinal,question,peer,model,reason,expires FROM work_help WHERE room=?1 AND plan_id=?2 AND request_id IS NOT NULL",params![room,p.plan.id],|r|Ok(HelpStatus{phase:r.get(0)?,request:r.get(1)?,node:r.get(2)?,question:r.get(3)?,peer:r.get(4)?,model:r.get(5)?,reason:r.get(6)?,expires:r.get(7)?})).optional().map_err(db)
    }
    pub(in crate::core::company) fn decide_help(
        &self,
        room: &str,
        request: &str,
        approve: bool,
    ) -> Result<(), String> {
        let tx = self.conn.unchecked_transaction().map_err(db)?;
        let turn:String=tx.query_row("SELECT turn_id FROM work_help WHERE room=?1 AND request_id=?2 AND phase='pending' AND expires>?3",params![room,request,now_ms()],|r|r.get(0)).map_err(|_|"此建议已失效")?;
        let t = self.get_turn(&turn)?.ok_or("Missing attempt")?;
        let (p, i, _) = self.help_context(&t, "pending")?;
        if approve {
            let status = self.help_status(room, &p)?.ok_or("Missing request")?;
            let c = Consult {
                node: i,
                employee: status.peer.ok_or("Missing peer")?,
                model: status.model.ok_or("Missing model")?,
            };
            let r = self.get_room(room)?.ok_or("Room missing")?;
            let (scope, sender, peer) = self.scope_for_consult(&r, &p.plan, i, &c)?;
            if peer.status != EmployeeStatus::Idle {
                return Err("Peer busy".into());
            }
            tx.execute("INSERT INTO work_consults(plan_id,room,rev,source,peer,scope,phase,ordinal) VALUES(?1,?2,1,?3,?4,?5,'ready',?6)",params![t.chain_id,room,sender.id,peer.id,scope,i]).map_err(db)?;
        }
        if tx.execute("UPDATE work_help SET phase=?1 WHERE request_id=?2 AND phase='pending' AND expires>?3",params![if approve{"approved"}else{"rejected"},request,now_ms()]).map_err(db)?!=1{return Err("此建议已失效".into())}
        tx.commit().map_err(db)
    }
    pub(in crate::core::company) fn help_phase(&self, t: &Turn) -> Result<String, String> {
        let phase: String = self
            .conn
            .query_row(
                "SELECT phase FROM work_help WHERE turn_id=?1",
                [&t.id],
                |r| r.get(0),
            )
            .map_err(db)?;
        if phase=="pending" && self.conn.execute("UPDATE work_help SET phase='expired' WHERE turn_id=?1 AND phase='pending' AND expires<=?2", params![t.id,now_ms()]).map_err(db)?==1 {return Ok("expired".into());}
        if phase == "pending" || phase == "approved" {
            self.help_context(t, &phase)?;
        }
        Ok(phase)
    }
    pub(in crate::core::company) fn finish_help(
        &self,
        t: &Turn,
        phase: &str,
    ) -> Result<(), String> {
        self.conn.execute("UPDATE work_help SET phase=?1 WHERE turn_id=?2 AND phase IN ('reviewing','pending','approved')",params![phase,t.id]).map_err(db)?;
        Ok(())
    }
    pub(super) fn dynamic_grant(&self, t: &Turn, i: usize, phase: &str) -> Result<Consult, String> {
        let state = if phase == "ready" {
            "approved"
        } else {
            "consulting"
        };
        self.help_context(t, state)?;
        self.conn.query_row("SELECT peer,model FROM work_help WHERE turn_id=?1 AND ordinal=?2 AND phase=?3 AND (?3='consulting' OR expires>?4)",params![t.id,i,state,now_ms()],|r|Ok(Consult{node:i,employee:r.get(0)?,model:r.get(1)?})).map_err(db)
    }
}
