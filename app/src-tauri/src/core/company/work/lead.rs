//! Only the appointed manager may supply a planning model. No tool session.
//! Only a separate owner confirmation can move a draft into the work queue.
use super::*;
use crate::core::pihost::PiHostManager;
use std::time::Duration;
#[cfg(test)]
mod tests;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Advice {
    understanding: String,
    questions: Vec<String>,
    criteria: String,
    nodes: Vec<Node>,
}

#[derive(Serialize)]
pub struct Brief {
    understanding: String,
    questions: Vec<String>,
    plan: Option<Plan>,
    scope: String,
}

impl CompanyStore {
    // Compute the authority snapshot locally. Neither paths, room history nor
    // memory, tools or staff prompts are part of the model input.
    pub(super) fn lead_scope(
        &self,
        room: &str,
    ) -> Result<(String, Vec<serde_json::Value>), String> {
        let r = self
            .get_room(room)?
            .filter(|r| !r.archived && r.kind == RoomKind::Group)
            .ok_or("Group unavailable")?;
        if r.employee_ids.len() > 128
            || r.employee_ids.len() < 2
            || r.employee_ids.iter().any(|id| id == HR_EMPLOYEE_ID)
        {
            return Err("Group unavailable".into());
        }
        let team = r
            .team
            .as_ref()
            .filter(|t| t.pending == 0)
            .ok_or("请先核对群聊负责人")?;
        let leader = self.manager(&team.leader)?;
        let mut roster = Vec::new();
        let mut versions = Vec::new();
        for id in &r.employee_ids {
            let e = self.get_employee(id)?.ok_or("Member unavailable")?;
            if !e.executor() || e.status == EmployeeStatus::Paused {
                continue;
            }
            let (queued,running):(i64,bool)=self.conn.query_row("SELECT count(*) FILTER(WHERE status='queued'), count(*) FILTER(WHERE status='running')>0 FROM turns WHERE employee_id=?1 AND status IN ('running','queued')",[id],|row|Ok((row.get(0)?,row.get(1)?))).map_err(db)?;
            roster.push(json!({"owner":id,"name":e.name,"role":e.role,"skills":e.skills.iter().take(12).collect::<Vec<_>>(),"queued":queued,"running":running,"canReview":e.model_chain.first().is_some_and(|key|key.split_once('/').is_some_and(|(p,m)|!p.is_empty()&&!m.is_empty())),"canAdvise":e.status==EmployeeStatus::Idle && !running && e.model_chain.first().is_some_and(|key|key.contains('/'))}));
            versions.push(json!([id, e.updated_at, e.model_chain]));
        }
        if roster.is_empty() {
            return Err("No available team members".into());
        }
        let scope = ledger::fingerprint(
            &json!([
                room,
                r.project_id,
                r.cwd,
                r.employee_ids,
                team.generation,
                leader.id,
                self.context_epoch(&leader.id)?,
                leader.role,
                leader.purpose,
                leader.system_prompt,
                leader.model_chain,
                versions,
                roster,
                self.next_seq(room)?,
                self.conn.query_row("SELECT json_group_array(json_array(id,rev,state)) FROM (SELECT id,rev,state FROM work_plans WHERE room_id=?1 AND state IN ('active','paused') ORDER BY id)",[room],|r|r.get::<_,String>(0)).map_err(db)?,
                self.conn
                    .query_row(
                        "SELECT COALESCE((SELECT epoch FROM knowledge_epochs WHERE room=?1),0)",
                        [room],
                        |r| r.get::<_, i64>(0)
                    )
                    .map_err(db)?
            ])
            .to_string(),
        );
        Ok((scope, roster))
    }
    fn lead_model(&self, room: &str, model: &str) -> Result<(), String> {
        if short(model, 512) && model.contains('/') {
            let r = self.get_room(room)?.ok_or("Group unavailable")?;
            let team = r
                .team
                .filter(|t| t.pending == 0)
                .ok_or("请先核对群聊负责人")?;
            if self
                .manager(&team.leader)?
                .model_chain
                .iter()
                .any(|key| key == model)
            {
                return Ok(());
            }
        }
        Err("Invalid planning model".into())
    }
    pub(super) fn create_reviewed(
        &self,
        room: &str,
        plan: Plan,
        scope: &str,
    ) -> Result<(), String> {
        if scope.starts_with("chat:") {
            self.check_chat_plan(room, scope, &plan)?;
            return self.create_plan_from(room, plan, Some(scope));
        }
        self.check_lead(room, scope, &plan.nodes)?;
        let existing:bool=self.conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM work_plans WHERE room_id=?1 AND state IN ('active','paused') AND json_extract(plan,'$.kind')='main')",
            [room],|row|row.get(0)).map_err(db)?;
        if plan.kind != "main" || existing {
            return Err("已有主线任务，请先核对任务面板".into());
        }
        self.create_plan(room, plan)
    }
    fn lead_input(&self, room: &str, goal: &str) -> Result<(String, String), String> {
        if !short(goal, 4096) {
            return Err("Invalid goal".into());
        }
        let (scope, people) = self.lead_scope(room)?;
        let team = self
            .get_room(room)?
            .and_then(|r| r.team)
            .ok_or("Missing management binding")?;
        let lead = self.manager(&team.leader)?;
        let text =
            json!({"goal":goal,"people":people,"manager":{"role":lead.role,"scope":lead.purpose}})
                .to_string();
        if text.len() > 24576 {
            return Err("Planning input too large".into());
        }
        Ok((scope, text))
    }
    pub(super) fn check_lead(&self, room: &str, scope: &str, nodes: &[Node]) -> Result<(), String> {
        let (current, people) = self.lead_scope(room)?;
        let leader = self
            .get_room(room)?
            .and_then(|r| r.team)
            .map(|team| team.leader);
        if current != scope
            || nodes.iter().enumerate().any(|(i, n)| {
                !people.iter().any(|e| e["owner"] == n.owner)
                    && !(i + 1 == nodes.len() && Some(&n.owner) == leader.as_ref())
            })
        {
            return Err("群聊或成员状态已变化，请重新规划".into());
        }
        Ok(())
    }
    fn lead_result(
        &self,
        room: &str,
        scope: String,
        goal: String,
        raw: &str,
    ) -> Result<Brief, String> {
        if raw.len() > 24576 {
            return Err("Oversized planning response".into());
        }
        let Advice {
            understanding,
            questions,
            criteria,
            nodes,
        } = serde_json::from_str(raw).map_err(|_| "Invalid planning response")?;
        if !short(&understanding, 2048)
            || questions.len() > 3
            || questions.iter().any(|q| !short(q, 1024))
        {
            return Err("Invalid brief".into());
        }
        self.check_lead(room, &scope, &nodes)?;
        let plan = if questions.is_empty() {
            let plan:Plan=serde_json::from_value(json!({"id":Uuid::new_v4().to_string(),"kind":"main","goal":goal,"criteria":criteria,"nodes":nodes})).map_err(|_|"Invalid plan")?;
            self.validate_plan(room, &plan)?;
            Some(plan)
        } else {
            // Never turn questions into executable work, even for mixed output.
            None
        };
        Ok(Brief {
            understanding,
            questions,
            plan,
            scope,
        })
    }
}
impl CompanyService {
    pub async fn lead_preview(
        &self,
        host: &PiHostManager,
        room: &str,
        goal: String,
        model: String,
    ) -> Result<Brief, String> {
        let ((scope, text), leader) = {
            let store = self.lock();
            store.lead_model(room, &model)?;
            let leader = store.get_room(room)?.and_then(|r| r.team).ok_or("Group unavailable")?.leader;
            (store.lead_input(room, &goal)?, leader)
        };
        let response = self.metered_call(host, room, None, &leader, "planning",
                json!({"cmd":"company_plan_preview","lead":true,"text":text,"model":model}),
                Duration::from_secs(45),
            )
            .await?;
        let output = response["text"].as_str().ok_or("Planning unavailable")?;
        self.lock().lead_result(room, scope, goal, output)
    }
    pub fn start_reviewed(
        self: &Arc<Self>,
        room: &str,
        plan: Plan,
        scope: &str,
    ) -> Result<(), String> {
        {
            let store = self.lock();
            store.create_reviewed(room, plan, scope)?;
        }
        self.emit(json!({"kind":"messages","roomId":room}));
        self.pump(room.to_owned());
        Ok(())
    }
}
