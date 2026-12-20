//! Tool-free, bounded leader conversations. Never spawn an agent in a workspace.
use super::*;
use super::super::communication::{ensure_owner_mention, normalize_lines, owner_mention};
use crate::core::pihost::PiHostManager;
use std::time::Duration;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Proposal {
    name: String,
    role: String,
    purpose: String,
    persona: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Reply {
    lines: Vec<String>,
    visual: Option<super::super::communication::Visual>,
    draft: Option<Proposal>,
}

impl CompanyStore {
    fn dialogue_input(
        &self,
        room: &Room,
        e: &Employee,
        t: &Turn,
        facts: Vec<String>,
    ) -> Result<String, String> {
        let trigger = self.trigger(&room.id, &t.trigger_message_id)?;
        if !e.leader()
            || e.status == EmployeeStatus::Paused
            || !self
                .get_turn(&t.id)?
                .is_some_and(|turn| turn.status == TurnStatus::Running)
            || self.next_seq(&room.id)? != trigger.seq + 1
            || room.kind != RoomKind::Dm
            || room.archived
            || room.employee_ids != [e.id.clone()]
            || trigger.author_kind != AuthorKind::Owner
            || trigger.image_reader.is_some()
            || self.managed(&t.id)?
            || t.employee_id != e.id
            || t.room_id != room.id
            || trigger.body.len() > 8192
        {
            return Err("Invalid leader conversation".into());
        }
        let recent = self.list_messages(&room.id, Some(trigger.seq), 12)?;
        let prior=recent.iter().filter(|m|m.author_kind!=AuthorKind::System).map(|m|json!({"owner":m.author_kind==AuthorKind::Owner,"text":m.body.chars().take(400).collect::<String>()})).collect::<Vec<_>>();
        let facts = super::super::recall::rank(&trigger.body, facts, 1200, 12);
        let text=json!({"general":e.staff_kind==StaffKind::GeneralLeader,"name":e.name,"role":e.role,"purpose":e.purpose,"style":e.system_prompt,"facts":facts,"recent":prior,"request":trigger.body}).to_string();
        if text.len() > 32768 {
            return Err("Leader input exceeds limit".into());
        }
        Ok(text)
    }
    pub(in crate::core::company) fn publish_dialogue(
        &self,
        room: &Room,
        e: &Employee,
        t: &Turn,
        raw: &str,
    ) -> Result<(), String> {
        if raw.len() > 16384 {
            return Err("Leader reply exceeds limit".into());
        }
        let reply: Reply = serde_json::from_str(raw).map_err(|_| "Invalid leader response")?;
        let mut lines = normalize_lines(&reply.lines, 3, 72);
        if lines.is_empty() {
            lines.push("我在，请继续说。".into());
        }
        let source_for_language = self.trigger(&room.id, &t.trigger_message_id)?;
        let chinese = source_for_language
            .body
            .chars()
            .any(|c| ('\u{4e00}'..='\u{9fff}').contains(&c));
        let mention = owner_mention(room.team.as_ref().and_then(|team| team.address.as_deref()), chinese);
        ensure_owner_mention(&mut lines, &mention);
        let conversation = reply.draft.is_none();
        let body = match super::super::communication::compose(&lines, 3, reply.visual.clone(), conversation) {
            Ok(body) => body,
            Err(_) if conversation && reply.visual.is_some() => {
                super::super::communication::compose(&lines, 3, None, true)?
            }
            Err(error) => return Err(error),
        };
        let tx = self.conn.unchecked_transaction().map_err(db)?;
        let live = self.get_room(&room.id)?.ok_or("Missing room")?;
        let staff = self.get_employee(&e.id)?.ok_or("Missing employee")?;
        let mut turn = self.get_turn(&t.id)?.ok_or("Missing turn")?;
        if !staff.leader()
            || staff.staff_kind != e.staff_kind
            || staff.updated_at != e.updated_at
            || staff.system_prompt != e.system_prompt
            || staff.purpose != e.purpose
            || staff.name != e.name
            || staff.role != e.role
            || staff.model_chain != e.model_chain
            || live.archived
            || live.kind != RoomKind::Dm
            || live.employee_ids != [e.id.clone()]
            || live.updated_at != room.updated_at
            || turn.status != TurnStatus::Running
            || turn.trigger_message_id != t.trigger_message_id
            || turn.employee_id != staff.id
            || turn.room_id != live.id
            || self.managed(&turn.id)?
        {
            return Err("Leader conversation changed".into());
        }
        let source = self.trigger(&live.id, &turn.trigger_message_id)?;
        if source.author_kind != AuthorKind::Owner
            || source.image_reader.is_some()
            || self.next_seq(&room.id)? != source.seq + 1
        {
            return Err("Leader instruction changed".into());
        }
        let mut msg = Message::new(
            &room.id,
            source.seq + 1,
            AuthorKind::Employee,
            Some(&e.id),
            &body,
        );
        msg.turn_id = Some(t.id.clone());
        if let Some(p) = reply.draft {
            if staff.staff_kind != StaffKind::GeneralLeader {
                return Err("Only the general leader can draft roles".into());
            }
            let draft = LeaderDraft {
                name: p.name,
                role: p.role,
                purpose: p.purpose,
                persona: p.persona,
                models: e.model_chain.iter().take(4).cloned().collect(),
            };
            draft.validate()?;
            tx.execute("INSERT INTO leader_cards(message,source,room,revision,draft,state) VALUES(?1,?2,?3,?4,?5,'draft')",params![msg.id,source.id,room.id,uuid::Uuid::new_v4().to_string(),serde_json::to_string(&draft).map_err(db)?]).map_err(db)?;
        }
        let now = now_ms();
        turn.status = TurnStatus::Done;
        turn.ended_at = Some(now);
        turn.duration_ms = turn.started_at.map(|s| now.saturating_sub(s));
        turn.output = Some(body);
        self.update_turn(&turn)?;
        self.insert_message(&msg)?;
        self.touch_room(
            &room.id,
            &msg.body.chars().take(40).collect::<String>(),
            true,
        )?;
        tx.commit().map_err(db)
    }
}

impl CompanyService {
    pub(in crate::core::company) async fn leader_dialogue(
        &self,
        host: &PiHostManager,
        room: &Room,
        e: &Employee,
        t: &Turn,
        facts: Vec<String>,
    ) -> Result<(), String> {
        let model = e
            .model_chain
            .first()
            .filter(|s| s.contains('/'))
            .ok_or("请先在员工名册为项目负责人配置模型链")?;
        let text = self.lock().dialogue_input(room, e, t, facts)?;
        let result = self.metered_call(host, &t.room_id, Some(t), &e.id, "leader",
                json!({"cmd":"company_leader_chat","text":text,"model":model}),
                Duration::from_secs(45),
            )
            .await?;
        self.lock().publish_dialogue(
            room,
            e,
            t,
            result["text"]
                .as_str()
                .ok_or("Leader response unavailable")?,
        )?;
        self.emit(json!({"kind":"messages","roomId":room.id}));
        Ok(())
    }
}
