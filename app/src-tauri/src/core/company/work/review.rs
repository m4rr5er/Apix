//! Opt-in final text review. A separate employee, a fresh tool-free request and
//! a receipt bound to this exact set of upstream attempts. Not a test runner.
use super::*;
use super::super::communication::{chat_reason, mention_text, owner_mention};
use rusqlite::OptionalExtension;
use crate::core::pihost::PiHostManager;
use std::time::Duration;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Verdict {
    candidate: String,
    passed: bool,
    reason: String,
    #[serde(default)]
    node: Option<usize>,
}

fn parse(raw: &str) -> Result<Verdict, String> {
    if raw.len() > 16384 {
        return Err("Review response too large".into());
    }
    let v: Verdict = serde_json::from_str(raw).map_err(|_| "Invalid review response")?;
    if !short(&v.reason, 4096) {
        return Err("Review needs evidence".into());
    }
    if v.node.is_some_and(|n| n > 12) {
        return Err("Invalid review target".into());
    }
    Ok(v)
}

pub(super) fn verdict(raw: &str) -> Result<(bool, String, Option<usize>), String> {
    let v = parse(raw)?;
    Ok((v.passed, v.reason, v.node))
}

/// Keep only clauses about the upstream deliverables; review-verdict, sign-off
/// and workflow clauses belong to the workbench and must not become upstream
/// acceptance criteria for the reviewer.
pub(super) fn upstream_criteria(raw: &str) -> String {
    const META: &[&str] = &[
        "复核", "签收", "通过或不通过", "通过/不通过", "验收结论", "确认结论", "reviewer",
        "review verdict", "review conclusion", "sign-off", "signoff", "approval", "approve",
    ];
    let parts: Vec<&str> = raw
        .split(['；', ';', '。', '\n'])
        .map(str::trim)
        .filter(|part| !part.is_empty())
        .filter(|part| {
            let lower = part.to_lowercase();
            !META.iter().any(|word| lower.contains(word))
        })
        .collect();
    if parts.is_empty() {
        raw.trim().to_string()
    } else {
        parts.join("；")
    }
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
    pub(super) fn is_leader_reviewer(&self, room: &Room) -> bool {
        self.independent_review
            && self
                .nodes
                .last()
                .zip(room.team.as_ref())
                .is_some_and(|(node, team)| node.owner == team.leader)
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
        let mut payload = json!({"goal":p.plan.goal,"criteria":upstream_criteria(&p.plan.criteria),"originalCriteria":p.plan.criteria,"planApproved":true,"reviewScope":"upstream-deliveries-only","workflowNote":"You are producing the review now; sign-off happens later. criteria is the authoritative FINAL acceptance standard; interim first-round draft scope in a node title/step cannot weaken or override criteria—if the draft intentionally omits a required final section, failed and node must point to that upstream node. Judge only concrete deliverable content and paths. Ignore chat/reporting mechanics and workflow phrases: @mention choice (@老板 vs @负责人), acknowledgement wording, whether a file was mentioned in prose, short-reply rules, review/sign-off wording, and no-network/no-commit prohibitions (accept them unless the delivery explicitly reports a violation). A concise delivery summary with key paths/facts is sufficient; do not demand verbatim file contents or long evidence. If failed, set node to the exact zero-based index from upstreamNodes whose deliverable needs rework.","upstreamNodes":p.plan.nodes[..p.plan.nodes.len().saturating_sub(1)].iter().enumerate().map(|(i,n)| json!({"node":i,"step":n.title})).collect::<Vec<_>>(),"review":p.plan.nodes.last().ok_or("No review")?.title,"deliveries":results});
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
        if let Some(node) = v.node {
            if node + 1 >= p.plan.nodes.len() {
                return Err("Invalid rework target".into());
            }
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

    fn path_tokens(text: &str) -> Vec<String> {
        let mut out = Vec::new();
        for raw in text.split(|c: char| {
            c.is_whitespace() || "，。；：:、（）()【】[]{}\"'`".contains(c)
        }) {
            let token = raw.trim_matches(|c: char| ".,;:!?，。；：！？".contains(c));
            if token.chars().count() < 3 || !token.contains(['/', '.']) {
                continue;
            }
            let valid = token.chars().all(|c| {
                c.is_ascii_alphanumeric()
                    || matches!(c, '/' | '.' | '_' | '-')
                    || ('\u{4e00}'..='\u{9fff}').contains(&c)
            });
            if !valid {
                continue;
            }
            out.push(token.to_string());
            if let Some(base) = token.rsplit('/').next() {
                if base != token && base.contains('.') && base.chars().count() >= 3 {
                    out.push(base.to_string());
                }
            }
        }
        out
    }

    fn infer_rework_target(reason: &str, items: &[(String, String)]) -> Option<usize> {
        let reason = reason.to_lowercase();
        let mut best: Option<(usize, usize)> = None;
        for (index, (title, output)) in items.iter().enumerate() {
            let combined = format!("{} {}", title, output);
            let mut score = 0usize;
            for token in Self::path_tokens(&combined) {
                let token = token.to_lowercase();
                if !token.is_empty() && reason.contains(&token) {
                    score += if token.contains('/') { 2 } else { 1 };
                }
            }
            if score > 0 && best.is_none_or(|(_, current)| score > current) {
                best = Some((index, score));
            }
        }
        best.map(|(index, _)| index)
    }

    /// Called after a leader-review turn is settled. On pass the leader announces
    /// completion to the owner; on failure the leader @mentions the responsible
    /// employee, automatically reopens that node with the correction, and queues
    /// the next review pass. Bounded by execution.rework_limit.
    pub(in crate::core::company) fn finalize_leader_review(
        &self,
        room_id: &str,
        plan_id: &str,
        turn_id: &str,
    ) -> Result<bool, String> {
        let p = self.plan_row(room_id, plan_id)?;
        let Some(review_turn) = p
            .turns
            .last()
            .and_then(Option::as_ref)
            .filter(|t| t.id == turn_id && delivered(t))
            .cloned()
        else {
            return Ok(false);
        };
        let room = self.get_room(room_id)?.ok_or("Missing room")?;
        if !p.plan.is_leader_reviewer(&room) || !p.plan.is_reviewer(&review_turn.employee_id) {
            return Ok(false);
        }
        // This review turn has no tool side effects; release its directory claim
        // before a possible automatic rework opens a new revision.
        let _ = self.retire_directory(&review_turn.id);
        let (passed, reason, target_node) = verdict(review_turn.output.as_deref().unwrap_or_default())?;
        let chinese = p
            .plan
            .goal
            .chars()
            .any(|c| (c as u32) >= 0x4e00 && (c as u32) <= 0x9fff);
        let mention = owner_mention(
            room.team.as_ref().and_then(|team| team.address.as_deref()),
            chinese,
        );
        let leader = review_turn.employee_id.clone();
        let post_leader = |body: &str| -> Result<String, String> {
            let msg = Message::new(
                room_id,
                self.next_seq(room_id)?,
                AuthorKind::Employee,
                Some(&leader),
                body,
            );
            self.insert_message(&msg)?;
            self.touch_room(room_id, &msg.body.chars().take(40).collect::<String>(), true)?;
            Ok(msg.id)
        };
        if passed {
            let pending: Option<String> = self
                .conn
                .query_row(
                    "SELECT goal FROM work_pending_revisions WHERE room=?1 AND plan_id=?2",
                    params![room_id, plan_id],
                    |row| row.get(0),
                )
                .optional()
                .map_err(db)?;
            if let Some(change) = pending {
                self.conn
                    .execute("DELETE FROM work_pending_revisions WHERE room=?1", [room_id])
                    .map_err(db)?;
                let next = super::intake::direct_revision_plan(&p.plan, &change);
                self.validate_plan(room_id, &next)?;
                let ack = mention_text(
                    &mention,
                    if chinese {
                        "收到，我直接按新要求修改并重新开工。"
                    } else {
                        "Got it — applying the change now."
                    },
                );
                let _ = post_leader(&ack)?;
                self.amend_plan(room_id, p.rev, next, false)?;
                return Ok(true);
            }
            let summary = chat_reason(&reason, 64);
            let body = if summary.is_empty() {
                format!("{} 任务完成，复核通过。", mention)
            } else {
                format!("{} 任务完成，复核通过：{}", mention, summary)
            };
            let message_id = post_leader(&body)?;
            let evidence = if summary.is_empty() {
                "Leader 复核通过".to_string()
            } else {
                format!("Leader 复核通过：{}", summary)
            };
            self.complete_reviewed_delivery(room_id, &p, &evidence, &message_id)?;
            return Ok(false);
        }
        let limit = u32::from(p.plan.execution.rework_limit);
        let count = self.rework_count(plan_id)?;
        if count >= limit {
            self.conn
                .execute(
                    "UPDATE work_plans SET state='paused' WHERE id=?1 AND room_id=?2 AND rev=?3 AND state='active'",
                    params![plan_id, room_id, p.rev],
                )
                .map_err(db)?;
            let summary = chat_reason(&reason, 32);
            let _ = post_leader(&format!(
                "{} 复核还没通过，任务先暂停了：{}",
                mention, summary
            ))?;
            return Ok(false);
        }
        let work_len = p.plan.nodes.len().saturating_sub(1);
        let items: Vec<(String, String)> = (0..work_len)
            .map(|index| {
                let title = p.plan.nodes[index].title.clone();
                let output = p
                    .turns
                    .get(index)
                    .and_then(Option::as_ref)
                    .and_then(|turn| turn.output.clone())
                    .unwrap_or_default();
                (title, output)
            })
            .collect();
        let node = target_node
            .filter(|n| *n < work_len)
            .or_else(|| Self::infer_rework_target(&reason, &items))
            .or_else(|| {
                p.turns[..work_len]
                    .iter()
                    .rposition(|t| t.as_ref().is_some_and(delivered))
            });
        let Some(node) = node else {
            let _ = post_leader(&format!(
                "{} 复核没过，但没找到要返工的任务：{}",
                mention,
                chat_reason(&reason, 40)
            ))?;
            return Ok(false);
        };
        let Some(old_turn) = p.turns[node].clone().filter(|t| delivered(t)) else {
            let _ = post_leader(&format!(
                "{} 复核没过，但返工目标已变化：{}",
                mention,
                chat_reason(&reason, 40)
            ))?;
            return Ok(false);
        };
        let employee = self.get_employee(&old_turn.employee_id)?;
        let employee_name = employee.map(|e| e.name).unwrap_or_else(|| old_turn.employee_id.clone());
        let correction = chat_reason(&reason, 64);
        let correction = if correction.is_empty() { "请修正未通过项".into() } else { correction };
        let title = format!("按复核意见返工：{}", correction);
        if let Err(error) = self.rework_quality(
            room_id,
            plan_id,
            p.rev,
            node,
            &old_turn.id,
            &title,
        ) {
            self.conn
                .execute(
                    "UPDATE work_plans SET state='paused' WHERE id=?1 AND room_id=?2 AND rev=?3 AND state='active'",
                    params![plan_id, room_id, p.rev],
                )
                .map_err(db)?;
            let _ = post_leader(&format!(
                "{} 复核没过，返工没开始（{}）：{}",
                mention,
                chat_reason(&error, 20),
                chat_reason(&reason, 24)
            ))?;
            return Ok(false);
        }
        let _ = post_leader(&format!(
            "@{} 还需要改：{}",
            employee_name, correction
        ))?;
        Ok(true)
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
    pub(in crate::core::company) fn is_leader_review_turn(
        &self,
        room_id: &str,
        chain_id: &str,
        employee_id: &str,
    ) -> Result<bool, String> {
        let Ok(plan) = self.plan_row(room_id, chain_id) else {
            return Ok(false);
        };
        let room = self.get_room(room_id)?.ok_or("Missing room")?;
        Ok(room
            .team
            .as_ref()
            .is_some_and(|team| team.leader == employee_id)
            && plan.plan.is_leader_reviewer(&room)
            && plan.plan.is_reviewer(employee_id))
    }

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
        let leader_review = p.plan.is_leader_reviewer(&room) && p.plan.is_reviewer(&t.employee_id);
        if p.state != "active"
            || p.turns
                .last()
                .and_then(Option::as_ref)
                .is_none_or(|x| x.status != TurnStatus::Running)
            || p.plan.nodes.iter().any(|n| {
                !room.employee_ids.contains(&n.owner)
                    && !(leader_review && p.plan.is_reviewer(&n.owner))
            })
        {
            return Err("Review no longer authorized".into());
        }
        let e = self
            .get_employee(&t.employee_id)?
            .filter(|e| e.executor() || (leader_review && e.leader()))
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
            let payload = serde_json::from_str::<serde_json::Value>(&raw).unwrap();
            assert_eq!(payload["planApproved"], true);
            let candidate = payload["candidate"].clone();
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

    #[test]
    fn upstream_criteria_drops_workflow_and_review_clauses() {
        let raw = "文档存在且包含三节；复核结论明确为通过或不通过；无联网、提交或推送。";
        let filtered = upstream_criteria(raw);
        assert!(filtered.contains("文档存在且包含三节"));
        assert!(filtered.contains("无联网、提交或推送"));
        assert!(!filtered.contains("复核"));
        assert!(!filtered.contains("通过或不通过"));
        assert_eq!(upstream_criteria("仅复核通过"), "仅复核通过");
    }
}


#[test]
fn failure_reason_file_name_infers_the_right_rework_node() {
    let items = vec![
        (
            "创建 docs/a1.md".to_string(),
            "docs/a1.md 已创建".to_string(),
        ),
        (
            "创建 docs/a2.md".to_string(),
            "docs/a2.md 已创建".to_string(),
        ),
        (
            "创建 docs/a4.md".to_string(),
            "docs/a4.md 已创建".to_string(),
        ),
    ];
    assert_eq!(
        CompanyStore::infer_rework_target(
            "节点2（a2.md）回复应 @项目负责人 而非 @老板，请更正。",
            &items
        ),
        Some(1)
    );
    assert_eq!(
        CompanyStore::infer_rework_target("缺少要求的参与说明，请补齐。", &items),
        None
    );
}
