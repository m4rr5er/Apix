//! Deterministic checks on sealed artifacts. These never run repository code.
use super::*;
use rusqlite::OptionalExtension;
use std::collections::{BTreeMap, BTreeSet};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, PartialOrd, Ord)]
#[serde(rename_all = "snake_case")]
pub enum QualityRule {
    Nonempty,
    Json,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, PartialOrd, Ord)]
#[serde(deny_unknown_fields)]
pub struct QualityCheck {
    pub node: usize,
    pub file: String,
    pub rule: QualityRule,
}
#[derive(Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
enum CheckState {
    Passed,
    Missing,
    Empty,
    InvalidJson,
    Pending,
    Unverifiable,
}
#[derive(Serialize, Deserialize)]
struct QualityResult {
    check: QualityCheck,
    state: CheckState,
    candidate: Option<String>,
    digest: Option<String>,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct QualityReport {
    rev: i64,
    results: Vec<QualityResult>,
}
impl QualityReport {
    pub(super) fn passed(&self) -> bool {
        !self.results.is_empty() && self.results.iter().all(|r| r.state == CheckState::Passed)
    }
}
impl Plan {
    pub(super) fn same_node_checks(&self, other: &Self, node: usize) -> bool {
        self.quality_checks
            .iter()
            .filter(|c| c.node == node)
            .eq(other.quality_checks.iter().filter(|c| c.node == node))
    }
    pub(super) fn append_quality_requirements(&self, node: usize, body: &mut String) {
        for c in self.quality_checks.iter().filter(|c| c.node == node) {
            let requirement = match c.rule {
                QualityRule::Nonempty => "存在且包含非空白文本",
                QualityRule::Json => "可解析为 JSON 对象或数组",
            };
            body.push_str(&format!(
                "
【文件验收】{:?}：{}。",
                c.file, requirement
            ));
        }
    }
    pub(super) fn validate_quality(&self) -> Result<(), String> {
        let mut seen = BTreeSet::new();
        if self.quality_checks.len() > 8
            || (!self.quality_checks.is_empty() && self.workspace_version.is_none())
        {
            return Err(
                "Artifact checks require an isolated workspace and at most eight rules".into(),
            );
        }
        for c in &self.quality_checks {
            if c.node >= self.nodes.len()
                || (self.independent_review && c.node + 1 == self.nodes.len())
                || !quality_path(&c.file)
                || !seen.insert(c)
            {
                return Err("Invalid or duplicate artifact check".into());
            }
        }
        Ok(())
    }
}

// Names are literal manifest keys, never filesystem reads or command arguments.
fn quality_path(file: &str) -> bool {
    short(file, 500)
        && !file.contains(['\\', ':'])
        && !file.chars().any(char::is_control)
        && file
            .split('/')
            .all(|p| !p.is_empty() && !p.starts_with('.') && p.trim() == p && !p.ends_with('.'))
}
fn check_body(rule: &QualityRule, body: Option<&String>) -> CheckState {
    let Some(body) = body else {
        return CheckState::Missing;
    };
    match rule {
        QualityRule::Nonempty if !body.trim().is_empty() => CheckState::Passed,
        QualityRule::Json
            if serde_json::from_str::<serde_json::Value>(body)
                .is_ok_and(|v| v.is_object() || v.is_array()) =>
        {
            CheckState::Passed
        }
        QualityRule::Nonempty => CheckState::Empty,
        QualityRule::Json => CheckState::InvalidJson,
    }
}
impl CompanyStore {
    // A failed check records a delivery but cannot release its consumers.
    pub(super) fn quality_dependencies_ready(&self, p: &BoardPlan, parents: &[usize]) -> bool {
        parents.iter().all(|&node| {
            let mut checks = p
                .plan
                .quality_checks
                .iter()
                .filter(|c| c.node == node)
                .peekable();
            if checks.peek().is_none() {
                return true;
            }
            p.turns
                .get(node)
                .and_then(Option::as_ref)
                .filter(|t| delivered(t))
                .is_some_and(|t| {
                    self.verify_delivery(p, node, t)
                        .and_then(|_| self.quality_artifact(t))
                        .is_ok_and(|(_, _, files)| {
                            checks.all(|c| {
                                check_body(&c.rule, files.get(&c.file)) == CheckState::Passed
                            })
                        })
                })
        })
    }

    pub(in crate::core::company) fn check_quality_dispatch(&self, t: &Turn) -> Result<(), String> {
        let p = self.plan_row(&t.room_id, &t.chain_id)?;
        if p.plan.quality_checks.is_empty() {
            return Ok(());
        }
        let index = p
            .turns
            .iter()
            .position(|current| {
                current.as_ref().is_some_and(|n| {
                    n.id == t.id
                        && n.employee_id == t.employee_id
                        && n.status == TurnStatus::Running
                })
            })
            .ok_or("Attempt changed")?;
        let mut ancestors = BTreeSet::new();
        let mut parents = p.plan.nodes[index].after.clone();
        while let Some(i) = parents.pop() {
            if ancestors.insert(i) {
                parents.extend(&p.plan.nodes.get(i).ok_or("Dependency changed")?.after);
            }
        }
        if !self.quality_dependencies_ready(&p, &ancestors.into_iter().collect::<Vec<_>>()) {
            return Err("Upstream artifact checks did not pass readback".into());
        }
        Ok(())
    }

    /// A rework ticket is only for a proven failed check on the exact sealed result.
    /// The node and its dependents are invalidated by the enclosing revision transaction.
    pub(super) fn reserve_quality_rework(
        &self,
        p: &BoardPlan,
        node: usize,
        turn: &str,
    ) -> Result<(), String> {
        if p.state != "active"
            || p.knowledge_stale
            || !p.prior_operations.is_empty()
            || p.plan.execution.device.is_some()
            || self.rework_count(&p.plan.id)? >= u32::from(p.plan.execution.rework_limit)
            || p.plan.execution.dispatch_limit.is_some_and(|limit| {
                self.dispatch_count(&p.plan.id)
                    .map_or(true, |used| used >= limit)
            })
        {
            return Err("Rework not authorized or limit exhausted".into());
        }
        let t = p
            .turns
            .get(node)
            .and_then(Option::as_ref)
            .filter(|t| t.id == turn && delivered(t))
            .ok_or("Candidate changed")?;
        let live: bool = self
            .conn
            .query_row(
                "SELECT NOT EXISTS(SELECT 1 FROM work_directories WHERE turn_id=?1 AND phase IN ('live','held'))",
                [turn],
                |r| r.get(0),
            )
            .map_err(db)?;
        if !live {
            return Err("Reconcile the original execution first".into());
        }
        if p.plan.independent_review && p.review_passed == Some(false) {
            if node + 1 >= p.turns.len() || !self.delivery_clear(&t.room_id, &p.plan.id)? {
                return Err("交付依据待核对".into());
            }
            self.verify_rejection(p)?;
            // A correction must leave enough dispatch capacity to run its dependent review.
            let mut dirty = vec![false; p.plan.nodes.len()];
            for (i, n) in p.plan.nodes.iter().enumerate() {
                dirty[i] = i == node || n.after.iter().any(|k| dirty[*k]);
            }
            let required = dirty.iter().filter(|d| **d).count() as u32;
            if let Some(limit) = p.plan.execution.dispatch_limit {
                if self.dispatch_count(&p.plan.id)?.saturating_add(required) > limit {
                    return Err("返工及复核额度不足".into());
                }
            }
        } else {
            let report = self
                .quality_report(&t.room_id, p)?
                .ok_or("Missing checks")?;
            if !report.results.iter().any(|r| {
                r.check.node == node
                    && matches!(
                        r.state,
                        CheckState::InvalidJson | CheckState::Missing | CheckState::Empty
                    )
            }) {
                return Err("No verifiable artifact failure".into());
            }
        }
        self.conn
            .execute(
                "INSERT INTO execution_reworks VALUES(?1,?2,?3,?4)",
                params![p.plan.id, p.rev, node, turn],
            )
            .map_err(db)?;
        Ok(())
    }

    pub(in crate::core::company) fn rework_quality(
        &self,
        room: &str,
        id: &str,
        rev: i64,
        node: usize,
        turn: &str,
        title: &str,
    ) -> Result<(), String> {
        let mut plan = self.plan_row(room, id)?.plan;
        plan.execution.consult = None;
        plan.execution.consults.clear();
        plan.execution.help = None;
        if !short(title, 1024) {
            return Err("Describe the correction before reworking".into());
        }
        let step = plan.nodes.get_mut(node).ok_or("Unknown step")?;
        if plan.independent_review && step.title.trim() == title.trim() {
            return Err("请填写新的修正要求".into());
        }
        step.title = title.trim().into();
        self.amend_plan_inner(room, rev, plan, false, Some((node, turn)))
            .map(|_| ())
    }

    pub(super) fn quality_report(
        &self,
        room: &str,
        p: &BoardPlan,
    ) -> Result<Option<QualityReport>, String> {
        if p.plan.quality_checks.is_empty() {
            return Ok(None);
        }
        if p.state == "accepted" {
            let raw: Option<String> = self.conn.query_row(
                "SELECT q.report FROM work_quality_acceptances q JOIN work_plans p ON p.id=q.plan_id AND p.rev=q.rev WHERE p.room_id=?1 AND q.plan_id=?2 AND q.rev=?3",
                params![room, p.plan.id, p.rev], |r| r.get(0)).optional().map_err(db)?;
            return raw
                .map(|s| serde_json::from_str(&s).map_err(|e| e.to_string()))
                .transpose();
        }
        p.plan.validate_quality()?;
        let mut results = Vec::new();
        // Checks are grouped by node. Keep only one file set in memory.
        let mut checks: BTreeMap<usize, Vec<&QualityCheck>> = BTreeMap::new();
        for check in &p.plan.quality_checks {
            checks.entry(check.node).or_default().push(check);
        }
        for (node, group) in checks {
            let delivery = p
                .turns
                .get(node)
                .and_then(Option::as_ref)
                .filter(|t| delivered(t));
            let candidate = delivery.and_then(|t| {
                self.verify_delivery(p, node, t)
                    .and_then(|_| self.quality_artifact(t))
                    .ok()
            });
            for check in group {
                let (state, id, digest) = match &candidate {
                    Some((id, digest, files)) => (
                        check_body(&check.rule, files.get(&check.file)),
                        Some(id.clone()),
                        Some(digest.clone()),
                    ),
                    None if delivery.is_some() => (CheckState::Unverifiable, None, None),
                    None => (CheckState::Pending, None, None),
                };
                results.push(QualityResult {
                    check: check.clone(),
                    state,
                    candidate: id,
                    digest,
                });
            }
        }
        Ok(Some(QualityReport {
            rev: p.rev,
            results,
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn artifact_checks_are_literal_and_do_not_accept_json_scalars() {
        assert_eq!(
            check_body(&QualityRule::Json, Some(&"{}".into())),
            CheckState::Passed
        );
        assert_eq!(
            check_body(&QualityRule::Json, Some(&"true".into())),
            CheckState::InvalidJson
        );
        assert_eq!(
            check_body(&QualityRule::Json, Some(&"{bad}".into())),
            CheckState::InvalidJson
        );
        assert_eq!(
            check_body(&QualityRule::Nonempty, Some(&" \n".into())),
            CheckState::Empty
        );
        assert_eq!(
            check_body(&QualityRule::Nonempty, None),
            CheckState::Missing
        );
        for path in ["../data", ".git/index", "x//y", "C:/file", "a\\b"] {
            assert!(!quality_path(path));
        }
        assert!(quality_path("reports/result.json"));
    }
}
