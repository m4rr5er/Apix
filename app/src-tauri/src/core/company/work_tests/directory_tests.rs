//! Exercise the real claim path without running a model. On the single-threaded
//! executor no spawned worker advances until the test explicitly yields.
use super::*;
use crate::core::company::{
    service::{CreateRoomInput, RoomPatch},
    CompanyService,
};
use std::path::Path;

fn create(s: &CompanyService, dir: &Path) -> Room {
    s.ensure_core_staff().unwrap();
    s.create_room(CreateRoomInput {
        leader_id:None,address:None,
        kind: RoomKind::Group,
        title: "QA".into(),
        employee_ids: vec!["chen".into(), "xu".into()],
        project_id: None,
        cwd: Some(dir.to_str().unwrap().to_owned()),
    })
    .unwrap()
}
fn start(s: &std::sync::Arc<CompanyService>, room: &Room, label: &str, owner: &str) -> Turn {
    let mut p = plan();
    p.nodes.truncate(1);
    p.id = label.to_owned();
    p.nodes[0].owner = owner.to_owned();
    s.start_plan(&room.id, p).unwrap();
    s.list_turns(&room.id)
        .unwrap()
        .into_iter()
        .find(|t| t.chain_id == label)
        .unwrap()
}
#[tokio::test(flavor = "current_thread")]
async fn overlapping_rooms_wait_until_teardown_even_after_stop() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("project");
    let sub = root.join("app");
    std::fs::create_dir_all(&sub).unwrap();
    for (first, second) in [(&root, &root), (&root, &sub), (&sub, &root)] {
        let svc = CompanyService::new(fixture(), dir.path().join("mem"), dir.path().join("ws"), None, None, true);
        let a = create(&svc, first);
        let b = create(&svc, second);
        let t = start(&svc, &a, "a", "chen");
        assert_eq!(t.status, TurnStatus::Running);
        svc.stop(&a.id, Some(t.id)).await.unwrap();
        assert_eq!(
            start(&svc, &b, "b", "xu").status,
            TurnStatus::Queued,
            "old runtime still holds the overlapping checkout"
        );
        assert!(svc
            .update_room(
                &a.id,
                RoomPatch {
                    cwd: Some(sub.to_str().unwrap().to_owned()),
                    ..Default::default()
                }
            )
            .is_err());
        tokio::time::timeout(std::time::Duration::from_secs(2), async {
            while svc.list_turns(&b.id).unwrap()[0].status == TurnStatus::Queued {
                tokio::task::yield_now().await;
            }
        })
        .await
        .expect("release wakes eligible work");
    }
}
/// Capture the file database after a tool starts and reopen without teardown.
#[tokio::test(flavor = "current_thread")]
async fn lost_tool_receipt_blocks_overlapping_room_after_restart() {
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("company.db");
    let root = dir.path().join("shared");
    let child = root.join("src");
    std::fs::create_dir_all(&child).unwrap();
    let svc = CompanyService::new(fixture(), dir.path().join("mem"), dir.path().join("ws"), None, None, true);
    let a = create(&svc, &root);
    let b = create(&svc, &child);
    let first = start(&svc, &a, "first", "chen");
    {
        let store = svc.lock();
        store.record_tool(&first, "incomplete", false, false).unwrap();
        store.conn.execute("VACUUM INTO ?1", [db.to_str().unwrap()]).unwrap();
    }
    let reopened = CompanyStore::open(&db).unwrap();
    reopened.quarantine_interrupted().unwrap();
    reopened.quarantine_interrupted().unwrap();
    let new = CompanyService::new(reopened, dir.path().join("mem"), dir.path().join("ws"), None, None, true);
    let second = start(&new, &b, "second", "xu");
    assert_eq!(
        second.status,
        TurnStatus::Queued,
        "reopening must preserve an unresolved directory claim"
    );
    assert_eq!(new.get_room(&a.id).unwrap().cwd, a.cwd);
    let status = new.directory_status(&a.id).unwrap();
    assert_eq!(status["holds"][0]["missing"], 1);
    assert_eq!(new.directory_status(&b.id).unwrap(), json!({"blocked":true,"holds":[]}));
    assert!(new.review_directory(&b.id, &first.id, "wrong room", &[]).is_err());
    assert!(new.review_directory(&a.id, &first.id, "  ", &[]).is_err());
    assert!(new
        .update_room(
            &a.id,
            RoomPatch {
                cwd: Some(child.to_string_lossy().to_string()),
                ..Default::default()
            }
        )
        .is_err());
    assert_eq!(new.list_turns(&b.id).unwrap()[0].status, TurnStatus::Queued);
    assert!(new
        .review_directory(&a.id, &first.id, "Verified local tool stopped", &[])
        .is_err());
    let mut review = ActionReview {
        reference: "wrong".into(),
        decision: "absent".into(),
        evidence: "no changes".into(),
    };
    assert!(new
        .review_directory(&a.id, &first.id, "checked", std::slice::from_ref(&review))
        .is_err());
    review.reference = status["holds"][0]["actions"][0]["reference"].as_str().unwrap().to_string();
    new.review_directory(&a.id, &first.id, "Verified local tool stopped", &[review])
        .unwrap();
    assert!(new.review_directory(&a.id, &first.id, "duplicate", &[]).is_err());
    assert_eq!(new.directory_status(&b.id).unwrap()["blocked"], false);
    assert_eq!(new.list_turns(&b.id).unwrap()[0].status, TurnStatus::Running);
    assert_eq!(new.list_turns(&a.id).unwrap()[0].status, TurnStatus::Blocked);
    assert_eq!(new.work_plans(&a.id).unwrap()[0].state, "paused");
    assert_eq!(new.attempt_evidence(&a.id, &first.id).unwrap()["completed"], 0);
}
#[tokio::test(flavor = "current_thread")]
async fn session_creation_failure_before_prompt_does_not_hold_a_directory() {
    let dir = tempfile::tempdir().unwrap();
    let svc = CompanyService::new(fixture(), dir.path().join("mem"), dir.path().join("ws"), None, None, true);
    let room = create(&svc, dir.path());
    let mut t = start(&svc, &room, "startup", "chen");
    t.session_id = Some(format!("company-{}-chen:work:{}", room.id, t.id));
    t.status = TurnStatus::Failed;
    t.error = Some("spawn failed".into());
    let s = svc.lock();
    s.update_turn(&t).unwrap();
    s.quarantine_interrupted().unwrap();
    drop(s);
    assert_eq!(svc.directory_status(&room.id).unwrap()["blocked"], false);
}
#[tokio::test(flavor = "current_thread")]
async fn dispatch_without_settlement_requires_review_before_the_first_tool_event() {
    let dir = tempfile::tempdir().unwrap();
    let svc = CompanyService::new(fixture(), dir.path().join("mem"), dir.path().join("ws"), None, None, true);
    let a = create(&svc, dir.path());
    let t = start(&svc, &a, "sent", "chen");
    let s = svc.lock();
    // Persisted execution session, but the host never returned a tool event or settlement.
    let mut sent = t.clone();
    sent.session_id = Some(format!("company-{}-chen:work:{}", a.id, t.id));
    s.update_turn(&sent).unwrap();
    assert!(s.record_settlement(&sent).is_err(), "settlement without a dispatch");
    s.prepare_dispatch(&sent, true).unwrap();
    assert!(s.prepare_dispatch(&sent, true).is_err());
    s.quarantine_interrupted().unwrap();
    assert!(s.record_settlement(&sent).is_err(), "late settlement after a hold");
    drop(s);
    let status = svc.directory_status(&a.id).unwrap();
    assert_eq!(status["blocked"], true, "unknown dispatch was treated as idle");
    assert_eq!(status["holds"][0]["missing"], 0);
    assert_eq!(status["holds"][0]["unknown"], true);
}
#[tokio::test(flavor = "current_thread")]
async fn paired_receipts_do_not_leave_a_permanent_hold() {
    let dir = tempfile::tempdir().unwrap();
    let svc = CompanyService::new(fixture(), dir.path().join("mem"), dir.path().join("ws"), None, None, true);
    let a = create(&svc, dir.path());
    let mut t = start(&svc, &a, "complete", "chen");
    let s = svc.lock();
    t.session_id = Some("settled-run".into());
    s.update_turn(&t).unwrap();
    s.prepare_dispatch(&t, true).unwrap();
    for (call, failed) in [("one", false), ("two", true)] {
        s.record_tool(&t, call, false, false).unwrap();
        s.record_tool(&t, call, true, failed).unwrap();
    }
    s.record_settlement(&t).unwrap();
    s.quarantine_interrupted().unwrap();
    drop(s);
    assert_eq!(svc.directory_status(&a.id).unwrap(), json!({"blocked":false,"holds":[]}));
}
#[tokio::test(flavor = "current_thread")]
async fn recovery_cannot_reassign_before_review_or_replay_an_unknown_effect() {
    let dir = tempfile::tempdir().unwrap();
    let svc = CompanyService::new(fixture(), dir.path().join("mem"), dir.path().join("ws"), None, None, true);
    let room = create(&svc, dir.path());
    let mut t = start(&svc, &room, "fenced", "chen");
    let s = svc.lock();
    t.session_id = Some("attempt".into());
    s.update_turn(&t).unwrap();
    s.prepare_dispatch(&t, true).unwrap();
    s.record_tool(&t, "unknown", false, false).unwrap();
    s.quarantine_interrupted().unwrap();
    assert!(
        s.reassign(&room.id, "fenced", 1, &t.id, "chen").is_err(),
        "unreviewed replay queued"
    );
}
#[tokio::test(flavor = "current_thread")]
async fn shared_device_holds_across_rooms_and_restart_until_review() {
    let dir = tempfile::tempdir().unwrap();
    let left = dir.path().join("left");
    let right = dir.path().join("right");
    std::fs::create_dir(&left).unwrap();
    std::fs::create_dir(&right).unwrap();
    let svc = CompanyService::new(fixture(), dir.path().join("mem"), dir.path().join("ws"), None, None, true);
    let a = create(&svc, &left);
    let b = create(&svc, &right);
    for (r, id, who, device) in [(&a, "a", "chen", "Test-Phone"), (&b, "b", "xu", "test-phone")] {
        let mut p = plan();
        p.nodes.truncate(1);
        p.id = id.into();
        p.nodes[0].owner = who.into();
        p.execution.device = Some(device.into());
        p.execution.dispatch_limit = Some(1);
        svc.start_plan(&r.id, p).unwrap();
    }
    let mut first = svc.list_turns(&a.id).unwrap().remove(0);
    let second = svc.list_turns(&b.id).unwrap().remove(0);
    assert_eq!(first.status, TurnStatus::Running);
    assert_eq!(second.status, TurnStatus::Queued);
    assert!(svc.work_plans(&b.id).unwrap()[0].device_waiting);
    assert!(svc.work_plans(&b.id).unwrap()[0].device_owner.is_none());
    assert_eq!(svc.work_plans(&a.id).unwrap()[0].device_owner.as_deref(),Some("chen"));
    first.session_id = Some("fixture-device-run".into());
    let db = dir.path().join("reopen.sqlite");
    {
        let store = svc.lock();
        store.update_turn(&first).unwrap();
        store.prepare_dispatch(&first, true).unwrap();
        assert!(store.prepare_dispatch(&first, true).is_err());
        store.record_settlement(&first).unwrap();
        store.conn.execute("VACUUM INTO ?1", [db.to_str().unwrap()]).unwrap();
    }
    let store = CompanyStore::open(&db).unwrap();
    store.quarantine_interrupted().unwrap();
    let reopened = CompanyService::new(store, dir.path().join("mem2"), dir.path().join("ws2"), None, None, true);
    assert_eq!(reopened.work_plans(&a.id).unwrap()[0].dispatches, 1);
    assert!(reopened.work_plans(&a.id).unwrap()[0].device_held);
    assert!(!reopened.work_plans(&b.id).unwrap()[0].device_held);
    assert_eq!(reopened.directory_status(&a.id).unwrap()["holds"][0]["device"], "test-phone");
    assert_eq!(reopened.directory_status(&a.id).unwrap()["holds"][0]["queue"], json!([]), "foreign waiters must not be exposed");
    assert!(reopened.review_directory(&b.id, &first.id, "wrong room", &[]).is_err());
    reopened.change_plan(&b.id, "b", 1, "resume").await.unwrap();
    assert_eq!(reopened.list_turns(&b.id).unwrap()[0].status, TurnStatus::Queued);
    reopened
        .review_directory(&a.id, &first.id, "Verified device is idle", &[])
        .unwrap();
    assert_eq!(reopened.list_turns(&b.id).unwrap()[0].status, TurnStatus::Running);
}
#[tokio::test(flavor = "current_thread")]
async fn interrupted_revision_needs_directory_review_before_it_can_be_rearmed() {
    let dir = tempfile::tempdir().unwrap();
    let service = |store| CompanyService::new(store, dir.path().join("mem"), dir.path().join("ws"), None, None, true);
    let svc = service(fixture());
    let room = create(&svc, dir.path());
    let r = &room.id;
    let mut old = start(&svc, &room, "amended", "chen");
    let sid = format!("company-{r}-chen:work:{}", old.id);
    old.session_id = Some(sid.clone());
    let copy = dir.path().join("interrupted.sqlite");
    {
        let store = svc.lock();
        store.update_turn(&old).unwrap();
        store.prepare_dispatch(&old, true).unwrap();
        store.record_tool(&old, "write", false, false).unwrap();
    }
    assert!(svc.can_approve_tool(&sid));
    let mut revised = svc.work_plans(r).unwrap().remove(0).plan;
    revised.goal = "current report".into();
    svc.interrupt_and_revise(r, 1, revised).await.unwrap();
    assert!(!svc.can_approve_tool(&sid));
    {
        let store = svc.lock();
        old.status = TurnStatus::Done;
        old.output = Some("late output".into());
        assert!(!store.settle_managed(&old).unwrap());
        assert!(store.record_tool(&old, "write", true, false).is_err());
        store.conn.execute("VACUUM INTO ?1", [copy.to_str().unwrap()]).unwrap();
    }
    let store = CompanyStore::open(&copy).unwrap();
    store.quarantine_interrupted().unwrap();
    let recovered = service(store);
    let reconcile = || recovered.review_amendment(r, "amended", 2, "checked revision");
    let status = recovered.directory_status(r).unwrap();
    assert_eq!(status["holds"][0]["unknown"], true);
    assert_eq!(status["holds"][0]["missing"], 1);
    assert!(reconcile().is_err(), "revision armed before checking missing receipt");
    let pending = recovered.work_plans(r).unwrap().remove(0);
    assert_eq!(pending.state, "paused");
    assert_eq!(pending.prior_operations[0].pending, 1);
    assert_eq!(pending.dispatches, 1);
    assert!(pending.delivery.is_none());
    let review = ActionReview {
        reference: status["holds"][0]["actions"][0]["reference"].as_str().unwrap().into(),
        decision: "applied".into(),
        evidence: "checked isolated output".into(),
    };
    recovered.review_directory(r, &old.id, "verified original workspace", &[review]).unwrap();
    assert!(recovered.lock().dispatchable(r).unwrap().is_empty());
    assert_eq!(recovered.work_plans(r).unwrap()[0].prior_operations[0].pending, 1);
    reconcile().unwrap();
    assert!(reconcile().is_err());
    let current = recovered.work_plans(r).unwrap().remove(0);
    assert_eq!(current.rev, 2);
    assert_ne!(current.turns[0].as_ref().unwrap().id, old.id);
    assert!(current.prior_operations.is_empty());
    assert!(!recovered.list_messages(r, None, 50).unwrap().iter().any(|m| m.body == "late output"));
}

#[tokio::test(flavor = "current_thread")]
async fn adjacent_directories_do_not_interfere() {
    let dir = tempfile::tempdir().unwrap();
    let svc = CompanyService::new(fixture(), dir.path().join("mem"), dir.path().join("ws"), None, None, true);
    for (name, employee) in [("app", "chen"), ("app-test", "xu")] {
        let path = dir.path().join(name);
        std::fs::create_dir(&path).unwrap();
        assert_eq!(start(&svc, &create(&svc, &path), name, employee).status, TurnStatus::Running);
    }
}
