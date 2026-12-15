//! Group intake is an employee turn with no tools. Only an approved proposal
//! can create a managed plan. Text, including model-produced @s, never queues work.
use super::*;
use crate::core::pihost::PiHostManager;
use rusqlite::OptionalExtension;
use serde_json::Value;
use std::time::Duration;
mod routes;
#[cfg(test)]
mod tests;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Decision {
    #[serde(default)]
    assistance: Vec<HelpSuggestion>,
    #[serde(default, rename="independentReview")]
    independent_review: bool,
    intent: String,
    lines: Vec<String>,
    visual: Option<super::super::communication::Visual>,
    #[serde(default)]
    criteria: String,
    #[serde(default)]
    delivery: String,
    #[serde(default)]
    nodes: Vec<Node>,
    #[serde(default)]
    target: String,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct HelpSuggestion {
    node: usize,
    employee: String,
    reason: String,
}
impl CompanyStore {
    // Suggestions are deliberately outside the executable plan. The model never
    // supplies approval or selects a provider. Stale or invalid hints are omitted.
    fn help_options(
        &self,
        room: &str,
        plan: &Plan,
        items: Vec<HelpSuggestion>,
    ) -> Result<Vec<HelpSuggestion>, String> {
        let mut used = std::collections::HashSet::new();
        let mut out = Vec::new();
        let r = self.get_room(room)?.ok_or("Missing room")?;
        for hint in items.into_iter().take(4) {
            let Some(node) = plan.nodes.get(hint.node) else {
                continue;
            };
            if plan.is_reviewer(&hint.employee) || plan.is_reviewer(&node.owner)
                || node.owner == hint.employee
                || !r.employee_ids.contains(&hint.employee)
                || !short(&hint.reason, 360)
                || hint.reason.chars().any(char::is_control)
            {
                continue;
            }
            let Some(e) = self.get_employee(&hint.employee)? else {
                continue;
            };
            if !e.executor()
                || e.status != EmployeeStatus::Idle
                || !e.model_chain.first().is_some_and(|id| id.contains('/'))
            {
                continue;
            }
            let occupied:bool=self.conn.query_row("SELECT EXISTS(SELECT 1 FROM turns WHERE employee_id=?1 AND status='running') OR EXISTS(SELECT 1 FROM work_consults WHERE peer=?1 AND phase IN ('asking','answered'))",[&e.id],|row|row.get(0)).map_err(db)?;
            if !occupied && used.insert(hint.node) {
                out.push(hint);
            }
        }
        Ok(out)
    }
    pub(in crate::core::company) fn fail_intake(
        &self,
        t: &Turn,
        error: &str,
    ) -> Result<(), String> {
        let tx = self.conn.unchecked_transaction().map_err(db)?;
        let Some(mut current) = self
            .get_turn(&t.id)?
            .filter(|x| x.reason == TurnReason::Leader && x.status == TurnStatus::Running)
        else {
            return Ok(());
        };
        current.status = TurnStatus::Failed;
        current.error = Some(error.to_owned());
        current.ended_at = Some(now_ms());
        self.update_turn(&current)?;
        let room = &current.room_id;
        let seq = self.next_seq(room)?;
        if self.trigger(room, &current.trigger_message_id)?.seq + 1 == seq {
            let notice = format!("规划未完成，没有派工：{error}");
            self.insert_message(&Message::new(room, seq, AuthorKind::System, None, &notice))?;
            self.touch_room(room, &notice.chars().take(40).collect::<String>(), true)?;
        }
        tx.commit().map_err(db)
    }
    fn intake_context(&self, t: &Turn) -> Result<(String, String, String), String> {
        let room = &t.room_id;
        let live = self.get_turn(&t.id)?.ok_or("Missing turn")?;
        let r = self.get_room(room)?.ok_or("Missing room")?;
        let team = r.team.as_ref().ok_or("Missing lead")?;
        if live.reason != TurnReason::Leader
            || live.status != TurnStatus::Running
            || live.room_id != *room
            || live.trigger_message_id != t.trigger_message_id
            || live.employee_id != team.leader
            || t.employee_id != team.leader
            || self.managed(&t.id)?
        {
            return Err("负责人或需求已变化，请重新发送".into());
        }
        let lead = self.manager(&team.leader)?;
        let model = lead
            .model_chain
            .first()
            .filter(|m| m.contains('/'))
            .ok_or("请先在员工名册为项目负责人配置模型链")?
            .clone();
        let (goal,scope):(String,String)=self.conn.query_row("SELECT goal,scope FROM group_intake WHERE room=?1 AND message=?2 AND generation=?3 AND route='leader' AND reply IS NULL",params![room,t.trigger_message_id,team.generation],|r|Ok((r.get(0)?,r.get(1)?))).map_err(db)?;
        let (current, people) = self.lead_scope(room)?;
        if current != scope {
            return Err("负责人或需求已变化，请重新发送".into());
        }
        // Historical text is excluded unless the owner explicitly shared an excerpt.
        let mut stmt = self
            .conn
            .prepare(
                "SELECT id,rev,state,json_extract(plan,'$.kind') FROM work_plans
             WHERE room_id=?1 AND state IN ('active','paused') ORDER BY created DESC,id LIMIT 32",
            )
            .map_err(db)?;
        let mut active = stmt
            .query_map([room], |row| {
                Ok(json!({
                    "id":row.get::<_,String>(0)?, "version":row.get::<_,i64>(1)?,
                    "state":row.get::<_,String>(2)?, "kind":row.get::<_,String>(3)?
                }))
            })
            .map_err(db)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(db)?;
        let question:Option<String>=self.conn.query_row("SELECT m.body FROM group_intake i JOIN messages m ON m.id=i.reply JOIN messages source ON source.room_id=m.room_id AND source.seq=m.seq+1 WHERE source.id=?1 AND i.room=?2 AND i.generation=?3 AND json_extract(i.card,'$.kind')='ask'",params![t.trigger_message_id,room,team.generation],|row|row.get(0)).optional().map_err(db)?;
        self.add_transfer_brief(&r,&lead,&mut active)?;
        let render=|active:&[Value]| json!({"request":goal,"previousQuestion":question,"manager":{"role":lead.role,"scope":lead.purpose,"style":lead.system_prompt.chars().take(1200).collect::<String>()},"people":people,"active":active}).to_string();
        let mut text=render(&active);
        if text.len()>24576 {
            // Optional context must never crowd out current instructions.
            for item in &mut active {if let Some(obj)=item.as_object_mut(){obj.remove("handover");}}
            text=render(&active);
        }
        if text.len() > 24576 {
            return Err("需求过长，请缩小范围".into());
        }
        Ok((goal, model, text))
    }
    fn publish_decision(&self, t: &Turn, input: &str, raw: &str) -> Result<(), String> {
        if raw.len() > 24576 {
            return Err("Invalid response size".into());
        }
        let d: Decision =
            serde_json::from_str(raw).map_err(|_| "负责人未返回有效建议，没有派工")?;
        let mut body =
            super::super::communication::compose(&d.lines, 3, d.visual, d.intent == "chat")?;
        let tx = self.conn.unchecked_transaction().map_err(db)?;
        let (goal, _, current) = self.intake_context(t)?;
        if current != input {
            return Err("需求已变化，请重新核对".into());
        }
        let room = &t.room_id;
        if d.independent_review && !matches!(d.intent.as_str(), "main" | "quick") {
            return Err("Invalid review proposal".into());
        }
        let mut card = match d.intent.as_str() {
            "chat" | "ask" if d.nodes.is_empty() && d.target.is_empty() => json!({"kind":d.intent}),
            "revise" if d.nodes.is_empty() && !d.target.is_empty() => {
                let item = self.plan_row(room, &d.target)?;
                if !matches!(item.state.as_str(), "paused" | "active") {
                    return Err("Task has changed".into());
                }
                json!({"kind":"revise","id":d.target,"rev":item.rev,"change":goal})
            }
            "main" | "quick" if d.target.is_empty() => {
                if d.intent == "main" && self.has_main(room)? {
                    body = "已有主线任务。\n\n要修改原任务，还是另外插一项短单？".into();
                    json!({"kind":"ask"})
                } else {
                    let plan:Plan=serde_json::from_value(json!({"id":Uuid::new_v4().to_string(),"kind":d.intent,"goal":goal,"criteria":d.criteria,"delivery_owner":d.delivery,"independent_review":d.independent_review,"nodes":d.nodes})).map_err(|_|"Invalid proposal")?;
                    self.validate_plan(room, &plan)?;
                    self.check_chat_reviewer(room, &plan)?;
                    // Joint requests are not permission to silently drop a named participant.
                    let source = self.trigger(room, &t.trigger_message_id)?;
                    if source.mentions.iter().any(|m| matches!(m,Mention::Employee{id,..} if id!=&t.employee_id && !plan.nodes.iter().any(|n|&n.owner==id))) {
                        return Err("请核对被点名的成员，本次没有派工".into());
                    }
                    self.check_lead(room, &self.lead_scope(room)?.0, &plan.nodes)?;
                    let assistance = self.help_options(room, &plan, d.assistance)?;
                    json!({"kind":"plan","plan":plan,"assistance":assistance})
                }
            }
            _ => return Err("负责人未返回有效建议，没有派工".into()),
        };
        let mut msg = Message::new(
            room,
            self.next_seq(room)?,
            AuthorKind::Employee,
            Some(&t.employee_id),
            &body,
        );
        msg.turn_id = Some(t.id.clone());
        let mut done = t.clone();
        done.status = TurnStatus::Done;
        done.ended_at = Some(now_ms());
        done.duration_ms = done.started_at.map(|s| now_ms().saturating_sub(s));
        done.output = Some(body.clone());
        self.update_turn(&done)?;
        self.insert_message(&msg)?;
        self.touch_room(room, &body.chars().take(40).collect::<String>(), true)?;
        let scope = self.lead_scope(room)?.0;
        card["scope"] = json!(format!("chat:{}", msg.id));
        if tx.execute("UPDATE group_intake SET reply=?1,card=?2,scope=?3 WHERE room=?4 AND message=?5 AND reply IS NULL",params![msg.id,card.to_string(),scope,room,t.trigger_message_id]).map_err(db)?!=1{return Err("Duplicate proposal".into())}
        tx.commit().map_err(db)
    }
    fn has_main(&self, room: &str) -> Result<bool, String> {
        self.conn.query_row("SELECT EXISTS(SELECT 1 FROM work_plans WHERE room_id=?1 AND state IN ('active','paused') AND json_extract(plan,'$.kind')='main')",[room],|r|r.get(0)).map_err(db)
    }
    pub(in crate::core::company) fn intake_card(
        &self,
        room: &str,
        reply: &str,
    ) -> Result<Option<Value>, String> {
        let row: Option<(String, String)> = self
            .conn
            .query_row(
                "SELECT card,scope FROM group_intake WHERE reply=?1 AND room=?2 AND card IS NOT NULL",
                params![reply, room],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
            .map_err(db)?;
        let Some((raw, scope)) = row else {
            return Ok(None);
        };
        let mut card: Value = serde_json::from_str(&raw).map_err(|_| "Bad proposal")?;
        if !matches!(card["kind"].as_str(), Some("plan" | "revise")) {
            return Ok(None);
        }
        if !self.lead_scope(room).is_ok_and(|(key, _)| key == scope) {
            card["stale"] = json!(true)
        }
        Ok(Some(card))
    }
    fn current_card(&self, room: &str, token: &str) -> Result<Value, String> {
        let id = token.strip_prefix("chat:").ok_or("Invalid proposal")?;
        self.intake_card(room, id)?
            .filter(|c| c["stale"] != true && c["scope"] == token)
            .ok_or_else(|| "群聊或成员状态已变化，请重新规划".into())
    }
    fn check_chat_reviewer(&self,room:&str,plan:&Plan)->Result<(),String>{
        if plan.independent_review {
            let reviewer = plan.nodes.last().ok_or("Missing reviewer")?;
            if !self.lead_scope(room)?.1.iter().any(|e|e["owner"]==reviewer.owner && e["canReview"]==true){
                return Err("请先为独立复核人配置模型".into());
            }
        }
        Ok(())
    }
    pub(super) fn consume_proposal(&self, room: &str, token: &str, p: &Plan) -> Result<(), String> {
        let card = self.current_card(room, token)?;
        if card["kind"] != "plan"
            || card["plan"]["id"] != p.id
            || card["plan"]["kind"] != p.kind
            || (card["plan"]["independent_review"] == true && !p.independent_review)
            || p.delivery_owner.is_none()
        {
            return Err("Invalid proposal identity".into());
        }
        let scope = self.lead_scope(room)?.0;
        self.check_lead(room, &scope, &p.nodes)?;
        self.check_chat_reviewer(room,p)?;
        let n=self.conn.execute("UPDATE group_intake SET card=json_set(card,'$.kind','approved') WHERE room=?1 AND reply=?2 AND json_extract(card,'$.kind')='plan'",params![room,&token[5..]]).map_err(db)?;
        if n != 1 {
            return Err("Duplicate approval".into());
        }
        Ok(())
    }
    pub(super) fn check_chat_plan(
        &self,
        room: &str,
        token: &str,
        plan: &Plan,
    ) -> Result<(), String> {
        if plan.kind == "main" && self.has_main(room)? {
            return Err("已有主线任务，请先核对任务面板".into());
        }
        self.current_card(room, token)?;
        Ok(())
    }
}
impl CompanyService {
    pub(in crate::core::company) async fn coordinate_group(
        &self,
        host: &PiHostManager,
        t: &Turn,
    ) -> Result<(), String> {
        let (_, model, text) = self.lock().intake_context(t)?;
        let response = self.metered_call(host, &t.room_id, Some(t), &t.employee_id, "intake",
                json!({"cmd":"company_group_intake","text":text,"model":model}),
                Duration::from_secs(45),
            )
            .await?;
        self.lock().publish_decision(
            t,
            &text,
            response["text"]
                .as_str()
                .ok_or("负责人未返回有效建议，没有派工")?,
        )?;
        self.emit(json!({"kind":"messages","roomId":t.room_id}));
        Ok(())
    }
    pub fn discard_proposal(&self, room: &str, token: &str) -> Result<(), String> {
        {
            let store = self.lock();
            let tx = store.conn.unchecked_transaction().map_err(db)?;
            store.current_card(room, token)?;
            let changed = tx
                .execute(
                    "UPDATE group_intake SET card=NULL WHERE room=?1 AND reply=?2",
                    params![room, &token[5..]],
                )
                .map_err(db)?;
            if changed != 1 {
                return Err("此建议已失效".into());
            }
            tx.commit().map_err(db)?;
        }
        self.emit(json!({"kind":"messages","roomId":room}));
        Ok(())
    }
    pub async fn revise_from_chat(
        self: &Arc<Self>,
        room: &str,
        token: &str,
        rev: i64,
        plan: Plan,
        interrupt: bool,
    ) -> Result<(), String> {
        let old = {
            let s = self.lock();
            let c = s.current_card(room, token)?;
            if c["kind"] != "revise" || c["id"] != plan.id || c["rev"] != rev {
                return Err("Task changed".into());
            }
            if !interrupt {
                self.ensure_not_draining(&s, room, &plan.id)?;
            }
            s.amend_plan(room, rev, plan, interrupt)?
        };
        self.emit(json!({"kind":"messages","roomId":room}));
        for t in old {
            self.abort_replaced_attempt(&t).await;
        }
        if !interrupt {
            self.pump(room.to_owned());
        }
        Ok(())
    }
}
