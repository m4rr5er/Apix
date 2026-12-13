//! One owner for route changes. A different model receives a NEW attempt and
//! never inherits the failed model's runtime, tools or stream subscriptions.
use super::*;
use rusqlite::OptionalExtension;

/// Only an explicit model-scoped outage is eligible. Unknown billing scope,
/// rate limits, policy refusals, authentication failures and timeouts stop here.
pub(crate) fn recoverable_model_error(error: &str) -> bool {
    let e = error.trim().to_ascii_lowercase();
    // pi may serialize errors as '<HTTP status>: <JSON>'. Never classify
    // free-form text, a policy denial or an account-wide quota as an outage.
    let body = match e.split_once(": ") {
        Some(("404" | "410" | "503", body)) => body,
        _ => e.as_str(),
    };
    let reason = serde_json::from_str::<serde_json::Value>(body).ok();
    let code = reason
        .as_ref()
        .and_then(|v| v.pointer("/error/code").or_else(|| v.get("code")))
        .and_then(|v| v.as_str())
        .unwrap_or(&e);
    matches!(
        code,
        "model_not_found" | "model_unavailable" | "model_overloaded" | "model_decommissioned"
    )
}
fn next_model(chain: &[String], current: &str) -> Option<String> {
    let provider = current.split_once('/')?.0;
    let at = chain.iter().position(|m| m == current)?;
    chain[at + 1..]
        .iter()
        .find(|m| !chain[..=at].contains(m) && m.split_once('/').is_some_and(|(p, id)| p == provider && !id.is_empty()))
        .cloned()
}
impl CompanyStore {
    pub fn route_allowed(&self, t: &Turn, e: &Employee) -> Result<bool, String> {
        if e.id != t.employee_id || e.builtin || e.id == HR_EMPLOYEE_ID || t.tool_count != 0 || t.output.is_some() {
            return Ok(false);
        }
        let p = self.plan_row(&t.room_id, &t.chain_id)?;
        if !p.plan.allow_fallback
            || p.state != "active"
            || !p
                .turns
                .iter()
                .flatten()
                .any(|x| x.id == t.id && x.status == TurnStatus::Running)
        {
            return Ok(false);
        }
        if !self
            .get_employee(&e.id)?
            .is_some_and(|live| live.model_chain == e.model_chain && !live.builtin)
            || !self
                .get_room(&t.room_id)?
                .is_some_and(|r| !r.archived && r.employee_ids.contains(&e.id))
        {
            return Ok(false);
        }
        self.conn
            .query_row(
                "SELECT NOT EXISTS(SELECT 1 FROM work_events WHERE turn_id=?1)",
                [&t.id],
                |row| row.get(0),
            )
            .map_err(db)
    }
    pub fn selected_model(&self, t: &Turn, e: &Employee) -> Result<Option<String>, String> {
        let bound: Option<(String, String)> = self
            .conn
            .query_row("SELECT model,grant_chain FROM work_routes WHERE turn_id=?1", [&t.id], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })
            .optional()
            .map_err(db)?;
        let Some((model, grant)) = bound else {
            return Ok(e
                .model_chain
                .iter()
                .find(|m| m.split_once('/').is_some_and(|(p, id)| !p.is_empty() && !id.is_empty()))
                .cloned());
        };
        if serde_json::to_string(&e.model_chain).map_err(|e| e.to_string())? != grant
            || !e.model_chain.contains(&model)
            || !self.route_allowed(t, e)?
        {
            return Err("Model grant changed; review this attempt".into());
        }
        Ok(Some(model))
    }
    /// The original attempt must be settled by pi. CAS the current node and keep
    /// the prior receipt atomically. No automatic fallback for images, HR or chat.
    pub fn route_next(&self, t: &Turn, e: &Employee, current: &str, reason: &str) -> Result<bool, String> {
        if !recoverable_model_error(reason) {
            return Ok(false);
        }
        let Some(model) = next_model(&e.model_chain, current) else {
            return Ok(false);
        };
        let tx = self.conn.unchecked_transaction().map_err(db)?;
        if !self.route_allowed(t, e)? || self.selected_model(t, e)?.as_deref() != Some(current) {
            return Ok(false);
        }
        let depth: i64 = tx
            .query_row(
                "SELECT COALESCE((SELECT depth FROM work_routes WHERE turn_id=?1),0)",
                [&t.id],
                |r| r.get(0),
            )
            .map_err(db)?;
        if depth >= 2 {
            return Ok(false);
        }
        let mut old = t.clone();
        old.ended_at = Some(now_ms());
        old.status = TurnStatus::Failed;
        old.error = Some("Model unavailable; continued on the authorized chain".into());
        self.checkpoint(t, "model-unavailable", current)?;
        self.update_turn(&old)?;
        let mut next = t.clone();
        next.id = Uuid::new_v4().to_string();
        next.status = TurnStatus::Queued;
        next.session_id = None;
        next.started_at = None;
        next.created_at = now_ms();
        self.insert_turn(&next)?;
        tx.execute(
            "INSERT INTO work_routes(turn_id,previous_id,model,depth,grant_chain) VALUES(?1,?2,?3,?4,?5)",
            params![
                next.id,
                t.id,
                model,
                depth + 1,
                serde_json::to_string(&e.model_chain).map_err(|e| e.to_string())?
            ],
        )
        .map_err(db)?;
        tx.execute("INSERT INTO work_attempts(turn_id,plan_id,ordinal,rev,replaced_at) SELECT n.turn_id,n.plan_id,n.ordinal,p.rev,?2 FROM work_nodes n JOIN work_plans p ON p.id=n.plan_id WHERE n.turn_id=?1",params![t.id,now_ms()]).map_err(db)?;
        if tx
            .execute(
                "UPDATE work_nodes SET turn_id=?1 WHERE turn_id=?2 AND plan_id=?3",
                params![next.id, t.id, t.chain_id],
            )
            .map_err(db)?
            != 1
        {
            return Err("Changed attempt".into());
        }
        tx.commit().map_err(db)?;
        Ok(true)
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn sdk_status_prefix_requires_a_structured_model_code() {
        assert!(recoverable_model_error(
            r#"404: {"code":"model_unavailable","message":"model_unavailable"}"#
        ));
        for reason in [
            r#"403: {"code":"model_unavailable"}"#,
            r#"429: {"code":"model_overloaded"}"#,
            r#"404: {"message":"model_unavailable"}"#,
            "404: model_unavailable",
            r#"404: {"code":"invalid_request_error","message":"model_not_found"}"#,
        ] {
            assert!(!recoverable_model_error(reason));
        }
    }
    #[test]
    fn only_deterministic_model_errors_can_fall_back() {
        for err in [
            "429",
            "timeout",
            "policy: model_not_found",
            "insufficient_balance",
            "invalid_api_key",
        ] {
            assert!(!recoverable_model_error(err))
        }
        assert!(recoverable_model_error(r#"{"error":{"code":"model_unavailable"}}"#));
    }
    #[test]
    fn unique_bounded_replacements_skip_other_providers() {
        let s = super::super::super::work_tests::fixture();
        let mut e = s.get_employee("chen").unwrap().unwrap();
        e.model_chain = ["a/1", "b/2", "a/1", "a/3", "a/4", "a/5"].map(String::from).to_vec();
        s.upsert_employee(&e).unwrap();
        let p=serde_json::from_value(json!({"id":"route","kind":"main","goal":"test","criteria":"test","allow_fallback":true,"nodes":[{"owner":"chen","title":"test","after":[]}]})).unwrap();
        s.create_plan("r", p).unwrap();
        for current in ["a/1", "a/3", "a/4"] {
            let mut t = s.dispatchable("r").unwrap().remove(0);
            t.status = TurnStatus::Running;
            s.update_turn(&t).unwrap();
            assert_eq!(s.selected_model(&t, &e).unwrap().as_deref(), Some(current));
            assert_eq!(s.route_next(&t, &e, current, "model_unavailable").unwrap(), current != "a/4");
            assert!(!s.route_next(&t, &e, current, "model_unavailable").unwrap());
        }
        assert_eq!(s.list_chain("route").unwrap().len(), 3);
    }
}
