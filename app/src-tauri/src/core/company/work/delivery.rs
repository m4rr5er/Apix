//! Delivery is a sealed projection of the current attempts. Never treat a
//! successful tool response or a text review as an environment test.
use super::*;
use ledger::fingerprint;
use rusqlite::OptionalExtension;
use serde_json::Value;
mod history;
#[cfg(test)]
mod tests;

impl CompanyStore {
    pub(super) fn delivery_clear(&self, room: &str, id: &str) -> Result<bool, String> {
        self.conn.query_row("SELECT NOT EXISTS(SELECT 1 FROM turns t LEFT JOIN work_directories d ON d.turn_id=t.id
          WHERE t.room_id=?1 AND t.chain_id=?2 AND (t.status IN ('running','queued') OR d.phase IN ('live','held') OR
            (EXISTS(SELECT 1 FROM work_dispatches w WHERE w.turn_id=t.id) AND NOT EXISTS(SELECT 1 FROM work_settlements s WHERE s.turn_id=t.id) AND COALESCE(d.phase,'')!='reviewed')))",params![room,id],|r|r.get(0)).map_err(db)
    }
    fn packet(
        &self,
        room: &str,
        p: &BoardPlan,
        quality: Option<&QualityReport>,
    ) -> Result<Value, String> {
        if p.state != "active"
            || !p.prior_operations.is_empty()
            || p.knowledge_stale
            || !self.delivery_clear(room, &p.plan.id)?
        {
            return Err("交付依据待核对".into());
        }
        let r = self
            .get_room(room)?
            .filter(|r| !r.archived)
            .ok_or("Room unavailable")?;
        r.check_team_ready()?;
        let owner = p
            .plan
            .delivery_owner
            .as_ref()
            .ok_or("Missing delivery owner")?;
        if p.plan.is_reviewer(owner) || !p.plan.nodes.iter().any(|n| n.owner == *owner) {
            return Err("Invalid delivery owner".into());
        }
        if let Some(team) = &r.team {
            self.manager(&team.leader)?;
        }
        self.verify_review(p)?;
        if !p.plan.quality_checks.is_empty() && !quality.is_some_and(QualityReport::passed) {
            return Err("文件检查未通过".into());
        }
        let mut entries = Vec::new();
        let mut failed = 0u32;
        for (i, attempt) in p.turns.iter().enumerate() {
            let t = attempt
                .as_ref()
                .filter(|t| delivered(t))
                .ok_or("Missing delivery")?;
            let leader_reviewer = p.plan.is_leader_reviewer(&r) && p.plan.is_reviewer(&t.employee_id);
            if (!r.employee_ids.contains(&t.employee_id) && !leader_reviewer)
                || self
                    .get_employee(&t.employee_id)?
                    .is_none_or(|e| !(e.executor() || (leader_reviewer && e.leader())))
            {
                return Err("Member unavailable".into());
            }
            self.verify_delivery(p, i, t)?;
            let failures: u32 = self
                .conn
                .query_row(
                    "SELECT count(*) FROM work_events WHERE turn_id=?1 AND kind='failed'",
                    [&t.id],
                    |row| row.get(0),
                )
                .map_err(db)?;
            failed += failures;
            entries.push(json!({"turn":t.id,"employee":t.employee_id,"output":fingerprint(t.output.as_deref().unwrap_or_default()),"receipts":self.receipt_hash(&t.id)?,"failed":failures,"workspace":self.scene_receipt(t)?}));
        }
        let epoch: i64 = self
            .conn
            .query_row(
                "SELECT COALESCE((SELECT epoch FROM knowledge_epochs WHERE room=?1),0)",
                [room],
                |row| row.get(0),
            )
            .map_err(db)?;
        let body = json!({"room":room,"team":r.audience(),"epoch":epoch,"plan":p.plan.id,"contract":fingerprint(&json!(p.plan).to_string()),"rev":p.rev,"owner":owner,"leader":r.team.as_ref().map(|t|&t.leader),"entries":entries,"review":p.review_passed,"checks":quality,"failed":failed,"environment":"unverified"});
        Ok(body)
    }
    fn saved_packet(
        &self,
        room: &str,
        p: &BoardPlan,
    ) -> Result<Option<(String, String, u64)>, String> {
        self.conn.query_row("SELECT digest,manifest,created FROM work_deliveries WHERE room=?1 AND plan_id=?2 AND rev=?3 ORDER BY rowid DESC LIMIT 1",params![room,p.plan.id,p.rev],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?))).optional().map_err(db)
    }
    pub(super) fn delivery_view(&self, room: &str, p: &BoardPlan) -> Result<Option<Value>, String> {
        let invalid = || Some(json!({"phase":"invalid","rev":p.rev}));
        if p.state == "accepted" && p.plan.delivery_owner.is_some() && (p.turns.is_empty() || !p.turns.iter().all(|t|t.as_ref().is_some_and(delivered))) {
            return Ok(invalid());
        }
        if p.state == "cancelled"
            || p.turns.is_empty()
            || !p.turns.iter().all(|x| x.as_ref().is_some_and(delivered))
        {
            return Ok(None);
        }
        if p.state != "accepted" && !self.delivery_clear(room, &p.plan.id)? {
            return Ok(Some(json!({"phase":"held","rev":p.rev})));
        }
        if p.plan.delivery_owner.is_none() {
            return Ok(None);
        }
        let saved = self.saved_packet(room, p)?;
        let Ok(rejected) = self.rejected_history(room,p) else {return Ok(invalid())};
        if p.state == "accepted" {
            let Some((digest, raw, at)) = saved else {
                return Ok(invalid());
            };
            if fingerprint(&raw) != digest {
                return Ok(Some(json!({"phase":"invalid","rev":p.rev})));
            }
            let Ok(packet) = serde_json::from_str::<Value>(&raw) else {return Ok(invalid())};
            if !self.signed_evidence_matches(room,p,&packet)? {return Ok(invalid());}
            return Ok(Some(
                json!({"phase":"accepted","rejected":rejected,"digest":digest,"rev":p.rev,"at":at,"entries":packet["entries"],"failed":packet["failed"],"leader":packet["leader"]}),
            ));
        }
        if p.state != "active"
            || p.review_passed == Some(false)
            || p.quality.as_ref().is_some_and(|q| !q.passed())
        {
            return Ok(None);
        }
        let Ok(packet) = self.packet(room, p, p.quality.as_ref()) else {
            return Ok(Some(json!({"phase":"invalid","rev":p.rev})));
        };
        let raw = packet.to_string();
        let digest = fingerprint(&raw);
        let at = saved
            .filter(|(d, m, _)| d == &digest && m == &raw)
            .map(|(_, _, at)| at);
        Ok(Some(
            json!({"rejected":rejected,"phase":if at.is_some(){"submitted"}else{"ready"},"digest":digest,"rev":p.rev,"failed":packet["failed"],"leader":packet["leader"],"entries":packet["entries"],"at":at}),
        ))
    }
    pub(super) fn check_packet(
        &self,
        room: &str,
        p: &BoardPlan,
        quality: Option<&QualityReport>,
        expected: Option<&str>,
    ) -> Result<(), String> {
        if !self.delivery_clear(room, &p.plan.id)? {
            return Err("交付依据待核对".into());
        }
        if p.plan.delivery_owner.is_none() {
            return Ok(());
        }
        self.rejected_history(room,p)?;
        let raw = self.packet(room, p, quality)?.to_string();
        let digest = fingerprint(&raw);
        if expected != Some(digest.as_str())
            || !self
                .saved_packet(room, p)?
                .is_some_and(|(d, m, _)| d == digest && m == raw)
        {
            return Err("交付包已变化，请重新核对".into());
        }
        Ok(())
    }
    fn submit_packet(
        &self,
        room: &str,
        id: &str,
        rev: i64,
        expected: &str,
    ) -> Result<bool, String> {
        let tx = self.conn.unchecked_transaction().map_err(db)?;
        let p = self.plan_row(room, id)?;
        if rev != p.rev {
            return Err("交付包已变化，请重新核对".into());
        }
        let quality = self.quality_report(room, &p)?;
        self.rejected_history(room,&p)?;
        let packet = self.packet(room, &p, quality.as_ref())?;
        let raw = packet.to_string();
        let digest = fingerprint(&raw);
        if digest != expected {
            return Err("交付包已变化，请重新核对".into());
        }
        if self
            .saved_packet(room, &p)?
            .is_some_and(|(d, m, _)| d == digest && m == raw)
        {
            return Ok(false);
        }
        let owner = p.plan.delivery_owner.as_deref().ok_or("Missing owner")?;
        let leader = packet["leader"].as_str();
        let text=format!("交付包 {} · v{} · {} 个步骤已有候选，{}，{}，工具失败记录 {} 条，未验证实际环境，请核对后签收。",&digest[..10],p.rev,p.turns.len(),if p.review_passed==Some(true){"独立文本复核通过"}else{"未启用文本复核"},if quality.is_some(){"文件检查通过"}else{"未配置文件检查"},packet["failed"]);
        // Only public counts are projected to chat, never excerpts or paths.
        let msg = Message::new(
            room,
            self.next_seq(room)?,
            if leader.is_some() {
                AuthorKind::Employee
            } else {
                AuthorKind::System
            },
            leader,
            &text,
        );
        self.insert_message(&msg)?;
        self.touch_room(room, &text.chars().take(40).collect::<String>(), true)?;
        tx.execute("INSERT INTO work_deliveries(room,plan_id,rev,owner,digest,manifest,message,created) VALUES(?1,?2,?3,?4,?5,?6,?7,?8)",params![room,id,rev,owner,digest,raw,msg.id,now_ms()]).map_err(db)?;
        tx.commit().map_err(db)?;
        Ok(true)
    }
}
impl CompanyStore {
    /// Leader review already checked the delivery text; for ordinary local
    /// workspace tasks that is completion. Seal the packet silently and mark
    /// the plan complete without a manual submit/sign-off step.
    pub(in crate::core::company) fn complete_reviewed_delivery(
        &self,
        room: &str,
        p: &BoardPlan,
        evidence: &str,
        message_id: &str,
    ) -> Result<(), String> {
        let quality = self.quality_report(room, p)?;
        let digest = if p.plan.delivery_owner.is_some() {
            let packet = self.packet(room, p, quality.as_ref())?;
            let raw = packet.to_string();
            let digest = fingerprint(&raw);
            if self.saved_packet(room, p)?.is_none() {
                let owner = p.plan.delivery_owner.as_deref().ok_or("Missing delivery owner")?;
                self.conn
                    .execute(
                        "INSERT INTO work_deliveries(room,plan_id,rev,owner,digest,manifest,message,created) VALUES(?1,?2,?3,?4,?5,?6,?7,?8)",
                        params![room, p.plan.id, p.rev, owner, digest, raw, message_id, now_ms()],
                    )
                    .map_err(db)?;
            }
            Some(digest)
        } else {
            None
        };
        self.accept_packet(room, &p.plan.id, p.rev, evidence, digest.as_deref())
    }
}

impl CompanyService {
    pub fn submit_delivery(
        &self,
        room: &str,
        id: &str,
        rev: i64,
        digest: &str,
    ) -> Result<(), String> {
        let changed = {
            let store = self.lock();
            self.ensure_not_draining(&store, room, id)?;
            store.submit_packet(room, id, rev, digest)?
        };
        if changed {
            self.emit(json!({"kind":"messages","roomId":room}));
        }
        Ok(())
    }
}
