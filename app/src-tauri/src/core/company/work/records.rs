//! Persistent dispatch queue, recovery queries and employee/project notes.
use super::*;

impl CompanyStore {
    /// A missing receipt must not lead to a second tool call. Preserve an untouched queued
    /// plan as paused; quarantine running work and unstructured chat until reviewed.
    pub fn quarantine_interrupted(&self) -> Result<(), String> {
        let tx = self.conn.unchecked_transaction().map_err(db)?;
        self.quarantine_rows()?;
        tx.commit().map_err(db)
    }
    pub(super) fn quarantine_rows(&self) -> Result<(),String> {
        let tx=&self.conn;
        self.recover_directories()?;
        tx.execute("UPDATE work_continuations SET phase='interrupted' WHERE phase='prepared'",[]).map_err(db)?;
        tx.execute("UPDATE work_help SET phase='interrupted' WHERE phase IN ('ready','reviewing','pending','approved','consulting')",[]).map_err(db)?;
        tx.execute("DELETE FROM work_consults WHERE phase='ready'",[]).map_err(db)?;
        tx.execute("UPDATE work_consults SET phase=CASE WHEN phase='asking' THEN 'interrupted' ELSE 'unknown' END WHERE phase IN ('asking','answered')",[]).map_err(db)?;
        tx.execute("UPDATE work_plans SET state='paused' WHERE state='active' AND id IN (SELECT chain_id FROM turns WHERE status IN ('running','queued'))",[]).map_err(db)?;
        tx.execute(
            "UPDATE employees SET status='paused' WHERE status='working' AND id IN (SELECT employee_id FROM turns WHERE status='running')",
            [],
        )
        .map_err(db)?;
        tx.execute("UPDATE turns SET status='blocked',error='Interrupted; check previous actions before resubmitting', ended_at=?1 WHERE status='running' OR (status='queued' AND NOT EXISTS (SELECT 1 FROM work_nodes WHERE turn_id=turns.id))",[now_ms()]).map_err(db)?;
        Ok(())
    }
    pub fn active_turns(&self, room: &str) -> Result<Vec<Turn>, String> {
        self.turns_where("room_id=?1 AND status IN ('queued','running')", &[&room])
    }
    pub fn dispatchable(&self, room: &str) -> Result<Vec<Turn>, String> {
        // Give fresh side jobs a bounded lead. Any job older than 30 s rejoins
        // the oldest-first lane; never preempt an already running operation.
        let mut queue=self.turns_where("room_id=?1 AND status='queued' AND NOT EXISTS (SELECT 1 FROM work_nodes n JOIN work_plans p ON n.plan_id=p.id WHERE n.turn_id=turns.id AND p.state!='active')",&[&room])?;
        if queue.len() > 1 {
            let mut stmt = self
                .conn
                .prepare("SELECT id,plan FROM work_plans WHERE room_id=?1 AND state='active'")
                .map_err(db)?;
            let rows = stmt
                .query_map([room], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)))
                .map_err(db)?;
            let mut quick = std::collections::HashSet::new();
            for row in rows {
                let (id, raw) = row.map_err(db)?;
                if serde_json::from_str::<Plan>(&raw).map_err(|e| e.to_string())?.kind == "quick" {
                    quick.insert(id);
                }
            }
            let now = now_ms();
            queue.sort_by_key(|t| {
                (
                    if now.saturating_sub(t.created_at) >= 30_000 {
                        0
                    } else if quick.contains(&t.chain_id) {
                        1
                    } else {
                        2
                    },
                    t.created_at,
                )
            });
        }
        Ok(queue)
    }
    pub fn trigger(&self, room: &str, id: &str) -> Result<Message, String> {
        let seq: i64 = self
            .conn
            .query_row(
                "SELECT seq FROM messages WHERE room_id=?1 AND id=?2",
                params![room, id],
                |r| r.get(0),
            )
            .map_err(db)?;
        let mut message = self
            .list_messages(room, Some(seq.saturating_add(1)), 1)?
            .pop()
            .filter(|m| m.id == id)
            .ok_or("missing trigger")?;
        if message.author_kind == AuthorKind::System {
            message.body = self
                .conn
                .query_row(
                    "SELECT body FROM work_inputs WHERE room_id=?1 AND message_id=?2",
                    params![room, id],
                    |r| r.get(0),
                )
                .map_err(db)?;
        }
        Ok(message)
    }
    pub fn managed(&self, id: &str) -> Result<bool, String> {
        self.conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM work_nodes WHERE turn_id=?1 UNION ALL SELECT 1 FROM work_attempts WHERE turn_id=?1)",
                [id],
                |r| r.get(0),
            )
            .map_err(db)
    }
    pub(in crate::core::company) fn note_scope(&self, room: &str, who: &str) -> Result<String, String> {
        if self.get_employee(who)?.is_none() {
            return Err("Employee unavailable".into());
        }
        self.get_room(room)?
            .filter(|r| !r.archived && r.employee_ids.iter().any(|x| x == who) && who != HR_EMPLOYEE_ID)
            .and_then(|r| r.project_id)
            .filter(|id| !id.trim().is_empty() && self.project_enabled(id).unwrap_or(false))
            .ok_or_else(|| "No employee/project binding".into())
    }
    pub fn note(&self, room: &str, who: &str, project: &str, body: &str) -> Result<(), String> {
        if self.note_scope(room, who)? != project || !short(body, 1200) {
            return Err("Invalid project note".into());
        }
        self.conn
            .execute(
                "INSERT OR IGNORE INTO work_notes(project,employee,body) VALUES(?1,?2,?3)",
                params![project, who, body.trim()],
            )
            .map_err(db)?;
        Ok(())
    }
    pub fn remove_note(&self, room: &str, who: &str, project: &str, body: &str) -> Result<(), String> {
        if self.note_scope(room, who)? != project {
            return Err("Project changed".into());
        }
        self.conn
            .execute(
                "DELETE FROM work_notes WHERE project=?1 AND employee=?2 AND body=?3",
                params![project, who, body],
            )
            .map_err(db)?;
        Ok(())
    }
    pub fn project_notes(&self, room: &str, who: &str) -> Result<Vec<String>, String> {
        let project = self.note_scope(room, who)?;
        let mut stmt = self
            .conn
            .prepare("SELECT body FROM work_notes WHERE project=?1 AND employee=?2 ORDER BY rowid DESC LIMIT 40")
            .map_err(db)?;
        let rows = stmt.query_map([project, who.to_owned()], |row| row.get(0)).map_err(db)?;
        rows.collect::<Result<_, _>>().map_err(db)
    }
    pub fn pending_rooms(&self) -> Result<Vec<String>, String> {
        let mut stmt=self.conn.prepare("SELECT room_id FROM turns WHERE status='queued' AND NOT EXISTS (SELECT 1 FROM work_plans p WHERE p.id=turns.chain_id AND p.state!='active') GROUP BY room_id ORDER BY min(created_at)").map_err(db)?;
        let rows = stmt.query_map([], |r| r.get(0)).map_err(db)?;
        rows.collect::<Result<_, _>>().map_err(db)
    }
}
