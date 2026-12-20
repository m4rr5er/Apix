//! core/company/store — company.db（rusqlite）。
//!
//! 与 `company/store` 同一套纪律：字符串常量 schema、`open` / `open_memory`、
//! JSON 列只在读写边界序列化、对外只返回契约类型。

use std::path::Path;

use rusqlite::{params, Connection, OptionalExtension};

use super::types::*;

pub fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

const SCHEMA: &str = r#"
CREATE TABLE IF NOT EXISTS employees (
	id TEXT PRIMARY KEY,
	name TEXT NOT NULL,
	role TEXT NOT NULL DEFAULT '',
	purpose TEXT NOT NULL DEFAULT '',
	model_chain TEXT NOT NULL DEFAULT '[]',
	avatar TEXT,
	status TEXT NOT NULL DEFAULT 'idle',
	task TEXT NOT NULL DEFAULT '',
	system_prompt TEXT NOT NULL DEFAULT '',
	skills TEXT NOT NULL DEFAULT '[]',
	builtin INTEGER NOT NULL DEFAULT 0,
	created_at INTEGER NOT NULL,
	updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS rooms (
	id TEXT PRIMARY KEY,
	kind TEXT NOT NULL,
	title TEXT NOT NULL,
	project_id TEXT,
	cwd TEXT,
	employee_ids TEXT NOT NULL DEFAULT '[]',
	duty_employee_id TEXT,
	reply_mode TEXT NOT NULL DEFAULT 'duty',
	relay_depth_limit INTEGER NOT NULL DEFAULT 3,
	parallel_limit INTEGER NOT NULL DEFAULT 3,
	digest TEXT,
	digest_upto_seq INTEGER NOT NULL DEFAULT 0,
	last_message_at INTEGER,
	last_preview TEXT,
	archived INTEGER NOT NULL DEFAULT 0,
	unread INTEGER NOT NULL DEFAULT 0,
	created_at INTEGER NOT NULL,
	updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_rooms_kind ON rooms(kind, archived);

CREATE TABLE IF NOT EXISTS room_covers (
    room_id TEXT PRIMARY KEY REFERENCES rooms(id) ON DELETE CASCADE,
    version TEXT NOT NULL,
    png BLOB NOT NULL
);

CREATE TABLE IF NOT EXISTS messages (
	id TEXT PRIMARY KEY,
	room_id TEXT NOT NULL,
	seq INTEGER NOT NULL,
	author_kind TEXT NOT NULL,
	author_id TEXT,
	body TEXT NOT NULL,
	mentions TEXT NOT NULL DEFAULT '[]',
	turn_id TEXT,
	created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_messages_room ON messages(room_id, seq);
CREATE UNIQUE INDEX IF NOT EXISTS idx_messages_room_seq ON messages(room_id, seq);

CREATE TABLE IF NOT EXISTS turns (
	id TEXT PRIMARY KEY,
	room_id TEXT NOT NULL,
	chain_id TEXT NOT NULL,
	trigger_message_id TEXT NOT NULL,
	employee_id TEXT NOT NULL,
	reason TEXT NOT NULL,
	depth INTEGER NOT NULL DEFAULT 0,
	status TEXT NOT NULL,
	session_id TEXT,
	output TEXT,
	error TEXT,
	tool_count INTEGER NOT NULL DEFAULT 0,
	tools TEXT NOT NULL DEFAULT '[]',
	duration_ms INTEGER,
	started_at INTEGER,
	ended_at INTEGER,
	created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_turns_room ON turns(room_id, created_at);
CREATE INDEX IF NOT EXISTS idx_turns_chain ON turns(chain_id);

CREATE TABLE IF NOT EXISTS memory_index (
	agent_id TEXT PRIMARY KEY,
	facts INTEGER NOT NULL DEFAULT 0,
	topics INTEGER NOT NULL DEFAULT 0,
	updated_at INTEGER
);

CREATE TABLE IF NOT EXISTS memory_pending (
	id TEXT PRIMARY KEY,
	employee_id TEXT NOT NULL,
	text TEXT NOT NULL,
	room_id TEXT,
	turn_id TEXT,
	status TEXT NOT NULL DEFAULT 'pending',
	created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_pending_employee ON memory_pending(employee_id, status);

CREATE INDEX IF NOT EXISTS idx_company_active ON turns(status,room_id,created_at);
CREATE TABLE IF NOT EXISTS chat_retries(original_id TEXT PRIMARY KEY,retry_id TEXT NOT NULL UNIQUE);
CREATE TABLE IF NOT EXISTS work_files(id TEXT PRIMARY KEY,room TEXT NOT NULL,base TEXT NOT NULL,file TEXT NOT NULL,body TEXT NOT NULL,digest TEXT NOT NULL,created INTEGER NOT NULL,kind TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_work_files_room ON work_files(room,base,created);
CREATE TABLE IF NOT EXISTS scene_objects(room TEXT NOT NULL,digest TEXT NOT NULL,body TEXT NOT NULL,PRIMARY KEY(room,digest));
CREATE TABLE IF NOT EXISTS scene_versions(id TEXT PRIMARY KEY,room TEXT NOT NULL,base TEXT NOT NULL,kind TEXT NOT NULL,parent TEXT,manifest TEXT NOT NULL,digest TEXT NOT NULL,created INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS scene_room ON scene_versions(room,created);
CREATE TABLE IF NOT EXISTS scene_copies(id TEXT PRIMARY KEY,room TEXT NOT NULL,origin TEXT NOT NULL,turn_id TEXT UNIQUE,phase TEXT NOT NULL,result TEXT,created INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS scene_copy_room ON scene_copies(room,created);
CREATE TABLE IF NOT EXISTS scene_operations(id TEXT PRIMARY KEY,room TEXT NOT NULL,source TEXT NOT NULL,protection TEXT NOT NULL,target TEXT NOT NULL,phase TEXT NOT NULL,created INTEGER NOT NULL);
CREATE UNIQUE INDEX IF NOT EXISTS scene_pending ON scene_operations(room) WHERE phase='pending';
CREATE TABLE IF NOT EXISTS scene_applied(operation TEXT NOT NULL,file TEXT NOT NULL,digest TEXT NOT NULL,PRIMARY KEY(operation,file));
CREATE TABLE IF NOT EXISTS work_trees(room_id TEXT PRIMARY KEY,project TEXT NOT NULL,base TEXT NOT NULL,state TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS group_intake(
 message TEXT PRIMARY KEY, room TEXT NOT NULL, route TEXT NOT NULL, fingerprint TEXT NOT NULL,
 generation INTEGER NOT NULL, scope TEXT NOT NULL, goal TEXT NOT NULL, reply TEXT UNIQUE, card TEXT);
CREATE INDEX IF NOT EXISTS group_intake_room ON group_intake(room);
CREATE TABLE IF NOT EXISTS work_plans(id TEXT PRIMARY KEY, room_id TEXT NOT NULL, rev INTEGER NOT NULL, state TEXT NOT NULL, plan TEXT NOT NULL, created INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS idx_work_room ON work_plans(room_id,created);
CREATE TABLE IF NOT EXISTS work_nodes(plan_id TEXT NOT NULL, ordinal INTEGER NOT NULL, turn_id TEXT UNIQUE NOT NULL, PRIMARY KEY(plan_id,ordinal));
CREATE TABLE IF NOT EXISTS hr_receipts(operation_key TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, employee_id TEXT NOT NULL UNIQUE);
CREATE TABLE IF NOT EXISTS hr_update_receipts(operation_key TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, employee_id TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS room_images(message_id TEXT PRIMARY KEY,room_id TEXT NOT NULL,employee_id TEXT NOT NULL,png BLOB NOT NULL CHECK(length(png)<=3145728));CREATE TABLE IF NOT EXISTS work_pending_revisions(room TEXT PRIMARY KEY,plan_id TEXT NOT NULL,goal TEXT NOT NULL,created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS work_completion_anchors(plan_id TEXT NOT NULL,rev INTEGER NOT NULL,stage INTEGER NOT NULL,message_id TEXT NOT NULL,PRIMARY KEY(plan_id,rev,stage));
CREATE TABLE IF NOT EXISTS message_reactions(
 message_id TEXT NOT NULL,
 employee_id TEXT NOT NULL,
 emoji TEXT NOT NULL,
 created_at INTEGER NOT NULL,
 PRIMARY KEY(message_id, employee_id, emoji)
);
CREATE INDEX IF NOT EXISTS idx_message_reactions_message ON message_reactions(message_id);

CREATE TABLE IF NOT EXISTS work_inputs(message_id TEXT PRIMARY KEY,room_id TEXT NOT NULL,body TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS work_revisions(plan_id TEXT NOT NULL, rev INTEGER NOT NULL, plan TEXT NOT NULL, changed_at INTEGER NOT NULL, PRIMARY KEY(plan_id,rev));
CREATE TABLE IF NOT EXISTS work_amendments(turn_id TEXT PRIMARY KEY,plan_id TEXT NOT NULL,rev INTEGER NOT NULL,ordinal INTEGER NOT NULL,reviewed_rev INTEGER,evidence TEXT,reviewed_at INTEGER);
CREATE INDEX IF NOT EXISTS idx_amendment_plan ON work_amendments(plan_id,reviewed_rev);
CREATE TABLE IF NOT EXISTS work_attempts(turn_id TEXT PRIMARY KEY, plan_id TEXT NOT NULL, ordinal INTEGER NOT NULL, rev INTEGER NOT NULL, replaced_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS work_rebuilds(
 original TEXT PRIMARY KEY, replacement TEXT UNIQUE NOT NULL, checkpoint INTEGER NOT NULL,
 manifest TEXT NOT NULL, evidence TEXT NOT NULL, next_step TEXT NOT NULL, created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS work_action_names(turn_id TEXT NOT NULL,ref TEXT NOT NULL,name TEXT NOT NULL,PRIMARY KEY(turn_id,ref));
CREATE TABLE IF NOT EXISTS work_action_reviews(turn_id TEXT NOT NULL,ref TEXT NOT NULL,decision TEXT NOT NULL,evidence TEXT NOT NULL,reviewed INTEGER NOT NULL,PRIMARY KEY(turn_id,ref));
CREATE TABLE IF NOT EXISTS work_continuations(turn_id TEXT PRIMARY KEY,seq INTEGER NOT NULL,owner_seq INTEGER NOT NULL,phase TEXT NOT NULL,created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS work_reviews(turn_id TEXT PRIMARY KEY, candidate TEXT NOT NULL, passed INTEGER NOT NULL, reason TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS work_routes(turn_id TEXT PRIMARY KEY, previous_id TEXT NOT NULL UNIQUE, model TEXT NOT NULL, depth INTEGER NOT NULL, grant_chain TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS execution_charges(plan_id TEXT NOT NULL,turn_id TEXT NOT NULL,kind TEXT NOT NULL,PRIMARY KEY(turn_id,kind));
CREATE INDEX IF NOT EXISTS execution_charges_plan ON execution_charges(plan_id);
CREATE TABLE IF NOT EXISTS device_queue_epochs(plan_id TEXT PRIMARY KEY, epoch INTEGER NOT NULL);
CREATE TRIGGER IF NOT EXISTS device_queue_changed AFTER UPDATE OF state,rev ON work_plans
 WHEN OLD.state IS NOT NEW.state OR OLD.rev IS NOT NEW.rev BEGIN
 INSERT INTO device_queue_epochs VALUES(NEW.id,1) ON CONFLICT(plan_id) DO UPDATE SET epoch=epoch+1;
END;
CREATE TABLE IF NOT EXISTS device_transfers(source TEXT PRIMARY KEY, receiver TEXT NOT NULL UNIQUE, room TEXT NOT NULL, device TEXT NOT NULL, revision INTEGER NOT NULL, scope TEXT NOT NULL, recorded INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS device_transfer_room ON device_transfers(room,recorded);
CREATE TABLE IF NOT EXISTS execution_device_leases(device TEXT PRIMARY KEY,turn_id TEXT NOT NULL UNIQUE);
CREATE TABLE IF NOT EXISTS execution_reworks(plan_id TEXT NOT NULL,rev INTEGER NOT NULL,ordinal INTEGER NOT NULL,turn_id TEXT NOT NULL UNIQUE,PRIMARY KEY(plan_id,rev));
CREATE TABLE IF NOT EXISTS work_help(plan_id TEXT PRIMARY KEY, room TEXT NOT NULL, scope TEXT NOT NULL, phase TEXT NOT NULL, ordinal INTEGER, turn_id TEXT UNIQUE, call_ref TEXT, request_id TEXT UNIQUE, question TEXT, peer TEXT, model TEXT, reason TEXT, expires INTEGER);
CREATE TABLE IF NOT EXISTS work_consults(plan_id TEXT NOT NULL, room TEXT NOT NULL, rev INTEGER NOT NULL, source TEXT NOT NULL, peer TEXT NOT NULL, scope TEXT NOT NULL,
 turn_id TEXT UNIQUE, trigger_id TEXT, call_ref TEXT, request_id TEXT UNIQUE, answer_id TEXT UNIQUE, phase TEXT NOT NULL, recorded INTEGER,
 ordinal INTEGER NOT NULL CHECK(ordinal BETWEEN 0 AND 11),PRIMARY KEY(plan_id,ordinal));
CREATE TABLE IF NOT EXISTS work_transfers(plan_id TEXT NOT NULL,room TEXT NOT NULL,rev INTEGER NOT NULL,source TEXT NOT NULL,receiver TEXT NOT NULL,
 sender TEXT NOT NULL,target TEXT NOT NULL,ordinal INTEGER NOT NULL,dependency INTEGER NOT NULL,trigger_id TEXT NOT NULL,digest TEXT NOT NULL,recorded INTEGER NOT NULL,
 PRIMARY KEY(source,receiver));
CREATE TABLE IF NOT EXISTS work_dispatches(turn_id TEXT PRIMARY KEY,recorded INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS work_settlements(turn_id TEXT PRIMARY KEY,recorded INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS work_directories(
 turn_id TEXT PRIMARY KEY,room_id TEXT NOT NULL,directory TEXT NOT NULL,
 phase TEXT NOT NULL CHECK(phase IN ('live','held','reviewed')),updated INTEGER NOT NULL,evidence TEXT
);
CREATE INDEX IF NOT EXISTS idx_directory_phase ON work_directories(phase,room_id);
CREATE TABLE IF NOT EXISTS work_events(seq INTEGER PRIMARY KEY AUTOINCREMENT,turn_id TEXT NOT NULL,kind TEXT NOT NULL,ref TEXT NOT NULL,recorded INTEGER NOT NULL,UNIQUE(turn_id,kind,ref));
CREATE TABLE IF NOT EXISTS work_snapshots(turn_id TEXT NOT NULL,seq INTEGER NOT NULL,plan_id TEXT NOT NULL,rev INTEGER NOT NULL,room TEXT NOT NULL,employee TEXT NOT NULL,phase TEXT NOT NULL,body TEXT NOT NULL,digest TEXT NOT NULL,created INTEGER NOT NULL,PRIMARY KEY(turn_id,seq));
CREATE TABLE IF NOT EXISTS work_quality_acceptances(plan_id TEXT NOT NULL,rev INTEGER NOT NULL,report TEXT NOT NULL,PRIMARY KEY(plan_id,rev));
CREATE TABLE IF NOT EXISTS rejected_revisions(plan_id TEXT NOT NULL,rev INTEGER NOT NULL,scope TEXT NOT NULL,body TEXT NOT NULL,digest TEXT NOT NULL,PRIMARY KEY(plan_id,rev));
CREATE TABLE IF NOT EXISTS work_deliveries(room TEXT NOT NULL,plan_id TEXT NOT NULL,rev INTEGER NOT NULL,owner TEXT NOT NULL,digest TEXT NOT NULL,manifest TEXT NOT NULL,message TEXT UNIQUE NOT NULL,created INTEGER NOT NULL,PRIMARY KEY(plan_id,rev,digest));
CREATE TABLE IF NOT EXISTS usage_scopes(id TEXT PRIMARY KEY,room TEXT NOT NULL,plan TEXT,rev INTEGER,node INTEGER,turn_id TEXT,employee TEXT NOT NULL,category TEXT NOT NULL,started INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS usage_by_room ON usage_scopes(room,plan);
CREATE TABLE IF NOT EXISTS usage_receipts(scope TEXT NOT NULL,seq INTEGER NOT NULL,kind TEXT NOT NULL,failed INTEGER NOT NULL,input INTEGER,reads INTEGER,writes INTEGER,output INTEGER,usd REAL,miss INTEGER NOT NULL,gap INTEGER NOT NULL,changed INTEGER NOT NULL,recorded INTEGER NOT NULL,PRIMARY KEY(scope,seq));
CREATE TABLE IF NOT EXISTS usage_alert_limits(room TEXT PRIMARY KEY,tokens INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS work_alerts(turn_id TEXT NOT NULL,kind TEXT NOT NULL,recorded INTEGER NOT NULL,PRIMARY KEY(turn_id,kind));
CREATE TABLE IF NOT EXISTS work_acceptances(plan_id TEXT NOT NULL,rev INTEGER NOT NULL,reviewer TEXT NOT NULL,evidence TEXT NOT NULL,accepted INTEGER NOT NULL,PRIMARY KEY(plan_id,rev),FOREIGN KEY(plan_id,rev) REFERENCES work_revisions(plan_id,rev));
CREATE TABLE IF NOT EXISTS employee_context_epochs(employee TEXT PRIMARY KEY,epoch INTEGER NOT NULL);
CREATE TRIGGER IF NOT EXISTS employee_context_changed AFTER UPDATE OF name,role,purpose,system_prompt,skills,model_chain ON employees
 WHEN OLD.name IS NOT NEW.name OR OLD.role IS NOT NEW.role OR OLD.purpose IS NOT NEW.purpose
 OR OLD.system_prompt IS NOT NEW.system_prompt OR OLD.skills IS NOT NEW.skills OR OLD.model_chain IS NOT NEW.model_chain BEGIN
 INSERT INTO employee_context_epochs VALUES(NEW.id,1) ON CONFLICT(employee) DO UPDATE SET epoch=epoch+1;
END;
CREATE TABLE IF NOT EXISTS team_briefs(room TEXT PRIMARY KEY,generation INTEGER NOT NULL,scope TEXT NOT NULL,grants TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS knowledge_epochs(room TEXT PRIMARY KEY,epoch INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS knowledge_blocked(project TEXT PRIMARY KEY);
CREATE TABLE IF NOT EXISTS knowledge_versions(
 room TEXT NOT NULL,project TEXT NOT NULL,key TEXT NOT NULL,rev INTEGER NOT NULL,
 epoch INTEGER NOT NULL,audience TEXT NOT NULL,body TEXT,source TEXT NOT NULL,
 digest TEXT NOT NULL,created INTEGER NOT NULL,publisher TEXT NOT NULL DEFAULT 'owner',
 PRIMARY KEY(room,project,key,rev));
-- An identical roster after a leave/rejoin must not reactivate old grants.
CREATE TRIGGER IF NOT EXISTS knowledge_room AFTER UPDATE OF employee_ids,project_id,archived,kind ON rooms
 WHEN OLD.employee_ids IS NOT NEW.employee_ids OR OLD.project_id IS NOT NEW.project_id
 OR OLD.archived IS NOT NEW.archived OR OLD.kind IS NOT NEW.kind BEGIN
 INSERT INTO knowledge_epochs VALUES(NEW.id,1) ON CONFLICT(room) DO UPDATE SET epoch=epoch+1;
END;
CREATE TRIGGER IF NOT EXISTS knowledge_employee AFTER DELETE ON employees BEGIN
 INSERT INTO knowledge_epochs SELECT id,1 FROM rooms WHERE EXISTS(SELECT 1 FROM json_each(employee_ids) WHERE value=OLD.id)
 ON CONFLICT(room) DO UPDATE SET epoch=epoch+1;
END;
CREATE TABLE IF NOT EXISTS work_notes(project TEXT NOT NULL, employee TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY(project,employee,body));
"#;

pub struct CompanyStore {
    pub(super) conn: Connection,
}

fn json_vec<T: serde::Serialize>(v: &[T]) -> String {
    serde_json::to_string(v).unwrap_or_else(|_| "[]".into())
}

fn parse_vec<T: serde::de::DeserializeOwned>(raw: &str) -> Vec<T> {
    serde_json::from_str(raw).unwrap_or_default()
}

fn status_str(s: &EmployeeStatus) -> &'static str {
    match s {
        EmployeeStatus::Idle => "idle",
        EmployeeStatus::Working => "working",
        EmployeeStatus::Ask => "ask",
        EmployeeStatus::Paused => "paused",
    }
}

fn status_from(s: &str) -> EmployeeStatus {
    match s {
        "working" => EmployeeStatus::Working,
        "ask" => EmployeeStatus::Ask,
        "paused" => EmployeeStatus::Paused,
        _ => EmployeeStatus::Idle,
    }
}

fn room_kind_str(k: &RoomKind) -> &'static str {
    match k {
        RoomKind::Group => "group",
        RoomKind::Dm => "dm",
    }
}

fn room_kind_from(s: &str) -> RoomKind {
    if s == "dm" {
        RoomKind::Dm
    } else {
        RoomKind::Group
    }
}

fn reply_mode_str(m: &ReplyMode) -> &'static str {
    match m {
        ReplyMode::Mentions => "mentions",
        ReplyMode::All => "all",
        ReplyMode::Duty => "duty",
    }
}

fn reply_mode_from(s: &str) -> ReplyMode {
    match s {
        "mentions" => ReplyMode::Mentions,
        "all" => ReplyMode::All,
        _ => ReplyMode::Duty,
    }
}

fn author_kind_str(k: &AuthorKind) -> &'static str {
    match k {
        AuthorKind::Owner => "owner",
        AuthorKind::Employee => "employee",
        AuthorKind::System => "system",
    }
}

fn message_snippet(text: &str, query: &str) -> String {
    let lower = text.to_lowercase();
    let needle = query.to_lowercase();
    let pos = lower.find(&needle).unwrap_or(0);
    let mut start = pos.saturating_sub(48);
    while start > 0 && !text.is_char_boundary(start) {
        start -= 1;
    }
    let mut end = (pos + needle.len() + 72).min(text.len());
    while end < text.len() && !text.is_char_boundary(end) {
        end += 1;
    }
    let mut snippet: String = text[start..end].chars().map(|c| if c.is_control() { ' ' } else { c }).collect();
    if start > 0 {
        snippet.insert_str(0, "…");
    }
    if end < text.len() {
        snippet.push('…');
    }
    if snippet.chars().count() > 160 {
        snippet = snippet.chars().take(159).collect::<String>() + "…";
    }
    snippet
}

fn author_kind_from(s: &str) -> AuthorKind {
    match s {
        "owner" => AuthorKind::Owner,
        "employee" => AuthorKind::Employee,
        _ => AuthorKind::System,
    }
}

fn turn_status_str(s: &TurnStatus) -> &'static str {
    match s {
        TurnStatus::Queued => "queued",
        TurnStatus::Running => "running",
        TurnStatus::Done => "done",
        TurnStatus::Failed => "failed",
        TurnStatus::Aborted => "aborted",
        TurnStatus::Blocked => "blocked",
    }
}

fn turn_status_from(s: &str) -> TurnStatus {
    match s {
        "queued" => TurnStatus::Queued,
        "running" => TurnStatus::Running,
        "done" => TurnStatus::Done,
        "failed" => TurnStatus::Failed,
        "aborted" => TurnStatus::Aborted,
        _ => TurnStatus::Blocked,
    }
}

fn reason_str(r: &TurnReason) -> &'static str {
    match r {
        TurnReason::Leader => "leader",
        TurnReason::OwnerDm => "owner-dm",
        TurnReason::Mention => "mention",
        TurnReason::All => "all",
        TurnReason::Duty => "duty",
        TurnReason::Handoff => "handoff",
    }
}

fn reason_from(s: &str) -> TurnReason {
    match s {
        "leader" => TurnReason::Leader,
        "owner-dm" => TurnReason::OwnerDm,
        "mention" => TurnReason::Mention,
        "all" => TurnReason::All,
        "handoff" => TurnReason::Handoff,
        _ => TurnReason::Duty,
    }
}

impl CompanyStore {
    fn map_employee(r: &rusqlite::Row<'_>) -> rusqlite::Result<Employee> {
        let avatar: Option<String> = r.get(5)?;
        Ok(Employee {
            staff_kind: match r.get::<_,String>(13)?.as_str() {
                "employee" => StaffKind::Employee, "hr" => StaffKind::Hr,
                "general-leader" => StaffKind::GeneralLeader, "project-leader" => StaffKind::ProjectLeader,
                _ => return Err(rusqlite::Error::InvalidQuery),
            },
            id: r.get(0)?,
            name: r.get(1)?,
            role: r.get(2)?,
            purpose: r.get(3)?,
            model_chain: parse_vec::<String>(&r.get::<_, String>(4)?),
            avatar: avatar.and_then(|s| serde_json::from_str(&s).ok()),
            status: status_from(&r.get::<_, String>(6)?),
            task: r.get(7)?,
            system_prompt: r.get(8)?,
            skills: parse_vec::<String>(&r.get::<_, String>(9)?),
            builtin: r.get::<_, i64>(10)? != 0,
            created_at: r.get::<_, i64>(11)? as u64,
            updated_at: r.get::<_, i64>(12)? as u64,
        })
    }

    fn map_room(r: &rusqlite::Row<'_>) -> rusqlite::Result<Room> {
        Ok(Room {
            id: r.get(0)?,
            kind: room_kind_from(&r.get::<_, String>(1)?),
            title: r.get(2)?,
            project_id: r.get(3)?,
            cwd: r.get(4)?,
            employee_ids: parse_vec::<String>(&r.get::<_, String>(5)?),
            duty_employee_id: r.get(6)?,
            reply_mode: reply_mode_from(&r.get::<_, String>(7)?),
            relay_depth_limit: r.get::<_, i64>(8)? as u32,
            parallel_limit: r.get::<_, i64>(9)? as u32,
            digest: r.get(10)?,
            digest_upto_seq: r.get(11)?,
            last_message_at: r.get::<_, Option<i64>>(12)?.map(|v| v as u64),
            last_preview: r.get(13)?,
            archived: r.get::<_, i64>(14)? != 0,
            unread: r.get::<_, i64>(15)? as u32,
            created_at: r.get::<_, i64>(16)? as u64,
            updated_at: r.get::<_, i64>(17)? as u64,
            cover_version: r.get(18)?,
            team:r.get::<_,Option<String>>(19)?.map(|s|serde_json::from_str(&s).map_err(|_|rusqlite::Error::InvalidQuery)).transpose()?,
        })
    }

    const EMP_COLS: &'static str = "id,name,role,purpose,model_chain,avatar,status,task,system_prompt,skills,builtin,created_at,updated_at,staff_kind";
    const ROOM_COLS: &'static str = "id,kind,title,project_id,cwd,employee_ids,duty_employee_id,reply_mode,relay_depth_limit,parallel_limit,digest,digest_upto_seq,last_message_at,last_preview,archived,unread,created_at,updated_at,(SELECT version FROM room_covers WHERE room_id=rooms.id),
    (SELECT json_object('leader',leader,'generation',generation,'address',address,'revision',revision,'legacy',legacy,'pending',pending) FROM room_teams WHERE room=rooms.id)";
    const TURN_COLS: &'static str = "id,room_id,chain_id,trigger_message_id,employee_id,reason,depth,status,session_id,output,error,tool_count,tools,duration_ms,started_at,ended_at,created_at";

    pub fn open(path: &Path) -> Result<Self, String> {
        if let Some(dir) = path.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        let conn = Connection::open(path).map_err(|e| format!("company.db open: {e}"))?;
        super::organization::version(&conn)?;
        let _ = conn.pragma_update(None, "journal_mode", "WAL");
        Self::init(conn)
    }

    /// 端点/侧车用的独立连接：WAL 已开，再给一把 busy timeout，
    /// 让「招聘写库」与正在跑的回合错开而不是立刻 database is locked。
    pub fn open_with_busy(path: &Path) -> Result<Self, String> {
        if let Some(dir) = path.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        let conn = Connection::open(path).map_err(|e| format!("company.db open: {e}"))?;
        super::organization::version(&conn)?;
        let _ = conn.pragma_update(None, "journal_mode", "WAL");
        let _ = conn.busy_timeout(std::time::Duration::from_secs(5));
        Self::init(conn)
    }

    pub fn open_memory() -> Result<Self, String> {
        let conn = Connection::open_in_memory().map_err(|e| format!("company.db memory: {e}"))?;
        Self::init(conn)
    }

    fn init(conn: Connection) -> Result<Self, String> {
        super::organization::migrate(&conn, SCHEMA)?;
        // 轻量迁移：老库补 turns.tools；去掉死字段 rooms.pending_approvals
        let _ = conn.execute("ALTER TABLE turns ADD COLUMN tools TEXT NOT NULL DEFAULT '[]'", []);
        let has_dead: bool = conn
            .prepare("PRAGMA table_info(rooms)")
            .and_then(|mut st| {
                let names: Vec<String> = st
                    .query_map([], |r| r.get::<_, String>(1))?
                    .filter_map(|x| x.ok())
                    .collect();
                Ok(names.iter().any(|n| n == "pending_approvals"))
            })
            .unwrap_or(false);
        if has_dead {
            let _ = conn.execute("ALTER TABLE rooms DROP COLUMN pending_approvals", []);
        }
        Ok(Self { conn })
    }

    // ---------------- employees ----------------

    pub(super) fn context_epoch(&self, employee: &str) -> Result<i64, String> {
        self.conn.query_row("SELECT COALESCE((SELECT epoch FROM employee_context_epochs WHERE employee=?1),0)",
            [employee], |row| row.get(0)).map_err(|e| e.to_string())
    }
    pub fn upsert_employee(&self, e: &Employee) -> Result<(), String> {
        self.conn
            .execute(
                "INSERT INTO employees (id,name,role,purpose,model_chain,avatar,status,task,system_prompt,skills,builtin,created_at,updated_at,staff_kind)
                 VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14)
                 ON CONFLICT(id) DO UPDATE SET
                   name=?2, role=?3, purpose=?4, model_chain=?5, avatar=?6, status=?7, task=?8,
                   system_prompt=?9, skills=?10, updated_at=?13",
                params![
                    e.id,
                    e.name,
                    e.role,
                    e.purpose,
                    json_vec(&e.model_chain),
                    e.avatar.as_ref().map(|a| serde_json::to_string(a).unwrap_or_default()),
                    status_str(&e.status),
                    e.task,
                    e.system_prompt,
                    json_vec(&e.skills),
                    e.builtin as i64,
                    e.created_at as i64,
                    e.updated_at as i64,
                    match e.staff_kind {StaffKind::Employee=>"employee",StaffKind::Hr=>"hr", StaffKind::GeneralLeader=>"general-leader", StaffKind::ProjectLeader=>"project-leader"},
                ],
            )
            .map(|_| ())
            .map_err(|e| format!("upsert employee: {e}"))
    }

    /// One transaction for an assignment across the roster; preserve every other skill and runtime field.
    pub fn assign_skill(&mut self,id:&str,name:&str,selected:&[String])->Result<(),String>{
        let employees=self.list_employees()?;
        if selected.iter().any(|s|!employees.iter().any(|e|e.id==*s&&e.executor())){return Err("Invalid employee selection".into())}
        let tx=self.conn.transaction().map_err(|e|e.to_string())?;
        for mut emp in employees.into_iter().filter(Employee::executor){
            let has=emp.skills.iter().any(|s|s==id||s==name);
            let want=selected.contains(&emp.id);
            if has==want{continue}
            if want{if emp.skills.len()>=128{return Err("Too many skills".into())}emp.skills.push(id.into())}else{emp.skills.retain(|s|s!=id&&s!=name)}
            tx.execute("UPDATE employees SET skills=?1, updated_at=?2 WHERE id=?3",params![json_vec(&emp.skills),now_ms() as i64,emp.id]).map_err(|e|e.to_string())?;
        }
        tx.commit().map_err(|e|e.to_string())
    }

    pub fn get_employee(&self, id: &str) -> Result<Option<Employee>, String> {
        let sql = format!("SELECT {} FROM employees WHERE id=?1", Self::EMP_COLS);
        self.conn
            .query_row(&sql, params![id], Self::map_employee)
            .optional()
            .map_err(|e| format!("get employee: {e}"))
    }

    /// 一次查询取全部员工（原先按 id 逐条 get，N+1）。
    pub fn list_employees(&self) -> Result<Vec<Employee>, String> {
        let sql = format!("SELECT {} FROM employees ORDER BY created_at ASC", Self::EMP_COLS);
        let mut stmt = self.conn.prepare(&sql).map_err(|e| e.to_string())?;
        let rows = stmt.query_map([], Self::map_employee).map_err(|e| e.to_string())?;
        Ok(rows.filter_map(|r| r.ok()).collect())
    }

    pub fn delete_employee(&self, id: &str) -> Result<(), String> {
        self.check_removal(id)?;
        self.conn
            .execute("DELETE FROM employees WHERE id=?1 AND builtin=0", params![id])
            .map(|_| ())
            .map_err(|e| format!("delete employee: {e}"))
    }

    pub fn set_employee_status(&self, id: &str, status: &EmployeeStatus, task: &str) -> Result<(), String> {
        self.conn
            .execute(
                "UPDATE employees SET status=?2, task=?3, updated_at=?4 WHERE id=?1",
                params![id, status_str(status), task, now_ms() as i64],
            )
            .map(|_| ())
            .map_err(|e| format!("employee status: {e}"))
    }

    // ---------------- rooms ----------------

    /// Do not replace other profile fields when a turn finishes during editing.
    pub fn set_avatar(&self, id: &str, avatar: &AgentAvatar) -> Result<Employee, String> {
        let value = serde_json::to_string(avatar).map_err(|e| e.to_string())?;
        self.conn.execute("UPDATE employees SET avatar=?2,updated_at=?3 WHERE id=?1", params![id,value,now_ms() as i64])
            .map_err(|e| e.to_string())?;
        self.get_employee(id)?.ok_or_else(|| "employee not found".into())
    }

    pub fn room_cover(&self, id: &str, version: &str) -> Result<Option<Vec<u8>>, String> {
        self.conn.query_row("SELECT png FROM room_covers WHERE room_id=?1 AND version=?2", params![id,version], |r| r.get(0))
            .optional().map_err(|e| e.to_string())
    }

    pub fn set_room_cover(&self, id: &str, bytes: Option<Vec<u8>>) -> Result<Option<String>, String> {
        if !matches!(self.get_room(id)?.map(|r| r.kind), Some(RoomKind::Group)) {
            return Err("group not found".into());
        }
        if let Some(bytes) = bytes {
            let version = uuid::Uuid::new_v4().to_string();
            self.conn.execute("INSERT INTO room_covers(room_id,version,png) VALUES (?1,?2,?3)
                ON CONFLICT(room_id) DO UPDATE SET version=excluded.version, png=excluded.png", params![id, version, bytes])
                .map_err(|e| e.to_string())?;
            Ok(Some(version))
        } else {
            self.conn.execute("DELETE FROM room_covers WHERE room_id=?1", [id]).map_err(|e| e.to_string())?;
            Ok(None)
        }
    }

    pub fn insert_room(&self, r: &Room) -> Result<(), String> {
        self.conn
            .execute(
                "INSERT INTO rooms (id,kind,title,project_id,cwd,employee_ids,duty_employee_id,reply_mode,
                   relay_depth_limit,parallel_limit,digest,digest_upto_seq,last_message_at,last_preview,archived,
                   unread,created_at,updated_at)
                 VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18)",
                params![
                    r.id,
                    room_kind_str(&r.kind),
                    r.title,
                    r.project_id,
                    r.cwd,
                    json_vec(&r.employee_ids),
                    r.duty_employee_id,
                    reply_mode_str(&r.reply_mode),
                    r.relay_depth_limit as i64,
                    r.parallel_limit as i64,
                    r.digest,
                    r.digest_upto_seq,
                    r.last_message_at.map(|v| v as i64),
                    r.last_preview,
                    r.archived as i64,
                    r.unread as i64,
                    r.created_at as i64,
                    r.updated_at as i64,
                ],
            )
            .map(|_| ())
            .map_err(|e| format!("insert room: {e}"))
    }

    pub fn update_room(&self, r: &Room) -> Result<(), String> {
        self.conn
            .execute(
                "UPDATE rooms SET title=?2, project_id=?3, cwd=?4, employee_ids=?5, duty_employee_id=?6,
                   reply_mode=?7, relay_depth_limit=?8, parallel_limit=?9, digest=?10, digest_upto_seq=?11,
                   archived=?12, updated_at=?13 WHERE id=?1",
                params![
                    r.id,
                    r.title,
                    r.project_id,
                    r.cwd,
                    json_vec(&r.employee_ids),
                    r.duty_employee_id,
                    reply_mode_str(&r.reply_mode),
                    r.relay_depth_limit as i64,
                    r.parallel_limit as i64,
                    r.digest,
                    r.digest_upto_seq,
                    r.archived as i64,
                    now_ms() as i64,
                ],
            )
            .map(|_| ())
            .map_err(|e| format!("update room: {e}"))
    }

    pub fn get_room(&self, id: &str) -> Result<Option<Room>, String> {
        let sql = format!("SELECT {} FROM rooms WHERE id=?1", Self::ROOM_COLS);
        self.conn
            .query_row(&sql, params![id], Self::map_room)
            .optional()
            .map_err(|e| format!("get room: {e}"))
    }

    pub fn list_rooms(&self, include_archived: bool) -> Result<Vec<Room>, String> {
        let sql = format!(
            "SELECT {} FROM rooms WHERE (?1=1 OR archived=0) ORDER BY COALESCE(last_message_at, created_at) DESC",
            Self::ROOM_COLS
        );
        let mut stmt = self.conn.prepare(&sql).map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![include_archived as i64], Self::map_room)
            .map_err(|e| e.to_string())?;
        Ok(rows.filter_map(|r| r.ok()).collect())
    }

    pub fn set_room_archived(&self, id: &str, archived: bool) -> Result<(), String> {
        self.conn
            .execute(
                "UPDATE rooms SET archived=?2, updated_at=?3 WHERE id=?1",
                params![id, archived as i64, now_ms() as i64],
            )
            .map(|_| ())
            .map_err(|e| format!("archive room: {e}"))
    }

    pub fn touch_room(&self, id: &str, preview: &str, bump_unread: bool) -> Result<(), String> {
        let now = now_ms() as i64;
        self.conn
            .execute(
                "UPDATE rooms SET last_message_at=?2, last_preview=?3, updated_at=?2,
                   unread = unread + ?4 WHERE id=?1",
                params![id, now, preview, if bump_unread { 1 } else { 0 }],
            )
            .map(|_| ())
            .map_err(|e| format!("touch room: {e}"))
    }

    pub fn mark_room_read(&self, id: &str) -> Result<(), String> {
        self.conn
            .execute("UPDATE rooms SET unread=0 WHERE id=?1", params![id])
            .map(|_| ())
            .map_err(|e| format!("mark read: {e}"))
    }

    pub fn set_room_digest(&self, id: &str, digest: &str, upto_seq: i64) -> Result<(), String> {
        self.conn
            .execute(
                "UPDATE rooms SET digest=?2, digest_upto_seq=?3, updated_at=?4 WHERE id=?1",
                params![id, digest, upto_seq, now_ms() as i64],
            )
            .map(|_| ())
            .map_err(|e| format!("room digest: {e}"))
    }

    // ---------------- messages ----------------

    pub fn next_seq(&self, room_id: &str) -> Result<i64, String> {
        let m: Option<i64> = self
            .conn
            .query_row("SELECT MAX(seq) FROM messages WHERE room_id=?1", params![room_id], |r| r.get(0))
            .map_err(|e| e.to_string())?;
        Ok(m.unwrap_or(0) + 1)
    }

    pub fn insert_message(&self, m: &Message) -> Result<(), String> {
        self.conn
            .execute(
                "INSERT INTO messages (id,room_id,seq,author_kind,author_id,body,mentions,turn_id,created_at)
                 VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9)",
                params![
                    m.id,
                    m.room_id,
                    m.seq,
                    author_kind_str(&m.author_kind),
                    m.author_id,
                    m.body,
                    serde_json::to_string(&m.mentions).unwrap_or_else(|_| "[]".into()),
                    m.turn_id,
                    m.created_at as i64,
                ],
            )
            .map(|_| ())
            .map_err(|e| format!("insert message: {e}"))
    }

    pub(super) fn add_reaction(&self, message_id: &str, employee_id: &str, emoji: &str) -> Result<(), String> {
        self.conn
            .execute(
                "INSERT OR IGNORE INTO message_reactions(message_id, employee_id, emoji, created_at) VALUES(?1,?2,?3,?4)",
                params![message_id, employee_id, emoji, now_ms() as i64],
            )
            .map(|_| ())
            .map_err(|e| format!("insert reaction: {e}"))
    }

    /// 最新在前的一页（`before_seq` = 上一页最小 seq，None 取最新一页）。
    pub fn list_messages(&self, room_id: &str, before_seq: Option<i64>, limit: i64) -> Result<Vec<Message>, String> {
        let limit = limit.clamp(1, 200);
        let before = before_seq.unwrap_or(i64::MAX);
        let mut stmt = self
            .conn
            .prepare(
                "SELECT id,room_id,seq,author_kind,author_id,body,mentions,turn_id,created_at,
                        (SELECT employee_id FROM room_images WHERE message_id=messages.id AND room_id=messages.room_id),
                        (SELECT address FROM message_addresses WHERE message=messages.id),
                        (SELECT p.message_id FROM turns t JOIN room_images p ON p.message_id=t.trigger_message_id
                         WHERE t.id=messages.turn_id AND t.employee_id=messages.author_id
                         AND t.room_id=messages.room_id AND p.room_id=t.room_id AND p.employee_id=t.employee_id),
                        COALESCE((SELECT json_group_array(json_object('emoji', emoji, 'employee_id', employee_id))
                         FROM (SELECT emoji, employee_id FROM message_reactions WHERE message_id=messages.id ORDER BY created_at, rowid)), '[]')
                 FROM messages WHERE room_id=?1 AND seq < ?2 ORDER BY seq DESC LIMIT ?3",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![room_id, before, limit], |r| {
                Ok(Message {
                    leader_card:None,
                    proposal:None,
                    address:r.get(10)?,
                    id: r.get(0)?,
                    room_id: r.get(1)?,
                    seq: r.get(2)?,
                    author_kind: author_kind_from(&r.get::<_, String>(3)?),
                    author_id: r.get(4)?,
                    body: r.get(5)?,
                    mentions: parse_vec::<Mention>(&r.get::<_, String>(6)?),
                    reactions: parse_vec::<MessageReaction>(&r.get::<_, String>(12)?),
                    image_reader:r.get(9)?,
                    reply_picture:r.get(11)?,
                    turn_id: r.get(7)?,
                    created_at: r.get::<_, i64>(8)? as u64,
                })
            })
            .map_err(|e| e.to_string())?;
        let mut out: Vec<Message> = rows.filter_map(|r| r.ok()).collect();
        out.reverse();
        Ok(out)
    }

    pub fn recent_messages(&self, room_id: &str, limit: i64) -> Result<Vec<Message>, String> {
        self.list_messages(room_id, None, limit)
    }

    /// Case-insensitive content/title search over active rooms, newest first.
    pub fn search_messages(&self, query: &str, limit: i64) -> Result<Vec<MessageSearchHit>, String> {
        let needle = query.trim();
        if needle.is_empty() {
            return Ok(Vec::new());
        }
        let limit = limit.clamp(1, 50);
        let mut stmt = self
            .conn
            .prepare(
                "SELECT m.room_id, r.title, m.id, m.seq, m.author_kind, m.author_id, m.body, m.created_at
                 FROM messages m JOIN rooms r ON r.id = m.room_id
                 WHERE r.archived = 0
                   AND (instr(lower(m.body), lower(?1)) > 0 OR instr(lower(r.title), lower(?1)) > 0)
                 ORDER BY m.created_at DESC, m.seq DESC LIMIT ?2",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![needle, limit], |r| {
                let body: String = r.get(6)?;
                Ok(MessageSearchHit {
                    room_id: r.get(0)?,
                    room_title: r.get(1)?,
                    message_id: r.get(2)?,
                    seq: r.get(3)?,
                    author_kind: author_kind_from(&r.get::<_, String>(4)?),
                    author_id: r.get(5)?,
                    snippet: message_snippet(&body, needle),
                    created_at: r.get::<_, i64>(7)? as u64,
                })
            })
            .map_err(|e| e.to_string())?;
        Ok(rows.filter_map(|r| r.ok()).collect())
    }

    // ---------------- turns ----------------

    pub fn insert_turn(&self, t: &Turn) -> Result<(), String> {
        self.conn
            .execute(
                "INSERT INTO turns (id,room_id,chain_id,trigger_message_id,employee_id,reason,depth,status,
                   session_id,output,error,tool_count,tools,duration_ms,started_at,ended_at,created_at)
                 VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17)",
                params![
                    t.id,
                    t.room_id,
                    t.chain_id,
                    t.trigger_message_id,
                    t.employee_id,
                    reason_str(&t.reason),
                    t.depth as i64,
                    turn_status_str(&t.status),
                    t.session_id,
                    t.output,
                    t.error,
                    t.tool_count as i64,
                    json_vec(&t.tools),
                    t.duration_ms.map(|v| v as i64),
                    t.started_at.map(|v| v as i64),
                    t.ended_at.map(|v| v as i64),
                    t.created_at as i64,
                ],
            )
            .map(|_| ())
            .map_err(|e| format!("insert turn: {e}"))
    }

    pub fn update_turn(&self, t: &Turn) -> Result<(), String> {
        self.conn
            .execute(
                "UPDATE turns SET status=?2, session_id=?3, output=?4, error=?5, tool_count=?6,
                   tools=?7, duration_ms=?8, started_at=?9, ended_at=?10 WHERE id=?1",
                params![
                    t.id,
                    turn_status_str(&t.status),
                    t.session_id,
                    t.output,
                    t.error,
                    t.tool_count as i64,
                    json_vec(&t.tools),
                    t.duration_ms.map(|v| v as i64),
                    t.started_at.map(|v| v as i64),
                    t.ended_at.map(|v| v as i64),
                ],
            )
            .map(|_| ())
            .map_err(|e| format!("update turn: {e}"))
    }

    pub fn get_turn(&self, id: &str) -> Result<Option<Turn>, String> {
        let sql = format!("SELECT {} FROM turns WHERE id=?1", Self::TURN_COLS);
        self.conn
            .query_row(&sql, params![id], Self::map_turn)
            .optional()
            .map_err(|e| format!("get turn: {e}"))
    }

    fn map_turn(r: &rusqlite::Row<'_>) -> rusqlite::Result<Turn> {
        Ok(Turn {
            id: r.get(0)?,
            room_id: r.get(1)?,
            chain_id: r.get(2)?,
            trigger_message_id: r.get(3)?,
            employee_id: r.get(4)?,
            reason: reason_from(&r.get::<_, String>(5)?),
            depth: r.get::<_, i64>(6)? as u32,
            status: turn_status_from(&r.get::<_, String>(7)?),
            session_id: r.get(8)?,
            output: r.get(9)?,
            error: r.get(10)?,
            tool_count: r.get::<_, i64>(11)? as u32,
            tools: parse_vec::<TurnTool>(&r.get::<_, String>(12)?),
            duration_ms: r.get::<_, Option<i64>>(13)?.map(|v| v as u64),
            started_at: r.get::<_, Option<i64>>(14)?.map(|v| v as u64),
            ended_at: r.get::<_, Option<i64>>(15)?.map(|v| v as u64),
            created_at: r.get::<_, i64>(16)? as u64,
        })
    }

    pub(super) fn turns_where(&self, clause: &str, args: &[&dyn rusqlite::ToSql]) -> Result<Vec<Turn>, String> {
        let sql = format!("SELECT {} FROM turns WHERE {} ORDER BY created_at ASC", Self::TURN_COLS, clause);
        let mut stmt = self.conn.prepare(&sql).map_err(|e| e.to_string())?;
        let rows = stmt.query_map(args, Self::map_turn).map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>().map_err(|e|e.to_string())
    }

    /// 一次查询（原先按 id 逐条 get，pump 每轮调用会放大成 O(n²)）。
    pub fn list_turns_by_room(&self, room_id: &str, limit: i64) -> Result<Vec<Turn>, String> {
        let sql = format!(
            "SELECT {} FROM turns WHERE room_id=?1 ORDER BY created_at DESC LIMIT ?2",
            Self::TURN_COLS
        );
        let mut stmt = self.conn.prepare(&sql).map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![room_id, limit], Self::map_turn)
            .map_err(|e| e.to_string())?;
        let mut out: Vec<Turn> = rows.filter_map(|r| r.ok()).collect();
        out.reverse();
        Ok(out)
    }

    /// 某员工最近的回合（跨房间），任务 tab 用。
    pub fn list_turns_by_employee(&self, employee_id: &str, limit: i64) -> Result<Vec<Turn>, String> {
        let sql = format!(
            "SELECT {} FROM turns WHERE employee_id=?1 ORDER BY created_at DESC LIMIT ?2",
            Self::TURN_COLS
        );
        let mut stmt = self.conn.prepare(&sql).map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![employee_id, limit], Self::map_turn)
            .map_err(|e| e.to_string())?;
        Ok(rows.filter_map(|r| r.ok()).collect())
    }

    pub fn list_chain(&self, chain_id: &str) -> Result<Vec<Turn>, String> {
        self.turns_where("chain_id=?1", &[&chain_id])
    }

    pub fn running_turns(&self) -> Result<Vec<Turn>, String> {
        self.turns_where("status IN ('queued','running')", &[])
    }

    pub fn count_running_global(&self) -> Result<u32, String> {
        self.conn
            .query_row("SELECT COUNT(*) FROM turns WHERE status='running'", [], |r| r.get::<_, i64>(0))
            .map(|v| v as u32)
            .map_err(|e| e.to_string())
    }

    // ---------------- memory index ----------------

    /// 一次查询取全部员工的记忆条数（公司页列表用）。
    pub fn memory_counts(&self) -> Result<Vec<(String, u32)>, String> {
        let mut stmt = self
            .conn
            .prepare("SELECT agent_id, facts FROM memory_index")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)? as u32)))
            .map_err(|e| e.to_string())?;
        Ok(rows.filter_map(|r| r.ok()).collect())
    }

    pub fn set_memory_index(&self, agent_id: &str, facts: u32, topics: u32) -> Result<(), String> {
        self.conn
            .execute(
                "INSERT INTO memory_index (agent_id, facts, topics, updated_at) VALUES (?1,?2,?3,?4)
                 ON CONFLICT(agent_id) DO UPDATE SET facts=?2, topics=?3, updated_at=?4",
                params![agent_id, facts as i64, topics as i64, now_ms() as i64],
            )
            .map(|_| ())
            .map_err(|e| format!("memory index: {e}"))
    }

    // ---------------- memory pending ----------------

    pub fn insert_pending(&self, p: &PendingMemory) -> Result<(), String> {
        self.conn
            .execute(
                "INSERT INTO memory_pending (id,employee_id,text,room_id,turn_id,status,created_at)
                 VALUES (?1,?2,?3,?4,?5,'pending',?6)",
                params![p.id, p.employee_id, p.text, p.room_id, p.turn_id, p.created_at as i64],
            )
            .map(|_| ())
            .map_err(|e| format!("insert pending: {e}"))
    }

    pub fn list_pending(&self, employee_id: &str) -> Result<Vec<PendingMemory>, String> {
        self.pending_for(Some(employee_id))
    }

    /// Inbox only includes current employees. Keep per-employee history intact on removal.
    pub fn pending_for(&self, employee_id: Option<&str>) -> Result<Vec<PendingMemory>, String> {
        let mut stmt = self
            .conn
            .prepare("SELECT id,employee_id,text,room_id,turn_id,created_at FROM memory_pending WHERE status='pending' AND (employee_id=?1 OR (?1 IS NULL AND employee_id IN (SELECT id FROM employees))) ORDER BY created_at ASC")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![employee_id], |r| {
                Ok(PendingMemory {
                    id: r.get(0)?,
                    employee_id: r.get(1)?,
                    text: r.get(2)?,
                    room_id: r.get(3)?,
                    turn_id: r.get(4)?,
                    created_at: r.get::<_, i64>(5)? as u64,
                })
            })
            .map_err(|e| e.to_string())?;
        Ok(rows.filter_map(|r| r.ok()).collect())
    }

    pub fn get_pending(&self, id: &str) -> Result<Option<PendingMemory>, String> {
        self.conn
            .query_row(
                "SELECT id,employee_id,text,room_id,turn_id,created_at FROM memory_pending WHERE id=?1 AND status='pending'",
                params![id],
                |r| {
                    Ok(PendingMemory {
                        id: r.get(0)?,
                        employee_id: r.get(1)?,
                        text: r.get(2)?,
                        room_id: r.get(3)?,
                        turn_id: r.get(4)?,
                        created_at: r.get::<_, i64>(5)? as u64,
                    })
                },
            )
            .optional()
            .map_err(|e| format!("get pending: {e}"))
    }

    pub fn set_pending_status(&self, id: &str, status: &str) -> Result<(), String> {
        self.conn
            .execute("UPDATE memory_pending SET status=?2 WHERE id=?1", params![id, status])
            .map(|_| ())
            .map_err(|e| format!("pending status: {e}"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn emp(id: &str, name: &str) -> Employee {
        Employee {
            id: id.into(),
            name: name.into(),
            role: "逆向 · 二进制分析".into(),
            purpose: "还原协议".into(),
            model_chain: vec!["opus-4.6".into()],
            avatar: Some(AgentAvatar { style: "personas".into(), seed: "abc".into(), options: serde_json::json!({}) }),
            status: EmployeeStatus::Idle,
            task: String::new(),
            system_prompt: "你是逆向分析师".into(),
            skills: vec!["ghidra".into()],
            staff_kind: Default::default(),
            builtin: false,
            created_at: 1,
            updated_at: 1,
        }
    }

    fn room(id: &str) -> Room {
        Room {
            id: id.into(),
            cover_version: None,
            team: None,
            kind: RoomKind::Group,
            title: "逆向小队".into(),
            project_id: None,
            cwd: Some("C:/proj".into()),
            employee_ids: vec!["e1".into(), "e2".into()],
            duty_employee_id: Some("e1".into()),
            reply_mode: ReplyMode::Duty,
            relay_depth_limit: 3,
            parallel_limit: 3,
            digest: None,
            digest_upto_seq: 0,
            last_message_at: None,
            last_preview: None,
            archived: false,
            unread: 0,
            created_at: 1,
            updated_at: 1,
        }
    }

    #[test]
    fn schema_is_idempotent() {
        let s = CompanyStore::open_memory().unwrap();
        s.upsert_employee(&emp("e1", "逆向分析师")).unwrap();
        drop(s);
    }

    #[test]
    fn skill_assignment_is_atomic_and_preserves_other_fields() {
        let mut store=CompanyStore::open_memory().unwrap();
        let a=emp("a","Alice");let mut b=emp("b","Bob");b.skills.push("design".into());
        store.upsert_employee(&a).unwrap();store.upsert_employee(&b).unwrap();
        assert!(store.assign_skill("ux","design", &["a".into(),"gone".into()]).is_err());
        assert_eq!(store.get_employee("a").unwrap().unwrap().skills,a.skills);
        store.assign_skill("ux","design", &["a".into()]).unwrap();
        let got=store.get_employee("a").unwrap().unwrap();
        assert!(got.skills.contains(&"ux".to_string()));assert_eq!(got.model_chain,a.model_chain);
        assert_eq!(store.get_employee("b").unwrap().unwrap().skills,a.skills);
    }

    #[test]
    fn employee_roundtrip_keeps_avatar_and_chain() {
        let s = CompanyStore::open_memory().unwrap();
        s.upsert_employee(&emp("e1", "逆向分析师")).unwrap();
        let got = s.get_employee("e1").unwrap().unwrap();
        assert_eq!(got.name, "逆向分析师");
        assert_eq!(got.model_chain, vec!["opus-4.6"]);
        assert_eq!(got.avatar.unwrap().style, "personas");
        assert_eq!(got.skills, vec!["ghidra"]);
    }

    #[test]
    fn room_cover_is_versioned_and_independent_of_members() {
        let db = CompanyStore::open_memory().unwrap();
        let mut group = room("g");
        db.insert_room(&group).unwrap();
        let version = db.set_room_cover("g", Some(vec![1])).unwrap().unwrap();
        group.employee_ids.push("new".into());
        db.update_room(&group).unwrap();
        assert_eq!(db.list_rooms(false).unwrap()[0].cover_version.as_ref(), Some(&version));
        assert_eq!(db.room_cover("g", &version).unwrap(), Some(vec![1]));
        db.set_room_cover("g", Some(vec![2])).unwrap();
        assert!(db.room_cover("g", &version).unwrap().is_none());
        db.set_room_cover("g", None).unwrap();
        assert!(db.get_room("g").unwrap().unwrap().cover_version.is_none());
        let mut dm = room("d");
        dm.kind = RoomKind::Dm;
        db.insert_room(&dm).unwrap();
        assert!(db.set_room_cover("d", Some(vec![1])).is_err());
    }

    #[test]
    fn builtin_avatar_edit_preserves_active_task_and_protection() {
        let db = CompanyStore::open_memory().unwrap();
        let mut hr = emp(HR_EMPLOYEE_ID, "HR");
        hr.builtin = true;
        db.upsert_employee(&hr).unwrap();
        db.set_employee_status(&hr.id, &EmployeeStatus::Working, "review").unwrap();
        let mut avatar = hr.avatar.unwrap();
        avatar.seed = "new".into();
        let updated = db.set_avatar(&hr.id, &avatar).unwrap();
        assert_eq!(updated.avatar.unwrap().seed, "new");
        assert!(updated.builtin);
        assert_eq!(updated.task, "review");
    }

    #[test]
    fn room_roundtrip_preserves_members_and_mode() {
        let s = CompanyStore::open_memory().unwrap();
        s.insert_room(&room("r1")).unwrap();
        let got = s.get_room("r1").unwrap().unwrap();
        assert_eq!(got.employee_ids.len(), 2);
        assert_eq!(got.reply_mode, ReplyMode::Duty);
        assert_eq!(got.relay_depth_limit, 3);
    }

    #[test]
    fn messages_are_sequenced_per_room() {
        let s = CompanyStore::open_memory().unwrap();
        s.insert_room(&room("r1")).unwrap();
        for i in 0..3 {
            let seq = s.next_seq("r1").unwrap();
            let m = Message::new("r1", seq, AuthorKind::Owner, None, &format!("msg {i}"));
            s.insert_message(&m).unwrap();
        }
        let list = s.list_messages("r1", None, 10).unwrap();
        assert_eq!(list.len(), 3);
        assert_eq!(list[0].seq, 1);
        assert_eq!(list[2].seq, 3);
        assert!(list[2].body.contains("msg 2"));
    }

    #[test]
    fn paging_before_seq_works() {
        let s = CompanyStore::open_memory().unwrap();
        s.insert_room(&room("r1")).unwrap();
        for _ in 0..5 {
            let seq = s.next_seq("r1").unwrap();
            s.insert_message(&Message::new("r1", seq, AuthorKind::Owner, None, "x")).unwrap();
        }
        let page = s.list_messages("r1", Some(4), 10).unwrap();
        assert_eq!(page.len(), 3);
        assert_eq!(page.last().unwrap().seq, 3);
    }

    #[test]
    fn unread_counts_and_clears() {
        let s = CompanyStore::open_memory().unwrap();
        s.insert_room(&room("r1")).unwrap();
        s.touch_room("r1", "新消息", true).unwrap();
        s.touch_room("r1", "又一条", true).unwrap();
        assert_eq!(s.get_room("r1").unwrap().unwrap().unread, 2);
        s.mark_room_read("r1").unwrap();
        assert_eq!(s.get_room("r1").unwrap().unwrap().unread, 0);
    }

    #[test]
    fn turns_roundtrip_and_chain_listing() {
        let s = CompanyStore::open_memory().unwrap();
        let mut t = Turn {
            id: "t1".into(),
            room_id: "r1".into(),
            chain_id: "c1".into(),
            trigger_message_id: "m1".into(),
            employee_id: "e1".into(),
            reason: TurnReason::Mention,
            depth: 0,
            status: TurnStatus::Queued,
            session_id: None,
            output: None,
            error: None,
            tool_count: 0,
            tools: vec![],
            duration_ms: None,
            started_at: None,
            ended_at: None,
            created_at: 1,
        };
        s.insert_turn(&t).unwrap();
        t.status = TurnStatus::Done;
        t.output = Some("做完了".into());
        t.tool_count = 7;
        s.update_turn(&t).unwrap();
        let got = s.get_turn("t1").unwrap().unwrap();
        assert_eq!(got.status, TurnStatus::Done);
        assert_eq!(got.output.as_deref(), Some("做完了"));
        assert_eq!(s.list_chain("c1").unwrap().len(), 1);
    }

    #[test]
    fn pending_memory_lifecycle() {
        let s = CompanyStore::open_memory().unwrap();
        let p = PendingMemory {
            id: "p1".into(),
            employee_id: "e1".into(),
            text: "登录接口先看 x-sig".into(),
            room_id: Some("r1".into()),
            turn_id: None,
            created_at: 1,
        };
        s.insert_pending(&p).unwrap();
        assert_eq!(s.list_pending("e1").unwrap().len(), 1);
        assert!(s.pending_for(None).unwrap().is_empty());
        s.upsert_employee(&emp("e1", "Alice")).unwrap();
        assert_eq!(s.pending_for(None).unwrap().len(), 1);
        s.set_pending_status("p1", "accepted").unwrap();
        assert!(s.list_pending("e1").unwrap().is_empty());
        assert!(s.pending_for(None).unwrap().is_empty());
        assert!(s.get_pending("p1").unwrap().is_none());
    }

    #[test]
    fn memory_index_roundtrip() {
        let s = CompanyStore::open_memory().unwrap();
        // 表必须存在（曾经只在文档里有，运行时 counts 恒为空）
        s.set_memory_index("e1", 42, 3).unwrap();
        let counts = s.memory_counts().unwrap();
        assert_eq!(counts, vec![("e1".to_string(), 42u32)]);
        s.set_memory_index("e1", 43, 3).unwrap();
        assert_eq!(s.memory_counts().unwrap()[0].1, 43);
    }

    #[test]
    fn archived_rooms_are_hidden_by_default() {
        let s = CompanyStore::open_memory().unwrap();
        s.insert_room(&room("r1")).unwrap();
        assert_eq!(s.list_rooms(false).unwrap().len(), 1);
        s.set_room_archived("r1", true).unwrap();
        assert_eq!(s.list_rooms(false).unwrap().len(), 0);
        assert_eq!(s.list_rooms(true).unwrap().len(), 1);
    }

    #[test]
    fn message_search_matches_body_and_title_case_insensitively() {
        let s = CompanyStore::open_memory().unwrap();
        let mut r = room("r1");
        r.title = "Release planning".into();
        s.insert_room(&r).unwrap();
        s.insert_message(&Message::new("r1", 1, AuthorKind::Owner, None, "Please check the Offline Report findings")).unwrap();
        s.insert_message(&Message::new("r1", 2, AuthorKind::Employee, Some("e1"), "unrelated note")).unwrap();
        let hits = s.search_messages("offline report", 40).unwrap();
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].room_title, "Release planning");
        assert!(hits[0].snippet.contains("Offline Report"));
        assert_eq!(s.search_messages("planning", 40).unwrap().len(), 2);
        assert!(s.search_messages("", 40).unwrap().is_empty());
        s.set_room_archived("r1", true).unwrap();
        assert!(s.search_messages("offline report", 40).unwrap().is_empty());
    }

    #[test]
    fn corrupt_company_database_is_never_overwritten() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("company.db");
        let garbage = b"this is not a sqlite database";
        std::fs::write(&path, garbage).unwrap();
        assert!(CompanyStore::open(&path).is_err());
        assert_eq!(std::fs::read(&path).unwrap(), garbage);
    }
}
