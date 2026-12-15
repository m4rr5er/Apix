//! Share only excerpts explicitly approved in the transfer preview. The
//! transfer history itself is never a source of model input.
use super::*;
use rusqlite::OptionalExtension;

impl CompanyStore {
    fn brief_scope(&self, r: &Room, lead: &Employee, generation: i64) -> Result<String, String> {
        let epoch: i64 = self
            .conn
            .query_row(
                "SELECT COALESCE((SELECT epoch FROM knowledge_epochs WHERE room=?1),0)",
                [&r.id],
                |row| row.get(0),
            )
            .map_err(db)?;
        let data = json!([
            r.id,
            r.project_id,
            r.cwd,
            r.employee_ids,
            epoch,
            generation,
            lead.id,
            self.context_epoch(&lead.id)?,
            lead.model_chain,
            lead.role,
            lead.purpose,
            lead.system_prompt
        ]);
        Ok(Sha256::digest(data.to_string())
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect())
    }

    pub(super) fn brief_preview(
        &self,
        r: &Room,
        lead: &Employee,
        generation: i64,
        plans: &[Value],
    ) -> Result<Option<Value>, String> {
        if plans.is_empty()
            || plans.len() > 32
            || lead.model_chain.first().is_none_or(|m| !m.contains('/'))
            || r.project_id
                .as_deref()
                .map(|id| self.project_enabled(id))
                .transpose()?
                == Some(false)
        {
            return Ok(None);
        }
        let mut grants = vec![];
        for plan in plans {
            let id = plan["id"].as_str().ok_or("Missing task")?;
            let Some(key) = self.brief_contract(&r.id, id)? else {
                continue;
            };
            grants.push(json!({"id":id,"key":key}));
        }
        if grants.is_empty() || grants.len() != plans.len() {
            return Ok(None);
        }
        let scope = self.brief_scope(r, lead, generation)?;
        Ok(Some(json!({"scope":scope,"grants":grants})))
    }

    fn brief_contract(&self, room: &str, id: &str) -> Result<Option<String>, String> {
        let row:Option<(i64,String)>=self.conn.query_row("SELECT rev,plan FROM work_plans WHERE room_id=?1 AND id=?2 AND state IN ('active','paused')",params![room,id],|r|Ok((r.get(0)?,r.get(1)?))).optional().map_err(db)?;
        let Some((rev, raw)) = row else {
            return Ok(None);
        };
        let Ok(plan) = serde_json::from_str::<super::super::work::Plan>(&raw) else {
            return Ok(None);
        };
        if self.knowledge_input(room, &plan).is_err() {
            return Ok(None);
        }
        Ok(Some(
            Sha256::digest(json!([rev, raw]).to_string())
                .iter()
                .map(|b| format!("{b:02x}"))
                .collect(),
        ))
    }

    pub(in crate::core::company) fn add_transfer_brief(
        &self,
        r: &Room,
        lead: &Employee,
        active: &mut [Value],
    ) -> Result<(), String> {
        let team = r.team.as_ref().ok_or("Missing team")?;
        if team.leader != lead.id
            || team.pending != 0
            || r.archived
            || r.project_id
                .as_deref()
                .map(|p| self.project_enabled(p))
                .transpose()?
                == Some(false)
        {
            return Ok(());
        }
        let scope = self.brief_scope(r, lead, team.generation)?;
        let raw:Option<String>=self.conn.query_row("SELECT grants FROM team_briefs WHERE room=?1 AND generation=?2 AND scope=?3 AND length(grants)<=16384",params![r.id,team.generation,scope],|row|row.get(0)).optional().map_err(db)?;
        let Some(raw) = raw else { return Ok(()) };
        let grants: Vec<Value> = serde_json::from_str(&raw).map_err(|_| "Invalid transfer")?;
        for item in active {
            let id = item["id"].as_str().ok_or("Missing task")?;
            let Some(grant) = grants.iter().find(|g| g["id"] == id) else {
                continue;
            };
            let Some(key) = self.brief_contract(&r.id, id)? else {
                continue;
            };
            if grant["key"] != key {
                continue;
            }
            // Re-read counts. The manager never receives outputs, private notes,
            // filenames, tool payloads or shared documents from this projection.
            let brief=self.conn.query_row("SELECT substr(json_extract(p.plan,'$.goal'),1,160),
                length(json_extract(p.plan,'$.goal'))>160,
                (SELECT count(*) FROM work_nodes n JOIN turns t ON t.id=n.turn_id WHERE n.plan_id=p.id AND t.status='done'),
                (SELECT count(*) FROM work_nodes n JOIN turns t ON t.id=n.turn_id WHERE n.plan_id=p.id AND t.status IN ('blocked','failed','aborted'))
                FROM work_plans p WHERE p.room_id=?1 AND p.id=?2 AND p.rev=?3",params![r.id,id,item["version"].as_i64()],|row|Ok(json!({"goalExcerpt":row.get::<_,String>(0)?,"truncated":row.get::<_,bool>(1)?,"replies":row.get::<_,u32>(2)?,"blocked":row.get::<_,u32>(3)?}))).map_err(db)?;
            item["handover"] = brief;
        }
        Ok(())
    }
}
