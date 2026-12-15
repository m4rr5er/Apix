//! Preserve observed calls separately from the operator's reconciliation.
use super::*;
use serde_json::Value;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ActionReview {
    pub reference: String,
    pub decision: String,
    pub evidence: String,
}

impl CompanyService {
    /// Session IDs here come from the host's pending ask, never from the renderer.
    pub(crate) fn can_approve_tool(&self, session: &str) -> bool {
        if !session.starts_with("company-") {
            return true;
        }
        let store = self.lock();
        let Ok(live) = store.turns_where("status='running' AND session_id=?1", &[&session]) else {
            return false;
        };
        let [turn] = live.as_slice() else { return false };
        match store.managed(&turn.id) {
            Ok(true) => store.verify_origin(turn).is_ok()
                && store.plan_row(&turn.room_id, &turn.chain_id)
                    .is_ok_and(|p| p.state == "active" && !p.knowledge_stale),
            Ok(false) => true,
            Err(_) => false,
        }
    }
}

impl CompanyStore {
    /// The HR transaction may have committed before its SDK response was lost.
    pub(in crate::core::company) fn hire_result(&self, t: &Turn) -> Result<Option<String>, String> {
        use rusqlite::OptionalExtension;
        if t.employee_id != HR_EMPLOYEE_ID {
            return Ok(None);
        }
        self.conn
            .query_row(
                "SELECT employee_id FROM hr_receipts WHERE operation_key=?1",
                [json!(["hr-owner-v1", t.room_id, t.trigger_message_id]).to_string()],
                |r| r.get(0),
            )
            .optional()
            .map_err(db)
    }
    /// Store labels, never the arguments, tool response, or raw provider ID.
    pub(in crate::core::company) fn observe_tool(&self, t: &Turn, payload: &Value) -> Result<(), String> {
        let call = payload["toolCallId"].as_str().ok_or("Missing call identity")?;
        let end = payload["type"] == "tool_execution_end";
        let tx = self.conn.unchecked_transaction().map_err(db)?;
        self.record_tool(t, call, end, payload["isError"] == true)?;
        if !end {
            let name = payload["toolName"]
                .as_str()
                .filter(|s| short(s, 128) && !s.chars().any(char::is_control))
                .unwrap_or("tool");
            tx.execute(
                "INSERT INTO work_action_names(turn_id,ref,name) VALUES(?1,?2,?3)",
                params![t.id, ledger::fingerprint(call), name],
            )
            .map_err(db)?;
        }
        tx.commit().map_err(db)
    }

    /// A failed tool may already have produced effects. Show failures independently
    /// of successful completions. A missing end stays missing even after review.
    pub(in crate::core::company) fn action_log(&self, id: &str) -> Result<Vec<Value>, String> {
        let mut stmt = self
            .conn
            .prepare(
                "SELECT a.seq,a.ref,COALESCE(n.name,'tool'),a.recorded,COALESCE(b.kind,'unknown'),b.recorded,r.decision
          FROM work_events a LEFT JOIN work_action_names n ON n.turn_id=a.turn_id AND n.ref=a.ref
          LEFT JOIN work_events b ON b.turn_id=a.turn_id AND b.ref=a.ref AND b.seq>a.seq AND b.kind IN ('end','failed')
          LEFT JOIN work_action_reviews r ON r.turn_id=a.turn_id AND r.ref=a.ref
          WHERE a.turn_id=?1 AND a.kind='start' ORDER BY a.seq LIMIT 513",
            )
            .map_err(db)?;
        let rows=stmt.query_map([id],|r|Ok(json!({"seq":r.get::<_,i64>(0)?,"reference":r.get::<_,String>(1)?,"name":r.get::<_,String>(2)?,"started":r.get::<_,i64>(3)?,"status":r.get::<_,String>(4)?,"ended":r.get::<_,Option<i64>>(5)?,"decision":r.get::<_,Option<String>>(6)?}))).map_err(db)?;
        rows.collect::<Result<_, _>>().map_err(db)
    }

    /// Record the entire decision set or none of it, in the caller's release transaction.
    pub(in crate::core::company) fn reconcile_actions(&self, id: &str, reviews: &[ActionReview]) -> Result<(), String> {
        let mut stmt=self.conn.prepare("SELECT a.ref FROM work_events a WHERE a.turn_id=?1 AND a.kind='start' AND NOT EXISTS(SELECT 1 FROM work_events b WHERE b.turn_id=a.turn_id AND b.ref=a.ref AND b.kind='end' AND b.seq>a.seq)").map_err(db)?;
        let mut required = stmt
            .query_map([id], |row| row.get::<_, String>(0))
            .map_err(db)?
            .collect::<Result<std::collections::HashSet<_>, _>>()
            .map_err(db)?;
        if reviews.len() != required.len() {
            return Err("Review each uncertain operation".into());
        }
        for item in reviews {
            if !required.remove(&item.reference)
                || !matches!(item.decision.as_str(), "applied" | "absent" | "resolved")
                || !short(&item.evidence, 4000)
            {
                return Err("Invalid action review".into());
            }
            self.conn
                .execute(
                    "INSERT INTO work_action_reviews(turn_id,ref,decision,evidence,reviewed) VALUES(?1,?2,?3,?4,?5)",
                    params![id, item.reference, item.decision, item.evidence.trim(), now_ms()],
                )
                .map_err(db)?;
        }
        Ok(())
    }
}
