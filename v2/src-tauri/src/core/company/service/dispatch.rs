//! The durable queue and the in-process directory claim have one admission point.
//! A stop request can change the row before the worker returns. Keep its path
//! reserved until the session has been torn down by the pump.
use super::*;
use std::path::Path;

pub(super) fn canonical_directory(path: &Path) -> Result<PathBuf, String> {
    if !path.is_absolute() || !path.is_dir() {
        return Err("Working directory unavailable".into());
    }
    let absolute = path.canonicalize().map_err(|e| e.to_string())?;
    #[cfg(windows)]
    let absolute = PathBuf::from(absolute.to_str().ok_or("Invalid directory name")?.to_lowercase());
    Ok(absolute)
}

/// Older, unbound rooms use a private directory. Never recreate a missing
/// explicitly selected checkout or resolve a relative path against the app.
pub(super) fn resolve_directory(root: &Path, room: &Room) -> Result<PathBuf, String> {
    if let Some(cwd) = room.cwd.as_deref() {
        return canonical_directory(Path::new(cwd));
    }
    if room.id.is_empty() || !room.id.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-') {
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
    pub(in crate::core::company) fn directory_busy(&self, store: &CompanyStore, root: &Path) -> Result<bool, String> {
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

    pub(super) fn claim_next(&self, room_id: &str) -> Result<Option<(Turn, PathBuf)>, String> {
        let store = self.lock();
        if self.exiting.load(std::sync::atomic::Ordering::Acquire) {
            return Ok(None);
        }
        let Some(room) = store.get_room(room_id)?.filter(|r| !r.archived) else {
            return Ok(None);
        };
        let mut queue = store.dispatchable(room_id)?;
        if queue.is_empty() {
            return Ok(None);
        }
        let live = store.turns_where("status='running'", &[])?;
        let mut pool = self.running.lock().map_err(|_| "Runtime unavailable")?;
        let draining = pool
            .iter()
            .filter(|(id, _)| !live.iter().any(|t| &t.id == *id))
            .map(|(_, x)| x);
        let local =
            live.iter().filter(|t| t.room_id == room_id).count() + draining.clone().filter(|x| x.room_id == room_id).count();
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
                let tx = store.conn.unchecked_transaction().map_err(|e| e.to_string())?;
                for t in &mut queue {
                    t.status = TurnStatus::Blocked;
                    t.error = Some(error.clone());
                    t.ended_at = Some(now_ms());
                    store.update_turn(t)?;
                }
                tx.commit().map_err(|e| e.to_string())?;
                drop(pool);
                drop(store);
                self.emit(json!({"kind":"turns","roomId":room_id}));
                return Ok(None);
            }
        };
        // Linked worktrees and custom shared paths have no per-node sandbox.
        // Keep the existing parallelism of a room's private scratch directory.
        let private = self.workspace_root.join(room_id);
        let exclusive = room.cwd.as_deref().is_some_and(|path| Path::new(path) != private)
            || store
                .conn
                .query_row("SELECT EXISTS(SELECT 1 FROM work_trees WHERE room_id=?1)", [room_id], |row| {
                    row.get::<_, bool>(0)
                })
                .map_err(|e| e.to_string())?;
        if store.directory_held(&directory)?
            || (local > 0 && exclusive)
            || pool
                .values()
                .any(|t| t.room_id != room_id && overlap(&directory, &t.directory))
        {
            return Ok(None);
        }
        // A persisted running row without a live owner needs reconciliation.
        for turn in live.iter().filter(|t| !pool.contains_key(&t.id)) {
            let other = store.get_room(&turn.room_id)?.ok_or("Missing running room")?;
            if overlap(&directory, &resolve_directory(&self.workspace_root, &other)?) {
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
            if !room.employee_ids.contains(&t.employee_id) || store.get_employee(&t.employee_id)?.is_none() {
                t.status = TurnStatus::Blocked;
                t.error = Some("Assignee unavailable".into());
                t.ended_at = Some(now_ms());
                store.update_turn(&t)?;
                continue;
            }
            t.status = TurnStatus::Running;
            t.started_at = Some(now_ms());
            // A crash between claiming the turn and receiving a completion must
            // leave the original canonical path available for reconciliation.
            let tx = store.conn.unchecked_transaction().map_err(|e| e.to_string())?;
            store.update_turn(&t)?;
            store.reserve_directory(&t, &directory)?;
            tx.commit().map_err(|e| e.to_string())?;
            pool.insert(
                t.id.clone(),
                RunningTurn {
                    session_id: String::new(),
                    employee_id: t.employee_id.clone(),
                    room_id: room_id.to_string(),
                    directory: directory.clone(),
                },
            );
            return Ok(Some((t, directory)));
        }
        Ok(None)
    }
}
