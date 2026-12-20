//! A peer uses an employee slot, but no session or workspace. The parent stays
//! running (and keeps its directory claim) while awaiting the bounded answer.
use super::super::work::{BoardPlan, Question};
use super::*;
use serde_json::Value;
#[cfg(test)]
mod tests;

struct Lease<'a> {
    svc: &'a CompanyService,
    key: String,
    job: Question,
    turn: &'a Turn,
}
impl Drop for Lease<'_> {
    fn drop(&mut self) {
        let store = self.svc.lock();
        let _ = store.close_consult(self.turn, &self.job.event, false);
        self.svc
            .running
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(&self.key);
    }
}
impl CompanyService {
    fn reserve_peer<'a>(
        &'a self,
        t: &'a Turn,
        call: &str,
        text: &str,
    ) -> Result<Lease<'a>, String> {
        let store = self.lock();
        let peer = store.consult_target(t).ok_or("No approved peer")?;
        let (mut pool, directory) = self.advisory_slot(&store, t, &peer.id)?;
        let job = store.begin_consult(t, call, text)?;
        let key = format!("peer:{}", job.event);
        pool.insert(
            key.clone(),
            RunningTurn {
                room_id: t.room_id.clone(),
                employee_id: job.peer.clone(),
                directory,
                session_id: String::new(),
            },
        );
        Ok(Lease {
            svc: self,
            key,
            job,
            turn: t,
        })
    }
    pub(super) fn advisory_slot<'a>(
        &'a self,
        store: &CompanyStore,
        t: &Turn,
        employee: &str,
    ) -> Result<
        (
            std::sync::MutexGuard<'a, HashMap<String, RunningTurn>>,
            PathBuf,
        ),
        String,
    > {
        let live = store.turns_where("status='running'", &[])?;
        let pool = self.running.lock().map_err(|_| "Runtime unavailable")?;
        let parent = pool.get(&t.id).ok_or("Missing source")?;
        let room = store.get_room(&t.room_id)?.ok_or("Missing room")?;
        let draining = pool
            .iter()
            .filter(|(id, _)| !live.iter().any(|x| x.id == **id));
        let local = live.iter().filter(|x| x.room_id == room.id).count()
            + draining
                .clone()
                .filter(|(_, r)| r.room_id == room.id)
                .count();
        if self.exiting.load(std::sync::atomic::Ordering::Acquire)
            || parent.room_id != room.id
            || parent.employee_id != t.employee_id
            || Some(&parent.session_id) != t.session_id.as_ref()
            || live.iter().any(|x| x.employee_id == employee)
            || pool.values().any(|x| x.employee_id == employee)
            || available_slots(
                room.parallel_limit,
                local as u32,
                (live.len() + draining.count()) as u32,
                self.global_cap,
            ) == 0
        {
            return Err("Peer busy".into());
        }
        let directory = parent.directory.clone();
        Ok((pool, directory))
    }
    pub(super) async fn consult_peer(
        self: &Arc<Self>,
        host: &PiHostManager,
        t: &Turn,
        sid: &str,
        payload: &Value,
    ) {
        let (Some(call), Some(nonce), Some(text)) = (
            payload["call"].as_str(),
            payload["nonce"].as_str(),
            payload["question"].as_str(),
        ) else {
            return;
        };
        if uuid::Uuid::parse_str(nonce).is_err()
            || sid != format!("company-{}-{}:work:{}", t.room_id, t.employee_id, t.id)
        {
            return;
        }
        let dynamic = payload["type"] == "help_request";
        let allowed = !dynamic || self.coordinate_help(host, t, call, text, nonce).await;
        let lease = if allowed {
            self.reserve_peer(t, call, text).ok()
        } else {
            None
        };
        if dynamic && allowed && lease.is_none() {
            let _ = self.lock().finish_help(t, "unavailable");
            self.emit(json!({"kind":"turns","roomId":t.room_id}));
        }
        let mut answer = None;
        if let Some(guard) = &lease {
            self.emit(json!({"kind":"messages","roomId":t.room_id}));
            let job = &guard.job;
            let result = self.metered_call(host, &t.room_id, Some(t), &job.peer, "peer",
                    json!({"cmd":"company_peer_reply","text":job.input,"model":job.model,"sessionId":sid,"call":call,"nonce":nonce}),
                    Duration::from_secs(44),
                )
                .await;
            if !self.exiting.load(std::sync::atomic::Ordering::Acquire) {
                if let Ok(v) = result {
                    if let Some(raw) = v["text"].as_str() {
                        answer = self.lock().answer_consult(t, job, raw).ok();
                    }
                }
            }
        }
        let ack=host.call_with_timeout(json!({"cmd":"peer_answer","sessionId":sid,"call":call,"nonce":nonce,"answer":answer}),Duration::from_secs(4)).await;
        if let Some(guard) = lease {
            let received = answer.is_some() && ack.is_ok_and(|v| v["received"] == true);
            let _ = self.lock().close_consult(t, &guard.job.event, received);
            drop(guard);
            // Wake other work waiting on the peer, without releasing the parent directory.
            let rooms = self.lock().pending_rooms().unwrap_or_default();
            for id in rooms {
                self.pump(id.clone());
                self.emit(json!({"kind":"turns","roomId":id}));
            }
            self.emit(json!({"kind":"messages","roomId":t.room_id}));
        }
    }
    /// A snapshot for display, not an admission ticket. Do not resolve/create a
    /// private directory just to render a board.
    pub(in crate::core::company) fn describe_waits(
        &self,
        store: &CompanyStore,
        room: &str,
        plans: &mut [BoardPlan],
    ) -> Result<(), String> {
        if !plans.iter().any(|p| {
            p.state == "active"
                && p.turns
                    .iter()
                    .flatten()
                    .any(|t| t.status == TurnStatus::Queued)
        }) {
            return Ok(());
        }
        let r = store.get_room(room)?.ok_or("Missing room")?;
        let pool = self.running.lock().map_err(|_| "Runtime unavailable")?;
        let live = store.turns_where("status='running'", &[])?;
        let draining = pool
            .iter()
            .filter(|(id, _)| !live.iter().any(|x| x.id == **id));
        let local = live.iter().filter(|t| t.room_id == room).count()
            + draining.clone().filter(|(_, t)| t.room_id == room).count();
        let full = available_slots(
            r.parallel_limit,
            local as u32,
            (live.len() + draining.count()) as u32,
            self.global_cap,
        ) == 0;
        let private = self.workspace_root.join(room);
        let root = r
            .cwd
            .as_ref()
            .map(PathBuf::from)
            .unwrap_or_else(|| private.clone());
        let dir = dispatch::canonical_directory(&root).ok();
        let exclusive = root != private
            || store
                .conn
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM work_trees WHERE room_id=?1)",
                    [room],
                    |row| row.get::<_, bool>(0),
                )
                .map_err(|e| e.to_string())?;
        let hold = dir
            .as_ref()
            .is_some_and(|d| store.directory_held(d).unwrap_or(true));
        let local_chains: std::collections::HashSet<String> = live
            .iter()
            .filter(|t| t.room_id == room)
            .map(|t| t.chain_id.clone())
            .collect();
        let busy = dir.as_ref().is_some_and(|d| {
            pool.values()
                .any(|t| t.room_id != room && dispatch::overlap(d, &t.directory))
        });
        for p in plans.iter_mut().filter(|p| p.state == "active") {
            let other_plan = exclusive && local_chains.iter().any(|chain| chain != &p.plan.id);
            p.waits = p
                .turns
                .iter()
                .map(|t| {
                    let t = t.as_ref().filter(|t| t.status == TurnStatus::Queued)?;
                    Some(
                        if r.archived || r.check_team_ready().is_err() || p.knowledge_stale {
                            "review"
                        } else if p
                            .plan
                            .execution
                            .dispatch_limit
                            .is_some_and(|limit| p.dispatches >= limit)
                        {
                            "budget"
                        } else if p.device_waiting {
                            "device"
                        } else if hold {
                            "hold"
                        } else if pool.values().any(|x| x.employee_id == t.employee_id)
                            || live.iter().any(|x| x.employee_id == t.employee_id)
                        {
                            "employee"
                        } else if busy || other_plan {
                            "directory"
                        } else if full {
                            "slots"
                        } else {
                            return None;
                        }
                        .to_string(),
                    )
                })
                .collect();
        }
        Ok(())
    }
}
