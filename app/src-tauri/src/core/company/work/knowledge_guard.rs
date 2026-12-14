//! Invalidate authorizations synchronously. Ask pi to stop only after the DB commit.
use super::knowledge::{KnowledgeBoard, KnowledgeEdit};
use super::*;
impl CompanyStore {
    pub(super) fn fence_references(&self, room: Option<&str>) -> Result<Vec<Turn>, String> {
        let mut stmt=self.conn.prepare("SELECT room_id,id,plan FROM work_plans WHERE state IN ('active','paused') AND (?1 IS NULL OR room_id=?1) AND json_array_length(plan,'$.knowledge')>0").map_err(db)?;
        let rows = stmt
            .query_map([room], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?, row.get::<_, String>(2)?))
            })
            .map_err(db)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(db)?;
        let mut stopped = Vec::new();
        for (room, id, raw) in rows {
            let plan: Plan = serde_json::from_str(&raw).map_err(|e| e.to_string())?;
            if self.knowledge_input(&room, &plan).is_ok() {
                continue;
            }
            self.conn
                .execute("UPDATE work_plans SET state='paused' WHERE id=?1", [&id])
                .map_err(db)?;
            for mut t in self
                .active_turns(&room)?
                .into_iter()
                .filter(|t| t.chain_id == id && t.status == TurnStatus::Running)
            {
                stopped.push(t.clone());
                t.status = TurnStatus::Blocked;
                t.error = Some("Shared reference changed; reconcile outstanding actions".into());
                t.ended_at = Some(now_ms());
                self.update_turn(&t)?;
            }
        }
        Ok(stopped)
    }
    pub(in crate::core::company) fn project_access(&self, id: &str, active: bool) -> Result<Vec<Turn>, String> {
        let tx = self.conn.unchecked_transaction().map_err(db)?;
        if active {
            tx.execute("DELETE FROM knowledge_blocked WHERE project=?1", [id]).map_err(db)?;
        } else if tx.execute("INSERT OR IGNORE INTO knowledge_blocked VALUES(?1)", [id]).map_err(db)? == 1 {
            tx.execute(
                "INSERT INTO knowledge_epochs SELECT id,1 FROM rooms WHERE project_id=?1 ON CONFLICT(room) DO UPDATE SET epoch=epoch+1",
                [id],
            )
            .map_err(db)?;
        }
        let stopped = self.fence_references(None)?;
        tx.commit().map_err(db)?;
        Ok(stopped)
    }
}
impl CompanyService {
    pub fn sync_project_access(&self, projects: &crate::core::projects::ProjectStore) -> Result<(), String> {
        let store = self.lock();
        let mut stmt = store
            .conn
            .prepare("SELECT DISTINCT project_id FROM rooms WHERE project_id IS NOT NULL")
            .map_err(db)?;
        for id in stmt
            .query_map([], |r| r.get::<_, String>(0))
            .map_err(db)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(db)?
        {
            store.project_access(&id, projects.get(&id).is_some_and(|p| !p.archived))?;
        }
        Ok(())
    }
    pub async fn set_project_access(&self, id: &str, active: bool) -> Result<(), String> {
        let stopped = self.lock().project_access(id, active)?;
        self.finish_invalidation(stopped).await;
        Ok(())
    }
    pub async fn refresh_access(&self, room: Option<&str>) -> Result<(), String> {
        let stopped = {
            let store = self.lock();
            let tx = store.conn.unchecked_transaction().map_err(db)?;
            let stopped = store.fence_references(room)?;
            tx.commit().map_err(db)?;
            stopped
        };
        self.finish_invalidation(stopped).await;
        Ok(())
    }
    async fn finish_invalidation(&self, stopped: Vec<Turn>) {
        for turn in stopped {
            self.abort_replaced_attempt(&turn).await;
        }
    }
    pub async fn knowledge(&self, room: &str, project: &str, edit: Option<KnowledgeEdit>) -> Result<KnowledgeBoard, String> {
        if let Some(edit) = edit {
            if edit.scope.project != project {
                return Err("Project changed".into());
            }
            let stopped = self.lock().edit_knowledge(room, &edit)?;
            self.emit(json!({"kind":"turns","roomId":room}));
            self.finish_invalidation(stopped).await;
        }
        self.lock().knowledge_board(room, project)
    }
}
