//! Room-scoped, content-addressed checkpoints. Never stage anything or move HEAD.
use super::*;
use crate::core::company::types::{Room, Turn, TurnStatus, HR_EMPLOYEE_ID};
use rusqlite::OptionalExtension;
use serde_json::{json, Value};
use std::collections::BTreeMap;
mod copies;
mod files;
mod nodes;
mod restore;
use files::*;

type Files = BTreeMap<String, String>;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Choice {
    Current,
    Incoming,
}
#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase", deny_unknown_fields)]
pub enum SceneAction {
    List,
    Save,
    Fork {
        id: String,
    },
    Capture {
        id: String,
    },
    Preview {
        id: String,
        merge: bool,
    },
    Apply {
        id: String,
        merge: bool,
        token: String,
        choices: BTreeMap<String, Choice>,
    },
    Recover {
        id: String,
        undo: bool,
    },
}

/// Three-way integration is conservative at file granularity. Never discard a
/// concurrent edit merely because another path in the same version was clean.
pub(super) fn combine(
    base: &Files,
    current: &Files,
    incoming: &Files,
    choices: &BTreeMap<String, Choice>,
) -> Result<(Files, Vec<String>), String> {
    if !base.keys().eq(current.keys()) || !base.keys().eq(incoming.keys()) {
        return Err("Tracked files changed".into());
    }
    let mut result = current.clone();
    let mut conflicts = vec![];
    for (file, value) in incoming {
        if current[file] == *value || base[file] == *value {
            continue;
        }
        if current[file] != base[file] {
            conflicts.push(file.clone());
            if !matches!(choices.get(file), Some(Choice::Incoming)) {
                continue;
            }
        }
        result.insert(file.clone(), value.clone());
    }
    if choices.keys().any(|k| !conflicts.contains(k)) {
        return Err("Unknown conflict".into());
    }
    Ok((result, conflicts))
}

struct Snapshot {
    files: Files,
    parent: Option<String>,
    digest: String,
}
impl CompanyStore {
    pub(in crate::core::company) fn scene_pending(&self, room: &str) -> Result<bool, String> {
        self.conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM scene_operations WHERE room=?1 AND phase='pending')",
                [room],
                |r| r.get(0),
            )
            .map_err(err)
    }
    fn tree_base(&self, room: &Room) -> Result<String, String> {
        let project = room.project_id.as_ref().ok_or("No project")?;
        if room.archived || room.employee_ids.iter().any(|m| m == HR_EMPLOYEE_ID) || !self.project_enabled(project)? {
            return Err("Unavailable workspace".into());
        }
        self.conn
            .query_row(
                "SELECT base FROM work_trees WHERE room_id=?1 AND project=?2 AND state='ready'",
                params![room.id, project],
                |r| r.get(0),
            )
            .map_err(err)
    }
    /// Store the file map and a projection of task progress, never private notes or conversation text.
    fn put_scene(&self, room: &str, base: &str, kind: &str, parent: Option<&str>, files: &Files) -> Result<String, String> {
        let mut refs = Files::new();
        for (file, body) in files {
            let digest = hash(body);
            self.conn
                .execute(
                    "INSERT OR IGNORE INTO scene_objects(room,digest,body) VALUES(?1,?2,?3)",
                    params![room, digest, body],
                )
                .map_err(err)?;
            refs.insert(file.clone(), digest);
        }
        let tasks:String=self.conn.query_row("SELECT json_group_array(json_array(id,rev,state)) FROM (SELECT id,rev,state FROM work_plans WHERE room_id=?1 ORDER BY created DESC LIMIT 32)",[room],|r|r.get(0)).map_err(err)?;
        let id = Uuid::new_v4().to_string();
        let created = now_ms();
        let manifest = json!({"files":refs,"tasks":serde_json::from_str::<Value>(&tasks).map_err(err)?}).to_string();
        let digest = hash(&json!([id, room, base, kind, parent, created, manifest]).to_string());
        self.conn
            .execute(
                "INSERT INTO scene_versions VALUES(?1,?2,?3,?4,?5,?6,?7,?8)",
                params![id, room, base, kind, parent, manifest, digest, created],
            )
            .map_err(err)?;
        let size:i64=self.conn.query_row("SELECT COALESCE(sum(length(CAST(body AS BLOB))),0)+(SELECT COALESCE(sum(length(CAST(manifest AS BLOB))),0) FROM scene_versions WHERE room=?1) FROM scene_objects WHERE room=?1",[room],|r|r.get(0)).map_err(err)?;
        if size > 64 * 1024 * 1024 {
            return Err("Workspace checkpoint quota exceeded".into());
        }
        if self.snapshot(room, base, &id)?.files != *files {
            return Err("Checkpoint readback failed".into());
        }
        Ok(id)
    }
    fn snapshot(&self, room: &str, base: &str, id: &str) -> Result<Snapshot, String> {
        let (kind, parent, manifest, digest, created): (String, Option<String>, String, String, u64) = self
            .conn
            .query_row(
                "SELECT kind,parent,manifest,digest,created FROM scene_versions WHERE room=?1 AND base=?2 AND id=?3",
                params![room, base, id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
            )
            .map_err(err)?;
        if hash(&json!([id, room, base, kind, parent, created, manifest]).to_string()) != digest {
            return Err("Damaged workspace manifest".into());
        }
        let map: Files =
            serde_json::from_value(serde_json::from_str::<Value>(&manifest).map_err(err)?["files"].take()).map_err(err)?;
        let mut files = Files::new();
        for (file, key) in map {
            let body: String = self
                .conn
                .query_row(
                    "SELECT body FROM scene_objects WHERE room=?1 AND digest=?2 AND length(CAST(body AS BLOB))<=?3",
                    params![room, key, LIMIT],
                    |r| r.get(0),
                )
                .map_err(err)?;
            if hash(&body) != key {
                return Err("Damaged workspace object".into());
            }
            files.insert(file, body);
        }
        Ok(Snapshot { files, parent, digest })
    }
    fn board(&self, room: &str, base: &str) -> Result<Value, String> {
        let mut stmt=self.conn.prepare("SELECT id,kind,parent,digest,created,json_array_length(manifest,'$.tasks') FROM scene_versions WHERE room=?1 AND base=?2 AND NOT EXISTS(SELECT 1 FROM scene_operations o WHERE o.target=scene_versions.id AND o.phase!='done') ORDER BY created DESC,rowid DESC LIMIT 128").map_err(err)?;
        let versions=stmt.query_map(params![room,base],|r|Ok(json!({"id":r.get::<_,String>(0)?,"kind":r.get::<_,String>(1)?,"parent":r.get::<_,Option<String>>(2)?,"digest":r.get::<_,String>(3)?,"created":r.get::<_,u64>(4)?,"tasks":r.get::<_,usize>(5)?}))).map_err(err)?.collect::<Result<Vec<_>,_>>().map_err(err)?;
        let mut stmt = self
            .conn
            .prepare("SELECT id,origin,turn_id,phase,result FROM scene_copies WHERE room=?1 ORDER BY created DESC LIMIT 64")
            .map_err(err)?;
        let copies=stmt.query_map([room],|r|Ok(json!({"id":r.get::<_,String>(0)?,"origin":r.get::<_,String>(1)?,"turn":r.get::<_,Option<String>>(2)?,"phase":r.get::<_,String>(3)?,"result":r.get::<_,Option<String>>(4)?}))).map_err(err)?.collect::<Result<Vec<_>,_>>().map_err(err)?;
        let pending: Option<String> = self
            .conn
            .query_row(
                "SELECT id FROM scene_operations WHERE room=?1 AND phase='pending'",
                [room],
                |r| r.get(0),
            )
            .optional()
            .map_err(err)?;
        Ok(json!({"versions":versions,"copies":copies,"pending":pending}))
    }
}

impl CompanyService {
    /// All renderer requests pass through the same admission lock as existing file restores.
    pub async fn scene(&self, id: &str, project: &Path, action: SceneAction) -> Result<Value, String> {
        use SceneAction::*;
        let room = self.get_room(id)?;
        let base = self.lock().tree_base(&room)?;
        self.check_worktree(&room).await?;
        let root = Path::new(room.cwd.as_deref().ok_or("Missing checkout")?);
        same_repository(project, root).await?;
        if matches!(action, List) {
            let mut board = self.lock().board(id, &base)?;
            for item in board["copies"].as_array_mut().ok_or("Invalid variants")? {
                let path = self.copy_path(item["id"].as_str().ok_or("Invalid copy")?)?;
                item["path"] = json!(path);
            }
            return Ok(board);
        }
        let recovery = matches!(action, Recover { .. });
        self.scene_idle(&self.lock(), &room, root, recovery)?;
        match action {
            List => unreachable!(),
            Fork { id: origin } => self.fork_scene(&room, &base, &origin, None).await,
            Capture { id: copy } => self.capture_copy(&room, &base, &copy, None).await,
            Save => {
                let current = inventory(root).await?;
                self.check_worktree(&room).await?;
                let store = self.lock();
                self.scene_idle(&store, &room, root, false)?;
                let tx = store.conn.unchecked_transaction().map_err(err)?;
                let saved = store.put_scene(id, &base, "manual", None, &current)?;
                tx.commit().map_err(err)?;
                Ok(json!({"id":saved}))
            }
            Preview { id, merge } => self.plan_scene(&room, &base, &id, merge, None).await,
            Apply {
                id,
                merge,
                token,
                choices,
            } => self.plan_scene(&room, &base, &id, merge, Some((token, choices))).await,
            Recover { id, undo } => self.finish_scene(&room, &base, &id, undo).await,
        }
    }
    fn scene_idle(&self, store: &CompanyStore, room: &Room, root: &Path, pending: bool) -> Result<(), String> {
        let live = store.get_room(&room.id)?.ok_or("Room unavailable")?;
        if live.cwd != room.cwd
            || live.employee_ids != room.employee_ids
            || live.project_id != room.project_id
            || live.archived
            || store.scene_pending(&room.id)? != pending
            || self.directory_busy(store, root)?
            || !store.active_turns(&room.id)?.is_empty()
            || store
                .conn
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM work_plans WHERE room_id=?1 AND state IN ('active','paused'))",
                    [&room.id],
                    |r| r.get::<_, bool>(0),
                )
                .map_err(err)?
        {
            return Err("Finish active work or reconcile the workspace first".into());
        }
        Ok(())
    }
}
