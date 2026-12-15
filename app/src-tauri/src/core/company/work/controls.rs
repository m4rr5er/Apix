//! Owner-selected limits and resource coordination for managed task attempts.
use super::*;
use rusqlite::OptionalExtension;
use std::cmp::Reverse;

#[derive(Debug, Default, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(default, deny_unknown_fields)]
pub struct ExecutionPolicy {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub help: Option<super::help::HelpGrant>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub consult: Option<Consult>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub consults: Vec<Consult>,
    pub dispatch_limit: Option<u32>,
    pub rework_limit: u8,
    pub device: Option<String>,
}
impl ExecutionPolicy {
    pub(super) fn grants(&self) -> impl Iterator<Item = &Consult> {
        self.consult.iter().chain(&self.consults)
    }
    pub(super) fn is_default(&self) -> bool {
        *self == Self::default()
    }
    pub(super) fn validate(&self, p: &Plan) -> Result<(), String> {
        let count = self.grants().count();
        let mut steps = std::collections::HashSet::new();
        let dynamic = self.help.is_some();
        if count + usize::from(dynamic) > 4
            || (dynamic
                && (!p.knowledge.is_empty()
                    || count + usize::from(p.independent_review) >= p.nodes.len()))
            || (self.consult.is_some()
                && (!self.consults.is_empty()
                    || self.consult.as_ref().is_some_and(|c| c.node != 0)))
            || self.grants().any(|g| {
                !steps.insert(g.node)
                    || g.node >= p.nodes.len()
                    || p.is_reviewer(&p.nodes[g.node].owner)
            })
            || self.dispatch_limit.is_some_and(|n| {
                n < p.nodes.len() as u32 + count as u32 + 2 * u32::from(dynamic) || n > 96
            })
            || self.rework_limit > 3
            || (self.rework_limit > 0
                && ((!p.independent_review
                    && (p.workspace_version.is_none() || p.quality_checks.is_empty()))
                    || self.device.is_some()))
            || self.device.as_ref().is_some_and(|s| {
                !short(s, 64)
                    || !s
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
            })
        {
            return Err("Invalid execution limits or device identifier".into());
        }
        Ok(())
    }
}

#[derive(Debug, Serialize)]
pub struct AssigneeSuggestion {
    pub employee: String,
    pub matched: usize,
    pub queued: u32,
    pub running: bool,
}

impl CompanyStore {
    fn execution_of(&self, t: &Turn) -> Result<ExecutionPolicy, String> {
        let raw: Option<String> = self.conn.query_row(
            "SELECT p.plan FROM work_plans p JOIN work_nodes n ON n.plan_id=p.id WHERE p.id=?1 AND p.room_id=?2 AND n.turn_id=?3",
            params![t.chain_id,t.room_id,t.id], |r| r.get(0)).optional().map_err(db)?;
        Ok(raw
            .map(|s| {
                serde_json::from_str::<Plan>(&s)
                    .map(|p| p.execution)
                    .map_err(|e| e.to_string())
            })
            .transpose()?
            .unwrap_or_default())
    }
    pub(super) fn dispatch_count(&self, id: &str) -> Result<u32, String> {
        self.conn
            .query_row(
                "SELECT count(*) FROM execution_charges WHERE plan_id=?1",
                [id],
                |r| r.get(0),
            )
            .map_err(db)
    }
    /// Reserve once, immediately before a host operation. Uncertain outcomes are not refunded.
    /// Caller holds the task store lock and the enclosing transaction.
    pub(in crate::core::company) fn charge_dispatch(
        &self,
        t: &Turn,
        kind: &str,
        units: u32,
    ) -> Result<(), String> {
        let limits = self.execution_of(t)?;
        if limits.dispatch_limit.is_some_and(|limit| {
            self.dispatch_count(&t.chain_id)
                .map_or(true, |used| used.saturating_add(units) > limit)
        }) {
            return Err("Task dispatch budget exhausted".into());
        }
        for i in 0..units {
            self.conn
                .execute(
                    "INSERT INTO execution_charges(plan_id,turn_id,kind) VALUES(?1,?2,?3)",
                    params![t.chain_id, t.id, format!("{kind}:{i}")],
                )
                .map_err(db)?;
        }
        Ok(())
    }
    pub(in crate::core::company) fn execution_ready(&self, t: &Turn) -> Result<bool, String> {
        let p = self.execution_of(t)?;
        if let Some(limit) = p.dispatch_limit {
            if self.dispatch_count(&t.chain_id)? >= limit {
                return Ok(false);
            }
        }
        if let Some(device) = p.device {
            return self.device_free(&device);
        }
        Ok(true)
    }
    fn device_free(&self, device: &str) -> Result<bool, String> {
        self.conn
            .query_row(
                "SELECT NOT EXISTS(SELECT 1 FROM execution_device_leases WHERE device=?1)",
                [device.to_ascii_lowercase()],
                |r| r.get(0),
            )
            .map_err(db)
    }
    pub(in crate::core::company) fn claim_execution_device(&self, t: &Turn) -> Result<(), String> {
        if let Some(device) = self.execution_of(t)?.device {
            self.conn
                .execute(
                    "INSERT INTO execution_device_leases VALUES(?1,?2)",
                    params![device.to_ascii_lowercase(), t.id],
                )
                .map_err(db)?;
        }
        Ok(())
    }
    pub(in crate::core::company) fn verify_execution_device(&self, t: &Turn) -> Result<(), String> {
        if let Some(device) = self.execution_of(t)?.device {
            let live:bool=self.conn.query_row("SELECT EXISTS(SELECT 1 FROM execution_device_leases l JOIN work_directories d ON d.turn_id=l.turn_id WHERE l.device=?1 AND l.turn_id=?2 AND d.room_id=?3 AND d.phase='live')",params![device.to_ascii_lowercase(),t.id,t.room_id],|r|r.get(0)).map_err(db)?;
            if !live {
                return Err("Device reservation is not current".into());
            }
        }
        Ok(())
    }
    pub(super) fn rework_count(&self, id: &str) -> Result<u32, String> {
        self.conn
            .query_row(
                "SELECT count(*) FROM execution_reworks WHERE plan_id=?1",
                [id],
                |r| r.get(0),
            )
            .map_err(db)
    }
    pub(super) fn execution_summary(&self, room: &str, p: &mut BoardPlan) -> Result<(), String> {
        p.dispatches = self.dispatch_count(&p.plan.id)?;
        p.reworks = self.rework_count(&p.plan.id)?;
        if let Some(device) = &p.plan.execution.device {
            p.device_waiting = p
                .turns
                .iter()
                .flatten()
                .any(|t| t.status == TurnStatus::Queued)
                && !self.device_free(device)?;
            // Surface a name only to the same room. A different room gets no identity or path.
            if let Some((owner,held))=self.conn.query_row("SELECT t.employee_id,d.phase='held' FROM execution_device_leases l JOIN turns t ON t.id=l.turn_id JOIN work_directories d ON d.turn_id=t.id WHERE l.device=?1 AND t.room_id=?2 AND d.room_id=?2",params![device.to_ascii_lowercase(),room],|row|Ok((row.get::<_,String>(0)?,row.get::<_,bool>(1)?))).optional().map_err(db)? {
                p.device_owner=Some(owner);p.device_held=held;
            }
        }
        Ok(())
    }
    fn assignee_suggestions(
        &self,
        room: &str,
        query: &str,
        exclude: &[String],
    ) -> Result<Vec<AssigneeSuggestion>, String> {
        if !short(query, 4096) || exclude.len() > 12 || exclude.iter().any(|id| !short(id, 128)) {
            return Err("Invalid assignment request".into());
        }
        let r = self
            .get_room(room)?
            .filter(|r| !r.archived)
            .ok_or("Room unavailable")?;
        let query = super::super::recall::terms(query);
        let mut matches = Vec::new();
        let mut seen = std::collections::HashSet::new();
        for id in r.employee_ids.into_iter().take(128) {
            if id == HR_EMPLOYEE_ID || exclude.contains(&id) || !seen.insert(id.clone()) {
                continue;
            }
            let Some(e) = self
                .get_employee(&id)?
                .filter(|e| e.executor() && e.status != EmployeeStatus::Paused)
            else {
                continue;
            };
            let tags = super::super::recall::terms(&format!("{} {}", e.role, e.skills.join(" ")));
            let (queued,running)=self.conn.query_row("SELECT count(*) FILTER(WHERE status='queued'), count(*) FILTER(WHERE status='running')>0 FROM turns WHERE employee_id=?1 AND status IN ('running','queued')",[&id],|r|Ok((r.get(0)?,r.get(1)?))).map_err(db)?;
            matches.push(AssigneeSuggestion {
                employee: id,
                matched: query.intersection(&tags).count(),
                queued,
                running,
            });
        }
        matches.sort_by(|a, b| {
            (Reverse(a.matched), a.running, a.queued, &a.employee).cmp(&(
                Reverse(b.matched),
                b.running,
                b.queued,
                &b.employee,
            ))
        });
        matches.truncate(3);
        Ok(matches)
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use crate::core::company::work_tests::fixture;

    fn plan() -> Plan {
        serde_json::from_value(json!({"id":"budget","kind":"main","goal":"produce report","criteria":"read it","execution":{"dispatch_limit":1},"nodes":[{"title":"report","after":[],"owner":"chen"}]})).unwrap()
    }

    #[test]
    fn task_budget_survives_revision_and_duplicate_reservations() {
        let s = fixture();
        s.create_plan("r", plan()).unwrap();
        let t = s.dispatchable("r").unwrap().remove(0);
        assert!(s.execution_ready(&t).unwrap());
        s.charge_dispatch(&t, "prompt", 1).unwrap();
        assert!(!s.execution_ready(&t).unwrap());
        assert!(s.charge_dispatch(&t, "handoff", 2).is_err());
        let mut next = plan();
        next.execution.dispatch_limit = Some(2);
        s.revise_plan("r", 1, next).unwrap();
        assert!(s.execution_ready(&t).unwrap());
        assert!(s.charge_dispatch(&t, "prompt", 1).is_err());
        assert_eq!(s.dispatch_count("budget").unwrap(), 1);
        s.charge_dispatch(&t, "review", 1).unwrap();
        assert!(!s.execution_ready(&t).unwrap());
        assert_eq!(s.plans("r").unwrap()[0].dispatches, 2);
        assert!(s.revise_plan("r", 2, plan()).is_err());
    }

    #[test]
    fn suggestions_prefer_skill_match_and_never_assign_or_leak_nonmembers() {
        let s = fixture();
        for id in ["chen", "lin"] {
            let mut e = s.get_employee(id).unwrap().unwrap();
            e.skills = vec!["JSON validation".into()];
            s.upsert_employee(&e).unwrap();
        }
        let reply = s
            .assignee_suggestions("r", "validate JSON report", &[])
            .unwrap();
        assert_eq!(reply[0].employee, "chen");
        assert!(reply[0].matched > 0);
        assert!(!reply.iter().any(|r| r.employee == "lin"));
        let reply = s
            .assignee_suggestions("r", "validate JSON report", &["chen".into()])
            .unwrap();
        assert_eq!(reply[0].employee, "xu");
        assert!(s.list_chain("budget").unwrap().is_empty());
        assert!(s.plans("r").unwrap().is_empty());
        assert!(s.assignee_suggestions("missing", "JSON", &[]).is_err());
    }
}

impl CompanyService {
    pub fn suggest_assignees(
        &self,
        room: &str,
        query: &str,
        exclude: &[String],
    ) -> Result<Vec<AssigneeSuggestion>, String> {
        self.lock().assignee_suggestions(room, query, exclude)
    }
}
