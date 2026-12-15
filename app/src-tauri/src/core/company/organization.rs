//! Role provenance is a database property, not a job title or a prompt.
use super::{store::now_ms, types::*, CompanyService, CompanyStore};
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sha2::{Digest, Sha256};

mod dialogue;

fn db(e: impl std::fmt::Display) -> String {
    e.to_string()
}

pub(super) fn version(conn: &Connection) -> Result<i64, String> {
    let v = conn
        .pragma_query_value(None, "user_version", |r| r.get::<_, i64>(0))
        .map_err(db)?;
    if !(0..=4).contains(&v) {
        return Err("Unsupported company database version".into());
    }
    Ok(v)
}

pub(super) fn migrate(conn: &Connection, schema: &str) -> Result<(), String> {
    let tx = conn.unchecked_transaction().map_err(db)?;
    let v = version(&tx)?;
    tx.execute_batch(schema).map_err(db)?;
    if v < 2 {
        let conflict: bool = tx
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM employees WHERE id=?1 OR (id=?2 AND builtin!=1))",
                [LEADER_ID, HR_EMPLOYEE_ID],
                |r| r.get(0),
            )
            .map_err(db)?;
        if conflict {
            return Err(
                "Reserved employee ID conflict. Review the existing roster before upgrading."
                    .into(),
            );
        }
        tx.execute_batch("ALTER TABLE employees ADD COLUMN staff_kind TEXT NOT NULL DEFAULT 'employee' CHECK(staff_kind IN ('employee','hr','general-leader','project-leader'));
       UPDATE employees SET staff_kind='hr' WHERE id='builtin-hr';
       CREATE TABLE leader_cards(message TEXT PRIMARY KEY, source TEXT UNIQUE NOT NULL, room TEXT NOT NULL, revision TEXT NOT NULL, draft TEXT NOT NULL, state TEXT NOT NULL CHECK(state IN ('draft','cancelled','created')), employee TEXT UNIQUE);
       PRAGMA user_version=2;").map_err(db)?;
    }
    if v<3 { super::team::migrate(&tx)?; }
    if v<4 {
        // Pre-S5-B releases could store a single approval per plan, always for step zero.
        let old:bool=tx.query_row("SELECT NOT EXISTS(SELECT 1 FROM pragma_table_info('work_consults') WHERE name='ordinal')",[],|r|r.get(0)).map_err(db)?;
        if old {
            tx.execute_batch("ALTER TABLE work_consults RENAME TO single_consults;
            CREATE TABLE work_consults(plan_id TEXT NOT NULL, room TEXT NOT NULL, rev INTEGER NOT NULL, source TEXT NOT NULL, peer TEXT NOT NULL, scope TEXT NOT NULL,
            turn_id TEXT UNIQUE, trigger_id TEXT, call_ref TEXT, request_id TEXT UNIQUE, answer_id TEXT UNIQUE, phase TEXT NOT NULL, recorded INTEGER,
            ordinal INTEGER NOT NULL CHECK(ordinal BETWEEN 0 AND 11),PRIMARY KEY(plan_id,ordinal));
            INSERT INTO work_consults SELECT plan_id,room,rev,source,peer,scope,turn_id,trigger_id,call_ref,request_id,answer_id,phase,recorded,0 FROM single_consults;
            DROP TABLE single_consults;").map_err(db)?;
        }
        tx.pragma_update(None,"user_version",4).map_err(db)?;
    }
    let invalid:bool=tx.query_row("SELECT EXISTS(SELECT 1 FROM employees e WHERE
        (staff_kind='general-leader')!=(id=?1) OR (staff_kind='hr')!=(id=?2)
        OR (staff_kind IN ('general-leader','hr') AND builtin!=1)
        OR (staff_kind='project-leader' AND builtin!=0)
        OR (staff_kind='project-leader')!=EXISTS(SELECT 1 FROM leader_cards WHERE employee=e.id AND state='created'))",
        [LEADER_ID,HR_EMPLOYEE_ID],|r|r.get(0)).map_err(db)?;
    if invalid {
        return Err("Invalid protected employee identity".into());
    }
    tx.commit().map_err(db)
}

impl CompanyStore {
    pub(super) fn ensure_leader(&self) -> Result<(), String> {
        if let Some(e) = self.get_employee(LEADER_ID)? {
            if e.staff_kind != StaffKind::GeneralLeader || !e.builtin {
                return Err("Reserved Leader ID conflict".into());
            }
            return Ok(());
        }
        let now = now_ms();
        self.upsert_employee(&Employee {
            id: LEADER_ID.into(),
            staff_kind: StaffKind::GeneralLeader,
            builtin: true,
            name: "项目经理".into(),
            role: "通用项目 Leader".into(),
            purpose: "理解目标、澄清需求、拆分工作、协调分工与复核。可以为你拟定专用 Leader 岗位。只负责管理，不直接执行。".into(),
            system_prompt: "像团队里的项目经理一样沟通，短句，先问真正影响决定的问题。".into(),
            avatar: Some(leader_avatar(LEADER_ID)),
            model_chain: vec![],skills: vec![],status: EmployeeStatus::Idle,task: String::new(),
            created_at: now, updated_at: now,
        })
    }
    pub(super) fn check_members(&self, ids: &[String]) -> Result<(), String> {
        for id in ids {
            if self.get_employee(id)?.is_some_and(|e| e.leader()) {
                return Err("A project leader cannot be an execution member".into());
            }
        }
        Ok(())
    }
    pub(super) fn check_removal(&self, id: &str) -> Result<(), String> {
        if matches!(id, HR_EMPLOYEE_ID | LEADER_ID) {
            return Err("Built-in employee cannot be removed".into());
        }
        if let Some(e) = self.get_employee(id)? {
            if e.builtin {
                return Err("Built-in employee cannot be removed".into());
            }
            if e.leader() {
                if self.conn.query_row("SELECT EXISTS(SELECT 1 FROM room_teams WHERE leader=?1)",[id],|r|r.get::<_,bool>(0)).map_err(db)? {return Err("请先交接该负责人管理的群聊".into())}
                let busy:bool=self.conn.query_row("SELECT EXISTS(SELECT 1 FROM turns t WHERE employee_id=?1 AND (status IN ('queued','running') OR EXISTS(SELECT 1 FROM work_directories d WHERE d.turn_id=t.id AND phase IN ('live','held')))) OR EXISTS(SELECT 1 FROM rooms r,json_each(r.employee_ids) j WHERE j.value=?1 AND (r.archived=0 OR r.kind='group'))",[id],|row|row.get(0)).map_err(db)?;
                if busy {
                    return Err(
                        "Archive active conversations and resolve outstanding work first".into(),
                    );
                }
            }
        }
        Ok(())
    }
}

pub(super) fn leader_avatar(seed: &str) -> AgentAvatar {
    AgentAvatar {
        style: "personas".into(),
        seed: seed.into(),
        options: json!({"backgroundColor":["c5def5"]}),
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct LeaderDraft {
    pub name: String,
    pub role: String,
    pub purpose: String,
    pub persona: String,
    pub models: Vec<String>,
}
impl LeaderDraft {
    fn validate(&self) -> Result<(), String> {
        for (s, n) in [
            (&self.name, 40),
            (&self.role, 60),
            (&self.purpose, 800),
            (&self.persona, 400),
        ] {
            if s.trim().is_empty()
                || s.trim() != s
                || s.chars().count() > n
                || s.chars().any(char::is_control)
            {
                return Err("Invalid leader profile".into());
            }
        }
        if self.name.contains('@')
            || self.models.is_empty()
            || self.models.len() > 4
            || self.models.iter().any(|m| {
                m.len() > 200
                    || m.contains(char::is_whitespace)
                    || m.contains(char::is_control)
                    || !m
                        .split_once('/')
                        .is_some_and(|(p, id)| !p.is_empty() && !id.is_empty())
            })
        {
            return Err("Invalid name or model chain".into());
        }
        Ok(())
    }
}
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LeaderCard {
    pub revision: String,
    pub state: String,
    pub draft: LeaderDraft,
    pub employee: Option<String>,
}
#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase", deny_unknown_fields)]
pub enum CardAction {
    Revise { draft: LeaderDraft },
    Cancel,
    Confirm,
}

impl CompanyStore {
    pub(super) fn card(&self, room: &str, message: &str) -> Result<LeaderCard, String> {
        self.conn.query_row("SELECT revision,state,draft,employee FROM leader_cards WHERE message=?1 AND room=?2",params![message,room],|r|{
       let draft:String=r.get(2)?;
       Ok(LeaderCard{revision:r.get(0)?,state:r.get(1)?,draft:serde_json::from_str(&draft).map_err(|_|rusqlite::Error::InvalidQuery)?,employee:r.get(3)?})
    }).map_err(db)
    }
    pub(super) fn change_card(
        &self,
        room: &str,
        message: &str,
        revision: &str,
        action: CardAction,
    ) -> Result<LeaderCard, String> {
        let tx = self.conn.unchecked_transaction().map_err(db)?;
        let current = self.card(room, message)?;
        if current.revision != revision {
            return Err("Leader card changed".into());
        }
        if current.state == "created" && matches!(action, CardAction::Confirm) {
            let id = current.employee.as_deref().ok_or("Missing HR receipt")?;
            if !self
                .get_employee(id)?
                .is_some_and(|e| e.staff_kind == StaffKind::ProjectLeader)
            {
                return Err("Leader retired; check the roster".into());
            }
            return Ok(current);
        }
        if current.state != "draft" {
            return Err("Inactive card".into());
        }
        let valid:bool=tx.query_row("SELECT EXISTS(SELECT 1 FROM leader_cards c JOIN rooms r ON r.id=c.room JOIN messages m ON m.id=c.message AND m.room_id=r.id JOIN turns t ON t.id=m.turn_id AND t.room_id=r.id JOIN messages o ON o.id=c.source AND o.room_id=r.id WHERE c.room=?1 AND c.message=?2 AND r.kind='dm' AND r.archived=0 AND json_array_length(r.employee_ids)=1 AND json_extract(r.employee_ids,'$[0]')=?3 AND t.trigger_message_id=o.id AND o.author_kind='owner' AND t.status='done' AND t.employee_id=?3 AND m.author_id=?3 AND m.author_kind='employee' AND NOT EXISTS(SELECT 1 FROM messages WHERE room_id=r.id AND seq>m.seq))",params![room,message,LEADER_ID],|r|r.get(0)).map_err(db)?;
        if !valid {
            return Err("Leader card no longer current".into());
        }
        match action {
            CardAction::Cancel => {
                tx.execute(
                    "UPDATE leader_cards SET state='cancelled' WHERE message=?1",
                    [message],
                )
                .map_err(db)?;
            }
            CardAction::Revise { draft } => {
                draft.validate()?;
                tx.execute(
                    "UPDATE leader_cards SET revision=?2,draft=?3 WHERE message=?1",
                    params![
                        message,
                        uuid::Uuid::new_v4().to_string(),
                        serde_json::to_string(&draft).map_err(db)?
                    ],
                )
                .map_err(db)?;
            }
            CardAction::Confirm => {
                current.draft.validate()?;
                let fingerprint: String = Sha256::digest(
                    serde_json::to_vec(&(room, message, revision, &current.draft)).map_err(db)?,
                )
                .iter()
                .map(|b| format!("{b:02x}"))
                .collect();
                let id = super::hr_endpoint::register_confirmed_leader(
                    self,
                    &current.draft,
                    &fingerprint,
                )?;
                tx.execute(
                    "UPDATE leader_cards SET employee=?2,state='created' WHERE message=?1",
                    params![message, id],
                )
                .map_err(db)?;
            }
        }
        let result = self.card(room, message)?;
        tx.commit().map_err(db)?;
        Ok(result)
    }
}
impl CompanyService {
    pub fn leader_card(
        &self,
        room: &str,
        message: &str,
        revision: &str,
        action: CardAction,
    ) -> Result<LeaderCard, String> {
        let card = self.lock().change_card(room, message, revision, action)?;
        self.emit(json!({"kind":"messages","roomId":room}));
        if card.state == "created" {
            self.emit(json!({"kind":"employees"}));
        }
        Ok(card)
    }
}
