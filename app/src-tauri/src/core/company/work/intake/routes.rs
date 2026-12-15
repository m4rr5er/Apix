use super::*;
use crate::core::company::{recipients::Recipient, service::SendOutcome};

impl CompanyStore {
    pub(in crate::core::company) fn previous_send(
        &self,
        room: &str,
        key: &str,
        digest: &str,
    ) -> Result<Option<SendOutcome>, String> {
        let prior: Option<String> = self
            .conn
            .query_row(
                "SELECT fingerprint FROM group_intake WHERE message=?1 AND room=?2",
                params![key, room],
                |r| r.get(0),
            )
            .optional()
            .map_err(db)?;
        if let Some(old) = prior {
            if old != digest {
                return Err("Message ID collision".into());
            }
            return Ok(Some(SendOutcome {
                message: self.trigger(room, key)?,
                turn_ids: self
                    .list_chain(key)?
                    .into_iter()
                    .filter(|t| t.trigger_message_id == key)
                    .map(|t| t.id)
                    .collect(),
            }));
        }
        Ok(None)
    }
    fn local_reply(&self, room: &str, body: &str) -> Result<(), String> {
        self.insert_message(&Message::new(
            room,
            self.next_seq(room)?,
            AuthorKind::System,
            None,
            body,
        ))?;
        self.touch_room(room, &body.chars().take(40).collect::<String>(), false)
    }
    fn control_request(
        &self,
        room: &str,
        text: &str,
        aborts: &mut Vec<Turn>,
    ) -> Result<bool, String> {
        let normalized = text
            .trim()
            .trim_end_matches(['。', '！', '?', '？', '!', '.'])
            .to_lowercase();
        let action = match normalized.as_str() {
            "进度"
            | "问进度"
            | "现在进度怎么样"
            | "进度怎么样"
            | "查进度"
            | "查看进度"
            | "目前进度"
            | "现在怎么样了"
            | "status"
            | "progress"
            | "how is it going"
            | "how's it going" => "status",
            "暂停" | "暂停任务" | "暂停主线" | "pause" | "pause task" => "pause",
            "停止" | "停下" | "停止任务" | "停止主线" | "取消任务" | "stop" | "stop task"
            | "cancel task" => "cancel",
            "取消规划" | "放弃方案" | "暂不执行" | "取消" | "cancel proposal" | "cancel" => {
                "discard"
            }
            _ => return Ok(false),
        };
        if action == "discard" {
            self.conn.execute("UPDATE group_intake SET card=NULL WHERE room=?1 AND json_extract(card,'$.kind') IN ('plan','revise','ask')",[room]).map_err(db)?;
            self.conn.execute("UPDATE turns SET status='aborted',ended_at=?2 WHERE room_id=?1 AND reason='leader' AND status IN ('queued','running')",params![room,now_ms()]).map_err(db)?;
            self.local_reply(room, "已取消本群待确认的规划，不影响已批准任务。")?;
            return Ok(true);
        }
        let mut stmt=self.conn.prepare("SELECT id,rev,state,substr(json_extract(plan,'$.goal'),1,80),json_array_length(plan,'$.nodes'),(SELECT count(*) FROM work_nodes n JOIN turns t ON t.id=n.turn_id WHERE n.plan_id=p.id AND t.status='done') FROM work_plans p WHERE room_id=?1 AND state IN ('active','paused') AND (?2=0 OR json_extract(plan,'$.kind')='main') ORDER BY created LIMIT 32").map_err(db)?;
        let plans = stmt
            .query_map(params![room, normalized.ends_with("主线")], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, i64>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, usize>(4)?,
                    r.get::<_, usize>(5)?,
                ))
            })
            .map_err(db)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(db)?;
        if action == "status" {
            let active = self.active_turns(room)?;
            let running = active
                .iter()
                .filter(|t| t.status == TurnStatus::Running)
                .count();
            let mut lines = vec![format!(
                "未完成任务 {} 项 · 运行 {} · 排队 {}",
                plans.len(),
                running,
                active.len() - running
            )];
            for (_, rev, state, goal, total, done) in plans.iter().take(3) {
                lines.push(format!(
                    "{goal} · v{rev} · {} · 已回复 {done}/{total}",
                    if state == "paused" {
                        "已暂停"
                    } else {
                        "待验收或执行中"
                    }
                ))
            }
            self.local_reply(room, &lines.join("\n"))?;
        } else if plans.len() == 1 {
            let (id, rev, _, _, _, _) = &plans[0];
            self.apply_control(room, id, *rev, action)?;
            if action == "cancel" {
                for mut turn in self
                    .active_turns(room)?
                    .into_iter()
                    .filter(|t| t.chain_id == *id)
                {
                    turn.status = TurnStatus::Aborted;
                    turn.ended_at = Some(now_ms());
                    self.update_turn(&turn)?;
                    aborts.push(turn)
                }
            }
            self.local_reply(
                room,
                if action == "pause" {
                    "已暂停新派工，在途操作仍可能完成。"
                } else {
                    "已请求停止任务，请核对已发出的操作。"
                },
            )?;
        } else if plans.is_empty() && action == "cancel" && !normalized.ends_with("主线") {
            let active = self.active_turns(room)?;
            if active.iter().any(|t| t.reason != TurnReason::Leader) {
                self.local_reply(room, "请在工作台选择要停止的回合。")?;
            } else {
                self.conn.execute("UPDATE turns SET status='aborted',ended_at=?2 WHERE room_id=?1 AND reason='leader' AND status IN ('queued','running')",params![room,now_ms()]).map_err(db)?;
                self.local_reply(room, "没有可停止的执行任务，未确认的规划已撤销。")?;
            }
        } else {
            self.local_reply(room, "请在工作台选择要操作的任务，未变更任何任务。")?;
        }
        Ok(true)
    }
    pub(in crate::core::company) fn group_route(
        &self,
        r: &Room,
        msg: &Message,
        digest: &str,
        aborts: &mut Vec<Turn>,
    ) -> Result<Vec<Recipient>, String> {
        let team = r.team.as_ref().ok_or("请先核对群聊负责人")?;
        let mut goal = msg.body.clone();
        let mut scope = String::new();
        let mut recipients = vec![];
        let mut route = "control";
        if let Some(reader) = &msg.image_reader {
            route = "image";
            recipients.push(Recipient {
                employee_id: reader.clone(),
                reason: TurnReason::Mention,
            });
        } else if let [Mention::Employee { id, .. }] = msg.mentions.as_slice() {
            if id != &team.leader {
                if !r.employee_ids.contains(id)
                    || !self
                        .get_employee(id)?
                        .is_some_and(|e| e.executor() && e.status != EmployeeStatus::Paused)
                {
                    return Err("指定员工不可用".into());
                }
                route = "direct";
                recipients.push(Recipient {
                    employee_id: id.clone(),
                    reason: TurnReason::Mention,
                });
            } else {
                route = "leader";
            }
        } else if !self.control_request(&r.id, &msg.body, aborts)? {
            route = "leader";
        }
        // A later owner message supersedes an unfinished planning turn. Never
        // let its eventual failure append a system row after the newer input.
        if route == "leader" {
            let prior:Option<(String,String)>=self.conn.query_row("SELECT i.goal,m.body FROM group_intake i JOIN messages m ON m.id=i.reply WHERE i.room=?1 AND i.generation=?2 AND m.seq=?3 AND json_extract(i.card,'$.kind')='ask'",params![r.id,team.generation,msg.seq-1],|row|Ok((row.get(0)?,row.get(1)?))).optional().map_err(db)?;
            if let Some((request, _question)) = prior {
                // Only owner-authored input belongs in the execution goal.
                goal = format!("{request}\n{}", msg.body)
            } else {
                let earlier:Option<String>=self.conn.query_row("SELECT i.goal FROM group_intake i JOIN messages m ON m.id=i.message JOIN turns t ON t.trigger_message_id=i.message WHERE i.room=?1 AND i.generation=?2 AND m.seq=?3 AND t.reason='leader' AND t.status IN ('running','queued')",params![r.id,team.generation,msg.seq-1],|row|row.get(0)).optional().map_err(db)?;
                if let Some(request) = earlier {
                    goal = format!("{request}\n{}", msg.body);
                }
            }
            if !short(&goal, 4096) {
                return Err("需求过长，请缩小范围".into());
            }
            let leader = self.manager(&team.leader)?;
            if !leader
                .model_chain
                .first()
                .is_some_and(|key| key.contains('/'))
            {
                return Err("请先在员工名册为项目负责人配置模型链".into());
            }
            scope = self.lead_scope(&r.id)?.0;
            recipients.push(Recipient {
                employee_id: leader.id,
                reason: TurnReason::Leader,
            });
        }
        self.conn.execute("UPDATE turns SET status='aborted',ended_at=?2,error='Superseded by newer input' WHERE room_id=?1 AND reason='leader' AND status IN ('queued','running')",params![r.id,now_ms()]).map_err(db)?;
        self.conn.execute("INSERT INTO group_intake(message,room,route,fingerprint,generation,scope,goal) VALUES(?1,?2,?3,?4,?5,?6,?7)",params![msg.id,r.id,route,digest,team.generation,scope,if route=="leader"{&goal}else{""}]).map_err(db)?;
        Ok(recipients)
    }
}
