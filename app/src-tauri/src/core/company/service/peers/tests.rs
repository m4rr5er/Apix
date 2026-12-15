use super::*;
use crate::core::company::work::Plan;

fn fixture() -> (tempfile::TempDir, Arc<CompanyService>) {
    let dir = tempfile::tempdir().unwrap();
    let store = crate::core::company::work_tests::fixture();
    store.ensure_leader().unwrap();
    store
        .conn
        .execute(
            "INSERT INTO room_teams(room,leader) VALUES('r',?1)",
            [LEADER_ID],
        )
        .unwrap();
    let mut e = store.get_employee("xu").unwrap().unwrap();
    e.model_chain = vec!["fixture/advisor".into()];
    store.upsert_employee(&e).unwrap();
    let svc = CompanyService::new(
        store,
        dir.path().join("memory"),
        dir.path().join("ws"),
        None,
        None,
        true,
    );
    (dir, svc)
}
fn plan() -> Plan {
    serde_json::from_value(json!({"id":"report","kind":"main","goal":"Offline report","criteria":"Offline HTML","nodes":[{"owner":"chen","title":"prepare","after":[]},{"owner":"xu","title":"check","after":[0]}],"execution":{"consult":{"employee":"xu","model":"fixture/advisor"},"dispatch_limit":3}})).unwrap()
}
fn start(svc: &CompanyService) -> Turn {
    svc.lock().create_plan("r", plan()).unwrap();
    claim(svc)
}
fn claim(svc: &CompanyService) -> Turn {
    let (mut t, _) = svc.claim_next("r").unwrap().unwrap();
    let sid = format!("company-r-{}:work:{}", t.employee_id, t.id);
    svc.running
        .lock()
        .unwrap()
        .get_mut(&t.id)
        .unwrap()
        .session_id = sid.clone();
    t.session_id = Some(sid);
    let db = svc.lock();
    db.update_turn(&t).unwrap();
    db.prepare_dispatch(&t, true).unwrap();
    db.observe_tool(
        &t,
        &json!({"type":"tool_execution_start","toolName":"consult_peer","toolCallId":"one"}),
    )
    .unwrap();
    t.tool_count = 1;
    t
}
#[test]
fn public_advice_before_end_is_not_delivery_and_only_a_checked_transfer_releases_work() {
    let (_dir, svc) = fixture();
    let mut t = start(&svc);
    assert!(svc.reserve_peer(&t, "unseen", "Width?").is_err());
    let lease = svc.reserve_peer(&t, "one", "Width?").unwrap();
    assert!(svc.reserve_peer(&t, "one", "Width?").is_err());
    assert_eq!(svc.running.lock().unwrap().len(), 2);
    assert_eq!(svc.work_plans("r").unwrap()[0].exchanges[0].phase, "asking");
    assert_eq!(
        svc.list_messages("r", None, 10)
            .unwrap()
            .last()
            .unwrap()
            .body,
        "@xu Width?"
    );
    assert!(!lease.job.input.contains("Offline report"));
    let answer = r#"{"answer":"Try 960 px."}"#;
    {
        let db = svc.lock();
        assert!(db
            .answer_consult(&t, &lease.job, r#"{"answer":"@chen go"}"#)
            .is_err());
        assert_eq!(
            db.answer_consult(&t, &lease.job, answer).unwrap(),
            "Try 960 px."
        );
        assert!(db.answer_consult(&t, &lease.job, answer).is_err());
        db.close_consult(&t, &lease.job.event, true).unwrap();
    }
    drop(lease);
    assert_eq!(svc.running.lock().unwrap().len(), 1);
    let board = svc.work_plans("r").unwrap().remove(0);
    assert_eq!(board.dispatches, 2);
    assert_eq!(board.exchanges[0].phase, "received");
    assert_eq!(board.turns[0].as_ref().unwrap().status, TurnStatus::Running);
    assert!(board.turns[1].is_none());
    assert_eq!(
        svc.list_messages("r", None, 10)
            .unwrap()
            .last()
            .unwrap()
            .body,
        "@chen Try 960 px."
    );
    {
        let db = svc.lock();
        db.observe_tool(
            &t,
            &json!({"type":"tool_execution_end","toolCallId":"one","isError":false}),
        )
        .unwrap();
        db.record_settlement(&t).unwrap();
        t.status = TurnStatus::Done;
        t.output = Some("Prepared preview".into());
        assert!(db.settle_managed(&t).unwrap());
        assert!(!db.settle_managed(&t).unwrap());
    }
    let board = svc.work_plans("r").unwrap().remove(0);
    assert_eq!(board.exchanges.len(), 2);
    assert_eq!(board.exchanges[1].receiver, Some(1));
    assert_eq!(board.turns[1].as_ref().unwrap().status, TurnStatus::Queued);
}
#[test]
fn late_replies_after_pause_new_owner_message_or_authority_change_do_not_publish() {
    for mode in [
        "pause",
        "cancel",
        "owner",
        "rejoin",
        "generation",
        "model",
        "restart",
    ] {
        let (_dir, svc) = fixture();
        let t = start(&svc);
        let l = svc.reserve_peer(&t, "one", "Width?").unwrap();
        let db = svc.lock();
        match mode {
 "owner"=>db.insert_message(&Message::new("r",db.next_seq("r").unwrap(),AuthorKind::Owner,None,"wait")).unwrap(),
 "rejoin"=>db.conn.execute_batch(r#"UPDATE rooms SET employee_ids='["chen","lin"]';UPDATE rooms SET employee_ids='["chen","xu"]';"#).unwrap(),
 "generation"=>db.conn.execute_batch("UPDATE room_teams SET generation=2").unwrap(),
 "model"=>db.conn.execute_batch("UPDATE employees SET model_chain='[]' WHERE id='xu'").unwrap(),
 "restart"=>db.quarantine_interrupted().unwrap(),
 action=>{db.control_plan("r","report",1,action).unwrap();if action=="pause"{db.control_plan("r","report",1,"resume").unwrap();}}
 }
        let n = db.next_seq("r").unwrap();
        assert!(
            db.answer_consult(&t, &l.job, r#"{"answer":"late"}"#)
                .is_err(),
            "{mode}"
        );
        assert_eq!(n, db.next_seq("r").unwrap());
        drop(db);
        drop(l);
        assert!(svc.reserve_peer(&t, "one", "Again?").is_err());
        assert_eq!(svc.work_plans("r").unwrap()[0].dispatches, 2);
    }
}
#[test]
fn no_grant_for_self_reviewer_foreign_or_unapproved_model() {
    let (_dir, svc) = fixture();
    for id in ["chen", "lin", LEADER_ID, "xu"] {
        let mut p = plan();
        let grant = p.execution.consult.as_mut().unwrap();
        grant.employee = id.into();
        if id == "xu" {
            grant.model = "other/model".into()
        };
        assert!(svc.lock().create_plan("r", p).is_err());
    }
    let mut p = plan();
    p.independent_review = true;
    assert!(svc.lock().create_plan("r", p).is_err());
    let mut p = plan();
    p.execution.dispatch_limit = Some(2);
    assert!(svc.lock().create_plan("r", p).is_err());
    assert!(svc.work_plans("r").unwrap().is_empty());
    let mut p = plan();
    p.execution.consult = None;
    svc.lock().create_plan("r", p).unwrap();
    let (t, _) = svc.claim_next("r").unwrap().unwrap();
    assert!(svc.lock().consult_target(&t).is_none());
}
#[test]
fn two_consults_use_distinct_grants_and_cannot_replay_or_overdraw() {
    let (_dir, svc) = fixture();
    let mut p = plan();
    let mut e = svc.lock().get_employee("chen").unwrap().unwrap();
    e.model_chain = vec!["fixture/chen".into()];
    svc.lock().upsert_employee(&e).unwrap();
    let first = p.execution.consult.take().unwrap();
    let second =
        serde_json::from_value(json!({"node":1,"employee":"chen","model":"fixture/chen"})).unwrap();
    p.execution.consults = vec![first.clone(), first];
    p.execution.dispatch_limit = Some(4);
    assert!(svc
        .lock()
        .create_plan("r", serde_json::from_value(json!(p)).unwrap())
        .is_err());
    p.execution.consults[1] = second;
    p.execution.dispatch_limit = Some(3);
    assert!(svc
        .lock()
        .create_plan("r", serde_json::from_value(json!(p)).unwrap())
        .is_err());
    p.execution.dispatch_limit = Some(4);
    svc.lock().create_plan("r", p).unwrap();
    for (i, peer) in ["xu", "chen"].into_iter().enumerate() {
        let mut t = claim(&svc);
        let lease = svc.reserve_peer(&t, "one", "Width?").unwrap();
        assert_eq!(lease.job.peer, peer);
        let answer = r#"{"answer":"Try 960 px."}"#;
        svc.lock().answer_consult(&t, &lease.job, answer).unwrap();
        svc.lock()
            .close_consult(&t, &lease.job.event, true)
            .unwrap();
        drop(lease);
        assert!(svc.reserve_peer(&t, "one", "Again?").is_err());
        let db = svc.lock();
        db.observe_tool(
            &t,
            &json!({"type":"tool_execution_end","toolCallId":"one","isError":false}),
        )
        .unwrap();
        db.record_settlement(&t).unwrap();
        t.status = TurnStatus::Done;
        t.output = Some(format!("artifact {i}"));
        assert!(db.settle_managed(&t).unwrap());
        db.retire_directory(&t.id).unwrap();
        svc.running.lock().unwrap().remove(&t.id);
    }
    let p = svc.work_plans("r").unwrap().remove(0);
    assert_eq!(p.dispatches, 4);
    let ids = p
        .exchanges
        .iter()
        .filter(|x| x.kind == "consult")
        .map(|x| x.source)
        .collect::<Vec<_>>();
    assert_eq!(ids, vec![0, 1]);
}
#[test]
fn capacity_is_shared_but_no_second_directory_claim_is_created() {
    let (_dir, svc) = fixture();
    let t = start(&svc);
    svc.lock()
        .conn
        .execute("UPDATE rooms SET parallel_limit=1", [])
        .unwrap();
    assert!(svc.reserve_peer(&t, "one", "test").is_err());
    svc.lock()
        .conn
        .execute("UPDATE rooms SET parallel_limit=3", [])
        .unwrap();
    let lease = svc.reserve_peer(&t, "one", "test").unwrap();
    let mut side = plan();
    side.id = "side".into();
    side.kind = "quick".into();
    side.nodes.remove(0);
    side.nodes[0].after.clear();
    side.execution.consult = None;
    svc.lock().create_plan("r", side).unwrap();
    assert!(svc.claim_next("r").unwrap().is_none());
    let plans = svc.work_plans("r").unwrap();
    let side = plans.iter().find(|p| p.plan.id == "side").unwrap();
    assert_eq!(side.waits[0].as_deref(), Some("employee"));
    assert_eq!(
        svc.lock()
            .conn
            .query_row("SELECT count(*) FROM work_directories", [], |r| r
                .get::<_, usize>(0))
            .unwrap(),
        1
    );
    drop(lease);
    assert!(svc.claim_next("r").unwrap().is_some());
}
