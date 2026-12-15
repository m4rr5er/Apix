//! The source remains a running tool call. Neither waiting for the owner nor
//! releasing the lead releases the source's directory or device lease.
use super::super::work::ReviewJob;
use super::*;

struct LeadSlot<'a> {
    svc: &'a CompanyService,
    key: String,
}
impl Drop for LeadSlot<'_> {
    fn drop(&mut self) {
        self.svc
            .running
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(&self.key);
    }
}
struct Waiting<'a> {
    svc: &'a CompanyService,
    turn: &'a Turn,
    complete: bool,
}
impl Drop for Waiting<'_> {
    fn drop(&mut self) {
        if !self.complete {
            let _ = self.svc.lock().finish_help(self.turn, "interrupted");
        }
        self.svc
            .emit(json!({"kind":"messages","roomId":self.turn.room_id}));
    }
}
impl CompanyService {
    fn reserve_lead<'a>(
        &'a self,
        t: &Turn,
        call: &str,
        text: &str,
    ) -> Result<(LeadSlot<'a>, ReviewJob), String> {
        let store = self.lock();
        let leader = store.help_leader(t)?;
        let (mut pool, directory) = self.advisory_slot(&store, t, &leader)?;
        let job = store.begin_help(t, call, text)?;
        let key = format!("lead:{}", job.request);
        pool.insert(
            key.clone(),
            RunningTurn {
                room_id: t.room_id.clone(),
                employee_id: leader,
                directory,
                session_id: String::new(),
            },
        );
        Ok((LeadSlot { svc: self, key }, job))
    }
    pub fn decide_help(&self, room: &str, request: &str, approve: bool) -> Result<(), String> {
        if self.exiting.load(std::sync::atomic::Ordering::Acquire) {
            return Err("Exit in progress".into());
        }
        self.lock().decide_help(room, request, approve)?;
        self.emit(json!({"kind":"turns","roomId":room}));
        Ok(())
    }
    pub(super) async fn coordinate_help(
        self: &Arc<Self>,
        host: &PiHostManager,
        t: &Turn,
        call: &str,
        text: &str,
        nonce: &str,
    ) -> bool {
        let Ok((slot, job)) = self.reserve_lead(t, call, text) else {
            return false;
        };
        let mut waiting = Waiting {
            svc: self,
            turn: t,
            complete: false,
        };
        self.emit(json!({"kind":"messages","roomId":t.room_id}));
        let response = self.metered_call(host, &t.room_id, Some(t), &job.leader, "help",
                json!({"cmd":"company_help_review","text":job.input,"model":job.model,"sessionId":t.session_id,"call":call,"nonce":nonce}),
                Duration::from_secs(44),
            )
            .await;
        drop(slot);
        let pending = self.lock().pending_rooms().unwrap_or_default();
        for id in pending {
            self.pump(id);
        }
        if self.exiting.load(std::sync::atomic::Ordering::Acquire) {
            return false;
        }
        let Ok(v) = response else { return false };
        let Some(raw) = v["text"].as_str() else {
            return false;
        };
        let review = self.lock().recommend_help(t, &job, raw);
        if !matches!(review, Ok(true)) {
            return false;
        }
        self.emit(json!({"kind":"messages","roomId":t.room_id}));
        let deadline = tokio::time::Instant::now() + Duration::from_secs(90);
        loop {
            // Subscribe before reading the durable phase so a fast approval is never lost.
            let changed = self.help_changed.notified();
            if self.exiting.load(std::sync::atomic::Ordering::Acquire) {
                return false;
            }
            let state = self.lock().help_phase(t);
            match state.as_deref() {
                Ok("approved") => {
                    waiting.complete = true;
                    return true;
                }
                Ok("pending") => {}
                _ => return false,
            }
            if tokio::time::timeout_at(deadline, changed).await.is_err() {
                let _ = self.lock().finish_help(t, "expired");
                return false;
            }
        }
    }
}
