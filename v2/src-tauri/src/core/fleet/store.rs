//! core/fleet/store — SQLite ledger, ported from src/main/fleet/FleetStore.ts.
//! Schema is byte-identical to the TS version so migrated fleet.db files open cleanly.
//! WAL mode + lightweight PRAGMA-driven migrations mirror the TS migration pattern.

use std::path::Path;

use rusqlite::{params, Connection};

use super::types::*;

/// Byte-identical port of the TS SCHEMA constant — do not reformat.
const SCHEMA: &str = r#"
CREATE TABLE IF NOT EXISTS tasks (
	id TEXT PRIMARY KEY,
	project_id TEXT NOT NULL,
	title TEXT NOT NULL,
	intake_text TEXT NOT NULL,
	clarify_log TEXT NOT NULL DEFAULT '[]',
	understanding TEXT,
	consent TEXT,
	budget TEXT,
	plan TEXT,
	status TEXT NOT NULL,
	workspace_dir TEXT,
	leader_session_id TEXT,
	reject_reason TEXT,
	created_at INTEGER NOT NULL,
	updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tasks_project ON tasks(project_id);
CREATE INDEX IF NOT EXISTS idx_tasks_status ON tasks(status);

CREATE TABLE IF NOT EXISTS subtasks (
	id TEXT PRIMARY KEY,
	task_id TEXT NOT NULL REFERENCES tasks(id),
	node_id TEXT NOT NULL,
	seq INTEGER NOT NULL,
	kind TEXT NOT NULL,
	role TEXT NOT NULL,
	agent_entity_id TEXT,
	title TEXT NOT NULL,
	brief TEXT NOT NULL,
	deps TEXT NOT NULL DEFAULT '[]',
	expected_artifacts TEXT,
	check_command TEXT,
	model_chain TEXT,
	timeout_minutes INTEGER,
	started_at INTEGER,
	status TEXT NOT NULL,
	session_id TEXT,
	session_file TEXT,
	dispatch_id TEXT,
	base_sha TEXT,
	result_summary TEXT,
	retry_count INTEGER NOT NULL DEFAULT 0,
	rework_count INTEGER NOT NULL DEFAULT 0,
	failover_count INTEGER NOT NULL DEFAULT 0,
	created_at INTEGER NOT NULL,
	updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_subtasks_task ON subtasks(task_id);
CREATE INDEX IF NOT EXISTS idx_subtasks_status ON subtasks(status);

CREATE TABLE IF NOT EXISTS artifacts (
	id TEXT PRIMARY KEY,
	task_id TEXT NOT NULL,
	subtask_id TEXT NOT NULL,
	path TEXT NOT NULL,
	kind TEXT NOT NULL,
	summary TEXT,
	created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_artifacts_task ON artifacts(task_id);

CREATE TABLE IF NOT EXISTS agents (
	id TEXT PRIMARY KEY,
	name TEXT NOT NULL,
	description TEXT NOT NULL DEFAULT '',
	role TEXT NOT NULL,
	system_prompt TEXT NOT NULL,
	model_chain TEXT NOT NULL,
	permission_profile TEXT NOT NULL DEFAULT 'default',
	knowledge_dir TEXT NOT NULL,
	builtin INTEGER NOT NULL DEFAULT 0,
	stats TEXT NOT NULL DEFAULT '{}',
	created_at INTEGER NOT NULL,
	updated_at INTEGER NOT NULL,
	UNIQUE(role)
);

CREATE TABLE IF NOT EXISTS teams (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  roles TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS playbooks (
	id TEXT PRIMARY KEY,
	title TEXT NOT NULL,
	goal TEXT NOT NULL,
	intake_summary TEXT NOT NULL,
	plan_json TEXT NOT NULL,
	created_at INTEGER NOT NULL,
	use_count INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS leases (
	subtask_id TEXT PRIMARY KEY,
	acquired_at INTEGER NOT NULL,
	ttl_ms INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS budget_ledger (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	task_id TEXT NOT NULL,
	provider TEXT NOT NULL,
	tokens_in INTEGER NOT NULL DEFAULT 0,
	tokens_out INTEGER NOT NULL DEFAULT 0,
	cost_est REAL NOT NULL DEFAULT 0,
	ts INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_budget_task ON budget_ledger(task_id);
CREATE TABLE IF NOT EXISTS failures (
    id TEXT PRIMARY KEY,
    task_id TEXT NOT NULL,
    subtask_id TEXT,
    role TEXT NOT NULL DEFAULT '',
    class TEXT NOT NULL,
    reason TEXT NOT NULL,
    ts INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_failures_role ON failures(role);

CREATE TABLE IF NOT EXISTS playbook_injections (
    task_id TEXT NOT NULL,
    playbook_id TEXT NOT NULL,
    PRIMARY KEY (task_id, playbook_id)
);
CREATE TABLE IF NOT EXISTS lesson_injections (
    task_id TEXT NOT NULL,
    lesson_id TEXT NOT NULL,
    PRIMARY KEY (task_id, lesson_id)
);

CREATE TABLE IF NOT EXISTS lessons (
    id TEXT PRIMARY KEY,
    role TEXT NOT NULL DEFAULT '',
    failure_class TEXT NOT NULL,
    lesson TEXT NOT NULL,
    evidence TEXT,
    adopted_count INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS approvals (
	id TEXT PRIMARY KEY,
	task_id TEXT NOT NULL,
	kind TEXT NOT NULL,
	payload TEXT NOT NULL,
	status TEXT NOT NULL DEFAULT 'pending',
	created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS events (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	task_id TEXT NOT NULL,
	type TEXT NOT NULL,
	payload TEXT NOT NULL,
	ts INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_events_task ON events(task_id);
"#;

fn parse_json<T: serde::de::DeserializeOwned>(text: Option<String>, fallback: T) -> T {
    match text {
        Some(t) if !t.is_empty() => serde_json::from_str(&t).unwrap_or(fallback),
        _ => fallback,
    }
}

fn to_json<T: serde::Serialize>(value: &T) -> Result<String, String> {
    serde_json::to_string(value).map_err(|e| format!("json encode failed: {e}"))
}

pub fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::SystemTime::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

pub struct FleetStore {
    conn: std::sync::Mutex<Connection>,
}

impl FleetStore {
    /// Open (or create) the ledger. Pass `:memory:` for tests — mirrors TS design where
    /// the write path has no host-shell dependencies.
    pub fn open(path: &Path) -> Result<Self, String> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).map_err(|e| format!("mkdir failed: {e}"))?;
        }
        let db = Connection::open(path).map_err(|e| format!("open db failed: {e}"))?;
        Self::init(db)
    }

    pub fn open_memory() -> Result<Self, String> {
        let db = Connection::open_in_memory().map_err(|e| format!("open memory db failed: {e}"))?;
        Self::init(db)
    }

    fn init(db: Connection) -> Result<Self, String> {
        db.execute_batch("PRAGMA journal_mode = WAL;").map_err(|e| e.to_string())?;
        db.execute_batch(SCHEMA).map_err(|e| format!("schema failed: {e}"))?;
        let store = Self { conn: std::sync::Mutex::new(db) };
        store.run_lightweight_migrations()?;
        // Record the schema generation so future migrations can branch on it
        // instead of probing every column forever.
        let _ = store.conn().pragma_update(None, "user_version", 1i64);
        Ok(store)
    }

    /// Connection access — poison-tolerant lock. rusqlite Connection is Send but !Sync
    /// (statement-cache RefCell); the mutex is the standard sharing pattern and makes
    /// the whole store Sync for Tauri managed state.
    fn conn(&self) -> std::sync::MutexGuard<'_, Connection> {
        self.conn.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Lightweight migrations — identical to TS: PRAGMA table_info probe then conditional ALTER.
    fn run_lightweight_migrations(&self) -> Result<(), String> {
        if !self.has_column("agents", "description")? {
            self.conn()
                .execute_batch("ALTER TABLE agents ADD COLUMN description TEXT NOT NULL DEFAULT ''")
                .map_err(|e| e.to_string())?;
        }
        if !self.has_column("tasks", "agent_ids")? {
            self.conn().execute_batch("ALTER TABLE tasks ADD COLUMN agent_ids TEXT").map_err(|e| e.to_string())?;
        }
        if !self.has_column("subtasks", "timeout_minutes")? {
            self.conn().execute_batch("ALTER TABLE subtasks ADD COLUMN timeout_minutes INTEGER").map_err(|e| e.to_string())?;
        }
        self.conn()
            .execute_batch(
                "CREATE TABLE IF NOT EXISTS decisions (
                    id TEXT PRIMARY KEY,
                    task_id TEXT NOT NULL,
                    subtask_id TEXT,
                    kind TEXT NOT NULL,
                    question TEXT NOT NULL,
                    detail TEXT,
                    status TEXT NOT NULL DEFAULT 'pending',
                    answer TEXT,
                    created_at INTEGER NOT NULL,
                    resolved_at INTEGER
                )",
            )
            .map_err(|e| e.to_string())?;
        if !self.has_column("tasks", "archived")? {
            self.conn().execute_batch("ALTER TABLE tasks ADD COLUMN archived INTEGER NOT NULL DEFAULT 0").map_err(|e| e.to_string())?;
        }
        if !self.has_column("teams", "model_chain")? {
            self.conn().execute_batch("ALTER TABLE teams ADD COLUMN model_chain TEXT").map_err(|e| e.to_string())?;
        }
        if !self.has_column("subtasks", "dispatch_id")? {
            self.conn().execute_batch("ALTER TABLE subtasks ADD COLUMN dispatch_id TEXT").map_err(|e| e.to_string())?;
        }
        if !self.has_column("subtasks", "session_file")? {
            self.conn().execute_batch("ALTER TABLE subtasks ADD COLUMN session_file TEXT").map_err(|e| e.to_string())?;
        }
        if !self.has_column("subtasks", "base_sha")? {
            self.conn().execute_batch("ALTER TABLE subtasks ADD COLUMN base_sha TEXT").map_err(|e| e.to_string())?;
        }
        if !self.has_column("subtasks", "started_at")? {
            self.conn().execute_batch("ALTER TABLE subtasks ADD COLUMN started_at INTEGER").map_err(|e| e.to_string())?;
        }
        Ok(())
    }

    fn has_column(&self, table: &str, column: &str) -> Result<bool, String> {
        let conn_guard_1 = self.conn();
        let mut stmt = conn_guard_1.prepare(&format!("PRAGMA table_info({table})")).map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |row| row.get::<_, String>(1))
            .map_err(|e| e.to_string())?
            .filter_map(|r| r.ok())
            .collect::<Vec<_>>();
        Ok(rows.iter().any(|c| c == column))
    }

    // ---- tasks ----

    pub fn insert_task(&self, task: &FleetTask) -> Result<(), String> {
        self.conn()
            .execute(
                "INSERT INTO tasks (id, project_id, title, intake_text, clarify_log, understanding, consent, budget, plan, status, workspace_dir, leader_session_id, reject_reason, agent_ids, created_at, updated_at, archived)
                 VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17)",
                params![
                    task.id,
                    task.project_id,
                    task.title,
                    task.intake_text,
                    to_json(&task.clarify_log)?,
                    task.understanding.as_ref().map(to_json).transpose()?,
                    task.consent.as_ref().map(to_json).transpose()?,
                    task.budget.as_ref().map(to_json).transpose()?,
                    task.plan.as_ref().map(to_json).transpose()?,
                    serde_json::to_string(&task.status).map_err(|e| e.to_string())?.trim_matches('"').to_string(),
                    task.workspace_dir,
                    task.leader_session_id,
                    task.reject_reason,
                    task.agent_ids.as_ref().map(to_json).transpose()?,
                    task.created_at as i64,
                    task.updated_at as i64,
                    if task.archived { 1 } else { 0 },
                ],
            )
            .map_err(|e| format!("insert task failed: {e}"))?;
        Ok(())
    }

    fn row_to_task(row: &rusqlite::Row) -> rusqlite::Result<FleetTask> {
        let status_text: String = row.get(9)?;
        Ok(FleetTask {
            id: row.get(0)?,
            project_id: row.get(1)?,
            title: row.get(2)?,
            intake_text: row.get(3)?,
            clarify_log: parse_json(row.get::<_, Option<String>>(4)?, vec![]),
            understanding: row.get::<_, Option<String>>(5)?.and_then(|t| serde_json::from_str(&t).ok()),
            consent: row.get::<_, Option<String>>(6)?.and_then(|t| serde_json::from_str(&t).ok()),
            budget: row.get::<_, Option<String>>(7)?.and_then(|t| serde_json::from_str(&t).ok()),
            plan: row.get::<_, Option<String>>(8)?.and_then(|t| serde_json::from_str(&t).ok()),
            status: serde_json::from_str(&format!("\"{status_text}\"")).unwrap_or(FleetTaskStatus::Intake),
            workspace_dir: row.get(10)?,
            leader_session_id: row.get(11)?,
            reject_reason: row.get(12)?,
            agent_ids: row.get::<_, Option<String>>(13)?.and_then(|t| serde_json::from_str(&t).ok()),
            created_at: row.get::<_, i64>(14)? as u64,
            updated_at: row.get::<_, i64>(15)? as u64,
            archived: row.get::<_, Option<i64>>(16)?.unwrap_or(0) != 0,
        })
    }

    const TASK_COLS: &'static str =
        "id, project_id, title, intake_text, clarify_log, understanding, consent, budget, plan, status, workspace_dir, leader_session_id, reject_reason, agent_ids, created_at, updated_at, archived";

    pub fn get_task(&self, id: &str) -> Result<Option<FleetTask>, String> {
        let sql = format!("SELECT {} FROM tasks WHERE id = ?1", Self::TASK_COLS);
        let conn_guard_2 = self.conn();
        let mut stmt = conn_guard_2.prepare(&sql).map_err(|e| e.to_string())?;
        let mut rows = stmt.query_map(params![id], Self::row_to_task).map_err(|e| e.to_string())?;
        match rows.next() {
            Some(Ok(t)) => Ok(Some(t)),
            Some(Err(e)) => Err(e.to_string()),
            None => Ok(None),
        }
    }

    pub fn list_tasks(&self, project_id: &str) -> Result<Vec<FleetTask>, String> {
        let sql = format!(
            "SELECT {} FROM tasks WHERE project_id = ?1 AND archived = 0 ORDER BY updated_at DESC",
            Self::TASK_COLS
        );
        let conn_guard_3 = self.conn();
        let mut stmt = conn_guard_3.prepare(&sql).map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![project_id], Self::row_to_task)
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;
        Ok(rows)
    }

    /// Hide a task from the board without deleting its ledger or workspace.
    pub fn archive_task(&self, id: &str, archived: bool) -> Result<(), String> {
        self.conn()
            .execute(
                "UPDATE tasks SET archived = ?1, updated_at = ?2 WHERE id = ?3",
                params![if archived { 1 } else { 0 }, now_ms() as i64, id],
            )
            .map_err(|e| format!("archive task failed: {e}"))?;
        Ok(())
    }

    pub fn update_task_status(&self, id: &str, status: FleetTaskStatus) -> Result<(), String> {
        let status_text = serde_json::to_string(&status).map_err(|e| e.to_string())?.trim_matches('"').to_string();
        self.conn()
            .execute(
                "UPDATE tasks SET status = ?1, updated_at = ?2 WHERE id = ?3",
                params![status_text, now_ms() as i64, id],
            )
            .map_err(|e| format!("update task status failed: {e}"))?;
        Ok(())
    }

    // ---- subtasks ----

    pub fn insert_subtask(&self, st: &FleetSubtask) -> Result<(), String> {
        let kind = serde_json::to_string(&st.kind).map_err(|e| e.to_string())?.trim_matches('"').to_string();
        let status = serde_json::to_string(&st.status).map_err(|e| e.to_string())?.trim_matches('"').to_string();
        self.conn()
            .execute(
                "INSERT INTO subtasks (id, task_id, node_id, seq, kind, role, agent_entity_id, title, brief, deps, expected_artifacts, check_command, model_chain, timeout_minutes, started_at, status, session_id, result_summary, retry_count, rework_count, failover_count, created_at, updated_at, session_file, base_sha, dispatch_id)
                 VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18,?19,?20,?21,?22,?23,?24,?25,?26)",
                params![
                    st.id,
                    st.task_id,
                    st.node_id,
                    st.seq as i64,
                    kind,
                    st.role,
                    st.agent_entity_id,
                    st.title,
                    st.brief,
                    to_json(&st.deps)?,
                    st.expected_artifacts.as_ref().map(to_json).transpose()?,
                    st.check_command,
                    st.model_chain.as_ref().map(to_json).transpose()?,
                    st.timeout_minutes.map(|v| v as i64),
                    st.started_at.map(|v| v as i64),
                    status,
                    st.session_id,
                    st.result_summary,
                    st.retry_count as i64,
                    st.rework_count as i64,
                    st.failover_count as i64,
                    st.created_at as i64,
                    st.updated_at as i64,
                    st.session_file,
                    st.base_sha,
                    st.dispatch_id,
                ],
            )
            .map_err(|e| format!("insert subtask failed: {e}"))?;
        Ok(())
    }

    fn row_to_subtask(row: &rusqlite::Row) -> rusqlite::Result<FleetSubtask> {
        let kind_text: String = row.get(4)?;
        let status_text: String = row.get(15)?;
        Ok(FleetSubtask {
            id: row.get(0)?,
            task_id: row.get(1)?,
            node_id: row.get(2)?,
            seq: row.get::<_, i64>(3)? as u32,
            kind: serde_json::from_str(&format!("\"{kind_text}\"")).unwrap_or(FleetSubtaskKind::Agent),
            role: row.get(5)?,
            agent_entity_id: row.get(6)?,
            title: row.get(7)?,
            brief: row.get(8)?,
            deps: parse_json(row.get::<_, Option<String>>(9)?, vec![]),
            expected_artifacts: row.get::<_, Option<String>>(10)?.and_then(|t| serde_json::from_str(&t).ok()),
            check_command: row.get(11)?,
            model_chain: row.get::<_, Option<String>>(12)?.and_then(|t| serde_json::from_str(&t).ok()),
            timeout_minutes: row.get::<_, Option<i64>>(13)?.map(|v| v as u32),
            started_at: row.get::<_, Option<i64>>(14)?.map(|v| v as u64),
            status: serde_json::from_str(&format!("\"{status_text}\"")).unwrap_or(FleetSubtaskStatus::Queued),
            session_id: row.get(16)?,
            result_summary: row.get(17)?,
            retry_count: row.get::<_, i64>(18)? as u32,
            rework_count: row.get::<_, i64>(19)? as u32,
            failover_count: row.get::<_, i64>(20)? as u32,
            created_at: row.get::<_, i64>(21)? as u64,
            updated_at: row.get::<_, i64>(22)? as u64,
            session_file: row.get::<_, Option<String>>(23)?,
            base_sha: row.get::<_, Option<String>>(24)?,
            dispatch_id: row.get::<_, Option<String>>(25)?,
        })
    }

    const SUBTASK_COLS: &'static str =
        "id, task_id, node_id, seq, kind, role, agent_entity_id, title, brief, deps, expected_artifacts, check_command, model_chain, timeout_minutes, started_at, status, session_id, result_summary, retry_count, rework_count, failover_count, created_at, updated_at, session_file, base_sha, dispatch_id";

    pub fn list_subtasks(&self, task_id: &str) -> Result<Vec<FleetSubtask>, String> {
        let sql = format!("SELECT {} FROM subtasks WHERE task_id = ?1 ORDER BY seq", Self::SUBTASK_COLS);
        let conn_guard_4 = self.conn();
        let mut stmt = conn_guard_4.prepare(&sql).map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![task_id], Self::row_to_subtask)
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;
        Ok(rows)
    }

    pub fn update_subtask_status(&self, id: &str, status: FleetSubtaskStatus) -> Result<(), String> {
        let status_text = serde_json::to_string(&status).map_err(|e| e.to_string())?.trim_matches('"').to_string();
        self.conn()
            .execute(
                "UPDATE subtasks SET status = ?1, updated_at = ?2 WHERE id = ?3",
                params![status_text, now_ms() as i64, id],
            )
            .map_err(|e| format!("update subtask status failed: {e}"))?;
        Ok(())
    }

    // ---- events ----

    /// Append to the event stream — the only cross-party communication surface.
    pub fn append_event(&self, task_id: &str, event_type: FleetEventType, payload: &serde_json::Value) -> Result<i64, String> {
        let type_text = serde_json::to_string(&event_type).map_err(|e| e.to_string())?.trim_matches('"').to_string();
        self.conn()
            .execute(
                "INSERT INTO events (task_id, type, payload, ts) VALUES (?1,?2,?3,?4)",
                params![task_id, type_text, payload.to_string(), now_ms() as i64],
            )
            .map_err(|e| format!("append event failed: {e}"))?;
        Ok(self.conn().last_insert_rowid())
    }

    pub fn list_events(&self, task_id: &str) -> Result<Vec<FleetEvent>, String> {
        let conn_guard_10 = self.conn();
        let mut stmt = conn_guard_10
            
            .prepare("SELECT id, task_id, type, payload, ts FROM events WHERE task_id = ?1 ORDER BY id")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![task_id], |row| {
                let type_text: String = row.get(2)?;
                let payload_text: String = row.get(3)?;
                Ok(FleetEvent {
                    id: row.get(0)?,
                    task_id: row.get(1)?,
                    event_type: serde_json::from_str(&format!("\"{type_text}\"")).unwrap_or(FleetEventType::TaskStatus),
                    payload: serde_json::from_str(&payload_text).unwrap_or(serde_json::Value::Null),
                    ts: row.get::<_, i64>(4)? as u64,
                })
            })
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;
        Ok(rows)
    }

    // ---- artifacts ----

    pub fn insert_artifact(&self, artifact: &FleetArtifact) -> Result<(), String> {
        let kind = serde_json::to_string(&artifact.kind).map_err(|e| e.to_string())?.trim_matches('"').to_string();
        self.conn()
            .execute(
                "INSERT INTO artifacts (id, task_id, subtask_id, path, kind, summary, created_at) VALUES (?1,?2,?3,?4,?5,?6,?7)",
                params![
                    artifact.id,
                    artifact.task_id,
                    artifact.subtask_id,
                    artifact.path,
                    kind,
                    artifact.summary,
                    artifact.created_at as i64
                ],
            )
            .map_err(|e| format!("insert artifact failed: {e}"))?;
        Ok(())
    }

    // ---- leases ----

    pub fn acquire_lease(&self, subtask_id: &str, ttl_ms: u64) -> Result<bool, String> {
        // Lease is valid only if absent or expired — mirrors TS lease semantics.
        let now = now_ms() as i64;
        let existing: Option<(i64, i64)> = self.conn()
            
            .query_row(
                "SELECT acquired_at, ttl_ms FROM leases WHERE subtask_id = ?1",
                params![subtask_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .ok();
        if let Some((acquired, ttl)) = existing {
            if now - acquired < ttl {
                return Ok(false); // still held
            }
        }
        self.conn()
            .execute(
                "INSERT OR REPLACE INTO leases (subtask_id, acquired_at, ttl_ms) VALUES (?1,?2,?3)",
                params![subtask_id, now, ttl_ms as i64],
            )
            .map_err(|e| format!("acquire lease failed: {e}"))?;
        Ok(true)
    }

    /// Push a running subtask's lease forward. Without renewal a 5-minute TTL
    /// expires mid-task and recovery treats a healthy worker as orphaned.
    pub fn renew_lease(&self, subtask_id: &str, ttl_ms: u64) -> Result<(), String> {
        let expires = crate::core::fleet::store::now_ms() as i64 + ttl_ms as i64;
        self.conn()
            .execute(
                "UPDATE leases SET expires_at = ?1 WHERE subtask_id = ?2",
                params![expires, subtask_id],
            )
            .map_err(|e| format!("renew lease failed: {e}"))?;
        Ok(())
    }

    pub fn release_lease(&self, subtask_id: &str) -> Result<(), String> {
        self.conn()
            .execute("DELETE FROM leases WHERE subtask_id = ?1", params![subtask_id])
            .map_err(|e| format!("release lease failed: {e}"))?;
        Ok(())
    }

    // ---- budget ledger ----

    /// Cost accounting: terminal usage snapshots land here — success and failure both,
    /// rework/timeout tokens are costs too. cost_est stays 0 until pricing data exists; tokens are hard currency.
    pub fn record_budget(&self, task_id: &str, provider: &str, tokens_in: u64, tokens_out: u64, cost_est: f64) -> Result<(), String> {
        self.conn()
            .execute(
                "INSERT INTO budget_ledger (task_id, provider, tokens_in, tokens_out, cost_est, ts) VALUES (?1,?2,?3,?4,?5,?6)",
                params![task_id, provider, tokens_in as i64, tokens_out as i64, cost_est, now_ms() as i64],
            )
            .map_err(|e| format!("record budget failed: {e}"))?;
        Ok(())
    }

    /// Delete a task and everything hanging off it. The workspace directory is
    /// left on disk (it is the operator's evidence) — only ledger rows go.
    pub fn delete_task(&self, task_id: &str) -> Result<(), String> {
        let conn = self.conn();
        // Collect ids FIRST: deleting subtasks first would leave their leases
        // orphaned, because the subquery below would already be empty.
        let subtask_ids: Vec<String> = {
            let mut stmt = conn
                .prepare("SELECT id FROM subtasks WHERE task_id = ?1")
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(params![task_id], |row| row.get::<_, String>(0))
                .map_err(|e| e.to_string())?;
            rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())?
        };
        for id in &subtask_ids {
            conn.execute("DELETE FROM leases WHERE subtask_id = ?1", params![id]).ok();
        }
        for table in ["subtasks", "events", "artifacts", "budget_ledger"] {
            conn.execute(&format!("DELETE FROM {table} WHERE task_id = ?1"), params![task_id])
                .map_err(|e| format!("delete {table} failed: {e}"))?;
        }
        conn.execute("DELETE FROM tasks WHERE id = ?1", params![task_id])
            .map_err(|e| format!("delete task failed: {e}"))?;
        Ok(())
    }

    /// Every running subtask across all tasks — crash recovery and the
    /// host-exit sweep both need this view. Reuses the canonical row mapper so
    /// a schema change never leaves this copy behind.
    pub fn list_running_subtasks(&self) -> Result<Vec<FleetSubtask>, String> {
        let sql = format!("SELECT {} FROM subtasks WHERE status = 'running'", Self::SUBTASK_COLS);
        let conn = self.conn();
        let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], Self::row_to_subtask)
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;
        Ok(rows)
    }

    /// Which task owns a given pi-host session — used to attach security asks
    /// and host-crash reports to the right task ledger.
    pub fn task_id_for_session(&self, session_id: &str) -> Result<Option<String>, String> {
        let row = self.conn().query_row(
            "SELECT task_id FROM subtasks WHERE session_id = ?1 LIMIT 1",
            params![session_id],
            |row| row.get::<_, String>(0),
        );
        match row {
            Ok(id) => Ok(Some(id)),
            Err(rusqlite::Error::QueryReturnedNoRows) => Ok(None),
            Err(e) => Err(format!("task_id_for_session failed: {e}")),
        }
    }

    /// Workers currently holding a session across every task — the global
    /// memory guard. Dispatch refuses to start more when this hits the cap.
    pub fn count_running_subtasks(&self) -> Result<u32, String> {
        let row = self.conn().query_row(
            "SELECT COUNT(*) FROM subtasks WHERE status = 'running'",
            [],
            |row| row.get::<_, i64>(0),
        );
        match row {
            Ok(n) => Ok(n as u32),
            Err(e) => Err(format!("count running subtasks failed: {e}")),
        }
    }

    /// Token totals per task — budget enforcement input.
    pub fn budget_totals(&self, task_id: &str) -> Result<(u64, u64), String> {
        let row = self.conn().query_row(
            "SELECT COALESCE(SUM(tokens_in),0), COALESCE(SUM(tokens_out),0) FROM budget_ledger WHERE task_id = ?1",
            params![task_id],
            |row| Ok((row.get::<_, i64>(0)?, row.get::<_, i64>(1)?)),
        );
        match row {
            Ok((i, o)) => Ok((i as u64, o as u64)),
            Err(e) => Err(format!("budget totals failed: {e}")),
        }
    }

    // ---- decision gates (Orca doctrine: a question that blocks until answered) ----

    pub fn insert_decision(&self, task_id: &str, subtask_id: Option<&str>, kind: &str, question: &str, detail: Option<&str>) -> Result<String, String> {
        let id = uuid::Uuid::new_v4().to_string();
        self.conn()
            .execute(
                "INSERT INTO decisions (id, task_id, subtask_id, kind, question, detail, status, created_at) VALUES (?1,?2,?3,?4,?5,?6,'pending',?7)",
                params![id, task_id, subtask_id, kind, question, detail, now_ms() as i64],
            )
            .map_err(|e| format!("insert decision failed: {e}"))?;
        Ok(id)
    }

    pub fn list_decisions(&self, task_id: &str) -> Result<Vec<serde_json::Value>, String> {
        let conn = self.conn();
        let mut stmt = conn
            .prepare("SELECT id, task_id, subtask_id, kind, question, detail, status, answer, created_at, resolved_at FROM decisions WHERE task_id = ?1 ORDER BY created_at")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![task_id], |row| {
                Ok(serde_json::json!({
                    "id": row.get::<_, String>(0)?,
                    "taskId": row.get::<_, String>(1)?,
                    "subtaskId": row.get::<_, Option<String>>(2)?,
                    "kind": row.get::<_, String>(3)?,
                    "question": row.get::<_, String>(4)?,
                    "detail": row.get::<_, Option<String>>(5)?,
                    "status": row.get::<_, String>(6)?,
                    "answer": row.get::<_, Option<String>>(7)?,
                    "createdAt": row.get::<_, i64>(8)? as u64,
                    "resolvedAt": row.get::<_, Option<i64>>(9)?.map(|v| v as u64),
                }))
            })
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
    }

    pub fn resolve_decision(&self, id: &str, answer: &str) -> Result<Option<String>, String> {
        let kind: Option<String> = self
            .conn()
            .query_row("SELECT kind FROM decisions WHERE id = ?1 AND status = 'pending'", params![id], |row| row.get(0))
            .ok();
        self.conn()
            .execute(
                "UPDATE decisions SET status = 'resolved', answer = ?2, resolved_at = ?3 WHERE id = ?1",
                params![id, answer, now_ms() as i64],
            )
            .map_err(|e| format!("resolve decision failed: {e}"))?;
        Ok(kind)
    }

    /// (kind, detail) for one decision — the answer path needs the ask id.
    pub fn decision_detail(&self, id: &str) -> Result<Option<(String, Option<String>)>, String> {
        let row = self.conn().query_row(
            "SELECT kind, detail FROM decisions WHERE id = ?1",
            params![id],
            |row| Ok((row.get::<_, String>(0)?, row.get::<_, Option<String>>(1)?)),
        );
        match row {
            Ok(v) => Ok(Some(v)),
            Err(rusqlite::Error::QueryReturnedNoRows) => Ok(None),
            Err(e) => Err(e.to_string()),
        }
    }

    /// (task_id, kind) for one decision — the answer path needs both.
    pub fn decision_row(&self, id: &str) -> Result<Option<(String, String)>, String> {
        let row = self.conn().query_row(
            "SELECT task_id, kind FROM decisions WHERE id = ?1",
            params![id],
            |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
        );
        match row {
            Ok(v) => Ok(Some(v)),
            Err(rusqlite::Error::QueryReturnedNoRows) => Ok(None),
            Err(e) => Err(e.to_string()),
        }
    }

    pub fn has_pending_decision(&self, task_id: &str, kind: &str) -> Result<bool, String> {
        let n: i64 = self
            .conn()
            .query_row(
                "SELECT COUNT(*) FROM decisions WHERE task_id = ?1 AND kind = ?2 AND status = 'pending'",
                params![task_id, kind],
                |row| row.get(0),
            )
            .map_err(|e| e.to_string())?;
        Ok(n > 0)
    }

    /// Resolve whichever pending security decision carries this host ask id —
    /// the approval layer and the decision card are two doors to the same ask.
    pub fn resolve_decision_by_ask(&self, ask_id: &str, answer: &str) -> Result<(), String> {
        let rows = {
            let conn = self.conn();
            let mut stmt = conn
                .prepare("SELECT id, detail FROM decisions WHERE kind = 'security' AND status = 'pending'")
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, Option<String>>(1)?)))
                .map_err(|e| e.to_string())?
                .collect::<Result<Vec<_>, _>>()
                .map_err(|e| e.to_string())?;
            rows
        };
        for (id, detail) in rows {
            let matches = detail
                .and_then(|d| serde_json::from_str::<serde_json::Value>(&d).ok())
                .and_then(|v| v.get("askId").and_then(|a| a.as_str()).map(|a| a == ask_id))
                .unwrap_or(false);
            if matches {
                let _ = self.resolve_decision(&id, answer);
            }
        }
        Ok(())
    }

    /// Tasks with at least one pending decision — the inbox jump target.
    pub fn pending_decision_tasks(&self) -> Result<Vec<String>, String> {
        let conn = self.conn();
        let mut stmt = conn
            .prepare("SELECT DISTINCT task_id FROM decisions WHERE status = 'pending' ORDER BY created_at")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |row| row.get::<_, String>(0))
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
    }

    pub fn pending_decision_count(&self) -> Result<u32, String> {
        let n: i64 = self
            .conn()
            .query_row("SELECT COUNT(*) FROM decisions WHERE status = 'pending'", [], |row| row.get(0))
            .map_err(|e| e.to_string())?;
        Ok(n as u32)
    }

    // ---- failures & lessons (self-learning substrate) ----

    pub fn record_failure(&self, task_id: &str, subtask_id: Option<&str>, role: &str, class: &str, reason: &str) -> Result<(), String> {
        self.conn()
            .execute(
                "INSERT INTO failures (id, task_id, subtask_id, role, class, reason, ts) VALUES (?1,?2,?3,?4,?5,?6,?7)",
                params![
                    uuid::Uuid::new_v4().to_string(),
                    task_id,
                    subtask_id,
                    role,
                    class,
                    reason.chars().take(500).collect::<String>(),
                    now_ms() as i64
                ],
            )
            .map_err(|e| format!("record failure failed: {e}"))?;
        Ok(())
    }

    /// Failure histogram per role — the capability profile's raw material.
    pub fn failure_classes_by_role(&self, role: &str) -> Result<Vec<(String, u32)>, String> {
        let conn = self.conn();
        let mut stmt = conn
            .prepare("SELECT class, COUNT(*) FROM failures WHERE role = ?1 GROUP BY class ORDER BY COUNT(*) DESC")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![role], |row| Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)? as u32)))
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
    }

    pub fn insert_lesson(&self, role: &str, failure_class: &str, lesson: &str, evidence: Option<&str>) -> Result<(), String> {
        self.conn()
            .execute(
                "INSERT INTO lessons (id, role, failure_class, lesson, evidence, adopted_count, created_at)
                 SELECT ?1,?2,?3,?4,?5,0,?6
                 WHERE NOT EXISTS (SELECT 1 FROM lessons WHERE lesson = ?4)",
                params![
                    uuid::Uuid::new_v4().to_string(),
                    role,
                    failure_class,
                    lesson.chars().take(300).collect::<String>(),
                    evidence.map(|e| e.chars().take(500).collect::<String>()),
                    now_ms() as i64
                ],
            )
            .map_err(|e| format!("insert lesson failed: {e}"))?;
        Ok(())
    }

    /// Lessons for a role (plus role-agnostic ones), best-adopted first.
    pub fn list_lessons_for_role(&self, role: &str, limit: usize) -> Result<Vec<String>, String> {
        let conn = self.conn();
        let mut stmt = conn
            .prepare(
                "SELECT lesson FROM lessons WHERE role = ?1 OR role = '' ORDER BY adopted_count DESC, created_at DESC LIMIT ?2",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![role, limit as i64], |row| row.get::<_, String>(0))
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
    }

    /// Remember which skeletons were shown to the leader for this task. Usage is
    /// only credited later, when the plan is actually signed — "shown" is not "used".
    pub fn record_playbook_injections(&self, task_id: &str, ids: &[String]) -> Result<(), String> {
        for id in ids {
            self.conn()
                .execute(
                    "INSERT OR IGNORE INTO playbook_injections (task_id, playbook_id) VALUES (?1, ?2)",
                    params![task_id, id],
                )
                .map_err(|e| format!("record playbook injection failed: {e}"))?;
        }
        Ok(())
    }

    pub fn bump_injected_playbooks(&self, task_id: &str) -> Result<(), String> {
        self.conn()
            .execute(
                "UPDATE playbooks SET use_count = use_count + 1
                 WHERE id IN (SELECT playbook_id FROM playbook_injections WHERE task_id = ?1)",
                params![task_id],
            )
            .map_err(|e| format!("bump injected playbooks failed: {e}"))?;
        Ok(())
    }

    pub fn record_lesson_injections(&self, task_id: &str, ids: &[String]) -> Result<(), String> {
        for id in ids {
            self.conn()
                .execute(
                    "INSERT OR IGNORE INTO lesson_injections (task_id, lesson_id) VALUES (?1, ?2)",
                    params![task_id, id],
                )
                .map_err(|e| format!("record lesson injection failed: {e}"))?;
        }
        Ok(())
    }

    /// A lesson earns credit only when the task it guided passed without rework.
    pub fn bump_injected_lessons(&self, task_id: &str) -> Result<(), String> {
        self.conn()
            .execute(
                "UPDATE lessons SET adopted_count = adopted_count + 1
                 WHERE id IN (SELECT lesson_id FROM lesson_injections WHERE task_id = ?1)",
                params![task_id],
            )
            .map_err(|e| format!("bump injected lessons failed: {e}"))?;
        Ok(())
    }

    /// Lesson rows (id + text) for a role — injection tracking needs the ids.
    pub fn list_lesson_rows_for_role(&self, role: &str, limit: usize) -> Result<Vec<(String, String)>, String> {
        let conn = self.conn();
        let mut stmt = conn
            .prepare("SELECT id, lesson FROM lessons WHERE role = ?1 OR role = '' ORDER BY adopted_count DESC, created_at DESC LIMIT ?2")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![role, limit as i64], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)))
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
    }

    pub fn bump_playbook_use(&self, ids: &[String]) -> Result<(), String> {
        for id in ids {
            self.conn()
                .execute("UPDATE playbooks SET use_count = use_count + 1 WHERE id = ?1", params![id])
                .map_err(|e| format!("bump playbook failed: {e}"))?;
        }
        Ok(())
    }

    // ---- playbooks ----

    pub fn insert_playbook(&self, playbook: &FleetPlaybook) -> Result<(), String> {
        self.conn()
            .execute(
                "INSERT OR REPLACE INTO playbooks (id, title, goal, intake_summary, plan_json, created_at, use_count) VALUES (?1,?2,?3,?4,?5,?6,?7)",
                params![
                    playbook.id,
                    playbook.title,
                    playbook.goal,
                    playbook.intake_summary,
                    playbook.plan_json,
                    playbook.created_at as i64,
                    playbook.use_count as i64
                ],
            )
            .map_err(|e| format!("insert playbook failed: {e}"))?;
        Ok(())
    }

    fn row_to_playbook(row: &rusqlite::Row) -> rusqlite::Result<FleetPlaybook> {
        Ok(FleetPlaybook {
            id: row.get(0)?,
            title: row.get(1)?,
            goal: row.get(2)?,
            intake_summary: row.get(3)?,
            plan_json: row.get(4)?,
            created_at: row.get::<_, i64>(5)? as u64,
            use_count: row.get::<_, i64>(6)? as u32,
        })
    }

    pub fn list_playbooks(&self) -> Result<Vec<FleetPlaybook>, String> {
        let conn_guard_11 = self.conn();
        let mut stmt = conn_guard_11
            
            .prepare("SELECT id, title, goal, intake_summary, plan_json, created_at, use_count FROM playbooks ORDER BY use_count DESC, created_at DESC")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], Self::row_to_playbook)
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;
        Ok(rows)
    }

    pub fn increment_playbook_use(&self, id: &str) -> Result<(), String> {
        self.conn()
            .execute("UPDATE playbooks SET use_count = use_count + 1 WHERE id = ?1", params![id])
            .map_err(|e| format!("increment playbook use failed: {e}"))?;
        Ok(())
    }

    /// Dedup lookup for playbook capture — same goal must not produce duplicate playbooks.
    pub fn find_playbook_by_goal(&self, goal: &str) -> Result<Option<FleetPlaybook>, String> {
        let conn_guard_12 = self.conn();
        let mut stmt = conn_guard_12
            
            .prepare("SELECT id, title, goal, intake_summary, plan_json, created_at, use_count FROM playbooks WHERE goal = ?1 ORDER BY created_at DESC LIMIT 1")
            .map_err(|e| e.to_string())?;
        let mut rows = stmt.query_map(params![goal], Self::row_to_playbook).map_err(|e| e.to_string())?;
        match rows.next() {
            Some(Ok(p)) => Ok(Some(p)),
            Some(Err(e)) => Err(e.to_string()),
            None => Ok(None),
        }
    }

    /// Limited variant feeding plan drafting (top-N most-used playbooks as reference).
    /// Most-used first: a skeleton that never gets reused should not crowd out
    /// one that does. Ties fall back to recency (list_playbooks order).
    pub fn list_playbooks_limited(&self, limit: usize) -> Result<Vec<FleetPlaybook>, String> {
        let mut all = self.list_playbooks()?;
        all.sort_by(|a, b| b.use_count.cmp(&a.use_count).then(b.created_at.cmp(&a.created_at)));
        Ok(all.into_iter().take(limit).collect())
    }

    // ---- teams ----

    pub fn upsert_team(&self, team: &FleetTeam) -> Result<(), String> {
        self.conn()
            .execute(
                "INSERT OR REPLACE INTO teams (id, name, roles, created_at, updated_at, model_chain) VALUES (?1,?2,?3,?4,?5,?6)",
                params![team.id, team.name, to_json(&team.roles)?, team.created_at as i64, team.updated_at as i64, to_json(&team.model_chain)?],
            )
            .map_err(|e| format!("upsert team failed: {e}"))?;
        Ok(())
    }

    pub fn list_teams(&self) -> Result<Vec<FleetTeam>, String> {
        let conn_guard_5 = self.conn();
        let mut stmt = conn_guard_5.prepare("SELECT id, name, roles, created_at, updated_at, model_chain FROM teams ORDER BY created_at").map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |row| {
                Ok(FleetTeam {
                    id: row.get(0)?,
                    name: row.get(1)?,
                    roles: parse_json(row.get::<_, Option<String>>(2)?, vec![]),
                    created_at: row.get::<_, i64>(3)? as u64,
                    updated_at: row.get::<_, i64>(4)? as u64,
                    model_chain: parse_json(row.get::<_, Option<String>>(5)?, vec![]),
                })
            })
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;
        Ok(rows)
    }

    pub fn delete_team(&self, id: &str) -> Result<(), String> {
        self.conn().execute("DELETE FROM teams WHERE id = ?1", params![id]).map_err(|e| format!("delete team failed: {e}"))?;
        Ok(())
    }

    /// Incremental event query — renderer live-tail input.
    /// Newest `limit` events (or the page after `after_id`) — the war room must
    /// not re-read an unbounded ledger on every tick.
    pub fn list_events_limited(&self, task_id: &str, after_id: Option<i64>, limit: usize) -> Result<Vec<FleetEvent>, String> {
        if let Some(after) = after_id {
            let mut rows = self.list_events_after(task_id, after)?;
            rows.truncate(limit.max(1));
            return Ok(rows);
        }
        let all = self.list_events(task_id)?;
        let start = all.len().saturating_sub(limit.max(1));
        Ok(all[start..].to_vec())
    }

    pub fn list_events_after(&self, task_id: &str, after_id: i64) -> Result<Vec<FleetEvent>, String> {
        let conn_guard_13 = self.conn();
        let mut stmt = conn_guard_13
            
            .prepare("SELECT id, task_id, type, payload, ts FROM events WHERE task_id = ?1 AND id > ?2 ORDER BY id")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![task_id, after_id], |row| {
                let type_text: String = row.get(2)?;
                let payload_text: String = row.get(3)?;
                Ok(FleetEvent {
                    id: row.get(0)?,
                    task_id: row.get(1)?,
                    event_type: serde_json::from_str(&format!("\"{type_text}\"")).unwrap_or(FleetEventType::TaskStatus),
                    payload: serde_json::from_str(&payload_text).unwrap_or(serde_json::Value::Null),
                    ts: row.get::<_, i64>(4)? as u64,
                })
            })
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;
        Ok(rows)
    }

    /// Lease ids whose stored ttl has elapsed — recover() input.
    pub fn expired_leases(&self) -> Result<Vec<String>, String> {
        let now = now_ms() as i64;
        let conn_guard_14 = self.conn();
        let mut stmt = conn_guard_14
            
            .prepare("SELECT subtask_id, acquired_at, ttl_ms FROM leases")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?, row.get::<_, i64>(2)?))
            })
            .map_err(|e| e.to_string())?
            .filter_map(|r| r.ok())
            .filter(|(_, acquired, ttl)| now - acquired >= *ttl)
            .map(|(id, _, _)| id)
            .collect();
        Ok(rows)
    }

    // ---- orchestrator-surface extensions ----

    /// createTask parity: generates uuid, intake status, records task-created event.
    pub fn create_task(&self, project_id: &str, title: &str, intake_text: &str, agent_ids: Option<Vec<String>>) -> Result<FleetTask, String> {
        let t = now_ms();
        let task = FleetTask {
            id: uuid::Uuid::new_v4().to_string(),
            project_id: project_id.into(),
            title: title.into(),
            intake_text: intake_text.into(),
            clarify_log: vec![],
            understanding: None,
            consent: None,
            budget: None,
            plan: None,
            status: FleetTaskStatus::Intake,
            workspace_dir: None,
            leader_session_id: None,
            reject_reason: None,
            agent_ids,
            archived: false,
            created_at: t,
            updated_at: t,
        };
        self.insert_task(&task)?;
        self.append_event(&task.id, FleetEventType::TaskCreated, &serde_json::json!({ "title": task.title }))?;
        Ok(task)
    }

    /// Full-row write — Rust port of TS updateTask partial semantics:
    /// caller does must_task → mutate fields → update_task (single-writer design makes this equivalent).
    pub fn update_task(&self, task: &FleetTask) -> Result<(), String> {
        self.conn()
            .execute(
                "UPDATE tasks SET project_id=?2, title=?3, intake_text=?4, clarify_log=?5, understanding=?6, consent=?7, budget=?8, plan=?9, status=?10, workspace_dir=?11, leader_session_id=?12, reject_reason=?13, agent_ids=?14, updated_at=?15, archived=?16 WHERE id=?1",
                params![
                    task.id,
                    task.project_id,
                    task.title,
                    task.intake_text,
                    to_json(&task.clarify_log)?,
                    task.understanding.as_ref().map(to_json).transpose()?,
                    task.consent.as_ref().map(to_json).transpose()?,
                    task.budget.as_ref().map(to_json).transpose()?,
                    task.plan.as_ref().map(to_json).transpose()?,
                    serde_json::to_string(&task.status).map_err(|e| e.to_string())?.trim_matches('"').to_string(),
                    task.workspace_dir,
                    task.leader_session_id,
                    task.reject_reason,
                    task.agent_ids.as_ref().map(to_json).transpose()?,
                    now_ms() as i64,
                    if task.archived { 1 } else { 0 },
                ],
            )
            .map_err(|e| format!("update task failed: {e}"))?;
        Ok(())
    }

    /// All tasks across projects — recover() input.
    pub fn list_all_tasks(&self) -> Result<Vec<FleetTask>, String> {
        let sql = format!("SELECT {} FROM tasks ORDER BY updated_at DESC", Self::TASK_COLS);
        let conn_guard_6 = self.conn();
        let mut stmt = conn_guard_6.prepare(&sql).map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], Self::row_to_task)
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;
        Ok(rows)
    }

    /// insertSubtasks parity: expands plan nodes into ledger rows.
    /// Initial status: deps present → blocked, otherwise queued.
    pub fn insert_subtasks(&self, task_id: &str, plan: &FleetPlanCard) -> Result<Vec<FleetSubtask>, String> {
        let t = now_ms();
        let mut out = Vec::new();
        for (i, n) in plan.nodes.iter().enumerate() {
            let st = FleetSubtask {
                id: uuid::Uuid::new_v4().to_string(),
                task_id: task_id.into(),
                node_id: n.id.clone(),
                seq: i as u32,
                kind: n.kind,
                role: n.role.clone(),
                agent_entity_id: None,
                title: n.title.clone(),
                brief: match &n.write_scope {
                    Some(scope) if !scope.is_empty() => format!(
                        "{}\n\n【写入范围】只允许改动这些路径（相对工作目录）：{}",
                        n.brief,
                        scope.join("、")
                    ),
                    _ => n.brief.clone(),
                },
                deps: n.deps.clone(),
                expected_artifacts: n.expected_artifacts.clone(),
                check_command: n.check_command.clone(),
                model_chain: n.model_chain_override.clone(),
                timeout_minutes: n.timeout_minutes,
                started_at: None,
                status: if n.deps.is_empty() { FleetSubtaskStatus::Queued } else { FleetSubtaskStatus::Blocked },
                session_id: None,
                session_file: None,
                dispatch_id: None,
                base_sha: None,
                result_summary: None,
                retry_count: 0,
                rework_count: 0,
                failover_count: 0,
                created_at: t,
                updated_at: t,
            };
            self.insert_subtask(&st)?;
            out.push(st);
        }
        Ok(out)
    }

    pub fn get_subtask(&self, id: &str) -> Result<Option<FleetSubtask>, String> {
        let sql = format!("SELECT {} FROM subtasks WHERE id = ?1", Self::SUBTASK_COLS);
        let conn_guard_7 = self.conn();
        let mut stmt = conn_guard_7.prepare(&sql).map_err(|e| e.to_string())?;
        let mut rows = stmt.query_map(params![id], Self::row_to_subtask).map_err(|e| e.to_string())?;
        match rows.next() {
            Some(Ok(s)) => Ok(Some(s)),
            Some(Err(e)) => Err(e.to_string()),
            None => Ok(None),
        }
    }

    /// Full-row write — same read-modify-write pattern as update_task.
    pub fn update_subtask(&self, st: &FleetSubtask) -> Result<(), String> {
        let kind = serde_json::to_string(&st.kind).map_err(|e| e.to_string())?.trim_matches('"').to_string();
        let status = serde_json::to_string(&st.status).map_err(|e| e.to_string())?.trim_matches('"').to_string();
        self.conn()
            .execute(
                "UPDATE subtasks SET task_id=?2, node_id=?3, seq=?4, kind=?5, role=?6, agent_entity_id=?7, title=?8, brief=?9, deps=?10, expected_artifacts=?11, check_command=?12, model_chain=?13, timeout_minutes=?14, started_at=?15, status=?16, session_id=?17, result_summary=?18, retry_count=?19, rework_count=?20, failover_count=?21, updated_at=?22, session_file=?23, base_sha=?24, dispatch_id=?25 WHERE id=?1",
                params![
                    st.id,
                    st.task_id,
                    st.node_id,
                    st.seq as i64,
                    kind,
                    st.role,
                    st.agent_entity_id,
                    st.title,
                    st.brief,
                    to_json(&st.deps)?,
                    st.expected_artifacts.as_ref().map(to_json).transpose()?,
                    st.check_command,
                    st.model_chain.as_ref().map(to_json).transpose()?,
                    st.timeout_minutes.map(|v| v as i64),
                    st.started_at.map(|v| v as i64),
                    status,
                    st.session_id,
                    st.result_summary,
                    st.retry_count as i64,
                    st.rework_count as i64,
                    st.failover_count as i64,
                    now_ms() as i64,
                    st.session_file,
                    st.base_sha,
                    st.dispatch_id,
                ],
            )
            .map_err(|e| format!("update subtask failed: {e}"))?;
        Ok(())
    }

    // ---- agents ----

    pub fn upsert_agent(&self, agent: &FleetAgent) -> Result<(), String> {
        self.conn()
            .execute(
                "INSERT OR REPLACE INTO agents (id, name, description, role, system_prompt, model_chain, permission_profile, knowledge_dir, builtin, stats, created_at, updated_at) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12)",
                params![
                    agent.id,
                    agent.name,
                    agent.description.clone().unwrap_or_default(),
                    agent.role,
                    agent.system_prompt,
                    to_json(&agent.model_chain)?,
                    agent.permission_profile,
                    agent.knowledge_dir,
                    if agent.builtin { 1 } else { 0 },
                    to_json(&agent.stats)?,
                    agent.created_at as i64,
                    agent.updated_at as i64,
                ],
            )
            .map_err(|e| format!("upsert agent failed: {e}"))?;
        Ok(())
    }

    fn row_to_agent(row: &rusqlite::Row) -> rusqlite::Result<FleetAgent> {
        let desc: String = row.get(2)?;
        Ok(FleetAgent {
            id: row.get(0)?,
            name: row.get(1)?,
            description: if desc.is_empty() { None } else { Some(desc) },
            role: row.get(3)?,
            system_prompt: row.get(4)?,
            model_chain: parse_json(row.get::<_, Option<String>>(5)?, vec![]),
            permission_profile: row.get(6)?,
            knowledge_dir: row.get(7)?,
            builtin: row.get::<_, i64>(8)? != 0,
            stats: parse_json(row.get::<_, Option<String>>(9)?, FleetAgentStats::default()),
            created_at: row.get::<_, i64>(10)? as u64,
            updated_at: row.get::<_, i64>(11)? as u64,
        })
    }

    const AGENT_COLS: &'static str = "id, name, description, role, system_prompt, model_chain, permission_profile, knowledge_dir, builtin, stats, created_at, updated_at";

    /// Remove an agent from the roster. Builtin agents refuse — they are the fleet's
    /// standing doctrine, not personnel. Agents with service history keep their rows in
    /// subtask records; deletion only ends future dispatch.
    pub fn delete_agent(&self, id: &str) -> Result<(), String> {
        let builtin: bool = self
            .conn()
            .query_row("SELECT builtin FROM agents WHERE id = ?1", params![id], |r| r.get::<_, i64>(0))
            .map(|v| v != 0)
            .map_err(|e| format!("agent lookup failed: {e}"))?;
        if builtin {
            return Err("builtin agents cannot be deleted".into());
        }
        self.conn()
            .execute("DELETE FROM agents WHERE id = ?1", params![id])
            .map_err(|e| format!("delete agent failed: {e}"))?;
        Ok(())
    }

    pub fn list_agents(&self) -> Result<Vec<FleetAgent>, String> {
        let sql = format!("SELECT {} FROM agents ORDER BY created_at", Self::AGENT_COLS);
        let conn_guard_8 = self.conn();
        let mut stmt = conn_guard_8.prepare(&sql).map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], Self::row_to_agent)
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;
        Ok(rows)
    }

    pub fn get_agent_by_role(&self, role: &str) -> Result<Option<FleetAgent>, String> {
        let sql = format!("SELECT {} FROM agents WHERE role = ?1", Self::AGENT_COLS);
        let conn_guard_9 = self.conn();
        let mut stmt = conn_guard_9.prepare(&sql).map_err(|e| e.to_string())?;
        let mut rows = stmt.query_map(params![role], Self::row_to_agent).map_err(|e| e.to_string())?;
        match rows.next() {
            Some(Ok(a)) => Ok(Some(a)),
            Some(Err(e)) => Err(e.to_string()),
            None => Ok(None),
        }
    }

    /// incrementAgentStat parity: bumps tasks/succeeded counter + lastActiveAt on the stats JSON.
    pub fn increment_agent_stat(&self, role: &str, field: &str) -> Result<(), String> {
        let Some(mut agent) = self.get_agent_by_role(role)? else { return Ok(()) };
        match field {
            "tasks" => agent.stats.tasks += 1,
            "succeeded" => agent.stats.succeeded += 1,
            _ => {}
        }
        agent.stats.last_active_at = Some(now_ms());
        agent.updated_at = now_ms();
        self.upsert_agent(&agent)
    }

    // ---- artifacts extended ----

    /// addArtifact parity: generates id + created_at.
    pub fn add_artifact(&self, task_id: &str, subtask_id: &str, path: &str, kind: FleetArtifactKind, summary: Option<String>) -> Result<FleetArtifact, String> {
        let artifact = FleetArtifact {
            id: uuid::Uuid::new_v4().to_string(),
            task_id: task_id.into(),
            subtask_id: subtask_id.into(),
            path: path.into(),
            kind,
            summary,
            created_at: now_ms(),
        };
        self.insert_artifact(&artifact)?;
        Ok(artifact)
    }

    pub fn list_artifacts(&self, task_id: &str) -> Result<Vec<FleetArtifact>, String> {
        let conn_guard_15 = self.conn();
        let mut stmt = conn_guard_15
            
            .prepare("SELECT id, task_id, subtask_id, path, kind, summary, created_at FROM artifacts WHERE task_id = ?1 ORDER BY created_at")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![task_id], |row| {
                let kind_text: String = row.get(4)?;
                Ok(FleetArtifact {
                    id: row.get(0)?,
                    task_id: row.get(1)?,
                    subtask_id: row.get(2)?,
                    path: row.get(3)?,
                    kind: serde_json::from_str(&format!("\"{kind_text}\"")).unwrap_or(FleetArtifactKind::Other),
                    summary: row.get(5)?,
                    created_at: row.get::<_, i64>(6)? as u64,
                })
            })
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;
        Ok(rows)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_task(id: &str) -> FleetTask {
        FleetTask {
            id: id.into(),
            project_id: "p1".into(),
            title: "test task".into(),
            intake_text: "do something".into(),
            clarify_log: vec![],
            understanding: None,
            consent: None,
            budget: None,
            plan: None,
            status: FleetTaskStatus::Intake,
            workspace_dir: None,
            leader_session_id: None,
            reject_reason: None,
            agent_ids: None,
            archived: false,
            created_at: now_ms(),
            updated_at: now_ms(),
        }
    }

    fn sample_subtask(id: &str, task_id: &str) -> FleetSubtask {
        FleetSubtask {
            id: id.into(),
            task_id: task_id.into(),
            node_id: "n1".into(),
            seq: 1,
            kind: FleetSubtaskKind::Agent,
            role: "coder".into(),
            agent_entity_id: None,
            title: "sub".into(),
            brief: "brief".into(),
            deps: vec!["n0".into()],
            expected_artifacts: None,
            check_command: None,
            model_chain: None,
            timeout_minutes: None,
            started_at: None,
            status: FleetSubtaskStatus::Queued,
            session_id: None,
            session_file: None,
            dispatch_id: None,
            base_sha: None,
            result_summary: None,
            retry_count: 0,
            rework_count: 0,
            failover_count: 0,
            created_at: now_ms(),
            updated_at: now_ms(),
        }
    }

    #[test]
    fn task_roundtrip_preserves_all_fields() {
        let store = FleetStore::open_memory().unwrap();
        let mut task = sample_task("t1");
        task.consent = Some(FleetConsent {
            network_egress: NetworkEgress::Local,
            proxy_url: None,
            allowed_high_risk: vec!["install-deps".into()],
        });
        task.agent_ids = Some(vec!["coder".into(), "scout".into()]);
        store.insert_task(&task).unwrap();

        let loaded = store.get_task("t1").unwrap().expect("task must exist");
        assert_eq!(loaded.id, "t1");
        assert_eq!(loaded.status, FleetTaskStatus::Intake);
        assert_eq!(loaded.agent_ids, Some(vec!["coder".to_string(), "scout".to_string()]));
        assert_eq!(loaded.consent.unwrap().allowed_high_risk, vec!["install-deps".to_string()]);
    }

    #[test]
    fn subtask_crud_and_status_transitions() {
        let store = FleetStore::open_memory().unwrap();
        store.insert_task(&sample_task("t1")).unwrap();
        store.insert_subtask(&sample_subtask("st1", "t1")).unwrap();

        let list = store.list_subtasks("t1").unwrap();
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].status, FleetSubtaskStatus::Queued);
        assert_eq!(list[0].deps, vec!["n0".to_string()]);

        store.update_subtask_status("st1", FleetSubtaskStatus::Running).unwrap();
        let reloaded = store.list_subtasks("t1").unwrap();
        assert_eq!(reloaded[0].status, FleetSubtaskStatus::Running);
    }

    #[test]
    fn event_stream_appends_in_order() {
        let store = FleetStore::open_memory().unwrap();
        store.insert_task(&sample_task("t1")).unwrap();
        store.append_event("t1", FleetEventType::TaskCreated, &serde_json::json!({"a": 1})).unwrap();
        store.append_event("t1", FleetEventType::PlanApproved, &serde_json::json!({"b": 2})).unwrap();

        let events = store.list_events("t1").unwrap();
        assert_eq!(events.len(), 2);
        assert_eq!(events[0].event_type, FleetEventType::TaskCreated);
        assert_eq!(events[1].event_type, FleetEventType::PlanApproved);
        assert!(events[1].id > events[0].id);
    }

    #[test]
    fn lease_exclusion_and_expiry() {
        let store = FleetStore::open_memory().unwrap();
        assert!(store.acquire_lease("st1", 60_000).unwrap());
        // Second acquire while held → rejected.
        assert!(!store.acquire_lease("st1", 60_000).unwrap());
        store.release_lease("st1").unwrap();
        assert!(store.acquire_lease("st1", 60_000).unwrap());
        // Zero-TTL lease is instantly expired (expiry judged by the stored ttl) → reacquirable.
        assert!(store.acquire_lease("st2", 0).unwrap());
        assert!(store.acquire_lease("st2", 60_000).unwrap());
    }

    #[test]
    fn migrations_are_idempotent_on_reopen() {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::SystemTime::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let path = std::env::temp_dir().join(format!("apix-fleet-test-{nanos}.db"));
        {
            let store = FleetStore::open(&path).unwrap();
            store.insert_task(&sample_task("t1")).unwrap();
        }
        // Reopen — migrations run again, must not error or lose data.
        let store = FleetStore::open(&path).unwrap();
        assert!(store.get_task("t1").unwrap().is_some());
        assert!(store.has_column("tasks", "agent_ids").unwrap());
        assert!(store.has_column("subtasks", "started_at").unwrap());
        std::fs::remove_file(&path).ok();
    }

    #[test]
    fn lessons_are_returned_best_first() {
        let store = FleetStore::open_memory().unwrap();
        store.insert_lesson("coder", "tool-error", "先跑 tsc 再交活", None).unwrap();
        store.insert_lesson("", "missing-artifact", "产物必须落盘并列出路径", None).unwrap();
        let lessons = store.list_lessons_for_role("coder", 5).unwrap();
        assert_eq!(lessons.len(), 2, "role + global lessons both apply");
        assert!(lessons.iter().any(|l| l.contains("tsc")));
        assert!(lessons.iter().any(|l| l.contains("产物")));
    }

    #[test]
    fn failures_are_counted_by_role_and_class() {
        let store = FleetStore::open_memory().unwrap();
        store.record_failure("t1", Some("s1"), "coder", "tool-error", "command failed").unwrap();
        store.record_failure("t1", Some("s2"), "coder", "tool-error", "command failed again").unwrap();
        store.record_failure("t1", Some("s3"), "coder", "missing-artifact", "产物未生成").unwrap();
        let classes = store.failure_classes_by_role("coder").unwrap();
        assert_eq!(classes.first().map(|c| c.0.as_str()), Some("tool-error"));
        assert_eq!(classes.first().map(|c| c.1), Some(2));
    }
}
