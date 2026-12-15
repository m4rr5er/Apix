//! Use a reopened SQLite connection so no in-process state can authorize recovery.
use super::*;
fn interrupted() -> (CompanyStore, Turn, tempfile::TempDir) {
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("company.db");
    let s = crate::core::company::work_tests::fixture();
    let mut e = s.get_employee("chen").unwrap().unwrap();
    e.model_chain = vec!["local/reader".into()];
    s.upsert_employee(&e).unwrap();
    let p=serde_json::from_value(json!({"id":"draft","goal":"preserve 731","criteria":"never send","kind":"main","nodes":[{"owner":"chen","title":"write","after":[]},{"owner":"xu","title":"review","after":[0]}]})).unwrap();
    s.create_plan("r", p).unwrap();
    let mut t = s.dispatchable("r").unwrap().remove(0);
    t.status = TurnStatus::Running;
    t.session_id = Some("run".into());
    s.update_turn(&t).unwrap();
    s.conn
        .execute(
            "INSERT INTO work_directories(turn_id,room_id,directory,phase,updated) VALUES(?1,'r',?2,'live',0)",
            params![t.id, dir.path().to_str().unwrap()],
        )
        .unwrap();
    s.prepare_dispatch(&t, true).unwrap();
    s.record_tool(&t, "one", false, false).unwrap();
    s.record_tool(&t, "one", true, false).unwrap();
    s.checkpoint(&t, "progress", "first paragraph").unwrap();
    s.conn.execute("VACUUM INTO ?1", [db.to_str().unwrap()]).unwrap();
    drop(s);
    let s = CompanyStore::open(&db).unwrap();
    s.quarantine_interrupted().unwrap();
    let t = s.get_turn(&t.id).unwrap().unwrap();
    assert!(s.rebuild_preview(&t).is_err());
    s.conn
        .execute(
            "UPDATE work_directories SET phase='reviewed',evidence='verified' WHERE phase='held'",
            [],
        )
        .unwrap();
    (s, t, dir)
}
fn recover(s: &CompanyStore, t: &Turn) -> Rebuild {
    let v = s.rebuild_preview(t).unwrap();
    let hash = v["manifest"].as_str().unwrap();
    assert!(s.reserve_rebuild("r", &t.id, 1, "old", "conclude").is_err());
    let job = s.reserve_rebuild("r", &t.id, 1, hash, "conclude").unwrap();
    assert!(s.reserve_rebuild("r", &t.id, 1, hash, "again").is_err());
    job
}
#[tokio::test(flavor = "current_thread")]
async fn recovery_obeys_employee_capacity_and_wakes_waiting_rooms() {
    let (s, t, dir) = interrupted();
    let preview = s.rebuild_preview(&t).unwrap();
    let hash = preview["manifest"].as_str().unwrap();
    let mut other = s.get_room("r").unwrap().unwrap();
    other.id = "parallel".into();
    s.insert_room(&other).unwrap();
    let spec=serde_json::from_value(json!({"id":"waiting","goal":"check","criteria":"read","kind":"quick","nodes":[{"owner":"chen","title":"test","after":[]}]})).unwrap();
    s.create_plan("parallel", spec).unwrap();
    let mut waiting = s.dispatchable("parallel").unwrap().remove(0);
    waiting.status = TurnStatus::Running;
    s.update_turn(&waiting).unwrap();
    let svc = CompanyService::new(s, dir.path().join("mem"), dir.path().join("ws"), None, None, true);
    assert!(
        svc.begin_rebuild("r", &t.id, 1, hash, "finish").is_err(),
        "busy employee admitted"
    );
    waiting.status = TurnStatus::Queued;
    svc.lock().update_turn(&waiting).unwrap();
    let job = svc.begin_rebuild("r", &t.id, 1, hash, "finish").unwrap();
    assert!(
        svc.lock().control_plan("r", "draft", 2, "resume").is_err(),
        "plan resumed during rebuild"
    );
    svc.pump("parallel".into());
    assert_eq!(svc.lock().get_turn(&waiting.id).unwrap().unwrap().status, TurnStatus::Queued);
    svc.lock().complete_rebuild(&job, &answer(&job)).unwrap();
    drop(job);
    assert_eq!(svc.lock().get_turn(&waiting.id).unwrap().unwrap().status, TurnStatus::Running);
}
fn answer(job: &Rebuild) -> String {
    json!({"ticket":job.ticket,"complete":true,"text":"conclusion"}).to_string()
}
#[test]
fn recovery_rebuild_is_single_use_and_never_wakes_children() {
    let (s, t, _dir) = interrupted();
    let job = recover(&s, &t);
    for word in ["731", "never send", "first paragraph", "conclude"] {
        assert!(job.input.contains(word));
    }
    assert!(s.complete_rebuild(&job, "{}").is_err());
    s.complete_rebuild(&job, &answer(&job)).unwrap();
    assert!(s.complete_rebuild(&job, &answer(&job)).is_err());
    let p = s.plans("r").unwrap().remove(0);
    assert_eq!(p.state, "paused");
    assert_eq!(p.rev, 2);
    assert!(p.turns[1].is_none());
    s.control_plan("r", "draft", 2, "resume").unwrap();
    assert_eq!(s.dispatchable("r").unwrap().len(), 1);
}
#[test]
fn recovery_rejects_corrupt_receipts_before_preview() {
    let (s, t, _dir) = interrupted();
    s.conn
        .execute("UPDATE work_events SET recorded=0 WHERE kind='end'", [])
        .unwrap();
    assert!(s.rebuild_preview(&t).is_err(), "altered receipt was trusted");
}
#[test]
fn recovery_rejects_late_answers_after_interrupt_or_authorization_change() {
    for mode in ["cancel", "restart", "instruction", "roster", "manager", "damaged", "ticket", "reopen"] {
        let (s, t, dir) = interrupted();
        let job = recover(&s, &t);
        match mode {
            "cancel" => s.control_plan("r", "draft", 2, "cancel").unwrap(),
            "restart" => s.quarantine_interrupted().unwrap(),
            "instruction" => s
                .insert_message(&Message::new("r", s.next_seq("r").unwrap(), AuthorKind::Owner, None, "stop"))
                .unwrap(),
            "roster" => {
                let mut r = s.get_room("r").unwrap().unwrap();
                r.employee_ids.push("lin".into());
                s.update_room(&r).unwrap();
            }
            "manager" => {
                s.ensure_leader().unwrap();
                s.conn.execute("INSERT INTO room_teams(room,leader,generation) VALUES('r',?1,2)",[LEADER_ID]).unwrap();
            }
            "damaged" => {
                s.conn
                    .execute("UPDATE work_snapshots SET digest='bad' WHERE turn_id=?1", [&job.turn.id])
                    .unwrap();
            }
            "ticket" => {
                s.conn.execute("DELETE FROM work_rebuilds", []).unwrap();
            }
            _ => {
                drop(s);
                let reopened = CompanyStore::open(&dir.path().join("company.db")).unwrap();
                reopened.quarantine_interrupted().unwrap();
                assert!(reopened.dispatchable("r").unwrap().is_empty());
                assert!(reopened.complete_rebuild(&job, &answer(&job)).is_err());
                continue;
            }
        }
        assert!(s.complete_rebuild(&job, &answer(&job)).is_err(), "{mode}");
        assert!(s.dispatchable("r").unwrap().is_empty());
    }
}
