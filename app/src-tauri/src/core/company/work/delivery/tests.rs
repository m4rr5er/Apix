use super::*;
use crate::core::company::work_tests::fixture;

fn setup() -> CompanyStore {
    let s = fixture();
    s.ensure_leader().unwrap();
    s.conn
        .execute(
            "INSERT INTO room_teams(room,leader) VALUES('r',?1)",
            [LEADER_ID],
        )
        .unwrap();
    s.conn
        .execute_batch(r#"UPDATE rooms SET employee_ids='["chen","xu","lin"]' WHERE id='r'"#)
        .unwrap();
    let p:Plan=serde_json::from_value(json!({"id":"packet","kind":"main","goal":"offline preview","criteria":"960 px","delivery_owner":"chen","independent_review":true,"execution":{"rework_limit":1},"nodes":[{"owner":"chen","title":"preview","after":[]},{"owner":"xu","title":"sample","after":[]},{"owner":"lin","title":"review","after":[0,1]}]})).unwrap();
    s.create_plan("r", p).unwrap();
    s
}
fn start(s: &CompanyStore, id: &str) -> Turn {
    let mut t = s
        .dispatchable("r")
        .unwrap()
        .into_iter()
        .find(|t| t.employee_id == id)
        .unwrap();
    t.status = TurnStatus::Running;
    s.update_turn(&t).unwrap();
    t
}
fn deliver(s: &CompanyStore, id: &str) -> Turn {
    let mut t = start(s, id);
    t.status = TurnStatus::Done;
    t.output = Some(format!("{id} private test output"));
    assert!(s.settle_managed(&t).unwrap());
    t
}
fn verdict(s: &CompanyStore, pass: bool) -> Turn {
    let mut t = start(s, "lin");
    let raw = s.review_request(&t).unwrap().unwrap().0;
    let candidate = serde_json::from_str::<Value>(&raw).unwrap()["candidate"].clone();
    t.output =
        Some(json!({"passed":pass,"reason":"compared text","candidate":candidate}).to_string());
    t.status = TurnStatus::Done;
    assert!(s.settle_managed(&t).unwrap());
    t
}
fn view(s: &CompanyStore) -> Value {
    s.plans("r").unwrap().remove(0).delivery.unwrap()
}
#[test]
fn rejected_candidate_requires_targeted_rework_and_a_new_review() {
    let s = setup();
    let previous = deliver(&s, "chen");
    let retained = deliver(&s, "xu");
    let rejected = verdict(&s, false);
    assert!(s.submit_packet("r", "packet", 1, "fake").is_err());
    assert!(s
        .rework_quality("r", "packet", 1, 2, &rejected.id, "approve")
        .is_err());
    assert!(s
        .rework_quality("r", "packet", 1, 0, &previous.id, "preview")
        .is_err());
    s.rework_quality("r", "packet", 1, 0, &previous.id, "fix 960 px")
        .unwrap();
    let p = s.plan_row("r", "packet").unwrap();
    assert_eq!(p.rev, 2);
    assert!(p.turns[2].is_none());
    assert_eq!(p.turns[1].as_ref().unwrap().id, retained.id);
    let next = deliver(&s, "chen");
    assert_ne!(previous.id, next.id);
    let second = verdict(&s, true);
    assert_ne!(second.id, rejected.id);
    assert!(s
        .rework_quality("r", "packet", 2, 0, &next.id, "again")
        .is_err());
    let v = view(&s);
    assert_eq!(v["phase"], "ready");
    let digest = v["digest"].as_str().unwrap();
    assert!(s
        .accept_packet("r", "packet", 2, "tested", Some(digest))
        .is_err());
    let seq = s.next_seq("r").unwrap();
    assert!(s.submit_packet("r", "packet", 2, digest).unwrap());
    assert!(!s.submit_packet("r", "packet", 2, digest).unwrap());
    assert_eq!(s.next_seq("r").unwrap(), seq + 1);
    let summary = s.list_messages("r", None, 1).unwrap().remove(0);
    assert_eq!(summary.author_id.as_deref(), Some(LEADER_ID));
    assert!(!summary.body.contains("private test output"));
    assert_eq!(view(&s)["phase"], "submitted");
    assert!(s
        .accept_packet("r", "packet", 2, "tested", Some("stale"))
        .is_err());
    s.accept_packet("r", "packet", 2, "tested", Some(digest))
        .unwrap();
    assert_eq!(view(&s)["phase"], "accepted");
    assert_eq!(view(&s)["entries"][0]["turn"], next.id);
}
#[test]
fn unresolved_actions_stale_authority_or_changed_output_block_signoff() {
    let s = setup();
    let mut t = deliver(&s, "chen");
    deliver(&s, "xu");
    verdict(&s, true);
    let ready = view(&s);
    let digest = ready["digest"].as_str().unwrap();
    s.conn
        .execute("INSERT INTO work_dispatches VALUES(?1,1)", [&t.id])
        .unwrap();
    assert_eq!(view(&s)["phase"], "held");
    assert!(s.submit_packet("r", "packet", 1, digest).is_err());
    s.conn
        .execute("INSERT INTO work_settlements VALUES(?1,2)", [&t.id])
        .unwrap();
    s.conn.execute("INSERT INTO work_directories(turn_id,room_id,directory,phase,updated) VALUES(?1,'r','temporary','held',1)",[&t.id]).unwrap();
    assert_eq!(view(&s)["phase"], "held");
    s.conn
        .execute(
            "UPDATE work_directories SET phase='reviewed',evidence='verified'",
            [],
        )
        .unwrap();
    let fresh = view(&s);
    let digest = fresh["digest"].as_str().unwrap();
    s.submit_packet("r", "packet", 1, digest).unwrap();
    s.conn
        .execute("UPDATE room_teams SET generation=generation+1", [])
        .unwrap();
    assert_eq!(view(&s)["phase"], "ready");
    assert!(s
        .accept_packet("r", "packet", 1, "proof", Some(digest))
        .is_err());
    t.output = Some("tampered".into());
    s.update_turn(&t).unwrap();
    assert_eq!(view(&s)["phase"], "invalid");
}
#[test]
fn an_accepted_packet_cannot_display_changed_text_as_signed_off() {
    let s=setup();let mut first=deliver(&s,"chen");deliver(&s,"xu");verdict(&s,true);
    let current=view(&s);let hash=current["digest"].as_str().unwrap();
    s.submit_packet("r","packet",1,hash).unwrap();
    s.accept_packet("r","packet",1,"checked",Some(hash)).unwrap();
    first.output=Some("unreviewed replacement".into());s.update_turn(&first).unwrap();
    assert_eq!(view(&s)["phase"],"invalid");
}
#[test]
fn quiet_notice_is_deduplicated_and_failure_pause_does_not_replay() {
    let s = setup();
    let t = start(&s, "chen");
    assert!(s.watch_alert(&t, false).unwrap());
    assert!(!s.watch_alert(&t, false).unwrap());
    assert_eq!(s.dispatchable("r").unwrap().len(), 1);
    assert!(s.watch_alert(&t, true).unwrap());
    assert!(!s.watch_alert(&t, true).unwrap());
    let p = s.plans("r").unwrap().remove(0);
    assert_eq!(p.state, "paused");
    assert_eq!(p.alerts.len(), 2);
    assert!(s.dispatchable("r").unwrap().is_empty());
    assert_eq!(s.list_chain("packet").unwrap().len(), 2);
}
