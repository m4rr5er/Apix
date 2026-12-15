//! Opt-in final text review. A separate employee, a fresh tool-free request and
//! a receipt bound to this exact set of upstream attempts. Not a test runner.
use super::*;
use crate::core::pihost::PiHostManager;
use std::time::Duration;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Verdict {
    candidate: String,
    passed: bool,
    reason: String,
}

fn parse(raw: &str) -> Result<Verdict, String> {
    if raw.len() > 16384 {
        return Err("Review response too large".into());
    }
    let v: Verdict = serde_json::from_str(raw).map_err(|_| "Invalid review response")?;
    if !short(&v.reason, 4096) {
        return Err("Review needs evidence".into());
    }
    Ok(v)
}

pub(super) fn summary(raw: &str) -> Result<String, String> {
    let v = parse(raw)?;
    Ok(format!(
        "{} · {}",
        if v.passed {
            "文本复核通过"
        } else {
            "文本复核需返工"
        },
        v.reason
    ))
}

impl Plan {
    pub(super) fn is_reviewer(&self, employee: &str) -> bool {
        self.independent_review && self.nodes.last().is_some_and(|n| n.owner == employee)
    }
    pub(super) fn validate_review(&self) -> Result<(), String> {
        if !self.independent_review {
            return Ok(());
        }
        let (last, work) = self.nodes.split_last().ok_or("Missing review node")?;
        if work.is_empty()
            || work.iter().any(|n| n.owner == last.owner)
            || last.after.len() != work.len()
            || !(0..work.len()).all(|i| last.after.contains(&i))
        {
            return Err("An independent final reviewer must cover every preceding step".into());
        }
        Ok(())
    }
}

impl CompanyStore {
    fn candidate(&self, p: &BoardPlan, t: &Turn) -> Result<(String, String), String> {
        p.plan.validate_review()?;
        if !p.plan.is_reviewer(&t.employee_id)
            || p.turns
                .last()
                .and_then(Option::as_ref)
                .is_none_or(|x| x.id != t.id)
            || t.chain_id != p.plan.id
            || t.tool_count != 0
        {
            return Err("Invalid review assignment".into());
        }
        let mut results = Vec::new();
        let mut bytes = 0;
        for (i, item) in p.turns[..p.turns.len() - 1].iter().enumerate() {
            let upstream = item.as_ref().ok_or("Missing upstream node")?;
            self.verify_delivery(p, i, upstream)?;
            let output = upstream.output.as_deref().ok_or("Missing delivery")?;
            bytes += output.len();
            if bytes > 32768 {
                return Err("Text review budget exceeded; narrow the deliverables".into());
            }
            let failures: i64 = self
                .conn
                .query_row(
                    "SELECT count(*) FROM work_events WHERE turn_id=?1 AND kind='failed'",
                    [&upstream.id],
                    |r| r.get(0),
                )
                .map_err(db)?;
            results.push(json!({"step":p.plan.nodes[i].title,"attempt":upstream.id,"output":output,"failedTools":failures}));
        }
        let mut payload = json!({"goal":p.plan.goal,"criteria":p.plan.criteria,"review":p.plan.nodes.last().ok_or("No review")?.title,"deliveries":results});
        if !p.plan.knowledge.is_empty() {
            payload["sharedReferences"] = json!(self.knowledge_input(&t.room_id, &p.plan)?);
        }
        let digest = ledger::fingerprint(
            &json!([p.plan.id, p.rev, t.id, t.employee_id, payload]).to_string(),
        );
        payload["candidate"] = json!(digest);
        let raw = payload.to_string();
        if raw.len() > 49152 {
            return Err("Review context exceeds limit".into());
        }
        Ok((digest, raw))
    }
    /// Reject a malformed, stale or fabricated approval before it can become a reply.
    pub(super) fn seal_review(&self, p: &BoardPlan, t: &Turn) -> Result<(), String> {
        let v = parse(t.output.as_deref().ok_or("Missing verdict")?)?;
        if self.candidate(p, t)?.0 != v.candidate {
            return Err("Review candidate changed".into());
        }
        self.conn
            .execute(
                "INSERT INTO work_reviews(turn_id,candidate,passed,reason) VALUES(?1,?2,?3,?4)",
                params![t.id, v.candidate, v.passed, v.reason],
            )
            .map_err(db)?;
        Ok(())
    }
    pub(super) fn review_passed(&self, t: &Turn) -> Result<bool, String> {
        let v = parse(t.output.as_deref().ok_or("Missing verdict")?)?;
        self.conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM work_reviews WHERE turn_id=?1 AND candidate=?2 AND passed=1 AND reason=?3)",
                params![t.id, v.candidate, v.reason],
                |r| r.get::<_, bool>(0),
            )
            .map(|ok| ok && v.passed)
            .map_err(db)
    }
    pub(super) fn verify_rejection(&self, p: &BoardPlan) -> Result<(), String> {
        let t = p
            .turns
            .last()
            .and_then(Option::as_ref)
            .ok_or("Missing review")?;
        let v = parse(t.output.as_deref().ok_or("Missing verdict")?)?;
        if v.passed || self.candidate(p, t)?.0 != v.candidate {
            return Err("Review candidate changed".into());
        }
        self.verify_delivery(p, p.turns.len() - 1, t)?;
        self.conn.query_row("SELECT 1 FROM work_reviews WHERE turn_id=?1 AND passed=0 AND candidate=?2 AND reason=?3",params![t.id,v.candidate,v.reason],|_|Ok(())).map_err(db)
    }
    pub(super) fn verify_review(&self, p: &BoardPlan) -> Result<(), String> {
        if !p.plan.independent_review {
            return Ok(());
        }
        let t = p
            .turns
            .last()
            .and_then(Option::as_ref)
            .ok_or("Missing review")?;
        if p.review_passed != Some(true)
            || self.candidate(p, t)?.0 != parse(t.output.as_deref().unwrap_or_default())?.candidate
        {
            return Err("Independent text review required".into());
        }
        Ok(())
    }
    /// Also used after model settlement to detect changes while awaiting the provider.
    pub fn review_request(&self, t: &Turn) -> Result<Option<(String, Option<String>)>, String> {
        if !self.managed(&t.id)? {
            return Ok(None);
        }
        let p = self.plan_row(&t.room_id, &t.chain_id)?;
        if !p.plan.is_reviewer(&t.employee_id) {
            return Ok(None);
        }
        let room = self
            .get_room(&t.room_id)?
            .filter(|r| !r.archived)
            .ok_or("Room unavailable")?;
        if p.state != "active"
            || p.turns
                .last()
                .and_then(Option::as_ref)
                .is_none_or(|x| x.status != TurnStatus::Running)
            || p.plan
                .nodes
                .iter()
                .any(|n| !room.employee_ids.contains(&n.owner))
        {
            return Err("Review no longer authorized".into());
        }
        let e = self
            .get_employee(&t.employee_id)?
            .filter(Employee::executor)
            .ok_or("Reviewer unavailable")?;
        self.check_quality_dispatch(t)?;
        let (_, body) = self.candidate(&p, t)?;
        Ok(Some((body, e.model_chain.first().cloned())))
    }
}

impl CompanyService {
    /// The one-shot request never creates an agent session or receives tool access.
    pub async fn run_review(
        &self,
        host: &PiHostManager,
        t: &Turn,
        request: (String, Option<String>),
    ) -> Result<String, String> {
        {
            let store = self.lock();
            let tx = store.conn.unchecked_transaction().map_err(db)?;
            if store.review_request(t)?.as_ref() != Some(&request) {
                return Err("Review scope changed".into());
            }
            store.charge_dispatch(t, "review", 1)?;
            store.checkpoint(t, "review", "")?;
            tx.commit().map_err(db)?;
        }
        let result = self.metered_call(host, &t.room_id, Some(t), &t.employee_id, "review",
                json!({"cmd":"company_plan_review","text":request.0,"model":request.1}),
                Duration::from_secs(45),
            )
            .await?;
        if self.lock().review_request(t)?.as_ref() != Some(&request) {
            return Err("Review scope changed".into());
        }
        let raw = result["text"].as_str().ok_or("Review model unavailable")?;
        parse(raw)?;
        Ok(raw.to_owned())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn plan() -> Plan {
        serde_json::from_value(json!({"id":"review","kind":"quick","goal":"write","criteria":"concise","independent_review":true,"nodes":[{"owner":"chen","title":"write","after":[]},{"owner":"xu","title":"check","after":[0]}]})).unwrap()
    }
    fn start(s: &CompanyStore) -> Turn {
        let mut t = s.dispatchable("r").unwrap().remove(0);
        t.status = TurnStatus::Running;
        s.update_turn(&t).unwrap();
        t
    }
    #[test]
    fn no_self_review_or_missing_inputs() {
        let s = super::super::super::work_tests::fixture();
        let mut p = plan();
        p.nodes[1].owner = "chen".into();
        assert!(s.create_plan("r", p).is_err());
        let mut p = plan();
        p.nodes[1].after.clear();
        assert!(s.create_plan("r", p).is_err());
        s.create_plan("r", plan()).unwrap();
        let mut t = start(&s);
        t.status = TurnStatus::Failed;
        s.update_turn(&t).unwrap();
        assert!(s.reassign("r", "review", 1, &t.id, "xu").is_err());
    }
    #[test]
    fn only_a_positive_receipt_for_the_live_candidate_allows_acceptance() {
        for passed in [false, true] {
            let s = super::super::super::work_tests::fixture();
            s.create_plan("r", plan()).unwrap();
            let mut work = start(&s);
            assert!(s.review_request(&work).unwrap().is_none());
            work.status = TurnStatus::Done;
            work.output = Some("draft".into());
            s.settle_managed(&work).unwrap();
            let mut t = start(&s);
            let raw = s.review_request(&t).unwrap().unwrap().0;
            let candidate =
                serde_json::from_str::<serde_json::Value>(&raw).unwrap()["candidate"].clone();
            t.status = TurnStatus::Done;
            t.output =
                Some(json!({"candidate":"old","passed":true,"reason":"looks good"}).to_string());
            assert!(s.settle_managed(&t).is_err());
            t.output = Some(
                json!({"candidate":candidate,"passed":passed,"reason":"compared draft"})
                    .to_string(),
            );
            assert!(s.settle_managed(&t).unwrap());
            assert_eq!(s.plans("r").unwrap()[0].review_passed, Some(passed));
            assert_eq!(s.accept_plan("r", "review", 1, "checked").is_ok(), passed);
        }
    }
}
