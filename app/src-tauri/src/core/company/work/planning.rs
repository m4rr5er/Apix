//! Isolated planning requests. Only the user can turn a proposal into a live plan.
use super::*;
use crate::core::pihost::PiHostManager;
use std::time::Duration;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Proposal {
    criteria: String,
    nodes: Vec<Node>,
}

impl CompanyStore {
    fn planning_input(&self, room: &str, goal: &str, criteria: &str, planner: &str) -> Result<(String, Option<String>), String> {
        let r = self.get_room(room)?.filter(|r| !r.archived).ok_or("Room unavailable")?;
        if !short(goal, 4096)
            || criteria.len() > 2048
            || !r.employee_ids.iter().any(|id| id == planner)
            || planner == HR_EMPLOYEE_ID
        {
            return Err("Invalid planning scope".into());
        }
        let mut people = vec![];
        for id in &r.employee_ids {
            if id == HR_EMPLOYEE_ID {
                continue;
            }
            let Some(e) = self.get_employee(id)? else { continue };
            if !e.executor(){continue;}
            people.push(json!({"owner":id,"name":e.name,"role":e.role,"skills":e.skills.iter().take(12).collect::<Vec<_>>()}));
        }
        let owner = self.get_employee(planner)?.filter(|e|e.executor()).ok_or("Planner unavailable")?;
        let input = json!({"goal":goal,"criteria":criteria,"people":people}).to_string();
        if input.len() > 24576 {
            return Err("Planning input too large".into());
        }
        Ok((input, owner.model_chain.first().cloned()))
    }
    fn proposal(&self, room: &str, mut draft: Plan, raw: &str) -> Result<Plan, String> {
        if raw.len() > 24576 {
            return Err("Plan exceeds budget".into());
        }
        let output: Proposal = serde_json::from_str(raw).map_err(|_| "Invalid planning response")?;
        if draft.criteria.trim().is_empty() {
            draft.criteria = output.criteria;
        }
        // The model cannot retarget owner-selected file checks to new steps.
        if !draft.quality_checks.is_empty() && draft.nodes != output.nodes {
            return Err("Review file checks before replacing steps".into());
        }
        draft.nodes = output.nodes;
        self.validate_plan(room, &draft)?;
        Ok(draft)
    }
}
impl CompanyService {
    /// The roster is reconstructed on the host. No chat history, files, images,
    /// personal memories, credentials or executable tools enter this request.
    pub async fn suggest_plan(&self, host: &PiHostManager, room: &str, draft: Plan, planner: &str) -> Result<Plan, String> {
        let (text, model) = self.lock().planning_input(room, &draft.goal, &draft.criteria, planner)?;
        let response = self.metered_call(host, room, None, planner, "planning",
                json!({"cmd":"company_plan_preview","text":text,"model":model}),
                Duration::from_secs(45),
            )
            .await?;
        let output = response["text"].as_str().ok_or("Planning model unavailable")?;
        let store = self.lock();
        if store.planning_input(room, &draft.goal, &draft.criteria, planner)? != (text, model) {
            return Err("Planning context changed".into());
        }
        store.proposal(room, draft, output)
    }
    pub fn attempt_evidence(&self, room: &str, turn: &str) -> Result<serde_json::Value, String> {
        let s = self.lock();
        let t = s.get_turn(turn)?.filter(|t| t.room_id == room).ok_or("Attempt unavailable")?;
        let latest = s.verified_checkpoint(&t)?;
        let (started,completed,failed):(i64,i64,i64)=s.conn.query_row("SELECT count(*) FILTER(WHERE kind='start'), count(*) FILTER(WHERE kind IN ('end','failed')), count(*) FILTER(WHERE kind='failed') FROM work_events WHERE turn_id=?1",[turn],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?))).map_err(db)?;
        let recovery = s.rebuild_preview(&t).ok();
        Ok(
            json!({"latest":latest,"started":started,"completed":completed,"failed":failed,"actions":s.action_log(turn)?,"recovery":recovery}),
        )
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn suggestion_is_inert_and_cannot_change_owner_intent() {
        let s = super::super::super::work_tests::fixture();
        let draft =
            || serde_json::from_value(json!({"id":"q","kind":"main","goal":"original","criteria":"retain","nodes":[]})).unwrap();
        let raw = |id: &str| json!({"criteria":"ignored","nodes":[{"title":"do","owner":id,"after":[]}]}).to_string();
        let p = s.proposal("r", draft(), &raw("chen")).unwrap();
        assert_eq!(p.criteria, "retain");
        assert_eq!(p.goal, "original");
        assert!(s.proposal("r", draft(), &raw("lin")).is_err());
        assert!(s.proposal("r", draft(), &raw("builtin-hr")).is_err());
        assert!(s.planning_input("r", "foo", "", "lin").is_err());
        assert!(s.active_turns("r").unwrap().is_empty());
        assert!(s.plans("r").unwrap().is_empty());
    }
}
