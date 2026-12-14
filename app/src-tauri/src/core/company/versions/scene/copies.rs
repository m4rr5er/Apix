//! Each fork starts from one sealed, explicitly chosen file set. A checkout
//! failure leaves a preparing record and never redirects the worker to the room.
use super::*;
impl CompanyService {
    pub(super) fn copy_path(&self, id: &str) -> Result<PathBuf, String> {
        let uuid = Uuid::parse_str(id).map_err(err)?;
        Ok(self.workspace_root.join(format!("variant-{uuid}")))
    }
    pub(super) async fn check_copy(&self, room: &Room, base: &str, id: &str) -> Result<PathBuf, String> {
        let path = self.copy_path(id)?;
        let expected = fs::canonicalize(&self.workspace_root)
            .map_err(err)?
            .join(format!("variant-{id}"));
        if fs::canonicalize(&path).map_err(err)? != expected || !path.join(".git").is_file() {
            return Err("Missing candidate checkout".into());
        }
        same_repository(Path::new(room.cwd.as_deref().ok_or("Missing parent")?), &path).await?;
        if run_git(&["rev-parse", "--verify", "HEAD^{commit}"], &path)
            .await?
            .stdout
            .trim()
            != base
            || run_git(&["branch", "--show-current"], &path).await?.stdout.trim() != format!("apix/variant/{id}")
        {
            return Err("Candidate branch changed".into());
        }
        Ok(path)
    }
    pub(super) async fn fork_scene(&self, room: &Room, base: &str, origin: &str, turn: Option<&Turn>) -> Result<Value, String> {
        let root = Path::new(room.cwd.as_deref().ok_or("Missing checkout")?);
        let id = Uuid::new_v4().to_string();
        let path = self.copy_path(&id)?;
        if path.try_exists().map_err(err)? {
            return Err("Occupied candidate path".into());
        }
        let snapshot = {
            let s = self.lock();
            let v = s.snapshot(&room.id, base, origin)?;
            s.conn
                .execute(
                    "INSERT INTO scene_copies(id,room,origin,turn_id,phase,created) VALUES(?1,?2,?3,?4,'preparing',?5)",
                    params![id, room.id, origin, turn.map(|t| &t.id), now_ms()],
                )
                .map_err(err)?;
            v
        };
        let dest = path.to_str().ok_or("Invalid path")?;
        run_git(
            &[
                "-c",
                "core.hooksPath=/dev/null",
                "worktree",
                "add",
                "-b",
                &format!("apix/variant/{id}"),
                "--",
                dest,
                base,
            ],
            root,
        )
        .await?;
        self.check_copy(room, base, &id).await?;
        let clean = inventory(&path).await?;
        if !clean.keys().eq(snapshot.files.keys()) {
            return Err("Candidate file set changed".into());
        }
        for (file, value) in &snapshot.files {
            if clean[file] != *value {
                replace(&path, file, &clean[file], value)?
            }
        }
        if inventory(&path).await? != snapshot.files {
            return Err("Candidate readback failed".into());
        }
        self.check_copy(room, base, &id).await?;
        let s = self.lock();
        if s.tree_base(room)? != base
            || s.conn
                .execute(
                    "UPDATE scene_copies SET phase='ready' WHERE id=?1 AND room=?2 AND phase='preparing'",
                    params![id, room.id],
                )
                .map_err(err)?
                != 1
        {
            return Err("Candidate registration failed".into());
        }
        Ok(json!({"id":id,"path":dest}))
    }
    pub(super) async fn capture_copy(&self, room: &Room, base: &str, id: &str, turn: Option<&Turn>) -> Result<Value, String> {
        let origin: String = self
            .lock()
            .conn
            .query_row(
                "SELECT origin FROM scene_copies WHERE id=?1 AND room=?2 AND phase='ready' AND turn_id IS ?3",
                params![id, room.id, turn.map(|t| &t.id)],
                |r| r.get(0),
            )
            .map_err(err)?;
        let path = self.check_copy(room, base, id).await?;
        let files = inventory(&path).await?;
        self.check_copy(room, base, id).await?;
        let s = self.lock();
        let tx = s.conn.unchecked_transaction().map_err(err)?;
        if s.tree_base(room)? != base || !s.snapshot(&room.id, base, &origin)?.files.keys().eq(files.keys()) {
            return Err("Candidate scope changed".into());
        }
        if let Some(t) = turn {
            if !s
                .get_turn(&t.id)?
                .is_some_and(|x| x.status == TurnStatus::Running && x.room_id == room.id)
            {
                return Err("Inactive candidate".into());
            }
        }
        let result = s.put_scene(
            &room.id,
            base,
            if turn.is_some() { "node" } else { "variant" },
            Some(&origin),
            &files,
        )?;
        if tx
            .execute(
                "UPDATE scene_copies SET result=?1 WHERE room=?2 AND id=?3 AND phase='ready'",
                params![result, room.id, id],
            )
            .map_err(err)?
            != 1
        {
            return Err("Stale candidate".into());
        }
        tx.commit().map_err(err)?;
        Ok(json!({"id":result}))
    }
}
