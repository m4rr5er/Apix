//! A rejected revision is a read-only comparison, never a second sign-off target.
use super::*;

impl CompanyStore {
    fn comparison_scope(&self, room: &str) -> Result<String, String> {
        let r = self.get_room(room)?.ok_or("Missing room")?;
        let epoch: i64 = self
            .conn
            .query_row(
                "SELECT COALESCE((SELECT epoch FROM knowledge_epochs WHERE room=?1),0)",
                [room],
                |row| row.get(0),
            )
            .map_err(db)?;
        Ok(fingerprint(&json!([room, r.audience(), epoch]).to_string()))
    }

    // Called after verify_rejection, inside the revision transaction. Do not copy
    // restricted input, full outputs, or the reviewer's private working context.
    pub(in crate::core::company::work) fn archive_rejection(
        &self,
        room: &str,
        old: &BoardPlan,
        next: &Plan,
        node: usize,
        affected: &[bool],
    ) -> Result<(), String> {
        if old.review_passed != Some(false) || !old.plan.knowledge.is_empty() {
            return Ok(());
        }
        let review = old
            .turns
            .last()
            .and_then(Option::as_ref)
            .ok_or("Missing review")?;
        let (candidate, reason): (String, String) = self
            .conn
            .query_row(
                "SELECT candidate,reason FROM work_reviews WHERE turn_id=?1 AND passed=0",
                [&review.id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .map_err(db)?;
        let changed: Vec<_> = affected
            .iter()
            .enumerate()
            .filter_map(|(i, b)| b.then_some(i))
            .collect();
        let body = json!({"rev":old.rev,"node":node,"title":old.plan.nodes[node].title,
            "correction":next.nodes[node].title,"reviewer":review.employee_id,"reason":reason,
            "candidate":candidate,"changed":changed})
        .to_string();
        let scope = self.comparison_scope(room)?;
        self.conn.execute("INSERT INTO rejected_revisions(plan_id,rev,scope,body,digest) VALUES(?1,?2,?3,?4,?5)",
            params![old.plan.id,old.rev,scope,body,fingerprint(&json!([old.plan.id,old.rev,scope,body]).to_string())]).map_err(db)?;
        Ok(())
    }

    pub(super) fn rejected_history(&self, room: &str, p: &BoardPlan) -> Result<Vec<Value>, String> {
        if p.knowledge_stale || !p.plan.knowledge.is_empty() || p.rev <= 1 {
            return Ok(vec![]);
        }
        let scope = self.comparison_scope(room)?;
        let mut stmt=self.conn.prepare("SELECT rev,body,digest FROM rejected_revisions WHERE plan_id=?1 AND rev<?2 AND scope=?3 ORDER BY rev LIMIT 3").map_err(db)?;
        let mut rows = stmt.query(params![p.plan.id, p.rev, scope]).map_err(db)?;
        let mut history = Vec::new();
        while let Some(row) = rows.next().map_err(db)? {
            let rev: i64 = row.get(0).map_err(db)?;
            let body: String = row.get(1).map_err(db)?;
            let digest: String = row.get(2).map_err(db)?;
            if body.len() > 49152
                || fingerprint(&json!([p.plan.id, rev, scope, body]).to_string()) != digest
            {
                return Err("Invalid rejection receipt".into());
            }
            history.push(serde_json::from_str(&body).map_err(|_| "Invalid rejection receipt")?);
        }
        Ok(history)
    }

    // Compare the signed data to what the UI would actually display. The
    // original signature is historical; a later team transfer cannot re-sign it.
    pub(super) fn signed_evidence_matches(
        &self,
        room: &str,
        p: &BoardPlan,
        packet: &Value,
    ) -> Result<bool, String> {
        if packet["room"] != room
            || packet["plan"] != p.plan.id
            || packet["rev"] != p.rev
            || packet["contract"] != fingerprint(&json!(p.plan).to_string())
            || p.acceptance.is_none()
            || packet["review"] != json!(p.review_passed)
            || packet["checks"] != json!(p.quality)
            || packet["entries"]
                .as_array()
                .is_none_or(|entries| entries.len() != p.turns.len())
        {
            return Ok(false);
        }
        for (i, t) in p.turns.iter().enumerate() {
            let Some(t) = t.as_ref().filter(|t| delivered(t)) else {
                return Ok(false);
            };
            let entry = &packet["entries"][i];
            if entry["turn"] != t.id
                || entry["employee"] != t.employee_id
                || entry["output"] != fingerprint(t.output.as_deref().unwrap_or_default())
                || entry["receipts"] != self.receipt_hash(&t.id)?
                || !self.tool_receipts_complete(t)?
            {
                return Ok(false);
            }
        }
        Ok(true)
    }
}
