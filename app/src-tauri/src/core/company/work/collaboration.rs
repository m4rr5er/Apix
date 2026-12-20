//! A bounded public question to one owner-approved peer, not another agent run.
use super::*;
use ledger::fingerprint;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct Consult {
    #[serde(default)]
    pub node: usize,
    pub employee: String,
    pub model: String,
}
#[derive(Serialize)]
pub struct Exchange {
    pub kind: String,
    pub source: usize,
    pub target: String,
    pub receiver: Option<usize>,
    pub phase: String,
    pub at: u64,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Advice {
    answer: String,
}

pub(in crate::core::company) struct Question {
    pub peer: String,
    pub model: String,
    pub input: String,
    pub event: String,
    call_ref: String,
}
pub(super) fn public_line(s: &str) -> bool {
    short(s,640) && s.chars().count()<=160 && !s.chars().any(|c|c.is_control() || matches!(c,'@'|'<'|'>'|'`'|'['|']'|'|'|'\u{202a}'..='\u{202e}'|'\u{2066}'..='\u{2069}')) && !s.contains("://")
}
impl CompanyStore {
    fn consult_scope(
        &self,
        r: &Room,
        p: &Plan,
        ordinal: usize,
    ) -> Result<(String, Employee, Employee), String> {
        let c = p
            .execution
            .grants()
            .find(|c| c.node == ordinal)
            .ok_or("No consultation grant")?;
        self.scope_for_consult(r, p, ordinal, c)
    }
    pub(super) fn scope_for_consult(
        &self,
        r: &Room,
        p: &Plan,
        ordinal: usize,
        c: &Consult,
    ) -> Result<(String, Employee, Employee), String> {
        let owner = &p.nodes.get(ordinal).ok_or("Missing step")?.owner;
        r.check_team_ready()?;
        let team = r.team.as_ref().ok_or("Not a managed group")?;
        if r.archived
            || r.kind != RoomKind::Group
            || !p.knowledge.is_empty()
            || p.is_reviewer(owner)
            || owner == &c.employee
            || p.is_reviewer(&c.employee)
            || !r.employee_ids.contains(owner)
            || !r.employee_ids.contains(&c.employee)
            || !short(&c.model, 256)
            || !c
                .model
                .split_once('/')
                .is_some_and(|(a, b)| !a.is_empty() && !b.is_empty())
        {
            return Err("Invalid consultation audience".into());
        }
        let get = |id: &str| {
            self.get_employee(id)?
                .filter(|e| e.executor() && e.status != EmployeeStatus::Paused)
                .ok_or_else(|| "Consultation member unavailable".to_string())
        };
        let sender = get(owner)?;
        let peer = get(&c.employee)?;
        if peer.model_chain.first() != Some(&c.model) {
            return Err("Consultation model changed".into());
        }
        let epoch: i64 = self
            .conn
            .query_row(
                "SELECT COALESCE((SELECT epoch FROM knowledge_epochs WHERE room=?1),0)",
                [&r.id],
                |row| row.get(0),
            )
            .map_err(db)?;
        if self
            .conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM knowledge_blocked WHERE project=?1)",
                [&r.project_id],
                |row| row.get::<_, bool>(0),
            )
            .map_err(db)?
        {
            return Err("Project unavailable".into());
        }
        let scope = fingerprint(
            &json!([
                r.id,
                r.project_id,
                r.cwd,
                r.employee_ids,
                epoch,
                team.leader,
                team.generation,
                p.id,
                p.goal,
                ordinal,
                p.nodes[ordinal],
                sender.name,
                sender.model_chain,
                peer.id,
                peer.name,
                peer.role,
                peer.system_prompt,
                peer.model_chain
            ])
            .to_string(),
        );
        Ok((scope, sender, peer))
    }
    pub(super) fn allow_consult(&self, r: &Room, p: &Plan) -> Result<(), String> {
        for grant in p.execution.grants() {
            let (scope, sender, peer) = self.consult_scope(r, p, grant.node)?;
            self.conn.execute("INSERT INTO work_consults(plan_id,room,rev,source,peer,scope,phase,ordinal) VALUES(?1,?2,1,?3,?4,?5,'ready',?6)",params![p.id,r.id,sender.id,peer.id,scope,grant.node]).map_err(db)?;
        }
        Ok(())
    }
    fn consult_context(
        &self,
        t: &Turn,
        phase: &str,
    ) -> Result<(Employee, Employee, usize), String> {
        let p = self.plan_row(&t.room_id, &t.chain_id)?;
        let (ordinal, current) = p
            .turns
            .iter()
            .enumerate()
            .find_map(|(i, x)| x.as_ref().filter(|v| v.id == t.id).map(|v| (i, v)))
            .ok_or("Missing attempt")?;
        if p.state != "active"
            || p.rev != 1
            || current.id != t.id
            || current.status != TurnStatus::Running
            || current.employee_id != t.employee_id
            || current.trigger_message_id != t.trigger_message_id
            || p.knowledge_stale
        {
            return Err("Stale consultation".into());
        }
        let room = self.get_room(&t.room_id)?.ok_or("Room missing")?;
        let (scope, sender, peer) = if p.plan.execution.grants().any(|g| g.node == ordinal) {
            self.consult_scope(&room, &p.plan, ordinal)?
        } else {
            let approved = self.dynamic_grant(t, ordinal, phase)?;
            self.scope_for_consult(&room, &p.plan, ordinal, &approved)?
        };
        let valid:bool=self.conn.query_row("SELECT EXISTS(SELECT 1 FROM work_consults WHERE plan_id=?1 AND room=?2 AND source=?3 AND peer=?4 AND scope=?5 AND phase=?6 AND rev=1 AND ordinal=?8)
            AND NOT EXISTS(SELECT 1 FROM messages WHERE room_id=?2 AND author_kind='owner' AND seq>(SELECT seq FROM messages WHERE id=?7))",params![t.chain_id,t.room_id,t.employee_id,peer.id,scope,phase,t.trigger_message_id,ordinal],|row|row.get(0)).map_err(db)?;
        if !valid || peer.status != EmployeeStatus::Idle || current.session_id != t.session_id {
            return Err("Consultation grant expired or peer busy".into());
        }
        Ok((sender, peer, ordinal))
    }
    pub(in crate::core::company) fn consult_target(&self, t: &Turn) -> Option<Employee> {
        self.consult_context(t, "ready").ok().map(|(_, e, _)| e)
    }
    pub(super) fn post_peer(
        &self,
        t: &Turn,
        from: &Employee,
        to: &Employee,
        text: &str,
    ) -> Result<String, String> {
        let line = super::super::communication::chat_reason(
            &format!("@{} {}", to.name, text),
            96,
        );
        let mut msg = Message::new(
            &t.room_id,
            self.next_seq(&t.room_id)?,
            AuthorKind::Employee,
            Some(&from.id),
            &line,
        );
        msg.mentions.push(Mention::Employee {
            id: to.id.clone(),
            name: to.name.clone(),
        });
        // Not a final message for the source turn. Typing and stop controls stay live.
        self.insert_message(&msg)?;
        self.touch_room(
            &t.room_id,
            &msg.body.chars().take(40).collect::<String>(),
            true,
        )?;
        Ok(msg.id)
    }
    pub(in crate::core::company) fn begin_consult(
        &self,
        t: &Turn,
        call: &str,
        text: &str,
    ) -> Result<Question, String> {
        if !short(call, 1024) || !public_line(text) {
            return Err("Invalid question".into());
        }
        let tx = self.conn.unchecked_transaction().map_err(db)?;
        let (sender, peer, ordinal) = self.consult_context(t, "ready")?;
        let call_ref = fingerprint(call);
        let valid:bool=tx.query_row("SELECT EXISTS(SELECT 1 FROM work_action_names a JOIN work_dispatches d ON a.turn_id=d.turn_id WHERE a.turn_id=?1 AND a.ref=?2 AND ( (a.name='consult_peer' AND NOT EXISTS(SELECT 1 FROM work_help WHERE turn_id=a.turn_id)) OR (a.name='request_help' AND EXISTS(SELECT 1 FROM work_help WHERE turn_id=a.turn_id AND call_ref=a.ref AND question=?3 AND phase='approved')))) AND NOT EXISTS(SELECT 1 FROM work_events WHERE turn_id=?1 AND ref=?2 AND kind!='start') AND NOT EXISTS(SELECT 1 FROM work_settlements WHERE turn_id=?1)",params![t.id,call_ref,text],|r|r.get(0)).map_err(db)?;
        if !valid {
            return Err("Missing live consultation call".into());
        }
        self.verify_execution_device(t)?;
        self.charge_dispatch(t, "consult", 1)?;
        tx.execute(
            "UPDATE work_help SET phase='consulting' WHERE turn_id=?1 AND phase='approved'",
            [&t.id],
        )
        .map_err(db)?;
        let event = self.post_peer(t, &sender, &peer, text)?;
        if tx.execute("UPDATE work_consults SET phase='asking',turn_id=?1,trigger_id=?2,call_ref=?3,request_id=?4,recorded=?5 WHERE plan_id=?6 AND ordinal=?7 AND phase='ready'",params![t.id,t.trigger_message_id,call_ref,event,now_ms(),t.chain_id,ordinal]).map_err(db)?!=1{return Err("Duplicate consultation".into())}
        let input = json!({"role":peer.role,"name":peer.name,"question":text}).to_string();
        if input.len() > 4096 {
            return Err("Question too large".into());
        }
        tx.commit().map_err(db)?;
        Ok(Question {
            model: peer.model_chain[0].clone(),
            peer: peer.id,
            input,
            event,
            call_ref,
        })
    }
    pub(in crate::core::company) fn answer_consult(
        &self,
        t: &Turn,
        job: &Question,
        raw: &str,
    ) -> Result<String, String> {
        if raw.len() > 2048 {
            return Err("Oversized answer".into());
        }
        let a: Advice = serde_json::from_str(raw).map_err(|_| "Invalid peer answer")?;
        if !public_line(&a.answer) {
            return Err("Invalid peer reply".into());
        }
        let tx = self.conn.unchecked_transaction().map_err(db)?;
        let (sender, peer, _) = self.consult_context(t, "asking")?;
        if peer.id != job.peer {
            return Err("Peer changed".into());
        }
        let id = self.post_peer(t, &peer, &sender, &a.answer)?;
        if tx.execute("UPDATE work_consults SET phase='answered',answer_id=?1 WHERE phase='asking' AND turn_id=?2 AND request_id=?3 AND call_ref=?4 AND NOT EXISTS(SELECT 1 FROM work_events WHERE turn_id=?2 AND ref=?4 AND kind!='start')",params![id,t.id,job.event,job.call_ref]).map_err(db)?!=1{return Err("Stale peer answer".into())}
        tx.commit().map_err(db)?;
        Ok(a.answer)
    }
    pub(in crate::core::company) fn close_consult(
        &self,
        t: &Turn,
        event: &str,
        received: bool,
    ) -> Result<(), String> {
        let tx = self.conn.unchecked_transaction().map_err(db)?;
        tx.execute("UPDATE work_consults SET phase=CASE WHEN phase='asking' THEN 'interrupted' WHEN ?3 THEN 'received' ELSE 'unknown' END WHERE turn_id=?1 AND request_id=?2 AND phase IN ('asking','answered')",params![t.id,event,received]).map_err(db)?;
        tx.execute("UPDATE work_help SET phase=(SELECT phase FROM work_consults WHERE turn_id=?1 AND request_id=?2) WHERE turn_id=?1 AND phase='consulting' AND EXISTS(SELECT 1 FROM work_consults WHERE turn_id=?1 AND request_id=?2)",params![t.id,event]).map_err(db)?;
        tx.commit().map_err(db)
    }
    /// Called only after verification, in the same transaction as the queued receiver.
    pub(super) fn record_transfers(
        &self,
        p: &BoardPlan,
        index: usize,
        to: &Turn,
    ) -> Result<(), String> {
        for &k in &p.plan.nodes[index].after {
            let from = p.turns[k].as_ref().ok_or("Missing predecessor")?;
            let digest = fingerprint(from.output.as_deref().ok_or("Missing candidate")?);
            self.conn.execute("INSERT INTO work_transfers(plan_id,room,rev,source,receiver,sender,target,ordinal,dependency,trigger_id,digest,recorded) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12)",params![p.plan.id,to.room_id,p.rev,from.id,to.id,from.employee_id,to.employee_id,index,k,to.trigger_message_id,digest,now_ms()]).map_err(db)?;
        }
        Ok(())
    }
    pub(super) fn exchanges(&self, room: &str, p: &BoardPlan) -> Result<Vec<Exchange>, String> {
        let mut rows = Vec::new();
        let mut questions=self.conn.prepare("SELECT peer,phase,recorded,ordinal FROM work_consults WHERE plan_id=?1 AND room=?2 AND rev=?3 AND phase!='ready' ORDER BY recorded,ordinal LIMIT 4").map_err(db)?;
        for row in questions
            .query_map(params![p.plan.id, room, p.rev], |r| {
                Ok(Exchange {
                    kind: "consult".into(),
                    source: r.get(3)?,
                    target: r.get(0)?,
                    phase: r.get(1)?,
                    at: r.get(2)?,
                    receiver: None,
                })
            })
            .map_err(db)?
        {
            rows.push(row.map_err(db)?)
        }
        let mut sql=self.conn.prepare("SELECT h.dependency,h.ordinal,h.target,h.recorded FROM work_transfers h JOIN work_nodes s ON s.turn_id=h.source AND s.plan_id=h.plan_id JOIN work_nodes t ON t.turn_id=h.receiver AND t.plan_id=h.plan_id WHERE h.plan_id=?1 AND h.room=?2 AND h.rev=?3 ORDER BY h.recorded,h.ordinal,h.dependency LIMIT 66").map_err(db)?;
        for row in sql
            .query_map(params![p.plan.id, room, p.rev], |r| {
                Ok(Exchange {
                    kind: "transfer".into(),
                    source: r.get(0)?,
                    receiver: Some(r.get(1)?),
                    target: r.get(2)?,
                    phase: "queued".into(),
                    at: r.get(3)?,
                })
            })
            .map_err(db)?
        {
            rows.push(row.map_err(db)?)
        }
        rows.sort_by_key(|row| row.at);
        Ok(rows)
    }
}
