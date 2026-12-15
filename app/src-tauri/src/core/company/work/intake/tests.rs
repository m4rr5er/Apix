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
    assert!(svc
        .list_messages("r", None, 10)
        .unwrap()
        .last()
        .unwrap()
        .proposal
        .is_some());
    svc.lock()
        .conn
        .execute("UPDATE room_teams SET generation=2", [])
        .unwrap();
    assert!(send("stale", Uuid::new_v4().to_string()).await.is_err());
    assert!(svc.work_plans("r").unwrap().is_empty());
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
        let m = reply(&s, &t, plan(kind));
        let c = s.intake_card("r", &m.id).unwrap().unwrap();
        s.create_reviewed(
            "r",
            serde_json::from_value(c["plan"].clone()).unwrap(),
            c["scope"].as_str().unwrap(),
        )
        .unwrap();
    }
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
fn missing_model_and_stale_proposals_are_not_work() {
    let s = fixture();
    let t = request(&s, "report");
    let msg = reply(&s, &t, plan("quick"));
    let card = s.intake_card("r", &msg.id).unwrap().unwrap();
    let mut lead = s.manager(LEADER_ID).unwrap();
    lead.model_chain.clear();
    s.upsert_employee(&lead).unwrap();
    assert!(s
        .create_reviewed(
            "r",
            serde_json::from_value(card["plan"].clone()).unwrap(),
            card["scope"].as_str().unwrap()
        )
        .is_err());
    let m = Message::new("r", 3, AuthorKind::Owner, None, "do it");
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
    s.list_messages("r", None, 1).unwrap().pop().unwrap()
}
fn plan(kind: &str) -> Value {
    json!({"intent":kind,"lines":["我建议分两步。"],"criteria":"offline preview","delivery":"chen","nodes":[{"owner":"chen","title":"prepare","after":[]},{"owner":"xu","title":"verify","after":[0]}]})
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
#[test]
fn assistance_omits_self_duplicate_foreign_and_unavailable_targets() {
    let s = fixture();
    let mut xu = s.get_employee("xu").unwrap().unwrap();
    xu.model_chain = vec!["fixture/check".into()];
    s.upsert_employee(&xu).unwrap();
    let t = request(&s, "offline report");
    let mut d = plan("main");
    d["assistance"] = json!([{"node":1,"employee":"xu","reason":"self"},{"node":0,"employee":"lin","reason":"outside"},{"node":0,"employee":"xu","reason":"width"},{"node":0,"employee":"xu","reason":"duplicate"}]);
    let m = reply(&s, &t, d);
    let card = s.intake_card("r", &m.id).unwrap().unwrap();
    assert_eq!(
        card["assistance"],
        json!([{"node":0,"employee":"xu","reason":"width"}])
    );
}
#[test]
fn leader_can_recommend_help_but_never_grants_a_call() {
    let s = fixture();
    let mut xu = s.get_employee("xu").unwrap().unwrap();
    xu.model_chain = vec!["fixture/check".into()];
    s.upsert_employee(&xu).unwrap();
    let t = request(&s, "offline report");
    let mut d = plan("main");
    d["assistance"] = json!([{"node":0,"employee":"xu","reason":"Check layout constraints"}]);
    let m = reply(&s, &t, d);
    let card = s.intake_card("r", &m.id).unwrap().unwrap();
    assert_eq!(card["assistance"][0]["employee"], "xu");
    assert!(card["plan"]["execution"].is_null());
    s.create_reviewed(
        "r",
        serde_json::from_value(card["plan"].clone()).unwrap(),
        card["scope"].as_str().unwrap(),
    )
    .unwrap();
    assert_eq!(
        s.conn
            .query_row("SELECT count(*) FROM work_consults", [], |r| r
                .get::<_, usize>(0))
            .unwrap(),
        0
    );
}
#[test]
fn group_visual_is_one_read_only_reply_not_a_handoff() {
    let s = fixture();
    let t = request(&s, "compare formats");
    let table = "| Item | Owner |\n|--|--|\n| HTML | @chen |";
    let v = json!({"intent":"chat","lines":["Here it is.","Which one?"],"visual":{"after":1,"markdown":table}});
    let m = reply(&s, &t, v);
    assert_eq!(m.body, format!("Here it is.\n\n{table}\n\nWhich one?"));
    assert!(m.mentions.is_empty());
    assert!(s.intake_card("r", &m.id).unwrap().is_none());
    assert!(s.active_turns("r").unwrap().is_empty());
    assert!(s.plans("r").unwrap().is_empty());
}
#[test]
fn group_clarifies_before_one_approved_dispatch() {
    let s = fixture();
    let t = request(&s, "offline report");
    reply(&s, &t, json!({"intent":"ask","lines":["format?"]}));
    let t = request(&s, "HTML");
    assert_eq!(s.intake_context(&t).unwrap().0, "offline report\nHTML");
    let msg = reply(&s, &t, plan("main"));
    let card = s.intake_card("r", &msg.id).unwrap().unwrap();
    assert!(s.plans("r").unwrap().is_empty());
    assert!(s.active_turns("r").unwrap().is_empty());
    let start = || {
        s.create_reviewed(
            "r",
            serde_json::from_value(card["plan"].clone()).unwrap(),
            card["scope"].as_str().unwrap(),
        )
    };
    start().unwrap();
    assert!(start().is_err());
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
fn discard_only_dismisses_the_current_card() {
    let dir = tempfile::tempdir().unwrap();
    let svc = CompanyService::new(
        fixture(),
        dir.path().join("mem"),
        dir.path().join("work"),
        None,
        None,
        true,
    );
    let proposal = || {
        let s = svc.lock();
        let t = request(&s, "report");
        let m = reply(&s, &t, plan("quick"));
        let card = s.intake_card("r", &m.id).unwrap().unwrap();
        (m.id, card["scope"].as_str().unwrap().to_string())
    };
    let (_, old) = proposal();
    let (id, current) = proposal();
    assert!(svc.discard_proposal("r", &old).is_err());
    assert!(svc.lock().intake_card("r", &id).unwrap().is_some());
    svc.discard_proposal("r", &current).unwrap();
    assert!(svc.lock().intake_card("r", &id).unwrap().is_none());
    assert!(svc.work_plans("r").unwrap().is_empty());
    assert_eq!(svc.list_messages("r", None, 10).unwrap().len(), 4);
}
#[tokio::test(flavor = "current_thread")]
async fn revision_is_bound_to_the_current_task_and_cannot_replay() {
    let s = fixture();
    let t = request(&s, "offline report");
    let m = reply(&s, &t, plan("main"));
    let c = s.intake_card("r", &m.id).unwrap().unwrap();
    let mut original: Plan = serde_json::from_value(c["plan"].clone()).unwrap();
    let id = original.id.clone();
    s.create_reviewed(
        "r",
        serde_json::from_value(c["plan"].clone()).unwrap(),
        c["scope"].as_str().unwrap(),
    )
    .unwrap();
    s.control_plan("r", &id, 1, "pause").unwrap();
    let turn = request(&s, "change to PDF");
    let message = reply(
        &s,
        &turn,
        json!({"intent":"revise","lines":["请核对修改。"],"target":id}),
    );
    let card = s.intake_card("r", &message.id).unwrap().unwrap();
    assert_eq!(card["rev"], 1);
    assert_eq!(s.plans("r").unwrap()[0].plan.goal, "offline report");
    let token = card["scope"].as_str().unwrap();
    let dir = tempfile::tempdir().unwrap();
    let svc = CompanyService::new(
        s,
        dir.path().join("mem"),
        dir.path().join("ws"),
        None,
        None,
        true,
    );
    original.goal.push_str(" / PDF");
    let revised = serde_json::to_value(&original).unwrap();
    assert!(svc
        .revise_from_chat(
            "r",
            token,
            2,
            serde_json::from_value(revised.clone()).unwrap(),
            false
        )
        .await
        .is_err());
    svc.revise_from_chat("r", token, 1, original, false)
        .await
        .unwrap();
    assert!(svc
        .revise_from_chat(
            "r",
            token,
            1,
            serde_json::from_value(revised).unwrap(),
            false
        )
        .await
        .is_err());
    let plans = svc.work_plans("r").unwrap();
    assert_eq!(plans.len(), 1);
    assert_eq!(plans[0].rev, 2);
    assert_eq!(plans[0].state, "paused");
    assert_eq!(plans[0].plan.goal, "offline report / PDF");
}
#[test]
fn independent_review_requires_an_explicit_model_and_a_distinct_reviewer() {
    for failure in ["no-model", "self", "incomplete", "not-plan"] {
        let s=fixture();
        if failure!="no-model" {
            let mut e=s.get_employee("xu").unwrap().unwrap();e.model_chain=vec!["local/check".into()];s.upsert_employee(&e).unwrap();
        }
        let t=request(&s,"report");
        let (_,_,input)=s.intake_context(&t).unwrap();
        let mut decision=plan("main");
        match failure {
            "self"=>decision["nodes"][1]["owner"]=json!("chen"),
            "incomplete"=>decision["nodes"][1]["after"]=json!([]),
            "not-plan"=>decision=json!({"intent":"chat","lines":["ok"]}),
            _=>{}
        }
        decision["independentReview"]=json!(true);
        assert!(s.publish_decision(&t,&input,&decision.to_string()).is_err(),"{failure}");
        assert!(s.plans("r").unwrap().is_empty());
    }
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
