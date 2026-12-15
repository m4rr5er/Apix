//! Durable attempt evidence. Observations are not authorization to replay a tool.
use super::*;
use rusqlite::OptionalExtension;
use sha2::{Digest, Sha256};

pub(super) fn fingerprint(body: &str) -> String {
    Sha256::digest(body.as_bytes()).iter().map(|b| format!("{b:02x}")).collect()
}

impl CompanyStore {
    /// A receipt is a correlation ID, not tool arguments or a provider response.
    pub fn record_tool(&self, t: &Turn, call: &str, end: bool, failed: bool) -> Result<(), String> {
        if call.is_empty() || call.len() > 1024 {
            return Err("Unidentified tool event".into());
        }
        let key = fingerprint(call);
        let kind = if !end {
            "start"
        } else if failed {
            "failed"
        } else {
            "end"
        };
        let valid: bool = self
            .conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM turns WHERE id=?1 AND room_id=?2 AND employee_id=?3 AND chain_id=?4 AND status='running')",
                params![t.id, t.room_id, t.employee_id, t.chain_id],
                |r| r.get(0),
            )
            .map_err(db)?;
        if !valid {
            return Err("Inactive attempt".into());
        }
        if end {
            let pending: bool = self
                .conn
                .query_row(
                    "SELECT count(*)=1 AND min(kind)='start' FROM work_events WHERE turn_id=?1 AND ref=?2",
                    params![t.id, key],
                    |r| r.get(0),
                )
                .map_err(db)?;
            if !pending {
                return Err("Unpaired tool completion".into());
            }
        }
        self.conn
            .execute(
                "INSERT INTO work_events(turn_id,kind,ref,recorded) VALUES(?1,?2,?3,?4)",
                params![t.id, kind, key, now_ms()],
            )
            .map_err(db)?;
        Ok(())
    }
    /// Check the full durable set, not just the last 50 tools shown in the UI.
    pub(super) fn tool_receipts_complete(&self, t: &Turn) -> Result<bool, String> {
        self.conn.query_row("SELECT count(*)=?2 AND count(b.seq)=count(*) FROM work_events a LEFT JOIN work_events b ON b.turn_id=a.turn_id AND b.ref=a.ref AND b.kind IN ('end','failed') AND b.seq>a.seq WHERE a.turn_id=?1 AND a.kind='start'",params![t.id,t.tool_count],|r|r.get(0)).map_err(db)
    }
    /// Write immutable checkpoints against the exact attempt and assignment. Only
    /// bounded outputs and references go into snapshots, never raw tool payloads.
    pub fn checkpoint(&self, t: &Turn, phase: &str, progress: &str) -> Result<i64, String> {
        let (rev,ordinal):(i64,i64)=self.conn.query_row("SELECT p.rev,n.ordinal FROM work_plans p JOIN work_nodes n ON p.id=n.plan_id JOIN turns t ON t.id=n.turn_id WHERE t.id=?1 AND p.id=?2 AND p.room_id=?3 AND t.employee_id=?4 AND p.state IN ('active','paused') AND t.status='running'",params![t.id,t.chain_id,t.room_id,t.employee_id],|r|Ok((r.get(0)?,r.get(1)?))).map_err(db)?;
        let (seq, events): (i64, i64) = self
            .conn
            .query_row(
                "SELECT COALESCE(MAX(seq),0)+1,(SELECT count(*) FROM work_events WHERE turn_id=?1) FROM work_snapshots WHERE turn_id=?1",
                [&t.id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .map_err(db)?;
        if seq > 128 {
            return Err("Checkpoint limit exceeded; review progress".into());
        }
        let summary = progress.chars().take(2400).collect::<String>();
        // The displayed excerpt is deliberately bounded. Seal the entire output as well,
        // otherwise an edit beyond the first 2400 characters could pass review.
        let summary = if summary.is_empty() && phase == "interrupted" {
            self.verified_checkpoint(t)?
                .and_then(|v| v["progress"].as_str().map(str::to_owned))
                .unwrap_or_default()
        } else {
            summary
        };
        let input = self.trigger(&t.room_id, &t.trigger_message_id)?;
        self.check_knowledge_input(t, &input.body)?;
        let scope = self.recovery_scope(t)?;
        let workspace = self.scene_receipt(t)?;
        let grant = if phase == "dispatch" { Some(self.dispatch_grant(t)?) } else { None };
        let body = json!({"version":2,"grant":grant,"scope":scope,"workspace":workspace,"receipts":self.receipt_hash(&t.id)?,"room":t.room_id,"employee":t.employee_id,"plan":t.chain_id,"rev":rev,"ordinal":ordinal,"turn":t.id,
            "input":t.trigger_message_id,"inputDigest":fingerprint(&input.body),"outputDigest":fingerprint(progress),
            "seq":seq,"phase":phase,"progress":summary,"events":events})
        .to_string();
        self.conn.execute("INSERT INTO work_snapshots(turn_id,seq,plan_id,rev,room,employee,phase,body,digest,created) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)",params![t.id,seq,t.chain_id,rev,t.room_id,t.employee_id,phase,body,fingerprint(&body),now_ms()]).map_err(db)?;
        Ok(seq)
    }
    /// Never reuse a snapshot for a replacement employee, plan or a different room.
    pub fn verified_checkpoint(&self, t: &Turn) -> Result<Option<serde_json::Value>, String> {
        let row:Option<(String,String,i64,i64)>=self.conn.query_row("SELECT s.body,s.digest,s.seq,s.rev FROM work_snapshots s JOIN work_nodes n ON s.turn_id=n.turn_id JOIN work_plans p ON p.id=s.plan_id AND n.plan_id=p.id AND p.rev>=s.rev WHERE s.turn_id=?1 AND s.room=?2 AND s.employee=?3 AND s.plan_id=?4 ORDER BY s.seq DESC LIMIT 1",params![t.id,t.room_id,t.employee_id,t.chain_id],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?))).optional().map_err(db)?;
        let Some((body, digest, seq, rev)) = row else {
            return Ok(None);
        };
        if fingerprint(&body) != digest {
            return Err("Damaged checkpoint".into());
        }
        let v: serde_json::Value = serde_json::from_str(&body).map_err(|e| e.to_string())?;
        if v["turn"] != t.id
            || v["room"] != t.room_id
            || v["employee"] != t.employee_id
            || v["plan"] != t.chain_id
            || v["input"] != t.trigger_message_id
            || v["rev"] != rev
            || v["seq"] != seq
        {
            return Err("Checkpoint identity mismatch".into());
        }
        if v["version"] == 2 && v["inputDigest"] != fingerprint(&self.trigger(&t.room_id, &t.trigger_message_id)?.body) {
            return Err("Checkpoint input has changed".into());
        }
        if let Some(hash) = v.get("receipts") {
            let count = v["events"].as_i64().filter(|n| *n >= 0).ok_or("Invalid event count")?;
            if hash != &self.receipt_prefix(&t.id, count)? {
                return Err("Checkpoint receipts changed".into());
            }
        }
        Ok(Some(v))
    }
    /// A local plan amendment may retain an unchanged node. Verify its original
    /// contract against this revision, rather than accepting a missing checkpoint.
    pub(super) fn verify_delivery(&self, p: &BoardPlan, index: usize, t: &Turn) -> Result<(), String> {
        self.knowledge_input(&t.room_id, &p.plan)?;
        let v = self.verified_checkpoint(t)?.ok_or("Missing delivery checkpoint")?;
        if p.plan.workspace_version.is_some() && !p.plan.is_reviewer(&t.employee_id) {
            self.node_candidate(t)?;
            if v["workspace"] != self.scene_receipt(t)? {
                return Err("Candidate version changed".into());
            }
        }
        if v["version"] != 2
            || v["ordinal"] != index
            || v["phase"] != "candidate"
            || !delivered(t)
            || v["outputDigest"] != fingerprint(t.output.as_deref().unwrap_or_default())
            || v["events"] != u64::from(t.tool_count) * 2
            || !self.tool_receipts_complete(t)?
            || p.plan.nodes.get(index).is_none_or(|n| n.owner != t.employee_id)
        {
            return Err("Delivery or tool receipts changed; review this attempt".into());
        }
        let rev = v["rev"].as_i64().ok_or("Invalid delivery revision")?;
        if rev != p.rev {
            let raw: String = self
                .conn
                .query_row(
                    "SELECT plan FROM work_revisions WHERE plan_id=?1 AND rev=?2",
                    params![p.plan.id, rev],
                    |row| row.get(0),
                )
                .map_err(db)?;
            let old: Plan = serde_json::from_str(&raw).map_err(|e| e.to_string())?;
            if old.knowledge != p.plan.knowledge
                || old.goal != p.plan.goal
                || old.criteria != p.plan.criteria
                || old.nodes.get(index) != p.plan.nodes.get(index)
                || !old.same_node_checks(&p.plan, index)
            {
                return Err("Stale delivery contract".into());
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn running() -> (CompanyStore, Turn) {
        let s = super::super::super::work_tests::fixture();
        let plan = serde_json::from_value(
            json!({"id":"probe","kind":"quick","goal":"check","criteria":"receipt","nodes":[{"owner":"chen","title":"check","after":[]}]}),
        )
        .unwrap();
        s.create_plan("r", plan).unwrap();
        let mut t = s.active_turns("r").unwrap().remove(0);
        t.status = TurnStatus::Running;
        s.update_turn(&t).unwrap();
        (s, t)
    }
    #[test]
    fn candidate_proof_covers_the_entire_result_and_missing_receipts() {
        let (s, mut t) = running();
        let output = "a".repeat(3000);
        t.output = Some(output.clone());
        t.status = TurnStatus::Done;
        assert!(s.settle_managed(&t).unwrap());
        t.output = Some(format!("{output}changed"));
        s.update_turn(&t).unwrap();
        assert!(
            s.accept_plan("r", "probe", 1, "reviewed").is_err(),
            "modified output accepted"
        );
        t.output = Some(output);
        s.update_turn(&t).unwrap();
        s.conn.execute("DELETE FROM work_snapshots", []).unwrap();
        assert!(
            s.accept_plan("r", "probe", 1, "reviewed").is_err(),
            "missing evidence accepted"
        );
    }
    #[test]
    fn interruption_preserves_progress_without_creating_a_candidate() {
        let (s, mut t) = running();
        s.checkpoint(&t, "progress", "verified first step").unwrap();
        t.status = TurnStatus::Failed;
        assert!(s.settle_managed(&t).unwrap());
        let v = s.verified_checkpoint(&t).unwrap().unwrap();
        assert_eq!(v["progress"], "verified first step");
        assert_eq!(v["phase"], "interrupted");
    }
    #[test]
    fn correct_pairs_outlive_trace_ring() {
        let (s, mut t) = running();
        assert!(s.record_tool(&t, "unseen", true, false).is_err());
        for i in 0..55 {
            t.tool_count += 1;
            let key = i.to_string();
            s.record_tool(&t, &key, false, false).unwrap();
            assert!(!s.tool_receipts_complete(&t).unwrap());
            s.record_tool(&t, &key, true, false).unwrap();
            assert!(s.record_tool(&t, &key, true, true).is_err());
        }
        assert!(s.tool_receipts_complete(&t).unwrap());
    }
    #[test]
    fn readback_rejects_damage_cross_room_and_stale_assignment() {
        let (s, t) = running();
        s.checkpoint(&t, "start", "").unwrap();
        s.checkpoint(&t, "compacted", "partial").unwrap();
        assert_eq!(s.verified_checkpoint(&t).unwrap().unwrap()["progress"], "partial");
        let mut other = t.clone();
        other.room_id = "other".into();
        assert!(s.verified_checkpoint(&other).unwrap().is_none());
        other = t.clone();
        other.employee_id = "xu".into();
        assert!(s.verified_checkpoint(&other).unwrap().is_none());
        s.conn.execute("UPDATE work_snapshots SET body='{}' WHERE seq=2", []).unwrap();
        assert!(s.verified_checkpoint(&t).is_err());
        s.quarantine_interrupted().unwrap();
        assert!(s.checkpoint(&t, "late", "").is_err());
    }
}
