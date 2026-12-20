//! A manager is not an execution member. Never expand an existing chat audience,
//! project grant or queued draft just because the management binding changed.
mod brief;
use super::{service::CreateRoomInput, store::now_ms, types::*, CompanyService, CompanyStore};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use unicode_segmentation::UnicodeSegmentation;
fn db(e: rusqlite::Error) -> String {
    e.to_string()
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct Team {
    pub leader: String,
    pub generation: i64,
    pub address: Option<String>,
    pub revision: i64,
    pub legacy: i64,
    pub pending: i64,
}

pub(super) fn migrate(tx: &Connection) -> Result<(), String> {
    tx.execute_batch(
        "CREATE TABLE room_teams(
 room TEXT PRIMARY KEY, leader TEXT NOT NULL, generation INTEGER NOT NULL DEFAULT 1,
 address TEXT, revision INTEGER NOT NULL DEFAULT 1, legacy INTEGER NOT NULL DEFAULT 0,
 pending INTEGER NOT NULL DEFAULT 0);
 CREATE INDEX room_manager ON room_teams(leader);
 CREATE TABLE team_transfers(room TEXT NOT NULL,generation INTEGER NOT NULL,
 previous TEXT NOT NULL, leader TEXT NOT NULL, summary TEXT NOT NULL, recorded INTEGER NOT NULL,
 PRIMARY KEY(room,generation));
 CREATE TABLE message_addresses(message TEXT PRIMARY KEY,address TEXT NOT NULL);
 CREATE TRIGGER room_address AFTER INSERT ON messages WHEN NEW.author_kind='employee' BEGIN
 INSERT INTO message_addresses SELECT NEW.id,address FROM room_teams
 WHERE room=NEW.room_id AND address IS NOT NULL; END;",
    )
    .map_err(db)?;
    // A previously active room requires an explicit review. Never wake, approve or
    // replay an attempt as a side effect of migration or unarchiving.
    tx.execute("INSERT INTO room_teams(room,leader,legacy,pending)
 SELECT r.id,?1,1,(r.archived=1 OR EXISTS(SELECT 1 FROM turns t WHERE t.room_id=r.id AND t.status IN ('running','queued'))
 OR EXISTS(SELECT 1 FROM work_directories d WHERE d.room_id=r.id AND d.phase IN ('live','held'))
 OR EXISTS(SELECT 1 FROM work_plans p WHERE p.room_id=r.id AND p.state IN ('active','paused'))
 OR EXISTS(SELECT 1 FROM work_dispatches x JOIN turns t ON t.id=x.turn_id LEFT JOIN work_settlements z ON z.turn_id=x.turn_id LEFT JOIN work_directories d ON d.turn_id=x.turn_id WHERE t.room_id=r.id AND z.turn_id IS NULL AND COALESCE(d.phase,'')!='reviewed'))
 FROM rooms r WHERE kind='group' AND json_valid(employee_ids) AND NOT EXISTS(SELECT 1 FROM json_each(employee_ids) WHERE value=?2)",[LEADER_ID,HR_EMPLOYEE_ID]).map_err(db)?;
    tx.pragma_update(None, "user_version", 3).map_err(db)
}

fn readdress_preview(text: &str, old: Option<&str>, new: Option<&str>, reserved: &[String]) -> String {
    let chinese = text
        .chars()
        .any(|c| ('\u{4e00}'..='\u{9fff}').contains(&c));
    let next = new
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| if chinese { "老板".into() } else { "Boss".into() });
    let mut names: Vec<String> = Vec::new();
    if let Some(old) = old.map(str::trim).filter(|value| !value.is_empty()) {
        names.push(old.to_string());
    }
    for name in ["老板", "Boss"] {
        if !names.iter().any(|existing| existing == name) {
            names.push(name.to_string());
        }
    }
    for name in &names {
        if let Some(rest) = text.strip_prefix(&format!("@{}", name)) {
            if rest
                .chars()
                .next()
                .is_none_or(|c| c.is_whitespace() || "，,：:！!。.".contains(c))
            {
                return format!("@{}{}", next, rest);
            }
        }
    }
    for name in &names {
        if let Some(rest) = text.strip_prefix(name) {
            if rest.chars().next().is_some_and(|c| "，,：:".contains(c)) {
                return format!("{}{}", next, rest);
            }
        }
    }
    // Legacy previews may predate the address snapshot; only rewrite a leading
    // @mention when it is not a known member/leader name.
    if let Some(rest) = text.strip_prefix('@') {
        let end = rest
            .find(|c: char| c.is_whitespace() || "，,：:！!。.".contains(c))
            .unwrap_or(rest.len());
        let token = &rest[..end];
        if !token.is_empty() && !reserved.iter().any(|name| name == token) {
            return format!("@{}{}", next, &rest[end..]);
        }
    }
    text.to_string()
}

pub(super) fn address(raw: &str) -> Result<Option<String>, String> {
    let value = raw.trim();
    if raw.len() > 256
        || value.len() > 128
        || value.graphemes(true).count() > 24
        || raw.chars().any(|c| {
            !(c.is_alphanumeric()
                || matches!(
                    c,
                    ' ' | '\u{3000}' | '-' | '·' | '\'' | '’' | '.' | '\u{300}'..='\u{36f}'
                ))
                || matches!(c, '\u{115f}' | '\u{1160}' | '\u{3164}' | '\u{ffa0}')
        })
        || (!value.is_empty() && !value.chars().any(char::is_alphanumeric))
    {
        return Err("称呼请使用 1 至 24 个可见文字或数字".into());
    }
    Ok((!value.is_empty()).then(|| value.to_owned()))
}

impl Room {
    pub fn audience(&self)->Value {
        match &self.team {
            Some(t)=>json!([self.project_id,self.employee_ids,t.leader,t.generation]),
            None=>json!([self.project_id,self.employee_ids]),
        }
    }
    pub(super) fn check_team_ready(&self) -> Result<(), String> {
        if self.team.as_ref().is_some_and(|t| t.pending != 0)
            || (self.kind == RoomKind::Group
                && self.employee_ids.len() > 1
                && self.employee_ids.iter().any(|s| s == HR_EMPLOYEE_ID))
        {
            return Err("请先核对群聊负责人".into());
        }
        Ok(())
    }
}
impl CompanyStore {
    pub(super) fn manager(&self, id: &str) -> Result<Employee, String> {
        self.get_employee(id)?
            .filter(|e| e.leader() && e.status != EmployeeStatus::Paused)
            .ok_or_else(|| "项目负责人不可用，请重新选择".into())
    }
    pub(super) fn check_staff(&self, ids: &[String]) -> Result<(), String> {
        if ids.len() < 2 || ids.len() > 128 {
            return Err("请选择至少两位执行员工".into());
        }
        for (i, id) in ids.iter().enumerate() {
            if ids[..i].contains(id) || !self.get_employee(id)?.is_some_and(|e| e.executor()) {
                return Err("执行成员已变化，请重新选择".into());
            }
        }
        Ok(())
    }
    pub(super) fn team_for(&self, input: &CreateRoomInput) -> Result<Option<Team>, String> {
        if input.kind == RoomKind::Dm
            || (input.employee_ids.len() == 1 && input.employee_ids[0] == HR_EMPLOYEE_ID)
        {
            if input.leader_id.is_some() || input.address.is_some() {
                return Err("Invalid private conversation".into());
            }
            return Ok(None);
        }
        self.check_staff(&input.employee_ids)?;
        let id = input.leader_id.as_deref().unwrap_or(LEADER_ID);
        self.manager(id)?;
        Ok(Some(Team {
            leader: id.to_owned(),
            generation: 1,
            address: address(input.address.as_deref().unwrap_or_default())?,
            revision: 1,
            legacy: 0,
            pending: 0,
        }))
    }
    pub(super) fn bind_team(&self, room: &Room, team: &Team) -> Result<(), String> {
        self.manager(&team.leader)?;
        self.check_staff(&room.employee_ids)?;
        self.conn
            .execute(
                "INSERT INTO room_teams(room,leader,address) VALUES(?1,?2,?3)",
                params![room.id, team.leader, team.address],
            )
            .map_err(db)?;
        Ok(())
    }
    fn transfer_snapshot(&self, r: &Room, next: &str) -> Result<Value, String> {
        let team = r.team.as_ref().ok_or("Missing management binding")?;
        let candidate = self.manager(next)?;
        if next == team.leader && team.pending == 0 {
            return Err("请选择新的负责人".into());
        }
        let mut stmt=self.conn.prepare("SELECT p.id,p.rev,p.state,substr(json_extract(p.plan,'$.goal'),1,160),
      (SELECT count(*) FROM work_nodes n JOIN turns t ON t.id=n.turn_id WHERE n.plan_id=p.id AND t.status='done'),
      (SELECT group_concat(DISTINCT e.name) FROM work_nodes n JOIN turns t ON t.id=n.turn_id JOIN employees e ON e.id=t.employee_id WHERE n.plan_id=p.id),
      (SELECT count(*) FROM work_reviews w JOIN work_nodes n ON n.turn_id=w.turn_id WHERE n.plan_id=p.id AND w.passed=1),
      (SELECT count(*) FROM work_nodes n JOIN turns t ON t.id=n.turn_id WHERE n.plan_id=p.id AND t.status IN ('blocked','failed','aborted'))
      FROM work_plans p WHERE room_id=?1 AND state IN ('active','paused') ORDER BY created,id LIMIT 65").map_err(db)?;
        let plans=stmt.query_map([&r.id],|row|Ok(json!({"id":row.get::<_,String>(0)?,"version":row.get::<_,i64>(1)?,"state":row.get::<_,String>(2)?,"goal":row.get::<_,String>(3)?,"delivered":row.get::<_,i64>(4)?,"owners":row.get::<_,Option<String>>(5)?,"reviews":row.get::<_,i64>(6)?,"blocked":row.get::<_,i64>(7)?}))).map_err(db)?.collect::<Result<Vec<_>,_>>().map_err(db)?;
        if plans.len() > 64 {
            return Err("请先核对未完成任务".into());
        }
        let (active,queued,holds,unsettled,accepted):(i64,i64,i64,i64,i64)=self.conn.query_row("SELECT
      (SELECT count(*) FROM turns WHERE room_id=?1 AND status='running'),
      (SELECT count(*) FROM turns WHERE room_id=?1 AND status='queued'),
      (SELECT count(*) FROM work_directories WHERE room_id=?1 AND phase IN ('live','held')),
      (SELECT count(*) FROM turns t JOIN work_dispatches x ON x.turn_id=t.id LEFT JOIN work_settlements z ON z.turn_id=t.id LEFT JOIN work_directories d ON d.turn_id=t.id WHERE t.room_id=?1 AND z.turn_id IS NULL AND COALESCE(d.phase,'')!='reviewed'),
      (SELECT count(*) FROM work_acceptances a JOIN work_plans p ON p.id=a.plan_id WHERE p.room_id=?1 AND p.rev=a.rev)",[&r.id],|row|Ok((row.get(0)?,row.get(1)?,row.get(2)?,row.get(3)?,row.get(4)?))).map_err(db)?;
        let blocked = holds > 0
            || unsettled > 0
            || active > 0
            || self.scene_pending(&r.id)?
            || (team.pending != 0 && queued > 0);
        let brief=self.brief_preview(r,&candidate,team.generation+1,&plans)?;
        let summary = json!({"canShare":brief.is_some(),"plans":plans,"active":active,"queued":queued,"holds":holds,"unsettled":unsettled,"accepted":accepted,"blocked":blocked});
        let key = json!([
            r.id,
            r.project_id,
            r.cwd,
            r.employee_ids,
            self.conn
                .query_row(
                    "SELECT COALESCE((SELECT epoch FROM knowledge_epochs WHERE room=?1),0)",
                    [&r.id],
                    |r| r.get::<_, i64>(0)
                )
                .map_err(db)?,
            team.leader,
            team.generation,
            team.pending,
            next,
            candidate.updated_at,
            candidate.model_chain,
            brief,
            self.next_seq(&r.id)?,
            summary
        ]);
        let scope: String = Sha256::digest(key.to_string())
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect();
        Ok(json!({"scope":scope,"summary":summary}))
    }
    pub(super) fn team_action(&self, room: &str, action: TeamAction) -> Result<Value, String> {
        let tx = self.conn.unchecked_transaction().map_err(db)?;
        let r = self
            .get_room(room)?
            .filter(|r| {
                !r.archived
                    && r.kind == RoomKind::Group
                    && !r.employee_ids.iter().any(|s| s == HR_EMPLOYEE_ID)
            })
            .ok_or("群聊不可用")?;
        let t = r.team.as_ref().ok_or("群聊不可用")?;
        match action {
            TeamAction::Address { revision, value } => {
                let next_address = address(&value)?;
                let changed=tx.execute("UPDATE room_teams SET address=?1,revision=revision+1 WHERE room=?2 AND revision=?3",params![next_address,room,revision]).map_err(db)?;
                if changed != 1 {
                    return Err("称呼已改变，请重新打开设置".into());
                }
                let preview: Option<String> = tx
                    .query_row("SELECT last_preview FROM rooms WHERE id=?1", [room], |row| row.get(0))
                    .optional()
                    .map_err(db)?
                    .flatten();
                if let Some(preview) = preview {
                    let mut reserved: Vec<String> = Vec::new();
                    if let Some(leader) = self.get_employee(&t.leader)? {
                        reserved.push(leader.name);
                    }
                    for id in &r.employee_ids {
                        if let Some(person) = self.get_employee(id)? {
                            reserved.push(person.name);
                        }
                    }
                    let updated = readdress_preview(
                        &preview,
                        t.address.as_deref(),
                        next_address.as_deref(),
                        &reserved,
                    );
                    if updated != preview {
                        tx.execute("UPDATE rooms SET last_preview=?1 WHERE id=?2", params![updated, room])
                            .map_err(db)?;
                    }
                }
            }
            TeamAction::Preview { next } => return self.transfer_snapshot(&r, &next),
            TeamAction::Transfer { next, scope, share } => {
                let check = self.transfer_snapshot(&r, &next)?;
                if check["scope"] != scope || check["summary"]["blocked"] != false {
                    return Err("交接状态已改变，请重新核对".into());
                }
                tx.execute("DELETE FROM team_briefs WHERE room=?1",[room]).map_err(db)?;
                if share {
                    let candidate=self.manager(&next)?;
                    let plans=check["summary"]["plans"].as_array().ok_or("Missing transfer plans")?;
                    let brief=self.brief_preview(&r,&candidate,t.generation+1,plans)?.ok_or("交接摘要已失效，请重新核对")?;
                    tx.execute("INSERT INTO team_briefs(room,generation,scope,grants) VALUES(?1,?2,?3,?4)",
                        params![room,t.generation+1,brief["scope"].as_str(),brief["grants"].to_string()]).map_err(db)?;
                }
                tx.execute("INSERT INTO team_transfers(room,generation,previous,leader,summary,recorded) VALUES(?1,?2,?3,?4,?5,?6)",
                    params![room,t.generation+1,t.leader,next,check["summary"].to_string(),now_ms() as i64]).map_err(db)?;
                let changed=tx.execute("UPDATE room_teams SET leader=?1,generation=generation+1,pending=0 WHERE room=?2 AND generation=?3",params![next,room,t.generation]).map_err(db)?;
                if changed != 1 {
                    return Err("交接状态已改变，请重新核对".into());
                }
            }
        }
        tx.commit().map_err(db)?;
        Ok(Value::Null)
    }
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum TeamAction {
    Address { revision: i64, value: String },
    Preview { next: String },
    Transfer { next: String, scope: String, #[serde(default)] share:bool },
}
impl CompanyService {
    pub fn team_action(&self, room: &str, action: TeamAction) -> Result<Value, String> {
        let writes = !matches!(action, TeamAction::Preview { .. });
        let result = self.lock().team_action(room, action)?;
        if writes {
            self.emit(json!({"kind":"rooms","roomId":room}));
        }
        Ok(result)
    }
}
#[cfg(test)]
mod tests;
