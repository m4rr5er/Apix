//! Explicit, owner-approved plans. A dependency is a reference to an earlier node;
//! this topological representation rejects cycles without trusting a UI validator.
mod amendments;
mod changes;
pub use amendments::PriorOperation;
mod continuation;
pub mod knowledge;
mod knowledge_guard;
mod ledger;
mod delivery;
mod watch;
mod usage;
pub(super) use watch::Watch;
mod collaboration;
mod help;
pub(super) use help::ReviewJob;
pub use collaboration::{Consult, Exchange};
pub(super) use collaboration::Question;
mod planning;
mod lead;
mod intake;
pub(super) fn intake_digest(r:&Room,text:&str,mentions:&[Mention],picture:Option<&(String,Vec<u8>)>)->String{
    use sha2::{Sha256,Digest};
    let image=picture.map(|(reader,bytes)|(reader,Sha256::digest(bytes).to_vec()));
    ledger::fingerprint(&json!([r.id,r.audience(),text,mentions,image]).to_string())
}
pub use lead::Brief;
mod quality;
mod controls;
mod resources;
pub use controls::{ExecutionPolicy, AssigneeSuggestion};
pub use quality::{QualityCheck, QualityReport};
mod records;
mod restart;
pub(crate) use restart::Rebuild;
mod actions;
pub use actions::ActionReview;
mod review;
mod routing;

use super::CompanyService;
use super::{
    store::{now_ms, CompanyStore},
    types::*,
};
use rusqlite::params;
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::sync::Arc;
use uuid::Uuid;

impl CompanyService {
    pub fn rework_step(self: &Arc<Self>, room: &str, id: &str, rev: i64, node: usize, turn: &str, title: &str) -> Result<(), String> {
        {
            let store = self.lock();
            self.ensure_not_draining(&store, room, id)?;
            store.rework_quality(room, id, rev, node, turn, title)?;
        }
        self.emit(json!({"kind":"turns","roomId":room}));
        self.pump(room.to_owned());
        Ok(())
    }
    pub fn reassign_step(self: &Arc<Self>, room: &str, id: &str, rev: i64, turn: &str, owner: &str) -> Result<(), String> {
        {
            let store = self.lock();
            self.ensure_not_draining(&store, room, id)?;
            store.reassign(room, id, rev, turn, owner)?;
        }
        self.emit(json!({"kind":"messages","roomId":room}));
        self.pump(room.to_owned());
        Ok(())
    }
    pub fn revise(self: &Arc<Self>, room: &str, rev: i64, plan: Plan) -> Result<(), String> {
        {
            let store = self.lock();
            self.ensure_not_draining(&store, room, &plan.id)?;
            store.revise_plan(room, rev, plan)?;
        }
        self.emit(json!({"kind":"messages","roomId":room}));
        self.pump(room.to_string());
        Ok(())
    }
    pub fn work_plans(&self, room: &str) -> Result<Vec<BoardPlan>, String> {
        let store=self.lock();
        let mut plans=store.plans(room)?;
        self.describe_waits(&store,room,&mut plans)?;
        if plans.iter().any(|p|p.plan.execution.device.is_some()) {
            let order:std::collections::HashMap<_,_>=store.dispatchable(room)?.into_iter().enumerate().map(|(i,t)|(t.id,i)).collect();
            for p in &mut plans {
                p.device_order=p.turns.iter().map(|t|t.as_ref().and_then(|t|order.get(&t.id).copied())).collect();
            }
        }
        Ok(plans)
    }
    pub fn start_plan(self: &Arc<Self>, room: &str, plan: Plan) -> Result<(), String> {
        self.lock().create_plan(room, plan)?;
        self.emit(json!({"kind":"messages","roomId":room}));
        self.pump(room.to_string());
        Ok(())
    }
    pub async fn change_plan(self: &Arc<Self>, room: &str, id: &str, rev: i64, action: &str) -> Result<(), String> {
        let running = {
            let store = self.lock();
            store.control_plan(room, id, rev, action)?;
            if action == "cancel" {
                store
                    .active_turns(room)?
                    .into_iter()
                    .filter(|t| t.chain_id == id)
                    .collect::<Vec<_>>()
            } else {
                vec![]
            }
        };
        self.emit(json!({"kind":"turns","roomId":room}));
        for t in running {
            self.stop(room, Some(t.id)).await?;
        }
        if action == "resume" {
            self.pump(room.to_owned())
        }
        Ok(())
    }
    pub fn notes(&self, room: &str, employee: &str, project: &str, edit: Option<(String, bool)>) -> Result<Vec<String>, String> {
        let store = self.lock();
        if store.note_scope(room, employee)? != project {
            return Err("Project changed".into());
        }
        if let Some((text, remove)) = edit {
            if remove {
                store.remove_note(room, employee, project, &text)?
            } else {
                store.note(room, employee, project, &text)?
            }
        }
        store.project_notes(room, employee)
    }
    pub fn active_work(&self) -> Result<Vec<Turn>, String> {
        self.lock().turns_where("status='running' OR (status='queued' AND NOT EXISTS (SELECT 1 FROM work_plans p WHERE p.id=turns.chain_id AND p.state='paused'))", &[])
    }
    /// A signed-off plan and its review evidence are one transaction, never two IPCs.
    pub fn accept_plan(&self, room: &str, id: &str, rev: i64, evidence: &str, digest: Option<&str>) -> Result<(), String> {
        {
            let store=self.lock();
            self.ensure_not_draining(&store,room,id)?;
            store.accept_packet(room,id,rev,evidence,digest)?;
        }
        self.emit(json!({"kind":"turns","roomId":room}));
        Ok(())
    }
    pub fn suspend_for_exit(&self, approved: &std::collections::BTreeSet<String>) -> Result<bool, String> {
        let store = self.lock();
        let live=store.turns_where("status='running' OR (status='queued' AND NOT EXISTS (SELECT 1 FROM work_plans p WHERE p.id=turns.chain_id AND p.state='paused'))",&[])?;
        if live.iter().any(|t| !approved.contains(&t.id)) {
            return Ok(false);
        }
        store.quarantine_interrupted()?;
        self.exiting.store(true, std::sync::atomic::Ordering::Release);
        Ok(true)
    }
}

#[derive(Debug, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Node {
    pub owner: String,
    pub title: String,
    pub after: Vec<usize>,
}
#[derive(Debug, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Plan {
    #[serde(default,skip_serializing_if="Option::is_none")]
    pub delivery_owner:Option<String>,
    pub id: String,
    pub kind: String,
    pub goal: String,
    pub criteria: String,
    pub nodes: Vec<Node>,
    #[serde(default)]
    pub allow_fallback: bool,
    #[serde(default)]
    pub independent_review: bool,
    #[serde(default)]
    pub allow_continuation: bool,
    /// A pinned room checkpoint opts each tool-enabled attempt into a fresh worktree.
    #[serde(default,skip_serializing_if="Option::is_none")]
    pub workspace_version: Option<String>,
    #[serde(default, skip_serializing_if = "ExecutionPolicy::is_default")]
    pub execution: ExecutionPolicy,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub quality_checks: Vec<QualityCheck>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub knowledge: Vec<knowledge::KnowledgeRef>,
}
#[derive(Serialize)]
pub struct Acceptance {
    pub evidence: String,
    pub accepted: u64,
}
#[derive(Serialize)]
pub struct BoardPlan {
    pub delivery:Option<serde_json::Value>,
    pub alerts:Vec<serde_json::Value>,
    pub help: Option<help::HelpStatus>,
    pub exchanges: Vec<Exchange>,
    pub waits: Vec<Option<String>>,
    pub dispatches: u32,
    pub reworks: u32,
    pub device_waiting: bool,
    pub device_order:Vec<Option<usize>>,
    pub device_receipts:Vec<serde_json::Value>,
    pub device_owner: Option<String>,
    pub device_held: bool,
    pub quality: Option<QualityReport>,
    pub knowledge_stale: bool,
    pub plan: Plan,
    pub rev: i64,
    pub state: String,
    pub turns: Vec<Option<Turn>>,
    pub acceptance: Option<Acceptance>,
    pub review_passed: Option<bool>,
    pub prior_operations: Vec<PriorOperation>,
}
fn db(e: rusqlite::Error) -> String {
    e.to_string()
}
fn short(s: &str, max: usize) -> bool {
    !s.trim().is_empty() && s.len() <= max && !s.contains('\0')
}

impl CompanyStore {
    fn plan_row(&self, room: &str, id: &str) -> Result<BoardPlan, String> {
        let (raw, rev, state): (String, i64, String) = self
            .conn
            .query_row(
                "SELECT plan,rev,state FROM work_plans WHERE id=?1 AND room_id=?2",
                params![id, room],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .map_err(db)?;
        let plan: Plan = serde_json::from_str(&raw).map_err(|e| e.to_string())?;
        let mut turns = vec![None; plan.nodes.len()];
        // Only the attempt currently referenced by each node can satisfy its dependents.
        let mut stmt = self
            .conn
            .prepare("SELECT ordinal,turn_id FROM work_nodes WHERE plan_id=?1")
            .map_err(db)?;
        let rows = stmt
            .query_map([id], |r| Ok((r.get::<_, usize>(0)?, r.get::<_, String>(1)?)))
            .map_err(db)?;
        for row in rows {
            let (index, turn_id) = row.map_err(db)?;
            let t = self
                .get_turn(&turn_id)?
                .filter(|t| t.room_id == room && t.chain_id == id)
                .ok_or("missing work attempt")?;
            *turns.get_mut(index).ok_or("invalid node")? = Some(t);
        }
        let acceptance = if state == "accepted" {
            self.acceptance(room, id, rev)?
        } else {
            None
        };
        let review_passed = if plan.independent_review {
            match turns.last().and_then(Option::as_ref).filter(|t| delivered(t)) {
                Some(t) => Some(self.review_passed(t)?),
                None => None,
            }
        } else {
            None
        };
        Ok(BoardPlan {
            delivery:None,alerts:vec![],
            help:None, exchanges:vec![], waits:vec![],
            dispatches: 0,
            reworks: 0,
            device_waiting: false,device_receipts:vec![],device_order:vec![],
            device_owner:None, device_held:false,
            quality: None,
            knowledge_stale: self.knowledge_input(room, &plan).is_err(),
            prior_operations: self.prior_operations(id)?,
            review_passed,
            plan,
            rev,
            state,
            turns,
            acceptance,
        })
    }
    pub fn plans(&self, room: &str) -> Result<Vec<BoardPlan>, String> {
        let mut stmt = self
            .conn
            .prepare(
                "SELECT id FROM work_plans WHERE room_id=?1 ORDER BY state IN ('active','paused') DESC,created DESC,rowid DESC LIMIT 32",
            )
            .map_err(db)?;
        let ids = stmt
            .query_map([room], |r| r.get::<_, String>(0))
            .map_err(db)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(db)?;
        ids.iter()
            .map(|id| {
                let mut x = self.plan_row(room, id)?;
                x.quality = self.quality_report(room, &x)?;
                self.execution_summary(room,&mut x)?;
                self.device_receipts(room,&mut x)?;
                x.exchanges=self.exchanges(room,&x)?;
                x.help=self.help_status(room,&x)?;
                x.delivery=self.delivery_view(room,&x)?;
                x.alerts=self.alerts(&x)?;
                for t in x.turns.iter_mut().flatten() {
                    if let Some(out) = t.output.as_mut() {
                        if x.plan.is_reviewer(&t.employee_id) {
                            *out = review::summary(out)?;
                        }
                        *out = out.chars().take(1500).collect()
                    }
                    t.tools.clear();
                }
                Ok(x)
            })
            .collect()
    }
    fn validate_plan(&self, room: &str, p: &Plan) -> Result<Room, String> {
        if !short(&p.id, 80)
            || !p.id.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-')
            || !matches!(p.kind.as_str(), "main" | "quick")
            || !short(&p.goal, 4096)
            || !short(&p.criteria, 2048)
            || !(1..=12).contains(&p.nodes.len())
        {
            return Err("Invalid task plan".into());
        }
        if self.scene_pending(room)? {return Err("Reconcile the interrupted restore first".into())}
        let r = self.get_room(room)?.filter(|r| !r.archived).ok_or("room unavailable")?;
        if let Some(id)=&p.workspace_version { self.validate_scene(&r,id)?; }
        self.knowledge_input(room, p)?;
        p.validate_review()?;
        if let Some(owner)=&p.delivery_owner {
            if !p.nodes.iter().any(|n|&n.owner==owner) || p.is_reviewer(owner){return Err("请选择参与执行的交付负责人".into())}
        }
        p.validate_quality()?;
        p.execution.validate(p)?;
        for (i, n) in p.nodes.iter().enumerate() {
            if !short(&n.title, 1024)
                || n.after.len() > i
                || n.after
                    .iter()
                    .enumerate()
                    .any(|(k, &parent)| parent >= i || n.after[..k].contains(&parent))
                || n.owner == HR_EMPLOYEE_ID
                || !r.employee_ids.contains(&n.owner)
                || self.get_employee(&n.owner)?.is_none_or(|e| !e.executor())
            {
                return Err("Invalid dependency or assignee".into());
            }
        }
        Ok(r)
    }
    pub fn create_plan(&self, room: &str, p: Plan) -> Result<(), String> {
        self.create_plan_from(room,p,None)
    }
    fn create_plan_from(&self,room:&str,p:Plan,proposal:Option<&str>)->Result<(),String>{
        let tx = self.conn.unchecked_transaction().map_err(db)?;
        let r = self.validate_plan(room, &p)?;
        r.check_team_ready()?;
        if let Some(token)=proposal {self.consume_proposal(room,token,&p)?;}
        let raw = serde_json::to_string(&p).map_err(|e| e.to_string())?;
        let inserted = tx
            .execute(
                "INSERT INTO work_plans(id,room_id,rev,state,plan,created) VALUES(?1,?2,1,'active',?3,?4) ON CONFLICT(id) DO NOTHING",
                params![p.id, room, raw, now_ms()],
            )
            .map_err(db)?;
        if inserted == 0 {
            if self.plan_row(room, &p.id)?.plan != p {
                return Err("Task ID collision".into());
            }
            return Ok(());
        }
        let current: i64 = tx
            .query_row(
                "SELECT count(*) FROM work_plans WHERE room_id=?1 AND state IN ('active','paused')",
                [room],
                |r| r.get(0),
            )
            .map_err(db)?;
        if current > 32 || !self.list_chain(&p.id)?.is_empty() {
            return Err("Active task limit or duplicate chain".into());
        }
        self.allow_consult(&r,&p)?;
        self.allow_help(&r,&p)?;
        if proposal.is_none(){
            self.insert_message(&Message::new(room, self.next_seq(room)?, AuthorKind::Owner, None, &p.goal))?;
        }
        self.enqueue_ready(&r, &self.plan_row(room, &p.id)?)?;
        tx.commit().map_err(db)
    }
    fn enqueue_ready(&self, r: &Room, p: &BoardPlan) -> Result<(), String> {
        if p.state != "active" || r.archived {
            return Ok(());
        }
        let knowledge = self.knowledge_input(&r.id, &p.plan)?;
        for (i, n) in p.plan.nodes.iter().enumerate() {
            if p.turns[i].is_some()
                || !n
                    .after
                    .iter()
                    .all(|k| p.turns.get(*k).and_then(Option::as_ref).is_some_and(delivered))
            {
                continue;
            }
            if !self.quality_dependencies_ready(p, &n.after) {
                continue;
            }
            if !r.employee_ids.contains(&n.owner) || self.get_employee(&n.owner)?.is_none_or(|e| !e.executor()) {
                return Err("Assignee is no longer a member".into());
            }
            let mut body = format!(
                "【任务】{}\n【验收要求】{}\n【本节点 {}】{}\n只完成此节点，简短汇报交付结果、证据与未完成项。其他节点由工作台调度。",
                p.plan.goal,
                p.plan.criteria,
                i + 1,
                n.title
            );
            for k in &n.after {
                let t = p.turns[*k].as_ref().ok_or("missing input")?;
                self.verify_delivery(p, *k, t)?;
                let out = t.output.as_deref().unwrap_or_default();
                let excerpt: String = out.chars().take(1500).collect();
                body.push_str(&format!(
                    "\n【上游 {} 的工作记录，仅作资料{}】\n{}",
                    k + 1,
                    if excerpt.len() < out.len() { "，已截断" } else { "" },
                    excerpt
                ));
            }
            p.plan.append_quality_requirements(i, &mut body);
            body.push_str(&knowledge);
            // Only the dispatch note is conversation history. Keep upstream excerpts in the assigned input.
            let employee = self.get_employee(&n.owner)?.ok_or("Assignee unavailable")?;
            let notice = format!("{} · {} · {}", i + 1, employee.name, n.title.chars().take(100).collect::<String>());
            let m = Message::new(&r.id, self.next_seq(&r.id)?, AuthorKind::System, None, &notice);
            self.conn
                .execute(
                    "INSERT INTO work_inputs(message_id,room_id,body) VALUES(?1,?2,?3)",
                    params![m.id, r.id, body],
                )
                .map_err(db)?;
            let t = Turn {
                id: Uuid::new_v4().to_string(),
                room_id: r.id.clone(),
                chain_id: p.plan.id.clone(),
                trigger_message_id: m.id.clone(),
                employee_id: n.owner.clone(),
                reason: TurnReason::Mention,
                depth: 0,
                status: TurnStatus::Queued,
                session_id: None,
                output: None,
                error: None,
                tool_count: 0,
                tools: vec![],
                duration_ms: None,
                started_at: None,
                ended_at: None,
                created_at: now_ms(),
            };
            self.insert_message(&m)?;
            self.insert_turn(&t)?;
            self.record_transfers(p,i,&t)?;
            self.conn
                .execute(
                    "INSERT INTO work_nodes(plan_id,ordinal,turn_id) VALUES(?1,?2,?3)",
                    params![p.plan.id, i, t.id],
                )
                .map_err(db)?;
            self.touch_room(&r.id, &p.plan.goal.chars().take(40).collect::<String>(), false)?;
        }
        Ok(())
    }
    /// One durable boundary for a managed attempt, its message and the next ready nodes.
    /// A cancellation or an explicit reassignment invalidates the old attempt, even when
    /// the provider returns a successful reply after that decision.
    pub fn settle_managed(&self, t: &Turn) -> Result<bool, String> {
        let tx = self.conn.unchecked_transaction().map_err(db)?;
        let Some(current) = self.get_turn(&t.id)? else {
            return Ok(false);
        };
        if current.status != TurnStatus::Running
            || current.chain_id != t.chain_id
            || current.room_id != t.room_id
            || current.employee_id != t.employee_id
            || !matches!(t.status, TurnStatus::Done | TurnStatus::Failed | TurnStatus::Blocked)
        {
            return Ok(false);
        }
        let r = self.get_room(&t.room_id)?.ok_or("missing room")?;
        let p = self.plan_row(&t.room_id, &t.chain_id)?;
        if !matches!(p.state.as_str(), "active" | "paused") || !p.turns.iter().flatten().any(|x| x.id == t.id) {
            return Ok(false);
        }
        if p.knowledge_stale || !r.employee_ids.contains(&t.employee_id) || self.get_employee(&t.employee_id)?.is_none_or(|e| !e.executor()) {
            let mut blocked = current;
            blocked.status = TurnStatus::Blocked;
            blocked.ended_at = Some(now_ms());
            blocked.error = Some("Assignee or task reference unavailable".into());
            self.update_turn(&blocked)?;
            tx.commit().map_err(db)?;
            return Ok(false);
        }
        // A successful model answer is not a substitute for tool completion receipts.
        if t.status == TurnStatus::Done && !self.tool_receipts_complete(t)? {
            let mut blocked = t.clone();
            blocked.status = TurnStatus::Blocked;
            blocked.error = Some("Missing tool completion; reconcile the previous attempt".into());
            self.update_turn(&blocked)?;
            tx.commit().map_err(db)?;
            return Ok(false);
        }
        if delivered(t) && p.plan.workspace_version.is_some() && !p.plan.is_reviewer(&t.employee_id) {
            self.node_candidate(t)?;
        }
        if delivered(t) && p.plan.is_reviewer(&t.employee_id) {
            self.seal_review(&p, t)?;
        }
        self.checkpoint(
            t,
            if delivered(t) { "candidate" } else { "interrupted" },
            t.output.as_deref().unwrap_or(""),
        )?;
        self.update_turn(t)?;
        if delivered(t) {
            let output = t.output.as_deref().ok_or("Missing output")?;
            let summary;
            let body = if p.plan.is_reviewer(&t.employee_id) {
                summary = review::summary(output)?;
                summary.as_str()
            } else {
                output
            };
            let mut msg = Message::new(&r.id, self.next_seq(&r.id)?, AuthorKind::Employee, Some(&t.employee_id), body);
            // A reply can quote a restricted input. Keep it in the task, outside
            // room history, digests, candidate extraction and future chat sessions.
            if !p.plan.knowledge.is_empty() {
                msg.body = "交付已保存，请在任务中核对本次依据。".into();
            }
            msg.turn_id = Some(t.id.clone());
            self.insert_message(&msg)?;
            self.touch_room(&r.id, &msg.body.chars().take(40).collect::<String>(), true)?;
            self.enqueue_ready(&r, &self.plan_row(&r.id, &t.chain_id)?)?;
        }
        tx.commit().map_err(db)?;
        Ok(true)
    }
    #[cfg(test)]
    pub fn release_dependents(&self, t: &Turn) -> Result<(), String> {
        let tx = self.conn.unchecked_transaction().map_err(db)?;
        let r = self.get_room(&t.room_id)?.ok_or("missing room")?;
        let p = self.plan_row(&t.room_id, &t.chain_id)?;
        self.enqueue_ready(&r, &p)?;
        tx.commit().map_err(db)
    }
}

/// A reply permits the next step, never automatic user acceptance or a verified test result.
fn delivered(t: &Turn) -> bool {
    t.status == TurnStatus::Done && t.output.as_deref().is_some_and(|v| !v.trim().is_empty())
}
