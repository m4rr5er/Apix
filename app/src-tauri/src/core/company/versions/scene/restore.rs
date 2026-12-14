//! Journal both possible outcomes before touching the first path. A restart
//! accepts only files matching one of those two immutable maps.
use super::*;
impl CompanyService {
    pub(super) async fn plan_scene(
        &self,
        room: &Room,
        base: &str,
        id: &str,
        merge: bool,
        apply: Option<(String, BTreeMap<String, Choice>)>,
    ) -> Result<Value, String> {
        let root = Path::new(room.cwd.as_deref().ok_or("Missing checkout")?);
        let current = inventory(root).await?;
        let snapshot = self.lock().snapshot(&room.id, base, id)?;
        let ancestor = if merge {
            let parent = snapshot.parent.as_ref().ok_or("Missing common base")?;
            let store = self.lock();
            let confirmed: bool = store
                .conn
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM scene_copies WHERE room=?1 AND origin=?2 AND result=?3 AND phase='ready')",
                    params![room.id, parent, id],
                    |r| r.get(0),
                )
                .map_err(err)?;
            if !confirmed {
                return Err("No verified candidate".into());
            }
            store.snapshot(&room.id, base, parent)?.files
        } else {
            current.clone()
        };
        let token = hash(
            &json!([
                room.id,
                room.project_id,
                room.employee_ids,
                base,
                id,
                snapshot.digest,
                merge,
                current,
                ancestor
            ])
            .to_string(),
        );
        let empty = BTreeMap::new();
        let choices = apply.as_ref().map(|v| &v.1).unwrap_or(&empty);
        let (result, conflicts) = combine(&ancestor, &current, &snapshot.files, choices)?;
        if let Some((expected, _)) = &apply {
            if expected != &token || choices.len() != conflicts.len() || result == current {
                return Err("Recheck preview and conflict decisions".into());
            }
        } else {
            let changes=current.iter().filter(|(name,_)|result[*name]!=current[*name]||conflicts.contains(name)).map(|(name,now)|json!({"file":name,"before":now,"after":snapshot.files[name],"base":if merge {Some(&ancestor[name])}else{None},"conflict":conflicts.contains(name)})).collect::<Vec<_>>();
            return Ok(json!({"token":token,"changes":changes}));
        }
        self.check_worktree(room).await?;
        let op = Uuid::new_v4().to_string();
        {
            let s = self.lock();
            self.scene_idle(&s, room, root, false)?;
            let tx = s.conn.unchecked_transaction().map_err(err)?;
            let before = s.put_scene(&room.id, base, "protection", None, &current)?;
            let target = s.put_scene(&room.id, base, if merge { "merged" } else { "restored" }, Some(id), &result)?;
            tx.execute(
                "INSERT INTO scene_operations VALUES(?1,?2,?3,?4,?5,'pending',?6)",
                params![op, room.id, id, before, target, now_ms()],
            )
            .map_err(err)?;
            tx.commit().map_err(err)?;
        }
        self.finish_scene(room, base, &op, false).await
    }
    pub(super) async fn finish_scene(&self, room: &Room, base: &str, op: &str, undo: bool) -> Result<Value, String> {
        let root = Path::new(room.cwd.as_deref().ok_or("Missing checkout")?);
        let (before, target): (String, String) = self
            .lock()
            .conn
            .query_row(
                "SELECT protection,target FROM scene_operations WHERE id=?1 AND room=?2 AND phase='pending'",
                params![op, room.id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .map_err(err)?;
        let old = self.lock().snapshot(&room.id, base, &before)?.files;
        let new = self.lock().snapshot(&room.id, base, &target)?.files;
        let live = inventory(root).await?;
        if !old.keys().eq(live.keys()) || !old.keys().eq(new.keys()) || live.iter().any(|(f, v)| v != &old[f] && v != &new[f]) {
            return Err("Unexpected file change; workspace remains on hold".into());
        }
        let want = if undo { &old } else { &new };
        for (file, value) in want {
            if old[file] == new[file] {
                continue;
            }
            self.check_worktree(room).await?;
            eligible(root, file).await?;
            let store = self.lock();
            self.scene_idle(&store, room, root, true)?;
            if live[file] != *value {
                replace(root, file, &live[file], value)?;
            }
            if read(root, file)? != *value {
                return Err("Recheck file before continuing".into());
            }
            store
                .conn
                .execute(
                    "INSERT OR REPLACE INTO scene_applied VALUES(?1,?2,?3)",
                    params![op, file, hash(value)],
                )
                .map_err(err)?;
        }
        if inventory(root).await? != *want {
            return Err("Workspace verification failed".into());
        }
        self.check_worktree(room).await?;
        {
            let store = self.lock();
            self.scene_idle(&store, room, root, true)?;
            if store
                .conn
                .execute(
                    "UPDATE scene_operations SET phase=?1 WHERE id=?2 AND room=?3 AND phase='pending'",
                    params![if undo { "reverted" } else { "done" }, op, room.id],
                )
                .map_err(err)?
                != 1
            {
                return Err("Operation changed".into());
            }
        }
        self.emit(json!({"kind":"turns","roomId":room.id}));
        Ok(json!({"before":before,"target":target,"reverted":undo}))
    }
}
