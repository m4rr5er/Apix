use super::*;
fn fixture() -> CompanyStore {
    let s = crate::core::company::work_tests::fixture();
    s.ensure_leader().unwrap();
    let mut lead = s.manager(LEADER_ID).unwrap();
    lead.model_chain = vec!["fixture/lead".into()];
    s.upsert_employee(&lead).unwrap();
    s.conn
        .execute(
            "INSERT INTO room_teams(room,leader) VALUES('r',?1)",
            [LEADER_ID],
        )
        .unwrap();
    s
}
#[tokio::test(flavor = "current_thread")]
async fn sending_uses_one_durable_route_and_checks_the_current_audience() {
    let dir = tempfile::tempdir().unwrap();
    let svc = CompanyService::new(
        fixture(),
        dir.path().join("mem"),
        dir.path().join("work"),
        None,
        None,
        true,
    );
    let scope = svc.get_room("r").unwrap().audience();
    let send = |text: &'static str, op: String| {
        svc.send_once("r", text, None, None, Some(scope.clone()), Some(op))
    };
    let id = Uuid::new_v4().to_string();
    let out = send("report", id.clone()).await.unwrap();
    assert_eq!(out.turn_ids.len(), 1);
    let turn = svc.lock().get_turn(&out.turn_ids[0]).unwrap().unwrap();
    assert_eq!(turn.status, TurnStatus::Running);
    assert_eq!(turn.reason, TurnReason::Leader);
    assert_eq!(
        send("report", id.clone()).await.unwrap().turn_ids,
        out.turn_ids
    );
    assert!(send("different", id).await.is_err());
    let old = svc.lock().intake_context(&turn).unwrap().2;
    let follow = send("add export", Uuid::new_v4().to_string())
        .await
        .unwrap();
    assert_eq!(follow.turn_ids.len(), 1);
    assert_eq!(
        svc.lock().get_turn(&turn.id).unwrap().unwrap().status,
        TurnStatus::Aborted
    );
    let mut latest = svc.lock().get_turn(&follow.turn_ids[0]).unwrap().unwrap();
    assert_eq!(latest.status, TurnStatus::Queued);
    latest.status = TurnStatus::Running;
    svc.lock().update_turn(&latest).unwrap();
    assert!(svc
        .lock()
        .publish_decision(&turn, &old, &plan("main").to_string())
        .is_err());
    assert_eq!(svc.list_messages("r", None, 10).unwrap().len(), 2);
    svc.lock().fail_intake(&turn, "late error").unwrap();
    let (merged, _, fresh) = svc.lock().intake_context(&latest).unwrap();
    assert_eq!(merged, "report\nadd export");
    svc.lock()
        .publish_decision(&latest, &fresh, &plan("main").to_string())
        .unwrap();
    let leader_msg = svc
        .list_messages("r", None, 20)
        .unwrap()
        .into_iter()
        .find(|m| m.turn_id.as_deref() == Some(latest.id.as_str()))
        .unwrap();
    assert!(leader_msg.body.contains("@chen") && leader_msg.body.contains("@xu"));
    assert!(svc.lock().intake_card("r", &leader_msg.id).unwrap().is_none());
    assert_eq!(svc.work_plans("r").unwrap().len(), 1);
    svc.lock()
        .conn
        .execute("UPDATE room_teams SET generation=2", [])
        .unwrap();
    assert!(send("stale", Uuid::new_v4().to_string()).await.is_err());
    assert_eq!(svc.work_plans("r").unwrap().len(), 1);
}
#[test]
fn one_direct_recipient_but_no_fanout_for_joint_mentions_or_broadcast() {
    let s = fixture();
    let room = s.get_room("r").unwrap().unwrap();
    for (text, target) in [
        ("@chen Hi", "chen"),
        ("@chen @xu report", LEADER_ID),
        ("@所有人 report", LEADER_ID),
        ("普通需求", LEADER_ID),
    ] {
        let mut msg = Message::new("r", s.next_seq("r").unwrap(), AuthorKind::Owner, None, text);
        msg.mentions = crate::core::company::mentions::parse_mentions(
            text,
            &[("chen".into(), "chen".into()), ("xu".into(), "xu".into())],
        );
        s.insert_message(&msg).unwrap();
        let recipients = s.group_route(&room, &msg, "test", &mut vec![]).unwrap();
        assert_eq!(recipients.len(), 1);
        assert_eq!(recipients[0].employee_id, target);
    }
}
#[test]
fn controls_are_local_and_ambiguous_stops_do_not_pick_a_task() {
    let s = fixture();
    let room = s.get_room("r").unwrap().unwrap();
    for kind in ["main", "quick"] {
        let t = request(&s, "report");
        let _m = reply(&s, &t, plan(kind));
    }
    assert_eq!(s.plans("r").unwrap().len(), 2);
    let control = |text: &str| {
        let m = Message::new("r", s.next_seq("r").unwrap(), AuthorKind::Owner, None, text);
        s.insert_message(&m).unwrap();
        assert!(s
            .group_route(&room, &m, "fixture", &mut vec![])
            .unwrap()
            .is_empty());
    };
    control("现在进度怎么样？");
    control("停止");
    assert!(s.plans("r").unwrap().iter().all(|p| p.state == "active"));
    control("暂停主线");
    control("停止主线");
    let plans = s.plans("r").unwrap();
    assert!(plans
        .iter()
        .any(|p| p.plan.kind == "main" && p.state == "cancelled"));
    assert!(plans
        .iter()
        .any(|p| p.plan.kind == "quick" && p.state == "active"));
}
#[test]
fn missing_leader_model_blocks_group_intake_before_dispatch() {
    let s = fixture();
    let mut lead = s.manager(LEADER_ID).unwrap();
    lead.model_chain.clear();
    s.upsert_employee(&lead).unwrap();
    let m = Message::new("r", s.next_seq("r").unwrap(), AuthorKind::Owner, None, "do it");
    s.insert_message(&m).unwrap();
    assert!(s
        .group_route(&s.get_room("r").unwrap().unwrap(), &m, "test", &mut vec![])
        .is_err());
    assert!(s.plans("r").unwrap().is_empty());
}
#[test]
fn incoming_manager_receives_only_the_approved_current_goal_excerpt() {
    use crate::core::company::team::TeamAction;
    for change in ["approved","declined","membership","revision","profile","roundtrip","project","address"] {
        let s=fixture();
        let mut specialist=s.manager(LEADER_ID).unwrap();
        specialist.id="other-manager".into();
        specialist.staff_kind=StaffKind::ProjectLeader;
        specialist.builtin=false;
        specialist.name="Incoming".into();
        s.upsert_employee(&specialist).unwrap();
        s.conn.execute("INSERT INTO leader_cards VALUES('m','source','dm','v','{}','created','other-manager')",[]).unwrap();
        s.conn.execute("UPDATE room_teams SET leader='other-manager'",[]).unwrap();
        let goal=format!("Offline report {}hidden-tail","r".repeat(160));
        let p:Plan=serde_json::from_value(json!({"id":"report","kind":"main","goal":goal,"criteria":"hidden-criteria","nodes":[{"owner":"chen","title":"hidden-step","after":[]}]})).unwrap();
        s.create_plan("r",p).unwrap();
        s.control_plan("r","report",1,"pause").unwrap();
        let preview=s.team_action("r",TeamAction::Preview{next:LEADER_ID.into()}).unwrap();
        assert_eq!(preview["summary"]["canShare"],true);
        s.team_action("r",TeamAction::Transfer{next:LEADER_ID.into(),scope:preview["scope"].as_str().unwrap().into(),share:change!="declined"}).unwrap();
        assert!(s.dispatchable("r").unwrap().is_empty());
        match change {
            "membership"=>s.conn.execute_batch(r#"UPDATE rooms SET employee_ids='["chen","lin"]';UPDATE rooms SET employee_ids='["chen","xu"]';"#).unwrap(),
            "revision"=>{s.conn.execute("UPDATE work_plans SET rev=2",[]).unwrap();},
            "profile"=>{let mut e=s.manager(LEADER_ID).unwrap();e.model_chain=vec!["fixture/second".into()];s.upsert_employee(&e).unwrap();},
            "roundtrip"=>{let e=s.manager(LEADER_ID).unwrap();let mut changed=e.clone();changed.model_chain=vec!["fixture/second".into()];s.upsert_employee(&changed).unwrap();s.upsert_employee(&e).unwrap();},
            "project"=>{s.project_access("p",false).unwrap();s.project_access("p",true).unwrap();},
            "address"=>{s.team_action("r",TeamAction::Address{revision:1,value:"Sam".into()}).unwrap();},
            _=>{}
        }
        let t=request(&s,"What did we agree on?");
        let (_,_,input)=s.intake_context(&t).unwrap();
        assert_eq!(input.contains("Offline report"),matches!(change,"approved"|"address"),"{change}");
        assert!(!input.contains("hidden-") && !input.contains("other-manager"));
        if change=="approved" {
            let v:Value=serde_json::from_str(&input).unwrap();
            assert_eq!(v["active"][0]["handover"]["truncated"],true);
            s.conn.execute("DELETE FROM team_briefs",[]).unwrap();
            assert!(s.publish_decision(&t,&input,&plan("quick").to_string()).is_err());
        }
    }
}
fn request(s: &CompanyStore, text: &str) -> Turn {
    let room = s.get_room("r").unwrap().unwrap();
    let msg = Message::new("r", s.next_seq("r").unwrap(), AuthorKind::Owner, None, text);
    s.insert_message(&msg).unwrap();
    let targets = s.group_route(&room, &msg, "fixture", &mut vec![]).unwrap();
    assert_eq!(targets.len(), 1);
    assert_eq!(targets[0].employee_id, LEADER_ID);
    let t:Turn=serde_json::from_value(json!({"id":Uuid::new_v4().to_string(),"room_id":"r","chain_id":msg.id,"trigger_message_id":msg.id,"employee_id":LEADER_ID,"reason":"leader","depth":0,"status":"running","tool_count":0,"created_at":1})).unwrap();
    s.insert_turn(&t).unwrap();
    t
}
fn reply(s: &CompanyStore, t: &Turn, v: Value) -> Message {
    let (_, model, text) = s.intake_context(t).unwrap();
    assert_eq!(model, "fixture/lead");
    s.publish_decision(t, &text, &v.to_string()).unwrap();
    s.list_messages("r", None, 30)
        .unwrap()
        .into_iter()
        .find(|m| m.turn_id.as_deref() == Some(t.id.as_str()))
        .unwrap()
}
fn plan(kind: &str) -> Value {
    json!({"intent":kind,"lines":["我建议分两步。"],"criteria":"offline preview","delivery":"chen","nodes":[{"owner":"chen","title":"prepare","after":[]},{"owner":"xu","title":"verify","after":[0]}]})
}
#[test]
fn overlong_or_extra_leader_lines_are_normalized_instead_of_aborting_planning() {
    let s = fixture();
    let t = request(&s, "offline report");
    let mut d = plan("main");
    d["lines"] = json!([
        format!("@chen {}", "长".repeat(240)),
        "@xu 第一段\n第二段\n第三段",
        "",
        "@xu 多出来的第四行应被裁掉"
    ]);
    let msg = reply(&s, &t, d);
    let parts: Vec<&str> = msg.body.split("\n\n").filter(|line| !line.trim().is_empty()).collect();
    assert!(parts.iter().all(|line| line.chars().count() <= 72));
    assert_eq!(parts, vec!["@chen prepare", "@xu verify"]);
    assert!(!msg.body.contains("我建议分两步") && !msg.body.contains("多出来"));
    assert_eq!(s.plans("r").unwrap().len(), 1);
    let fenced = "```json\n{\"intent\":\"chat\",\"lines\":[\"ok\"]}\n```";
    let parsed = parse_decision(fenced).unwrap();
    assert_eq!(parsed.intent, "chat");
}

#[test]
fn reply_image_is_bound_to_the_trigger_room_and_reader() {
    let s = fixture();
    let t = request(&s, "view");
    let msg = reply(&s, &t, json!({"intent":"chat","lines":["Example."]}));
    let last = || s.list_messages("r", None, 1).unwrap().pop().unwrap();
    assert_eq!(last().id, msg.id);
    assert!(last().reply_picture.is_none());
    s.conn.execute("INSERT INTO room_images(message_id,room_id,employee_id,png) VALUES(?1,'r','chen',X'00')",[&t.trigger_message_id]).unwrap();
    assert!(last().reply_picture.is_none());
    s.conn
        .execute(
            "UPDATE room_images SET employee_id=?1,room_id='other'",
            [LEADER_ID],
        )
        .unwrap();
    assert!(last().reply_picture.is_none());
    s.conn
        .execute("UPDATE room_images SET room_id='r'", [])
        .unwrap();
    assert_eq!(last().reply_picture, Some(t.trigger_message_id));
}
fn add_member(s: &CompanyStore, id: &str) {
    let e: Employee = serde_json::from_value(json!({
        "id": id, "name": id, "role": "test", "purpose": "test", "model_chain": [],
        "status": "idle", "task": "", "system_prompt": "", "skills": [], "builtin": false
    }))
    .unwrap();
    s.upsert_employee(&e).unwrap();
    let room = s.get_room("r").unwrap().unwrap();
    let mut ids = room.employee_ids;
    ids.push(id.to_string());
    s.conn
        .execute(
            "UPDATE rooms SET employee_ids=?1 WHERE id='r'",
            [serde_json::to_string(&ids).unwrap()],
        )
        .unwrap();
}

#[test]
fn direct_dispatch_mentions_assignees_and_small_teams_acknowledge() {
    let s = fixture();
    let t = request(&s, "offline report");
    let msg = reply(&s, &t, plan("main"));
    assert!(!msg.body.contains("@Boss") && !msg.body.contains("Boss,"), "{}", msg.body);
    assert_eq!(msg.body, "@chen prepare\n\n@xu verify");
    assert!(s.intake_card("r", &msg.id).unwrap().is_none());
    assert_eq!(s.plans("r").unwrap().len(), 1);
    let employee_messages: Vec<Message> = s
        .list_messages("r", None, 20)
        .unwrap()
        .into_iter()
        .filter(|m| m.author_kind == AuthorKind::Employee)
        .collect();
    // leader assignment + one short acknowledgement per assigned employee
    assert_eq!(employee_messages.len(), 3);
    let acks: Vec<&Message> = employee_messages.iter().filter(|m| m.id != msg.id).collect();
    assert_eq!(acks.len(), 2);
    for ack in acks {
        assert!(ack.turn_id.is_none());
        assert!(!ack.body.trim().is_empty());
        assert!(!ack.body.contains('\n'));
        assert!(ack.body.chars().count() <= 24);
    }
}

#[test]
fn large_teams_use_emoji_reactions_instead_of_acknowledgement_replies() {
    let s = fixture();
    add_member(&s, "lin");
    add_member(&s, "mei");
    let t = request(&s, "four person task");
    let mut d = plan("main");
    d["nodes"] = json!([
        {"owner":"chen","title":"collect","after":[]},
        {"owner":"xu","title":"verify","after":[]},
        {"owner":"lin","title":"write","after":[]},
        {"owner":"mei","title":"archive","after":[]}
    ]);
    let msg = reply(&s, &t, d);
    for name in ["chen", "xu", "lin", "mei"] {
        assert!(msg.body.contains(&format!("@{}", name)), "{}", msg.body);
    }
    assert_eq!(s.plans("r").unwrap().len(), 1);
    let messages = s.list_messages("r", None, 20).unwrap();
    let employee_messages: Vec<&Message> = messages
        .iter()
        .filter(|m| m.author_kind == AuthorKind::Employee)
        .collect();
    assert_eq!(employee_messages.len(), 1, "large teams react instead of replying");
    let leader = messages.iter().find(|m| m.id == msg.id).unwrap();
    let reactors: Vec<&str> = leader
        .reactions
        .iter()
        .map(|r| r.employee_id.as_str())
        .collect();
    assert_eq!(reactors, vec!["chen", "xu", "lin", "mei"]);
    assert!(leader.reactions.iter().all(|r| !r.emoji.is_empty()));
}

#[test]
fn group_visual_is_one_read_only_reply_not_a_handoff() {
    let s = fixture();
    let t = request(&s, "compare formats");
    let table = "| Item | Owner |\n|--|--|\n| HTML | @chen |";
    let v = json!({"intent":"chat","lines":["Here it is.","Which one?"],"visual":{"after":1,"markdown":table}});
    let m = reply(&s, &t, v);
    assert_eq!(m.body, format!("@Boss Here it is.\n\n{table}\n\nWhich one?"));
    assert!(m.mentions.is_empty());
    assert!(s.intake_card("r", &m.id).unwrap().is_none());
    assert!(s.active_turns("r").unwrap().is_empty());
    assert!(s.plans("r").unwrap().is_empty());
}
#[test]
fn group_clarifies_before_one_approved_dispatch() {
    let s = fixture();
    let t = request(&s, "offline report");
    let asked = reply(&s, &t, json!({"intent":"ask","lines":["format?"]}));
    assert_eq!(asked.body, "@Boss format?");
    let t = request(&s, "HTML");
    assert_eq!(s.intake_context(&t).unwrap().0, "offline report\nHTML");
    let msg = reply(&s, &t, plan("main"));
    assert!(s.intake_card("r", &msg.id).unwrap().is_none());
    assert_eq!(s.plans("r").unwrap().len(), 1);
    let pending = s.active_turns("r").unwrap();
    assert_eq!(pending.len(), 1);
    assert_eq!(pending[0].employee_id, "chen");
    assert_eq!(
        s.list_messages("r", None, 20)
            .unwrap()
            .iter()
            .filter(|m| m.author_kind == AuthorKind::Owner)
            .count(),
        2
    );
}
#[test]
fn cancelled_or_replaced_requests_reject_late_results() {
    let s = fixture();
    let t = request(&s, "report");
    let (_, _, input) = s.intake_context(&t).unwrap();
    let r = s.get_room("r").unwrap().unwrap();
    let m = Message::new("r", 2, AuthorKind::Owner, None, "取消规划");
    s.insert_message(&m).unwrap();
    assert!(s
        .group_route(&r, &m, "cancel", &mut vec![])
        .unwrap()
        .is_empty());
    assert!(s
        .publish_decision(&t, &input, &plan("main").to_string())
        .is_err());
    assert!(s.active_turns("r").unwrap().is_empty());
    let t = request(&s, "hello");
    let m = reply(&s, &t, json!({"intent":"chat","lines":["@chen Hi"]}));
    assert!(s.intake_card("r", &m.id).unwrap().is_none());
    assert!(s.active_turns("r").unwrap().is_empty());
}
#[test]
fn direct_dispatch_is_idempotent_and_leaves_no_confirm_card() {
    let s = fixture();
    let t = request(&s, "report");
    let (_, _, input) = s.intake_context(&t).unwrap();
    let msg = reply(&s, &t, plan("quick"));
    assert!(s.intake_card("r", &msg.id).unwrap().is_none());
    assert_eq!(s.plans("r").unwrap().len(), 1);
    assert!(s.publish_decision(&t, &input, &plan("quick").to_string()).is_err());
    assert_eq!(s.plans("r").unwrap().len(), 1);
}
#[tokio::test(flavor = "current_thread")]
async fn explicit_revision_applies_directly_without_a_confirmation_card() {
    let s = fixture();
    let t = request(&s, "offline report");
    let _m = reply(&s, &t, plan("main"));
    let original = s.plans("r").unwrap().remove(0).plan;
    let id = original.id.clone();
    let turn = request(&s, "change to PDF");
    let message = reply(
        &s,
        &turn,
        json!({"intent":"revise","lines":["请核对修改。"],"target":id}),
    );
    assert!(s.intake_card("r", &message.id).unwrap().is_none(), "revision must not leave a confirmation card");
    assert!(message.body.starts_with("@Boss ") || message.body.starts_with("@老板 "), "{}", message.body);
    assert!(!message.body.contains("确认") && !message.body.contains('?') && !message.body.contains('？'), "{}", message.body);
    let plans = s.plans("r").unwrap();
    assert_eq!(plans.len(), 1);
    assert_eq!(plans[0].rev, 2);
    assert!(plans[0].plan.goal.contains("change to PDF"));
    assert!(plans[0].plan.criteria.contains("change to PDF"));
    assert!(!s
        .list_messages("r", None, 50)
        .unwrap()
        .iter()
        .any(|m| m.author_kind == AuthorKind::System && m.body.starts_with("v2 ·")));
    assert!(s.dispatchable("r").unwrap().len() >= 1);
}

#[test]
fn leader_review_is_always_appended_as_the_final_node() {
    let s = fixture();
    let t = request(&s, "report");
    let _msg = reply(&s, &t, plan("main"));
    let p = s.plans("r").unwrap().remove(0).plan;
    assert!(p.independent_review);
    assert_eq!(p.nodes.len(), 3);
    assert_eq!(p.nodes.last().unwrap().owner, LEADER_ID);
    assert_eq!(p.nodes.last().unwrap().after, vec![0, 1]);
    assert_eq!(p.execution.rework_limit, 3);
}
#[test]
fn invalid_owner_or_model_cannot_dispatch() {
    let s = fixture();
    let t = request(&s, "report");
    let (_, _, input) = s.intake_context(&t).unwrap();
    let mut p = plan("main");
    p["delivery"] = json!(LEADER_ID);
    assert!(s.publish_decision(&t, &input, &p.to_string()).is_err());
    s.conn
        .execute("UPDATE room_teams SET generation=2", [])
        .unwrap();
    assert!(s.intake_context(&t).is_err());
    assert!(s.plans("r").unwrap().is_empty());
}


#[test]
fn dispatch_titles_strip_workflow_phrases_and_reactions_use_portable_emoji() {
    assert_eq!(
        sanitize_node_title(
            "创建 docs/a1.md 并写一条参与说明，完成后简短回复@项目负责人；不联网、不提交、不推送"
        ),
        "创建 docs/a1.md 并写一条参与说明"
    );
    assert_eq!(sanitize_node_title("创建 docs/a1.md"), "创建 docs/a1.md");
    let allowed = ["👍", "👌", "✅", "🙌"];
    for i in 0..80 {
        let emoji = reaction_emoji(&format!("m{i}"), "chen");
        assert!(allowed.contains(&emoji), "unexpected emoji {emoji}");
    }
}


#[test]
fn explicit_short_task_after_main_is_forced_to_quick_plan() {
    let s = fixture();
    let t = request(&s, "offline report");
    let _ = reply(&s, &t, plan("main"));
    assert_eq!(s.plans("r").unwrap().len(), 1);
    let turn = request(&s, "再插一项短单，不要修改原任务");
    let msg = reply(
        &s,
        &turn,
        json!({
            "intent":"main",
            "lines":["@chen 创建短单"],
            "criteria":"短单文件存在",
            "delivery":"chen",
            "nodes":[{"owner":"chen","title":"创建 docs/短单.md 并写 1 条说明","after":[]}]
        }),
    );
    assert!(!msg.body.contains("已有主线任务"), "{}", msg.body);
    let plans = s.plans("r").unwrap();
    assert_eq!(plans.len(), 2);
    assert!(plans.iter().any(|p| p.plan.kind == "quick"));
    assert_eq!(plans.iter().filter(|p| p.plan.kind == "main").count(), 1);
    assert!(msg.body.contains("@chen"), "{}", msg.body);
}


#[test]
fn completed_task_can_be_reopened_by_natural_chat_modification() {
    let s = fixture();
    let t = request(&s, "请创建 docs/二次修订.md 写 1 条说明");
    let _ = reply(&s, &t, plan("main"));
    let id = s.plans("r").unwrap().remove(0).plan.id;
    s.conn
        .execute("UPDATE work_plans SET state='accepted' WHERE id=?1", [&id])
        .unwrap();
    s.conn
        .execute(
            "INSERT INTO work_revisions(plan_id,rev,plan,changed_at) SELECT id,rev,plan,1 FROM work_plans WHERE id=?1",
            [&id],
        )
        .unwrap();
    let turn = request(&s, "把 docs/二次修订.md 再加一条补充说明，原来那条保留，其他文件不要动");
    let msg = reply(
        &s,
        &turn,
        json!({
            "intent":"main",
            "lines":["@chen 新建任务"],
            "criteria":"另建文件",
            "delivery":"chen",
            "nodes":[{"owner":"chen","title":"另建 docs/新文件.md","after":[]}]
        }),
    );
    assert!(s.intake_card("r", &msg.id).unwrap().is_none());
    let plans = s.plans("r").unwrap();
    assert_eq!(plans.len(), 1, "must reopen the completed main task instead of creating a second plan");
    assert_eq!(plans[0].plan.id, id);
    assert_eq!(plans[0].rev, 2);
    assert_eq!(plans[0].state, "active");
    assert!(plans[0].plan.goal.contains("补充说明"));
    assert!(s.dispatchable("r").unwrap().len() >= 1);
}


#[test]
fn direct_modification_selects_the_matching_quick_plan_not_the_main_plan() {
    let s = fixture();
    let t = request(&s, "创建 docs/甲.md 写 1 条说明");
    let _ = reply(&s, &t, plan("main"));
    let turn = request(&s, "再插一项短单创建 docs/乙.md 写 1 条说明");
    let _ = reply(
        &s,
        &turn,
        json!({
            "intent":"quick",
            "lines":["@chen 创建短单"],
            "criteria":"docs/乙.md 存在",
            "delivery":"chen",
            "nodes":[{"owner":"chen","title":"创建 docs/乙.md 写 1 条说明","after":[]}]
        }),
    );
    let plans = s.plans("r").unwrap();
    let main = plans.iter().find(|p| p.plan.kind == "main").unwrap().plan.id.clone();
    let quick = plans.iter().find(|p| p.plan.kind == "quick").unwrap().plan.id.clone();
    s.conn.execute("UPDATE work_plans SET state='accepted' WHERE room_id='r'", []).unwrap();
    let turn = request(&s, "把 docs/乙.md 再加一条补充说明，原来的说明保留，其他文件不要动");
    let _ = reply(
        &s,
        &turn,
        json!({"intent":"main","lines":["@chen 新建"],"criteria":"x","delivery":"chen","nodes":[{"owner":"chen","title":"新文件","after":[]}]}),
    );
    let plans = s.plans("r").unwrap();
    assert_eq!(plans.len(), 2, "must reuse existing plans");
    let main = plans.iter().find(|p| p.plan.id == main).unwrap();
    let quick = plans.iter().find(|p| p.plan.id == quick).unwrap();
    assert_eq!(main.rev, 1);
    assert_eq!(quick.rev, 2);
    assert_eq!(quick.state, "active");
    assert!(quick.plan.goal.contains("补充说明"));
}


#[test]
fn revision_while_a_step_is_running_is_queued_until_it_finishes() {
    let s = fixture();
    let turn = request(&s, "创建 docs/运行修改.md");
    let _ = reply(
        &s,
        &turn,
        json!({
            "intent":"main",
            "lines":["@chen 创建 docs/运行修改.md"],
            "criteria":"docs/运行修改.md 存在",
            "delivery":"chen",
            "nodes":[{"owner":"chen","title":"创建 docs/运行修改.md 写 1 条说明","after":[]}]
        }),
    );
    let id = s.plans("r").unwrap().remove(0).plan.id;
    let mut worker = s.dispatchable("r").unwrap().remove(0);
    worker.status = TurnStatus::Running;
    s.update_turn(&worker).unwrap();
    let turn = request(&s, "把 docs/运行修改.md 再加一条补充说明，原来那条说明保留，其他文件不要动");
    let msg = reply(
        &s,
        &turn,
        json!({"intent":"main","lines":["@chen 新建"],"criteria":"x","delivery":"chen","nodes":[{"owner":"chen","title":"新文件","after":[]}]}),
    );
    assert!(msg.body.contains("完成后我直接按新要求修改"), "{}", msg.body);
    assert!(s.intake_card("r", &msg.id).unwrap().is_none());
    let plans = s.plans("r").unwrap();
    assert_eq!(plans.len(), 1);
    assert_eq!(plans[0].plan.id, id);
    assert_eq!(plans[0].rev, 1, "revision waits instead of mutating a running attempt");
    let goal: String = s
        .conn
        .query_row("SELECT goal FROM work_pending_revisions WHERE room='r'", [], |r| r.get(0))
        .unwrap();
    assert!(goal.contains("补充说明"));
}
