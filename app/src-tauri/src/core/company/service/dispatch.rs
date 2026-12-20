//! The durable queue and the in-process directory claim have one admission point.
//! A stop request can change the row before the worker returns. Keep its path
//! reserved until the session has been torn down by the pump.
use super::*;
use std::path::Path;
#[cfg(test)]
mod tests;

pub(super) fn canonical_directory(path: &Path) -> Result<PathBuf, String> {
    if !path.is_absolute() || !path.is_dir() {
        return Err("Working directory unavailable".into());
    }
    let absolute = path.canonicalize().map_err(|e| e.to_string())?;
    #[cfg(windows)]
    let absolute = PathBuf::from(
        absolute
            .to_str()
            .ok_or("Invalid directory name")?
            .to_lowercase(),
    );
    Ok(absolute)
}

/// Older, unbound rooms use a private directory. Never recreate a missing
/// explicitly selected checkout or resolve a relative path against the app.
pub(super) fn resolve_directory(root: &Path, room: &Room) -> Result<PathBuf, String> {
    if let Some(cwd) = room.cwd.as_deref() {
        return canonical_directory(Path::new(cwd));
    }
    if room.id.is_empty()
        || !room
            .id
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || c == b'-')
    {
        return Err("Invalid room directory".into());
    }
    let dir = root.join(&room.id);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let resolved = canonical_directory(&dir)?;
    if !resolved.starts_with(canonical_directory(root)?) {
        return Err("Room directory was redirected".into());
    }
    Ok(resolved)
}

pub(super) fn overlap(a: &Path, b: &Path) -> bool {
    a.starts_with(b) || b.starts_with(a)
}

impl CompanyService {
    /// The caller holds the store lock through final file replacement.
    pub(in crate::core::company) fn directory_busy(
        &self,
        store: &CompanyStore,
        root: &Path,
    ) -> Result<bool, String> {
        let root = canonical_directory(root)?;
        if store.directory_held(&root)? {
            return Ok(true);
        }
        Ok(self
            .running
            .lock()
            .map_err(|_| "Runtime unavailable")?
            .values()
            .any(|t| overlap(&root, &t.directory)))
    }

    /// Called with the company store locked, just like normal admission. The
    /// read-only request has no pi session, but still uses a real employee slot.
    pub(in crate::core::company) fn admit_rebuild<F>(
        &self,
        store: &CompanyStore,
        t: &Turn,
        reserve: F,
    ) -> Result<super::super::work::Rebuild, String>
    where
        F: FnOnce() -> Result<super::super::work::Rebuild, String>,
    {
        let room = store.get_room(&t.room_id)?.ok_or("Room unavailable")?;
        let live = store.turns_where("status='running'", &[])?;
        let mut pool = self.running.lock().map_err(|_| "Runtime unavailable")?;
        let draining = pool
            .iter()
            .filter(|(id, _)| !live.iter().any(|t| &t.id == *id))
            .map(|(_, run)| run);
        let local = live.iter().filter(|x| x.room_id == room.id).count()
            + draining.clone().filter(|x| x.room_id == room.id).count();
        if self.exiting.load(std::sync::atomic::Ordering::Acquire)
            || live.iter().any(|x| x.employee_id == t.employee_id)
            || pool.values().any(|x| x.employee_id == t.employee_id)
            || available_slots(
                room.parallel_limit,
                local as u32,
                (live.len() + draining.count()) as u32,
                self.global_cap,
            ) == 0
        {
            return Err("Employee or execution slot unavailable".into());
        }
        let directory = resolve_directory(&self.workspace_root, &room)?;
        if store.directory_held(&directory)?
            || pool.values().any(|x| overlap(&directory, &x.directory))
        {
            return Err("Workspace busy".into());
        }
        let job = reserve()?;
        pool.insert(
            job.turn.id.clone(),
            RunningTurn {
                directory,
                session_id: String::new(),
                employee_id: t.employee_id.clone(),
                room_id: t.room_id.clone(),
            },
        );
        Ok(job)
    }
    /// Release only this one-shot worker, including when its IPC future is dropped.
    pub(in crate::core::company) fn release_rebuild(self: &Arc<Self>, turn: &Turn) {
        let rooms = {
            let store = self.lock();
            let _ = store.conn.execute(
                "UPDATE turns SET status='blocked',ended_at=?2,error='Text recovery interrupted' WHERE id=?1 AND status='running'",
                rusqlite::params![turn.id, now_ms()],
            );
            self.running
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .remove(&turn.id);
            store.pending_rooms().unwrap_or_default()
        };
        self.emit(json!({"kind":"turns","roomId":turn.room_id}));
        for room in rooms {
            self.pump(room);
        }
    }

    pub(super) fn claim_next(&self, room_id: &str) -> Result<Option<(Turn, PathBuf)>, String> {
        let store = self.lock();
        let mut pool = self.running.lock().map_err(|_| "Runtime unavailable")?;
        let tx = store
            .conn
            .unchecked_transaction()
            .map_err(|e| e.to_string())?;
        let before = store.conn.total_changes();
        let claim = self.select_claim(&store, &pool, room_id, None)?;
        tx.commit().map_err(|e| e.to_string())?;
        if let Some((t, dir)) = &claim {
            Self::register_claim(&mut pool, t, dir);
        }
        let blocked = claim.is_none() && store.conn.total_changes() != before;
        drop(pool);
        drop(store);
        if blocked {
            self.emit(json!({"kind":"turns","roomId":room_id}));
        }
        Ok(claim)
    }
    pub(super) fn register_claim(pool: &mut HashMap<String, RunningTurn>, t: &Turn, dir: &Path) {
        pool.insert(
            t.id.clone(),
            RunningTurn {
                session_id: String::new(),
                employee_id: t.employee_id.clone(),
                room_id: t.room_id.clone(),
                directory: dir.to_owned(),
            },
        );
    }
    // Both ordinary dispatch and reviewed transfers run under the store and pool locks.
    // The caller commits the transaction before registering or starting the worker.
    pub(super) fn select_claim(
        &self,
        store: &CompanyStore,
        pool: &HashMap<String, RunningTurn>,
        room_id: &str,
        requested: Option<&str>,
    ) -> Result<Option<(Turn, PathBuf)>, String> {
        if self.exiting.load(std::sync::atomic::Ordering::Acquire) {
            return Ok(None);
        }
        let Some(room) = store.get_room(room_id)?.filter(|r| !r.archived) else {
            return Ok(None);
        };
        if room.check_team_ready().is_err() || store.scene_pending(room_id)? {
            return Ok(None);
        }
        let mut queue = store.dispatchable(room_id)?;
        if let Some(id) = requested {
            queue.retain(|t| t.id == id);
        }
        if queue.is_empty() {
            return Ok(None);
        }
        let live = store.turns_where("status='running'", &[])?;
        let draining = pool
            .iter()
            .filter(|(id, _)| !live.iter().any(|t| &t.id == *id))
            .map(|(_, x)| x);
        let local = live.iter().filter(|t| t.room_id == room_id).count()
            + draining.clone().filter(|x| x.room_id == room_id).count();
        let local_chains: HashSet<String> = live
            .iter()
            .filter(|t| t.room_id == room_id)
            .map(|t| t.chain_id.clone())
            .collect();
        if available_slots(
            room.parallel_limit,
            local as u32,
            (live.len() + draining.count()) as u32,
            self.global_cap,
        ) == 0
        {
            return Ok(None);
        }
        let directory = match resolve_directory(&self.workspace_root, &room) {
            Ok(path) => path,
            Err(error) => {
                if requested.is_some() {
                    return Err(error);
                }
                for t in &mut queue {
                    t.status = TurnStatus::Blocked;
                    t.error = Some(error.clone());
                    t.ended_at = Some(now_ms());
                    store.update_turn(t)?;
                }
                return Ok(None);
            }
        };
        // Linked worktrees and custom shared paths have no per-node sandbox.
        // Keep the existing parallelism of a room's private scratch directory.
        let private = self.workspace_root.join(room_id);
        let exclusive = room
            .cwd
            .as_deref()
            .is_some_and(|path| Path::new(path) != private)
            || store
                .conn
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM work_trees WHERE room_id=?1)",
                    [room_id],
                    |row| row.get::<_, bool>(0),
                )
                .map_err(|e| e.to_string())?;
        if store.directory_held(&directory)?
            || pool
                .values()
                .any(|t| t.room_id != room_id && overlap(&directory, &t.directory))
        {
            return Ok(None);
        }
        // A persisted running row without a live owner needs reconciliation.
        for turn in live.iter().filter(|t| !pool.contains_key(&t.id)) {
            let other = store
                .get_room(&turn.room_id)?
                .ok_or("Missing running room")?;
            if overlap(
                &directory,
                &resolve_directory(&self.workspace_root, &other)?,
            ) {
                return Ok(None);
            }
        }
        let busy: HashSet<_> = live
            .iter()
            .map(|t| t.employee_id.clone())
            .chain(pool.values().map(|x| x.employee_id.clone()))
            .collect();
        let mut candidates: Vec<_> = queue
            .iter()
            .map(|t| QueuedTurn {
                turn_id: t.id.clone(),
                employee_id: t.employee_id.clone(),
                depth: t.depth,
                sequence: t.created_at,
            })
            .collect();
        while let Some(idx) = pick_next(&candidates, &busy) {
            candidates.remove(idx);
            let mut t = queue.remove(idx);
            let eligible = if t.reason == TurnReason::Leader {
                room.team
                    .as_ref()
                    .is_some_and(|team| team.leader == t.employee_id)
                    && store.manager(&t.employee_id).is_ok()
            } else {
                let leader_review =
                    store.is_leader_review_turn(&room.id, &t.chain_id, &t.employee_id)?;
                (room.employee_ids.contains(&t.employee_id)
                    && store.get_employee(&t.employee_id)?.is_some())
                    || (leader_review
                        && store
                            .get_employee(&t.employee_id)?
                            .is_some_and(|e| e.leader()))
            };
            if !eligible {
                t.status = TurnStatus::Blocked;
                t.error = Some("Assignee unavailable".into());
                t.ended_at = Some(now_ms());
                store.update_turn(&t)?;
                continue;
            }
            // A shared explicit workspace still runs different plans/chat
            // serially, but independent nodes of the same approved plan may
            // run in parallel in the same dependency wave.
            if exclusive
                && t.reason != TurnReason::Leader
                && local_chains.iter().any(|chain| chain != &t.chain_id)
            {
                continue;
            }
            if !store.execution_ready(&t)? {
                continue;
            }
            t.status = TurnStatus::Running;
            t.started_at = Some(now_ms());
            // A crash between claiming the turn and receiving a completion must
            // leave the original canonical path available for reconciliation.
            store.update_turn(&t)?;
            store.reserve_directory(&t, &directory)?;
            store.claim_execution_device(&t)?;
            return Ok(Some((t, directory)));
        }
        Ok(None)
    }
}
