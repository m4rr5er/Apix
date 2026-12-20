//! Group intake is an employee turn with no tools. Only an approved proposal
//! can create a managed plan. Text, including model-produced @s, never queues work.
use super::*;
use super::super::communication::{clip_chars, ensure_owner_mention, mention_text, normalize_lines, owner_mention, short_task};
use crate::core::pihost::PiHostManager;
use rusqlite::OptionalExtension;
use serde_json::Value;
use std::sync::Arc;
use std::time::Duration;
mod routes;
#[cfg(test)]
mod tests;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Decision {
    #[serde(default, rename = "assistance")]
    _assistance: Vec<serde_json::Value>,
    #[serde(default, rename="independentReview")]
    independent_review: bool,
    intent: String,
    lines: Vec<String>,
    visual: Option<super::super::communication::Visual>,
    #[serde(default)]
    criteria: String,
    #[serde(default)]
    delivery: String,
    #[serde(default)]
    nodes: Vec<Node>,
    #[serde(default)]
    target: String,
}

fn parse_decision(raw: &str) -> Result<Decision, String> {
    let trimmed = raw.trim();
    if let Ok(decision) = serde_json::from_str::<Decision>(trimmed) {
        return Ok(decision);
    }
    // Tolerate a fenced JSON block or a short lead-in around the object.
    let stripped = trimmed
        .strip_prefix("```json")
        .or_else(|| trimmed.strip_prefix("```JSON"))
        .or_else(|| trimmed.strip_prefix("```"))
        .unwrap_or(trimmed)
        .trim();
    let without_fence = stripped.strip_suffix("```").unwrap_or(stripped).trim();
    if let Ok(decision) = serde_json::from_str::<Decision>(without_fence) {
        return Ok(decision);
    }
    if let (Some(start), Some(end)) = (without_fence.find('{'), without_fence.rfind('}')) {
        if start < end {
            if let Ok(decision) = serde_json::from_str::<Decision>(&without_fence[start..=end]) {
                return Ok(decision);
            }
        }
    }
    Err("负责人未返回有效建议，没有派工".into())
}

/// Keep node titles about the concrete deliverable. Chat acknowledgements,
/// @mention conventions and constraint reminders belong in goal/input, and
/// must not leak into review acceptance or the workbench title.
fn path_like_words(text: &str) -> Vec<String> {
    text.split(|c: char| c.is_whitespace() || "，。；：:、（）()【】[]".contains(c))
        .map(|word| word.trim_matches(|c: char| ".,;!?！？".contains(c)))
        .filter(|word| (word.contains('/') || word.contains('.')) && word.chars().count() >= 4)
        .map(str::to_string)
        .collect()
}

pub(super) fn direct_revision_plan(old: &Plan, change: &str) -> Plan {
    let change = change.trim();
    let mut next = old.clone();
    next.goal = format!("{}\n\n【最新修改要求】\n{}", old.goal.trim_end(), change);
    let base = old.criteria.trim().trim_end_matches(['。', '；', ';']);
    next.criteria = if base.is_empty() {
        format!("最新修改要求：{}", change)
    } else {
        format!("{}；最新修改要求：{}", base, change)
    };
    let work_len = if next.independent_review {
        next.nodes.len().saturating_sub(1)
    } else {
        next.nodes.len()
    };
    let matched: Vec<usize> = (0..work_len)
        .filter(|index| {
            path_like_words(&old.nodes[*index].title)
                .iter()
                .any(|token| change.contains(token))
        })
        .collect();
    let targets: Vec<usize> = if !matched.is_empty() {
        matched
    } else if work_len == 1 {
        vec![0]
    } else {
        (0..work_len).collect()
    };
    let suffix = clip_chars(&super::super::communication::clean_line(change), 120);
    for index in targets {
        let title = next.nodes[index].title.trim_end_matches(['。', '.']).to_string();
        next.nodes[index].title = format!("{}；修改：{}", title, suffix);
    }
    next
}

fn revision_ack(
    store: &CompanyStore,
    room: &str,
    item: &BoardPlan,
    goal: &str,
    mention: &str,
    chinese: bool,
) -> Result<(String, Option<(String, i64, Plan)>), String> {
    if item
        .turns
        .iter()
        .flatten()
        .any(|t| matches!(t.status, TurnStatus::Blocked | TurnStatus::Aborted | TurnStatus::Failed))
    {
        return Ok((
            mention_text(
                mention,
                if chinese {
                    "当前任务有未核对的操作，请先在工作台处理后再改。"
                } else {
                    "The current task needs reconciliation before I can change it."
                },
            ),
            None,
        ));
    }
    let next = direct_revision_plan(&item.plan, goal);
    store.validate_plan(room, &next)?;
    if item
        .turns
        .iter()
        .flatten()
        .any(|t| t.status == TurnStatus::Running)
    {
        store
            .conn
            .execute(
                "INSERT INTO work_pending_revisions(room,plan_id,goal,created) VALUES(?1,?2,?3,?4) ON CONFLICT(room) DO UPDATE SET plan_id=excluded.plan_id,goal=excluded.goal,created=excluded.created",
                params![room, item.plan.id, goal, now_ms()],
            )
            .map_err(db)?;
        return Ok((
            mention_text(
                mention,
                if chinese {
                    "收到，当前步骤还在执行，完成后我直接按新要求修改。"
                } else {
                    "Got it — I will apply the change when the current step finishes."
                },
            ),
            None,
        ));
    }
    Ok((
        mention_text(
            mention,
            if chinese {
                "收到，我直接按新要求修改并重新开工。"
            } else {
                "Got it — applying the change now."
            },
        ),
        Some((item.plan.id.clone(), item.rev, next)),
    ))
}

fn is_modification_request(goal: &str) -> bool {
    let lower = goal.to_lowercase();
    [
        "再加",
        "新增",
        "增加",
        "追加",
        "补充",
        "改成",
        "改为",
        "修改",
        "调整",
        "保留",
        "不要动",
        "只改",
        "更新",
        "删掉",
        "删除",
        "去掉",
        "add another",
        "append",
        "modify",
        "change",
        "update",
        "keep the",
        "do not touch",
    ]
    .iter()
    .any(|word| goal.contains(word) || lower.contains(word))
}

fn plan_references_overlap(plan: &Plan, goal: &str) -> bool {
    let requested = path_like_words(goal);
    if requested.is_empty() {
        return false;
    }
    let mut existing = path_like_words(&plan.goal);
    existing.extend(path_like_words(&plan.criteria));
    for node in &plan.nodes {
        existing.extend(path_like_words(&node.title));
    }
    requested
        .iter()
        .any(|token| existing.iter().any(|item| item == token || item.contains(token) || token.contains(item)))
}

fn requests_quick_task(goal: &str) -> bool {
    let lower = goal.to_lowercase();
    goal.contains("短单")
        || goal.contains("插一项")
        || goal.contains("插单")
        || goal.contains("临时任务")
        || goal.contains("不要修改原任务")
        || goal.contains("不要修改主线")
        || goal.contains("不要重做主线")
        || lower.contains("side task")
        || lower.contains("quick task")
        || lower.contains("short task")
}

fn sanitize_node_title(title: &str) -> String {
    let trimmed = title.trim();
    let mut kept: Vec<&str> = Vec::new();
    for part in trimmed.split(['，', '；', ';', ',']) {
        let part = part.trim();
        if part.is_empty() {
            continue;
        }
        let lower = part.to_lowercase();
        let workflow = part.contains('@')
            || part.contains("完成后")
            || part.contains("汇报")
            || part.contains("回复")
            || part.contains("简短")
            || part.contains("不联网")
            || part.contains("不提交")
            || part.contains("不推送")
            || part.contains("不发外部")
            || lower.contains("reply")
            || lower.contains("report to");
        if workflow {
            break;
        }
        kept.push(part);
    }
    let result = kept.join("，");
    let result = result.trim().trim_end_matches(['。', '.']).trim();
    if result.is_empty() {
        trimmed.to_string()
    } else {
        result.to_string()
    }
}

fn stable_pick<'a>(seed: &str, options: &[&'a str]) -> &'a str {
    let mut hash: u64 = 1469598103934665603;
    for byte in seed.as_bytes() {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(1099511628211);
    }
    options[(hash as usize) % options.len()]
}

/// The leader dispatch chat contains only concise @assignee task lines.
/// Greetings, owner mentions, constraint paragraphs and review boilerplate are
/// dropped; constraints live in each node's work input/workbench.
fn ensure_assignment_lines(_lines: &mut Vec<String>, plan: &Plan, names: &[(String, String)], leader: &str) {
    let mut assignees: Vec<(String, String, String, usize)> = Vec::new();
    for node in &plan.nodes {
        if node.owner == leader {
            continue;
        }
        if let Some(existing) = assignees.iter_mut().find(|(id, _, _, _)| id == &node.owner) {
            existing.3 += 1;
            continue;
        }
        let name = names
            .iter()
            .find(|(id, _)| id == &node.owner)
            .map(|(_, name)| name.clone())
            .unwrap_or_else(|| node.owner.clone());
        assignees.push((node.owner.clone(), name, short_task(&node.title, 24), 1));
    }
    _lines.clear();
    if assignees.len() <= 3 {
        for (_, name, task, count) in assignees {
            let task = if count > 1 { format!("{} 等{}项", task, count) } else { task };
            _lines.push(clip_chars(&format!("@{} {}", name, task), 56));
        }
        return;
    }
    let mut groups: Vec<String> = Vec::new();
    let mut current = String::new();
    for (_, name, _, _) in &assignees {
        let token = format!("@{}", name);
        let candidate = if current.is_empty() {
            token.clone()
        } else {
            format!("{} {}", current, token)
        };
        if candidate.chars().count() > 56 && !current.is_empty() {
            groups.push(format!("{} 请按分工推进", current));
            current = token;
        } else {
            current = candidate;
        }
    }
    if !current.is_empty() {
        groups.push(format!("{} 请按分工推进", current));
    }
    for group in groups.into_iter().take(3) {
        _lines.push(clip_chars(&group, 72));
    }
}

fn ack_phrase(room: &str, turn: &str, employee: &str, chinese: bool) -> String {
    let seed = format!("{room}:{turn}:{employee}");
    let options = if chinese {
        ["收到", "好的", "收到，我来处理", "好的，我这就开始"]
    } else {
        ["Got it", "On it", "Okay, starting now", "Will do"]
    };
    stable_pick(&seed, &options).to_string()
}

fn reaction_emoji(message: &str, employee: &str) -> &'static str {
    let seed = format!("{message}:{employee}");
    stable_pick(&seed, &["👍", "👌", "✅", "🙌"])
}

impl CompanyStore {
    pub(in crate::core::company) fn fail_intake(
        &self,
        t: &Turn,
        error: &str,
    ) -> Result<(), String> {
        let tx = self.conn.unchecked_transaction().map_err(db)?;
        let Some(mut current) = self
            .get_turn(&t.id)?
            .filter(|x| x.reason == TurnReason::Leader && x.status == TurnStatus::Running)
        else {
            return Ok(());
        };
        current.status = TurnStatus::Failed;
        current.error = Some(error.to_owned());
        current.ended_at = Some(now_ms());
        self.update_turn(&current)?;
        let room = &current.room_id;
        let seq = self.next_seq(room)?;
        if self.trigger(room, &current.trigger_message_id)?.seq + 1 == seq {
            let notice = format!("规划未完成，没有派工：{error}");
            self.insert_message(&Message::new(room, seq, AuthorKind::System, None, &notice))?;
            self.touch_room(room, &notice.chars().take(40).collect::<String>(), true)?;
        }
        tx.commit().map_err(db)
    }
    fn intake_context(&self, t: &Turn) -> Result<(String, String, String), String> {
        let room = &t.room_id;
        let live = self.get_turn(&t.id)?.ok_or("Missing turn")?;
        let r = self.get_room(room)?.ok_or("Missing room")?;
        let team = r.team.as_ref().ok_or("Missing lead")?;
        if live.reason != TurnReason::Leader
            || live.status != TurnStatus::Running
            || live.room_id != *room
            || live.trigger_message_id != t.trigger_message_id
            || live.employee_id != team.leader
            || t.employee_id != team.leader
            || self.managed(&t.id)?
        {
            return Err("负责人或需求已变化，请重新发送".into());
        }
        let lead = self.manager(&team.leader)?;
        let model = lead
            .model_chain
            .first()
            .filter(|m| m.contains('/'))
            .ok_or("请先在员工名册为项目负责人配置模型链")?
            .clone();
        let (goal,scope):(String,String)=self.conn.query_row("SELECT goal,scope FROM group_intake WHERE room=?1 AND message=?2 AND generation=?3 AND route='leader' AND reply IS NULL",params![room,t.trigger_message_id,team.generation],|r|Ok((r.get(0)?,r.get(1)?))).map_err(db)?;
        let (current, people) = self.lead_scope(room)?;
        if current != scope {
            return Err("负责人或需求已变化，请重新发送".into());
        }
        // Historical text is excluded unless the owner explicitly shared an excerpt.
        let mut stmt = self
            .conn
            .prepare(
                "SELECT id,rev,state,json_extract(plan,'$.kind') FROM work_plans
             WHERE room_id=?1 AND state IN ('active','paused') ORDER BY created DESC,id LIMIT 32",
            )
            .map_err(db)?;
        let mut active = stmt
            .query_map([room], |row| {
                Ok(json!({
                    "id":row.get::<_,String>(0)?, "version":row.get::<_,i64>(1)?,
                    "state":row.get::<_,String>(2)?, "kind":row.get::<_,String>(3)?
                }))
            })
            .map_err(db)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(db)?;
        let question:Option<String>=self.conn.query_row("SELECT m.body FROM group_intake i JOIN messages m ON m.id=i.reply JOIN messages source ON source.room_id=m.room_id AND source.seq=m.seq+1 WHERE source.id=?1 AND i.room=?2 AND i.generation=?3 AND json_extract(i.card,'$.kind')='ask'",params![t.trigger_message_id,room,team.generation],|row|row.get(0)).optional().map_err(db)?;
        self.add_transfer_brief(&r,&lead,&mut active)?;
        let render=|active:&[Value]| json!({"request":goal,"previousQuestion":question,"manager":{"role":lead.role,"scope":lead.purpose,"style":lead.system_prompt.chars().take(1200).collect::<String>()},"people":people,"active":active}).to_string();
        let mut text=render(&active);
        if text.len()>24576 {
            // Optional context must never crowd out current instructions.
            for item in &mut active {if let Some(obj)=item.as_object_mut(){obj.remove("handover");}}
            text=render(&active);
        }
        if text.len() > 24576 {
            return Err("需求过长，请缩小范围".into());
        }
        Ok((goal, model, text))
    }
    fn publish_decision(&self, t: &Turn, input: &str, raw: &str) -> Result<(), String> {
        if raw.len() > 24576 {
            return Err("Invalid response size".into());
        }
        let d = parse_decision(raw)?;
        let mut lines = normalize_lines(&d.lines, 3, 72);
        if lines.is_empty() && matches!(d.intent.as_str(), "main" | "quick" | "revise") {
            lines.push("方案已生成，请核对后确认。".into());
        }
        let tx = self.conn.unchecked_transaction().map_err(db)?;
        let (goal, _, current) = self.intake_context(t)?;
        if current != input {
            return Err("需求已变化，请重新核对".into());
        }
        let room = &t.room_id;
        let chinese = goal.chars().any(|c| (c as u32) >= 0x4e00 && (c as u32) <= 0x9fff);
        let address = self
            .get_room(room)?
            .and_then(|r| r.team)
            .and_then(|team| team.address);
        let mention = owner_mention(address.as_deref(), chinese);
        if d.independent_review && !matches!(d.intent.as_str(), "main" | "quick") {
            return Err("Invalid review proposal".into());
        }
        let mut auto_plan: Option<Plan> = None;
        let mut direct_revise: Option<(String, i64, Plan)> = None;
        let mut card;
        let mut body;
        match d.intent.as_str() {
            "chat" | "ask" if d.nodes.is_empty() && d.target.is_empty() => {
                let conversation = d.intent == "chat";
                ensure_owner_mention(&mut lines, &mention);
                body = match super::super::communication::compose(&lines, 3, d.visual.clone(), conversation) {
                    Ok(body) => body,
                    Err(_) if conversation && d.visual.is_some() => {
                        // A malformed optional visual block must not lose the leader's reply.
                        super::super::communication::compose(&lines, 3, None, true)?
                    }
                    Err(error) => return Err(error),
                };
                card = json!({"kind":d.intent});
            }
            "revise" if d.nodes.is_empty() => {
                let target = if d.target.trim().is_empty() {
                    if let Some(item) = self.referencing_plan(room, &goal)? {
                        Some(item.plan.id)
                    } else {
                        self.plans(room)?
                            .into_iter()
                            .rev()
                            .find(|p| {
                                p.plan.kind == "main"
                                    && matches!(p.state.as_str(), "active" | "paused" | "accepted")
                            })
                            .map(|p| p.plan.id)
                    }
                } else {
                    Some(d.target.clone())
                };
                let id = target.ok_or("Task has changed")?;
                let item = self.plan_row(room, &id)?;
                if !matches!(item.state.as_str(), "paused" | "active" | "accepted") {
                    return Err("Task has changed".into());
                }
                let (ack, action) = revision_ack(self, room, &item, &goal, &mention, chinese)?;
                lines = vec![ack.clone()];
                body = ack;
                card = json!({"kind":"auto"});
                direct_revise = action;
            }
            "main" | "quick" if d.target.is_empty() => {
                let detected_revision = self.modification_target(room, &goal)?;
                if let Some(item) = detected_revision {
                    if !matches!(item.state.as_str(), "paused" | "active" | "accepted") {
                        return Err("Task has changed".into());
                    }
                    let (ack, action) = revision_ack(self, room, &item, &goal, &mention, chinese)?;
                    lines = vec![ack.clone()];
                    body = ack;
                    card = json!({"kind":"auto"});
                    direct_revise = action;
                } else {
                let quick = d.intent == "quick" || requests_quick_task(&goal);
                if d.intent == "main" && self.has_main(room)? && !quick {
                    body = mention_text(
                        &mention,
                        if chinese { "已有主线任务，要修改原任务还是插一项短单？" } else { "There is already a main task. Revise it or add a quick task?" },
                    );
                    card = json!({"kind":"ask"});
                } else {
                    let kind = if quick { "quick" } else { d.intent.as_str() };
                    let leader = self
                        .get_room(room)?
                        .and_then(|r| r.team)
                        .map(|team| team.leader)
                        .ok_or("请先核对群聊负责人")?;
                    let mut nodes = d.nodes;
                    for node in &mut nodes {
                        node.title = sanitize_node_title(&node.title);
                    }
                    let model_review = nodes.len() >= 2
                        && nodes.last().is_some_and(|last| {
                            last.after.len() == nodes.len() - 1
                                && (d.independent_review
                                    || last.title.contains("复核")
                                    || last.title.to_lowercase().contains("review"))
                        });
                    let original_reviewer_owner = if model_review {
                        nodes.last().map(|last| last.owner.clone())
                    } else {
                        None
                    };
                    if model_review {
                        if let Some(last) = nodes.last_mut() {
                            last.owner = leader.clone();
                            if !last.title.to_lowercase().contains("复核")
                                && !last.title.to_lowercase().contains("review")
                            {
                                last.title = "只读复核上游交付并给出通过/不通过结论".into();
                            }
                        }
                    } else {
                        let after = (0..nodes.len()).collect();
                        nodes.push(Node {
                            owner: leader.clone(),
                            title: "只读复核上游交付并给出通过/不通过结论".into(),
                            after,
                        });
                    }
                    let work_count = nodes.len().saturating_sub(1);
                    let mut delivery = d.delivery.clone();
                    if original_reviewer_owner.as_deref() == Some(delivery.as_str()) {
                        delivery = nodes.first().map(|n| n.owner.clone()).unwrap_or_default();
                    }
                    if !nodes[..work_count].iter().any(|n| n.owner == delivery) {
                        return Err("请选择参与执行的交付负责人".into());
                    }
                    let plan: Plan = serde_json::from_value(json!({
                        "id": Uuid::new_v4().to_string(),
                        "kind": kind,
                        "goal": goal,
                        "criteria": d.criteria,
                        "delivery_owner": delivery,
                        "independent_review": true,
                        "execution": {"rework_limit": 3},
                        "nodes": nodes
                    }))
                    .map_err(|_| "Invalid proposal")?;
                    self.validate_plan(room, &plan)?;
                    self.check_chat_reviewer(room, &plan)?;
                    // Joint requests are not permission to silently drop a named participant.
                    let source = self.trigger(room, &t.trigger_message_id)?;
                    if source.mentions.iter().any(|m| {
                        matches!(m, Mention::Employee { id, .. } if id != &t.employee_id && !plan.nodes.iter().any(|n| &n.owner == id))
                    }) {
                        return Err("请核对被点名的成员，本次没有派工".into());
                    }
                    let scope = self.lead_scope(room)?.0;
                    self.check_lead(room, &scope, &plan.nodes)?;
                    let names: Vec<(String, String)> = self
                        .list_employees()?
                        .into_iter()
                        .map(|e| (e.id, e.name))
                        .collect();
                    ensure_assignment_lines(&mut lines, &plan, &names, &leader);
                    body = super::super::communication::compose(&lines, 3, None, false)?;
                    card = json!({"kind":"auto"});
                    auto_plan = Some(plan);
                }
                }
            }
            _ => return Err("负责人未返回有效建议，没有派工".into()),
        }

        let mut msg = Message::new(
            room,
            self.next_seq(room)?,
            AuthorKind::Employee,
            Some(&t.employee_id),
            &body,
        );
        msg.turn_id = Some(t.id.clone());
        let mut done = t.clone();
        done.status = TurnStatus::Done;
        done.ended_at = Some(now_ms());
        done.duration_ms = done.started_at.map(|s| now_ms().saturating_sub(s));
        done.output = Some(body.clone());
        self.update_turn(&done)?;
        self.insert_message(&msg)?;
        self.touch_room(room, &body.chars().take(40).collect::<String>(), true)?;

        if let Some(plan) = auto_plan {
            let owners: Vec<String> = {
                let mut list = Vec::new();
                let leader = self
                    .get_room(room)?
                    .and_then(|r| r.team)
                    .map(|team| team.leader)
                    .unwrap_or_default();
                for node in &plan.nodes {
                    if node.owner != leader && !list.contains(&node.owner) {
                        list.push(node.owner.clone());
                    }
                }
                list
            };
            self.create_plan_auto(room, plan)?;
            if owners.len() <= 3 {
                for owner in &owners {
                    let phrase = ack_phrase(room, &t.id, owner, chinese);
                    let ack = Message::new(
                        room,
                        self.next_seq(room)?,
                        AuthorKind::Employee,
                        Some(owner),
                        &phrase,
                    );
                    self.insert_message(&ack)?;
                    self.touch_room(room, &phrase.chars().take(40).collect::<String>(), true)?;
                }
            } else {
                for owner in &owners {
                    let emoji = reaction_emoji(&msg.id, owner);
                    self.add_reaction(&msg.id, owner, emoji)?;
                }
                // Reactions create no message; keep the leader assignment as the room preview.
                self.touch_room(room, &body.chars().take(40).collect::<String>(), true)?;
            }
        }

        let scope = self.lead_scope(room)?.0;
        card["scope"] = json!(format!("chat:{}", msg.id));
        if tx
            .execute(
                "UPDATE group_intake SET reply=?1,card=?2,scope=?3 WHERE room=?4 AND message=?5 AND reply IS NULL",
                params![msg.id, card.to_string(), scope, room, t.trigger_message_id],
            )
            .map_err(db)?
            != 1
        {
            return Err("Duplicate proposal".into());
        }
        tx.commit().map_err(db)?;
        if let Some((id, rev, next)) = direct_revise {
            self.amend_plan(room, rev, next, false)?;
        }
        Ok(())
    }

    fn referencing_plan(&self, room: &str, goal: &str) -> Result<Option<BoardPlan>, String> {
        let mut stmt = self
            .conn
            .prepare(
                "SELECT id FROM work_plans WHERE room_id=?1 AND state IN ('active','paused','accepted') ORDER BY created DESC",
            )
            .map_err(db)?;
        let ids = stmt
            .query_map([room], |row| row.get::<_, String>(0))
            .map_err(db)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(db)?;
        for id in ids {
            let item = self.plan_row(room, &id)?;
            if plan_references_overlap(&item.plan, goal) {
                return Ok(Some(item));
            }
        }
        Ok(None)
    }

    fn modification_target(&self, room: &str, goal: &str) -> Result<Option<BoardPlan>, String> {
        if !is_modification_request(goal) {
            return Ok(None);
        }
        self.referencing_plan(room, goal)
    }

    fn has_main(&self, room: &str) -> Result<bool, String> {
        self.conn.query_row("SELECT EXISTS(SELECT 1 FROM work_plans WHERE room_id=?1 AND state IN ('active','paused') AND json_extract(plan,'$.kind')='main')",[room],|r|r.get(0)).map_err(db)
    }
    pub(in crate::core::company) fn intake_card(
        &self,
        room: &str,
        reply: &str,
    ) -> Result<Option<Value>, String> {
        let row: Option<(String, String)> = self
            .conn
            .query_row(
                "SELECT card,scope FROM group_intake WHERE reply=?1 AND room=?2 AND card IS NOT NULL",
                params![reply, room],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
            .map_err(db)?;
        let Some((raw, scope)) = row else {
            return Ok(None);
        };
        let mut card: Value = serde_json::from_str(&raw).map_err(|_| "Bad proposal")?;
        if !matches!(card["kind"].as_str(), Some("plan" | "revise")) {
            return Ok(None);
        }
        if !self.lead_scope(room).is_ok_and(|(key, _)| key == scope) {
            card["stale"] = json!(true)
        }
        Ok(Some(card))
    }
    fn current_card(&self, room: &str, token: &str) -> Result<Value, String> {
        let id = token.strip_prefix("chat:").ok_or("Invalid proposal")?;
        self.intake_card(room, id)?
            .filter(|c| c["stale"] != true && c["scope"] == token)
            .ok_or_else(|| "群聊或成员状态已变化，请重新规划".into())
    }
    fn check_chat_reviewer(&self,room:&str,plan:&Plan)->Result<(),String>{
        if plan.independent_review {
            let reviewer = plan.nodes.last().ok_or("Missing reviewer")?;
            let leader_review = self
                .get_room(room)?
                .and_then(|r| r.team)
                .is_some_and(|team| team.leader == reviewer.owner);
            if leader_review {
                let lead = self.manager(&reviewer.owner)?;
                if !lead.model_chain.first().is_some_and(|key| key.contains('/')) {
                    return Err("请先在员工名册为项目负责人配置模型链".into());
                }
            } else if !self.lead_scope(room)?.1.iter().any(|e|e["owner"]==reviewer.owner && e["canReview"]==true) {
                return Err("请先为独立复核人配置模型".into());
            }
        }
        Ok(())
    }
    pub(super) fn consume_proposal(&self, room: &str, token: &str, p: &Plan) -> Result<(), String> {
        let card = self.current_card(room, token)?;
        if card["kind"] != "plan"
            || card["plan"]["id"] != p.id
            || card["plan"]["kind"] != p.kind
            || (card["plan"]["independent_review"] == true && !p.independent_review)
            || p.delivery_owner.is_none()
        {
            return Err("Invalid proposal identity".into());
        }
        let scope = self.lead_scope(room)?.0;
        self.check_lead(room, &scope, &p.nodes)?;
        self.check_chat_reviewer(room,p)?;
        let n=self.conn.execute("UPDATE group_intake SET card=json_set(card,'$.kind','approved') WHERE room=?1 AND reply=?2 AND json_extract(card,'$.kind')='plan'",params![room,&token[5..]]).map_err(db)?;
        if n != 1 {
            return Err("Duplicate approval".into());
        }
        Ok(())
    }
    pub(super) fn check_chat_plan(
        &self,
        room: &str,
        token: &str,
        plan: &Plan,
    ) -> Result<(), String> {
        if plan.kind == "main" && self.has_main(room)? {
            return Err("已有主线任务，请先核对任务面板".into());
        }
        self.current_card(room, token)?;
        Ok(())
    }
}
impl CompanyService {
    pub(in crate::core::company) async fn coordinate_group(
        self: &Arc<Self>,
        host: &PiHostManager,
        t: &Turn,
    ) -> Result<(), String> {
        let (_, model, text) = self.lock().intake_context(t)?;
        let response = self.metered_call(host, &t.room_id, Some(t), &t.employee_id, "intake",
                json!({"cmd":"company_group_intake","text":text,"model":model}),
                Duration::from_secs(45),
            )
            .await?;
        self.lock().publish_decision(
            t,
            &text,
            response["text"]
                .as_str()
                .ok_or("负责人未返回有效建议，没有派工")?,
        )?;
        self.emit(json!({"kind":"messages","roomId":t.room_id}));
        self.pump(t.room_id.clone());
        Ok(())
    }
    pub fn discard_proposal(&self, room: &str, token: &str) -> Result<(), String> {
        {
            let store = self.lock();
            let tx = store.conn.unchecked_transaction().map_err(db)?;
            store.current_card(room, token)?;
            let changed = tx
                .execute(
                    "UPDATE group_intake SET card=NULL WHERE room=?1 AND reply=?2",
                    params![room, &token[5..]],
                )
                .map_err(db)?;
            if changed != 1 {
                return Err("此建议已失效".into());
            }
            tx.commit().map_err(db)?;
        }
        self.emit(json!({"kind":"messages","roomId":room}));
        Ok(())
    }
    pub async fn revise_from_chat(
        self: &Arc<Self>,
        room: &str,
        token: &str,
        rev: i64,
        plan: Plan,
        interrupt: bool,
    ) -> Result<(), String> {
        let old = {
            let s = self.lock();
            let c = s.current_card(room, token)?;
            if c["kind"] != "revise" || c["id"] != plan.id || c["rev"] != rev {
                return Err("Task changed".into());
            }
            if !interrupt {
                self.ensure_not_draining(&s, room, &plan.id)?;
            }
            s.amend_plan(room, rev, plan, interrupt)?
        };
        self.emit(json!({"kind":"messages","roomId":room}));
        for t in old {
            self.abort_replaced_attempt(&t).await;
        }
        if !interrupt {
            self.pump(room.to_owned());
        }
        Ok(())
    }
}
