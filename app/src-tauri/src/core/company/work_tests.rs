//! Regression tests use an in-memory company database, never a live employee or model.
use super::{store::CompanyStore, types::*, work::*};
use serde_json::json;

pub(super) fn fixture() -> CompanyStore {
    let s = CompanyStore::open_memory().unwrap();
    for id in ["chen", "xu", "lin"] {
        s.upsert_employee(&serde_json::from_value(json!({"id":id,"name":id,"role":"test","purpose":"test","model_chain":[],"status":"idle","task":"","system_prompt":"","skills":[],"builtin":false})).unwrap()).unwrap();
    }
    s.insert_room(&Room {
        id: "r".into(),
        kind: RoomKind::Group,
        title: "A".into(),
        project_id: Some("p".into()),
        cwd: None,
        employee_ids: vec!["chen".into(), "xu".into()],
        duty_employee_id: None,
        reply_mode: ReplyMode::Duty,
        relay_depth_limit: 3,
        parallel_limit: 3,
        digest: None,
        digest_upto_seq: 0,
        last_message_at: None,
        last_preview: None,
        archived: false,
        unread: 0,
        created_at: 0,
        updated_at: 0,
        cover_version: None,
        team:None,
    })
    .unwrap();
    s
}
#[tokio::test]
async fn a_stale_audience_cannot_publish_or_dispatch_a_draft() {
    let dir = tempfile::tempdir().unwrap();
    let svc = super::CompanyService::new(fixture(), dir.path().join("mem"), dir.path().join("ws"), None, None, true);
    svc.ensure_core_staff().unwrap();
    {
        let db = svc.lock();
        let room = db.get_room("r").unwrap().unwrap();
        let input = serde_json::from_value(json!({"kind":"group","title":room.title,"employeeIds":room.employee_ids})).unwrap();
        db.bind_team(&room, &db.team_for(&input).unwrap().unwrap()).unwrap();
    }
    let old = svc.get_room("r").unwrap();
    svc.update_room(
        "r",
        super::service::RoomPatch {
            employee_ids: Some(vec!["chen".into(), "xu".into(), "lin".into()]),
            ..Default::default()
        },
    )
    .unwrap();
    let result = svc
        .send_scoped("r", "private", None, None, Some(json!([old.project_id, old.employee_ids])))
        .await;
    assert!(result.as_ref().is_err_and(|e| e.contains("audience changed")), "stale audience published or rejected for the wrong reason");
    assert!(svc.list_messages("r", None, 10).unwrap().is_empty());
    assert!(svc.list_turns("r").unwrap().is_empty());
}
fn plan() -> Plan {
    serde_json::from_value(json!({"id":"ticket-one","kind":"main","goal":"small viewport","criteria":"960 px","nodes":[{"owner":"chen","title":"implement","after":[]},{"owner":"xu","title":"review","after":[0]}]})).unwrap()
}
#[test]
fn bounded_model_replacement_needs_an_active_grant_and_no_tool_events() {
    let s = fixture();
    let mut p = plan();
    p.allow_fallback = true;
    s.create_plan("r", p).unwrap();
    let mut t = s.active_turns("r").unwrap().remove(0);
    t.status = TurnStatus::Running;
    s.update_turn(&t).unwrap();
    let mut e = s.get_employee(&t.employee_id).unwrap().unwrap();
    e.model_chain = vec!["v/first".into(), "v/second".into()];
    s.upsert_employee(&e).unwrap();
    assert!(s.route_allowed(&t, &e).unwrap());
    s.control_plan("r", "ticket-one", 1, "pause").unwrap();
    assert!(!s.route_allowed(&t, &e).unwrap());
    s.control_plan("r", "ticket-one", 1, "resume").unwrap();
    let mut changed = e.clone();
    changed.model_chain.reverse();
    assert!(!s.route_allowed(&t, &changed).unwrap());
    s.record_tool(&t, "write", false, false).unwrap();
    assert!(!s.route_allowed(&t, &e).unwrap());
    s.record_tool(&t, "write", true, false).unwrap();
    assert!(!s.route_allowed(&t, &e).unwrap());
}
#[test]
fn managed_node_input_states_that_the_owner_approved_the_plan() {
    let s = fixture();
    s.create_plan("r", plan()).unwrap();
    let t = s.active_turns("r").unwrap().remove(0);
    let body = s.trigger("r", &t.trigger_message_id).unwrap().body;
    assert!(body.contains("老板已确认当前计划和分工"));
    assert!(body.contains("不要再次等待确认或只交方案"));
    assert!(body.contains("不联网、不提交、不推送、不发外部消息"));
    assert!(body.contains("供文本复核核对"));
}

#[test]
fn unresolved_tool_dispatch_blocks_delivery_and_acceptance() {
    let s = fixture();
    s.create_plan("r", plan()).unwrap();
    let mut t = s.active_turns("r").unwrap().remove(0);
    t.status = TurnStatus::Running;
    s.update_turn(&t).unwrap();
    t.tool_count = 1;
    t.output = Some("looks good".into());
    t.status = TurnStatus::Done;
    assert!(!s.settle_managed(&t).unwrap());
    let p = s.plans("r").unwrap().remove(0);
    assert_eq!(p.turns[0].as_ref().unwrap().status, TurnStatus::Blocked);
    assert!(p.turns[1].is_none());
}
#[test]
fn a_paused_plan_cannot_be_accepted_from_an_outdated_view() {
    let s = fixture();
    let mut p = plan();
    p.nodes.truncate(1);
    s.create_plan("r", p).unwrap();
    let mut t = s.active_turns("r").unwrap().remove(0);
    t.status = TurnStatus::Running;
    s.update_turn(&t).unwrap();
    s.control_plan("r", "ticket-one", 1, "pause").unwrap();
    t.output = Some("candidate".into());
    t.status = TurnStatus::Done;
    assert!(s.settle_managed(&t).unwrap());
    assert!(s.accept_plan("r", "ticket-one", 1, "examined").is_err());
    assert_eq!(s.plans("r").unwrap()[0].state, "paused");
    assert!(s.control_plan("r", "ticket-one", 1, "accept").is_err());
}
#[test]
fn active_and_trigger_are_not_limited_by_history_pages() {
    let s = fixture();
    s.create_plan("r", plan()).unwrap();
    let early = s.active_turns("r").unwrap().remove(0);
    for i in 0..501 {
        let mut t = early.clone();
        t.id = format!("other{i}");
        t.status = TurnStatus::Done;
        t.created_at += 1;
        s.insert_turn(&t).unwrap();
        s.insert_message(&Message::new("r", 100 + i, AuthorKind::Owner, None, "later"))
            .unwrap();
    }
    assert!(!s.list_turns_by_room("r", 200).unwrap().iter().any(|t| t.id == early.id));
    assert_eq!(s.active_turns("r").unwrap().len(), 1);
    assert!(s.trigger("r", &early.trigger_message_id).unwrap().body.contains("implement"));
    assert!(s.trigger("other", &early.trigger_message_id).is_err());
}
#[test]
fn plan_is_idempotent_and_requires_a_real_output_and_explicit_acceptance() {
    let s = fixture();
    s.create_plan("r", plan()).unwrap();
    s.create_plan("r", plan()).unwrap();
    let mut a = s.active_turns("r").unwrap();
    assert_eq!(a.len(), 1);
    let mut t = a.pop().unwrap();
    assert!(s.control_plan("r", "ticket-one", 1, "accept").is_err());
    t.status = TurnStatus::Running;
    s.update_turn(&t).unwrap();
    t.status = TurnStatus::Done;
    t.output = Some("evidence #1".into());
    // Seed a sealed result without publishing an employee reply: exercise
    // dispatch independently and verify the private prompt never enters chat.
    s.checkpoint(&t, "candidate", t.output.as_deref().unwrap()).unwrap();
    s.update_turn(&t).unwrap();
    s.release_dependents(&t).unwrap();
    s.release_dependents(&t).unwrap();
    let mut next = s.active_turns("r").unwrap();
    assert_eq!(next.len(), 1);
    let shown = s.recent_messages("r", 30).unwrap();
    assert_eq!(shown.iter().filter(|m| m.author_kind == AuthorKind::Owner).count(), 1);
    assert!(shown.iter().all(|m| !m.body.contains("evidence #1")));
    let mut t = next.pop().unwrap();
    assert_eq!(t.employee_id, "xu");
    assert!(s.trigger("r", &t.trigger_message_id).unwrap().body.contains("evidence #1"));
    t.status = TurnStatus::Running;
    s.update_turn(&t).unwrap();
    t.status = TurnStatus::Done;
    t.output = Some("verified".into());
    // Seed a sealed result without publishing an employee reply: exercise
    // dispatch independently and verify the private prompt never enters chat.
    s.checkpoint(&t, "candidate", t.output.as_deref().unwrap()).unwrap();
    s.update_turn(&t).unwrap();
    s.release_dependents(&t).unwrap();
    assert!(s.control_plan("r", "ticket-one", 2, "accept").is_err());
    assert!(s.control_plan("r", "ticket-one", 1, "accept").is_err());
    assert!(s.accept_plan("r", "ticket-one", 1, "  ").is_err());
    assert!(s.accept_plan("r", "ticket-one", 2, "stale").is_err());
    s.conn
        .execute_batch("CREATE TRIGGER veto BEFORE UPDATE OF state ON work_plans BEGIN SELECT RAISE(ABORT,'disk failure'); END")
        .unwrap();
    assert!(s.accept_plan("r", "ticket-one", 1, "test").is_err());
    assert_eq!(
        s.conn
            .query_row("SELECT count(*) FROM work_acceptances", [], |r| r.get::<_, i64>(0))
            .unwrap(),
        0
    );
    s.conn.execute_batch("DROP TRIGGER veto").unwrap();
    let proof = "Reviewed both deliveries and verified the required output.";
    s.accept_plan("r", "ticket-one", 1, proof).unwrap();
    assert!(s.accept_plan("r", "ticket-one", 1, "overwrite").is_err());
    assert!(s.acceptance("other", "ticket-one", 1).unwrap().is_none());
    assert_eq!(s.plans("r").unwrap()[0].acceptance.as_ref().unwrap().evidence, proof);
    assert_eq!(s.plans("r").unwrap()[0].state, "accepted");
}
#[test]
fn invalid_dag_and_non_member_rejected_before_any_dispatch() {
    let s = fixture();
    let mut p = plan();
    p.nodes[0].after = vec![1];
    assert!(s.create_plan("r", p).is_err());
    let mut p = plan();
    p.nodes[1].owner = "lin".into();
    assert!(s.create_plan("r", p).is_err());
    assert!(s.active_turns("r").unwrap().is_empty());
    assert!(s.list_messages("r", None, 60).unwrap().is_empty());
}
#[test]
fn pause_blocks_new_dispatch_and_stop_never_reopens() {
    let s = fixture();
    s.create_plan("r", plan()).unwrap();
    s.control_plan("r", "ticket-one", 1, "pause").unwrap();
    assert!(s.dispatchable("r").unwrap().is_empty());
    s.control_plan("r", "ticket-one", 1, "resume").unwrap();
    assert_eq!(s.dispatchable("r").unwrap().len(), 1);
    s.control_plan("r", "ticket-one", 1, "cancel").unwrap();
    assert!(s.control_plan("r", "ticket-one", 1, "resume").is_err());
    assert!(s.dispatchable("r").unwrap().is_empty());
}
#[test]
fn a_fresh_process_quarantines_only_unsettled_turns_on_disk() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("work.db");
    {
        let s = fixture();
        s.create_plan("r", plan()).unwrap();
        let mut first = s.active_turns("r").unwrap().remove(0);
        first.status = TurnStatus::Running;
        s.update_turn(&first).unwrap();
        s.conn.execute("VACUUM INTO ?1", [file.to_str().unwrap()]).unwrap();
    }
    let s = CompanyStore::open(&file).unwrap();
    s.quarantine_interrupted().unwrap();
    drop(s);
    let reopened = CompanyStore::open(&file).unwrap();
    reopened.quarantine_interrupted().unwrap();
    let p = reopened.plans("r").unwrap().remove(0);
    assert_eq!(p.state, "paused");
    assert_eq!(p.turns[0].as_ref().unwrap().status, TurnStatus::Blocked);
    assert!(p.turns[1].is_none());
    assert!(reopened.dispatchable("r").unwrap().is_empty());
}
#[test]
fn interrupted_runs_do_not_replay_after_reopening() {
    let s = fixture();
    s.create_plan("r", plan()).unwrap();
    let mut first = s.active_turns("r").unwrap().remove(0);
    first.status = TurnStatus::Running;
    s.update_turn(&first).unwrap();
    let mut chat = first.clone();
    chat.id = "chat".into();
    chat.chain_id = "chat".into();
    chat.status = TurnStatus::Queued;
    s.insert_turn(&chat).unwrap();
    s.quarantine_interrupted().unwrap();
    s.quarantine_interrupted().unwrap();
    assert!(s.running_turns().unwrap().is_empty());
    assert_eq!(s.plans("r").unwrap()[0].state, "paused");
    s.control_plan("r", "ticket-one", 1, "resume").unwrap();
    assert!(s.dispatchable("r").unwrap().is_empty());
    assert_eq!(s.get_turn("chat").unwrap().unwrap().status, TurnStatus::Blocked);
}
#[test]
fn redelivery_has_a_new_ticket_and_never_replays_successful_siblings() {
    let s = fixture();
    let mut spec = plan();
    spec.nodes.push(Node {
        owner: "xu".into(),
        title: "other".into(),
        after: vec![],
    });
    s.create_plan("r", spec).unwrap();
    let p = s.plans("r").unwrap().remove(0);
    let mut old = p.turns[0].clone().unwrap();
    let sibling = p.turns[2].as_ref().unwrap();
    assert!(s.reassign("r", "ticket-one", 1, &old.id, "chen").is_err());
    old.status = TurnStatus::Blocked;
    s.update_turn(&old).unwrap();
    assert!(s.reassign("r", "ticket-one", 1, &old.id, "lin").is_err());
    assert!(s.reassign("r", "ticket-one", 1, &old.id, "builtin-hr").is_err());
    s.reassign("r", "ticket-one", 1, &old.id, "chen").unwrap();
    assert!(s.reassign("r", "ticket-one", 1, &old.id, "chen").is_err());
    let fresh = s.plans("r").unwrap().remove(0);
    assert_eq!(fresh.rev, 2);
    assert_ne!(fresh.turns[0].as_ref().unwrap().id, old.id);
    assert!(fresh.turns[1].is_none());
    assert_eq!(fresh.turns[2].as_ref().unwrap().id, sibling.id);
    assert_eq!(s.get_turn(&old.id).unwrap().unwrap().status, TurnStatus::Blocked);
    assert!(s.managed(&old.id).unwrap());
    assert!(s.control_plan("r", "ticket-one", 1, "cancel").is_err());
}
#[test]
fn late_success_after_cancellation_never_releases_dependent() {
    let s = fixture();
    s.create_plan("r", plan()).unwrap();
    let mut t = s.active_turns("r").unwrap().remove(0);
    t.status = TurnStatus::Running;
    s.update_turn(&t).unwrap();
    s.control_plan("r", "ticket-one", 1, "cancel").unwrap();
    t.status = TurnStatus::Done;
    t.output = Some("late result".into());
    assert!(!s.settle_managed(&t).unwrap());
    let row = s.plans("r").unwrap().remove(0);
    assert_eq!(row.state, "cancelled");
    assert!(row.turns[1].is_none());
    assert_ne!(row.turns[0].as_ref().unwrap().status, TurnStatus::Done);
}
#[test]
fn restart_pauses_never_sent_plan_until_explicit_resume() {
    let s = fixture();
    s.create_plan("r", plan()).unwrap();
    let id = s.active_turns("r").unwrap().remove(0).id;
    s.quarantine_interrupted().unwrap();
    s.quarantine_interrupted().unwrap();
    assert!(s.dispatchable("r").unwrap().is_empty());
    let row = s.plans("r").unwrap().remove(0);
    assert_eq!(row.state, "paused");
    s.control_plan("r", "ticket-one", row.rev, "resume").unwrap();
    let ready = s.dispatchable("r").unwrap();
    assert_eq!(ready.len(), 1);
    assert_eq!(ready[0].id, id);
}
#[test]
fn settlement_writes_a_single_message_and_dispatches_once() {
    let s = fixture();
    s.create_plan("r", plan()).unwrap();
    let mut t = s.active_turns("r").unwrap().remove(0);
    t.status = TurnStatus::Running;
    s.update_turn(&t).unwrap();
    t.status = TurnStatus::Done;
    t.output = Some("result".into());
    assert!(s.settle_managed(&t).unwrap());
    assert!(!s.settle_managed(&t).unwrap());
    assert_eq!(s.active_turns("r").unwrap().len(), 1);
    assert_eq!(
        s.recent_messages("r", 30)
            .unwrap()
            .iter()
            .filter(|m| m.turn_id.as_ref() == Some(&t.id))
            .count(),
        1
    );
}
#[test]
fn explicit_live_amendment_survives_restart_and_rejects_stale_results() {
    let s = fixture();
    s.create_plan("r", plan()).unwrap();
    let mut old = s.dispatchable("r").unwrap().remove(0);
    old.status = TurnStatus::Running;
    s.update_turn(&old).unwrap();
    s.record_tool(&old, "upload", false, false).unwrap();
    let next = |goal: &str| {
        let mut p = plan();
        p.goal = goal.to_string();
        p
    };
    let drained = s.amend_plan("r", 1, next("draft two"), true).unwrap();
    assert_eq!(drained[0].id, old.id);
    assert!(s.dispatchable("r").unwrap().is_empty());
    assert!(s.revise_plan("r", 1, next("stale")).is_err());
    s.revise_plan("r", 2, next("final goal")).unwrap();
    old.status = TurnStatus::Done;
    old.output = Some("late result".into());
    assert!(!s.settle_managed(&old).unwrap());
    let tmp = tempfile::tempdir().unwrap();
    let file = tmp.path().join("freeze.db");
    s.conn.execute("VACUUM INTO ?1", [file.to_str().unwrap()]).unwrap();
    let s = CompanyStore::open(&file).unwrap();
    s.quarantine_interrupted().unwrap();
    let p = s.plans("r").unwrap().remove(0);
    assert_eq!(p.state, "paused");
    assert_eq!(p.rev, 3);
    assert_eq!(p.prior_operations.len(), 1);
    assert_eq!(p.prior_operations[0].pending, 1);
    assert!(s.control_plan("r", "ticket-one", 3, "resume").is_err());
    assert!(s.resume_reviewed("r", "ticket-one", 2, "verified").is_err());
    assert!(s.resume_reviewed("r", "ticket-one", 3, "  ").is_err());
    s.resume_reviewed("r", "ticket-one", 3, "checked external log").unwrap();
    assert!(s.resume_reviewed("r", "ticket-one", 3, "duplicate").is_err());
    let now = s.dispatchable("r").unwrap();
    assert_eq!(now.len(), 1);
    assert_ne!(now[0].id, old.id);
    assert!(s
        .trigger("r", &now[0].trigger_message_id)
        .unwrap()
        .body
        .contains("final goal"));
    assert!(!s.recent_messages("r", 50).unwrap().iter().any(|m| m.body == "late result"));
}
#[test]
fn revision_refuses_an_inflight_node_and_keeps_the_original_attempt() {
    let s = fixture();
    s.create_plan("r", plan()).unwrap();
    let mut t = s.active_turns("r").unwrap().remove(0);
    t.status = TurnStatus::Running;
    s.update_turn(&t).unwrap();
    let revised = || {
        let mut p = plan();
        p.goal = "new goal".into();
        p
    };
    assert!(s.revise_plan("r", 1, revised()).is_err());
    t.status = TurnStatus::Done;
    t.output = Some("old result".into());
    assert!(s.settle_managed(&t).unwrap());
    s.revise_plan("r", 1, revised()).unwrap();
    assert!(!s.recent_messages("r", 50).unwrap().iter().any(|m| m.author_kind == AuthorKind::System && m.body.starts_with("v2 ·")));
    let current = s.plans("r").unwrap().remove(0);
    assert_eq!(current.rev, 2);
    assert_eq!(current.plan.goal, "new goal");
    assert_ne!(current.turns[0].as_ref().unwrap().id, t.id);
    assert!(current.turns[1].is_none());
    assert_eq!(s.get_turn(&t.id).unwrap().unwrap().output.as_deref(), Some("old result"));
    assert_eq!(s.active_turns("r").unwrap().len(), 1);
    assert!(s.control_plan("r", "ticket-one", 1, "accept").is_err());
    assert!(s.revise_plan("r", 1, revised()).is_err());
}
#[test]
fn local_revision_retains_independent_replies_and_invalidates_only_descendants() {
    let s = fixture();
    let mut p = plan();
    p.nodes.push(Node {
        owner: "xu".into(),
        title: "parallel".into(),
        after: vec![],
    });
    s.create_plan("r", p).unwrap();
    let mut before = s.plans("r").unwrap().remove(0);
    for i in [0usize, 2] {
        let mut t = before.turns[i].clone().unwrap();
        t.status = TurnStatus::Running;
        s.update_turn(&t).unwrap();
        t.output = Some("ok".into());
        t.status = TurnStatus::Done;
        assert!(s.settle_managed(&t).unwrap());
    }
    before.plan.nodes[0].title = "new first".into();
    s.revise_plan("r", 1, before.plan).unwrap();
    let now = s.plans("r").unwrap().remove(0);
    assert_eq!(now.turns[2].as_ref().unwrap().id, before.turns[2].as_ref().unwrap().id);
    assert!(now.turns[1].is_none());
    assert_eq!(now.turns[0].as_ref().unwrap().status, TurnStatus::Queued);
}
#[test]
fn quick_priority_yields_to_old_work() {
    let s = fixture();
    s.create_plan("r", plan()).unwrap();
    let mut q = plan();
    q.id = "new-quick".into();
    q.kind = "quick".into();
    q.nodes.truncate(1);
    q.nodes[0].owner = "xu".into();
    s.create_plan("r", q).unwrap();
    assert_eq!(s.dispatchable("r").unwrap()[0].chain_id, "new-quick");
    s.conn
        .execute("UPDATE turns SET created_at=0 WHERE chain_id='ticket-one'", [])
        .unwrap();
    assert_eq!(s.dispatchable("r").unwrap()[0].chain_id, "ticket-one");
}
#[test]
fn image_rejects_corruption_and_cannot_cross_rooms_or_readers() {
    use super::pictures::Picture;
    let s = fixture();
    let r = s.get_room("r").unwrap().unwrap();
    let mut img = Picture {
        reader: "chen".into(),
        data: "AA==".into(),
    };
    assert!(img.validate(&r).is_err());
    let mut bytes = vec![];
    let mut encoder = png::Encoder::new(&mut bytes, 2, 2);
    encoder.set_color(png::ColorType::Rgba);
    let mut writer = encoder.write_header().unwrap();
    writer.write_image_data(&[0; 16]).unwrap();
    writer.finish().unwrap();
    use base64::{engine::general_purpose::STANDARD, Engine};
    img.data = STANDARD.encode(&bytes);
    assert_eq!(img.validate(&r).unwrap(), bytes);
    img.reader = "lin".into();
    assert!(img.validate(&r).is_err());
    s.conn
        .execute("INSERT INTO room_images VALUES('m','r','chen',?1)", [bytes])
        .unwrap();
    assert!(s.room_picture("other", "m", None).unwrap().is_none());
    assert!(s.room_picture("r", "m", Some("xu")).unwrap().is_none());
    assert_eq!(s.room_picture("r", "m", Some("chen")).unwrap(), Some(img.data));
}
#[test]
fn project_notes_require_an_exact_project_and_a_member() {
    let s = fixture();
    s.note("r", "chen", "p", "narrow").unwrap();
    assert_eq!(s.project_notes("r", "chen").unwrap(), ["narrow"]);
    assert!(s.project_notes("r", "xu").unwrap().is_empty());
    assert!(s.note("r", "lin", "p", "private").is_err());
    assert!(s.note("r", "chen", "other", "wrong").is_err());
}

mod collaboration_tests;
mod help_tests;
mod continuity_tests;
mod joint_tests;
mod directory_tests;
mod knowledge_tests;

/// No network or SDK. Exercise actual stdio dispatch, retry boundaries, and a two-parent join.
#[tokio::test]
async fn real_pump_with_local_stdio_fixture() {
    use crate::core::pihost::{PiHostConfig, PiHostManager};
    use std::{path::PathBuf, time::Duration};
    let dir = tempfile::tempdir().unwrap();
    let script = dir.path().join("fake.mjs");
    std::fs::write(&script,r#"
import {createInterface} from 'node:readline';
const send = x=>console.log(JSON.stringify(x));
let received=[];
createInterface({input:process.stdin}).on('line',line=>{
 const {id,cmd,sessionId,message,images}=JSON.parse(line);
 send({id,ok:true,data:{status:'started'}});
 if(cmd==='shutdown')process.exit(0);
 if(cmd!=='prompt')return;
 const evt=payload=>send({event:'session_event',sessionId,payload});
 const finish=label=>{evt({type:'message_end',message:{role:'assistant',content:[{type:'text',text:label}]}});evt({type:'agent_end',willRetry:false});evt({type:'agent_settled',aborted:false})};
 if(images){finish(sessionId.startsWith('company-r-xu:vision:') && images.length===1 && images[0].type==='image' && images[0].mimeType==='image/png' && images[0].data.startsWith('iVBOR')?'picture-ok @chen':'wrong recipient');return}
 if(received.length<2){
   evt({type:'agent_end',willRetry:true});received.push(finish);
   if(received.length===2){received[0]('first-proof');received[1]('second-proof')}
 }else finish(message.includes('first-proof')&&message.includes('second-proof')?'joined':'missing');
});
"#).unwrap();
    let host = PiHostManager::new(PiHostConfig {
        host_script: script,
        node_exe: PathBuf::from("node"),
        pi_sdk_path: String::new(),
        idle_timeout: Duration::from_secs(30),
        hr_config_path: None,
    });
    let service = super::CompanyService::new(
        fixture(),
        dir.path().join("mem"),
        dir.path().join("ws"),
        Some(host.clone()),
        None,
        true,
    );
    let mut p = plan();
    p.nodes[1].after.clear();
    p.nodes.push(Node {
        title: "join".into(),
        owner: "chen".into(),
        after: vec![0, 1],
    });
    service.start_plan("r", p).unwrap();
    let result = tokio::time::timeout(Duration::from_secs(6), async {
        loop {
            let p = service.work_plans("r").unwrap().remove(0);
            if p.turns.iter().flatten().any(|t| t.status == TurnStatus::Failed)
                || p.turns[2].as_ref().is_some_and(|t| t.status == TurnStatus::Done)
            {
                break p;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await;
    let p = result.expect("join timed out");
    assert_eq!(
        p.turns[2].as_ref().and_then(|t| t.output.as_deref()),
        Some("joined"),
        "{:?}",
        p.turns
    );
    assert_eq!(p.state, "active");
    assert_eq!(service.list_turns("r").unwrap().len(), 3);
    let sessions: std::collections::HashSet<_> = p.turns.iter().flatten().map(|t| t.session_id.as_deref().unwrap()).collect();
    assert_eq!(
        sessions.len(),
        3,
        "each step needs its own execution context, including repeat owners"
    );
    assert!(sessions.iter().all(|sid| sid.contains(":work:")));
    use base64::{engine::general_purpose::STANDARD, Engine};
    let mut bytes = vec![];
    let mut encoder = png::Encoder::new(&mut bytes, 2, 2);
    encoder.set_color(png::ColorType::Rgba);
    let mut writer = encoder.write_header().unwrap();
    writer.write_image_data(&[0; 16]).unwrap();
    writer.finish().unwrap();
    let image = || {
        Some(super::pictures::Picture {
            reader: "xu".into(),
            data: STANDARD.encode(&bytes),
        })
    };
    assert!(service
        .send_picture("r", "inspect", Some(vec![Mention::All]), image())
        .await
        .is_err());
    let sent = service.send_picture("r", "inspect", None, image()).await.unwrap();
    assert_eq!(sent.turn_ids.len(), 1);
    assert_eq!(service.picture("r", &sent.message.id).unwrap(), Some(STANDARD.encode(&bytes)));
    let reply = tokio::time::timeout(Duration::from_secs(3), async {
        loop {
            let turns = service.list_turns("r").unwrap();
            if let Some(t) = turns.iter().find(|t| t.id == sent.turn_ids[0] && t.ended_at.is_some()) {
                break t.clone();
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await;
    let _ = tokio::time::timeout(Duration::from_secs(2), host.shutdown()).await;
    assert_eq!(reply.unwrap().output.as_deref(), Some("picture-ok @chen"));
    assert_eq!(service.list_turns("r").unwrap().len(), 4, "no picture relay");
}
