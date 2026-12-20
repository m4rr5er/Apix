//! Exercise reservation, settlement, review and re-claim without a model. Tests
//! never yield to the worker spawned after a successful claim.
use super::*;
use crate::core::company::{work::Plan, work_tests::fixture};
use serde_json::Value;

fn plan(id: &str, kind: &str, owner: &str) -> Plan {
    serde_json::from_value(json!({"id":id,"kind":kind,"goal":id,"criteria":"offline preview","execution":{"device":"Display-A","dispatch_limit":1},"nodes":[{"title":id,"owner":owner,"after":[]}]})).unwrap()
}
fn setup(settled: bool) -> (tempfile::TempDir, Arc<CompanyService>, Turn) {
    let dir = tempfile::tempdir().unwrap();
    let s = fixture();
    s.ensure_leader().unwrap();
    s.conn
        .execute(
            "INSERT INTO room_teams(room,leader) VALUES('r',?1)",
            [LEADER_ID],
        )
        .unwrap();
    s.create_plan("r", plan("previous", "quick", "chen"))
        .unwrap();
    let svc = CompanyService::new(
        s,
        dir.path().join("mem"),
        dir.path().join("ws"),
        None,
        None,
        true,
    );
    let (mut t, _) = svc.claim_next("r").unwrap().unwrap();
    {
        let db = svc.lock();
        t.session_id = Some(format!("company-r-chen:work:{}", t.id));
        db.update_turn(&t).unwrap();
        db.prepare_dispatch(&t, true).unwrap();
        db.create_plan("r", plan("report", "main", "xu")).unwrap();
        db.create_plan("r", plan("side", "quick", "chen")).unwrap();
        if settled {
            db.record_settlement(&t).unwrap();
        }
        t.status = TurnStatus::Done;
        t.output = Some("checked".into());
        assert!(db.settle_managed(&t).unwrap());
        db.retire_directory(&t.id).unwrap();
    }
    svc.running.lock().unwrap().remove(&t.id);
    (dir, svc, t)
}
fn queue(s: &CompanyService) -> Vec<Value> {
    s.directory_status("r").unwrap()["holds"][0]["queue"]
        .as_array()
        .unwrap()
        .clone()
}
fn transfer(s: &Arc<CompanyService>, source: &Turn, row: &Value) -> Result<(), String> {
    s.review_resource(
        "r",
        &source.id,
        "verified display idle",
        &[],
        Some(row["scope"].as_str().unwrap()),
    )
}
fn original_held(s: &CompanyService, t: &Turn) {
    let status = s.directory_status("r").unwrap();
    assert_eq!(status["holds"][0]["turnId"], t.id);
    assert_eq!(status["holds"][0]["device"], "display-a");
    let db = s.lock();
    assert_eq!(
        db.conn
            .query_row("SELECT count(*) FROM device_transfers", [], |r| r
                .get::<_, usize>(0))
            .unwrap(),
        0
    );
    assert_eq!(db.dispatchable("r").unwrap().len(), 2);
}
#[tokio::test(flavor = "current_thread")]
async fn reviewed_target_takes_the_device_atomically_and_only_once() {
    let (_dir, s, t) = setup(true);
    let q = queue(&s);
    assert_eq!(q.len(), 2);
    assert_eq!(q[0]["kind"], "quick");
    assert_eq!(q[1]["kind"], "main");
    assert!(s
        .review_resource("r", &t.id, " ", &[], q[1]["scope"].as_str())
        .is_err());
    original_held(&s, &t);
    transfer(&s, &t, &q[1]).unwrap();
    assert!(transfer(&s, &t, &q[1]).is_err());
    let board = s.work_plans("r").unwrap();
    let main = board.iter().find(|p| p.plan.id == "report").unwrap();
    let side = board.iter().find(|p| p.plan.id == "side").unwrap();
    assert_eq!(main.turns[0].as_ref().unwrap().status, TurnStatus::Running);
    assert_eq!(main.device_owner.as_deref(), Some("xu"));
    assert_eq!(main.device_receipts.len(), 1);
    assert_eq!(main.device_receipts[0]["from"], "chen");
    assert_eq!(main.device_receipts[0]["to"], "xu");
    assert_eq!(side.turns[0].as_ref().unwrap().status, TurnStatus::Queued);
    assert!(side.device_receipts.is_empty());
    assert_eq!(main.dispatches, 0, "claim is not a prompt");
    assert_eq!(s.running.lock().unwrap().len(), 1);
}
#[tokio::test(flavor = "current_thread")]
async fn transfer_receipt_survives_restart_without_replaying_the_claim() {
    let (dir, s, t) = setup(true);
    let target = queue(&s)[1].clone();
    transfer(&s, &t, &target).unwrap();
    let file = dir.path().join("transfer.sqlite");
    {
        let db = s.lock();
        let mut next = db.list_chain("report").unwrap().remove(0);
        next.session_id = Some("isolated-receiver".into());
        db.update_turn(&next).unwrap();
        db.prepare_dispatch(&next, true).unwrap();
        db.conn
            .execute("VACUUM INTO ?1", [file.to_str().unwrap()])
            .unwrap();
    }
    let db = CompanyStore::open(&file).unwrap();
    db.quarantine_interrupted().unwrap();
    db.quarantine_interrupted().unwrap();
    let reopened = CompanyService::new(
        db,
        dir.path().join("mem"),
        dir.path().join("ws"),
        None,
        None,
        true,
    );
    assert!(transfer(&reopened, &t, &target).is_err());
    let status = reopened.directory_status("r").unwrap();
    assert_eq!(status["holds"].as_array().unwrap().len(), 1);
    assert_eq!(status["holds"][0]["turnId"], target["turnId"]);
    assert_eq!(status["holds"][0]["unknown"], true);
    assert!(queue(&reopened).is_empty());
    let plans = reopened.work_plans("r").unwrap();
    let receiver = plans.iter().find(|p| p.plan.id == "report").unwrap();
    assert_eq!(receiver.device_receipts.len(), 1);
    assert_eq!(
        receiver.turns[0].as_ref().unwrap().status,
        TurnStatus::Blocked
    );
    assert_eq!(receiver.dispatches, 1);
    assert!(reopened.claim_next("r").unwrap().is_none());
}

#[tokio::test(flavor = "current_thread")]
async fn stale_or_unavailable_transfer_rolls_back_the_entire_review() {
    let (_dir, s, t) = setup(true);
    let old = queue(&s)[1].clone();
    {
        let db = s.lock();
        db.control_plan("r", "report", 1, "pause").unwrap();
        db.control_plan("r", "report", 1, "resume").unwrap();
    }
    assert!(transfer(&s, &t, &old).is_err());
    original_held(&s, &t);
    let q = queue(&s)[1].clone();
    assert_ne!(old["scope"], q["scope"]);
    s.exiting.store(true, std::sync::atomic::Ordering::Release);
    assert!(transfer(&s, &t, &q).is_err());
    original_held(&s, &t);
    s.exiting.store(false, std::sync::atomic::Ordering::Release);
    s.lock().conn.execute_batch("CREATE TRIGGER reject_transfer BEFORE INSERT ON device_transfers BEGIN SELECT RAISE(ABORT,'test rollback'); END;").unwrap();
    assert!(transfer(&s, &t, &q).unwrap_err().contains("test rollback"));
    original_held(&s, &t);
    assert!(s.running.lock().unwrap().is_empty());
    s.lock()
        .conn
        .execute_batch("DROP TRIGGER reject_transfer;UPDATE room_teams SET generation=2")
        .unwrap();
    assert!(transfer(&s, &t, &q).is_err());
    original_held(&s, &t);
}
#[tokio::test(flavor = "current_thread")]
async fn ordinary_release_respects_aging_and_unknown_outcomes_never_offer_a_transfer() {
    let (_dir, s, t) = setup(false);
    assert!(queue(&s).is_empty());
    assert!(s
        .review_resource("r", &t.id, "unsettled", &[], Some(&"a".repeat(64)))
        .is_err());
    original_held(&s, &t);
    let (_dir, s, t) = setup(true);
    s.lock()
        .conn
        .execute("UPDATE turns SET created_at=1 WHERE chain_id='report'", [])
        .unwrap();
    assert_eq!(queue(&s)[0]["kind"], "main");
    s.review_directory("r", &t.id, "ordinary release", &[])
        .unwrap();
    let db = s.lock();
    assert_eq!(
        db.list_chain("report").unwrap()[0].status,
        TurnStatus::Running
    );
    assert_eq!(db.list_chain("side").unwrap()[0].status, TurnStatus::Queued);
}

#[test]
fn independent_nodes_run_in_parallel_and_aggregate_plus_one_receipts() {
    let dir = tempfile::tempdir().unwrap();
    let project = dir.path().join("project");
    std::fs::create_dir(&project).unwrap();
    let s = fixture();
    s.ensure_leader().unwrap();
    s.conn
        .execute(
            "INSERT INTO room_teams(room,leader) VALUES('r',?1)",
            [LEADER_ID],
        )
        .unwrap();
    s.conn
        .execute(
            "UPDATE rooms SET cwd=?1, parallel_limit=4, employee_ids=?2 WHERE id='r'",
            rusqlite::params![
                project.to_str().unwrap(),
                json!(["chen", "xu", "lin"]).to_string()
            ],
        )
        .unwrap();
    let plan: Plan = serde_json::from_value(json!({
        "id":"parallel",
        "kind":"main",
        "goal":"创建三个文件",
        "criteria":"三个文件都创建",
        "nodes":[
            {"owner":"chen","title":"创建 docs/a.md","after":[]},
            {"owner":"xu","title":"创建 docs/b.md","after":[]},
            {"owner":"lin","title":"创建 docs/c.md","after":[]}
        ]
    }))
    .unwrap();
    s.create_plan("r", plan).unwrap();
    let svc = CompanyService::new(
        s,
        dir.path().join("mem"),
        dir.path().join("ws"),
        None,
        None,
        true,
    );
    let (first, dir_a) = svc.claim_next("r").unwrap().unwrap();
    let (second, dir_b) = svc.claim_next("r").unwrap().unwrap();
    let (third, dir_c) = svc.claim_next("r").unwrap().unwrap();
    assert_eq!(dir_a, dir_b);
    assert_eq!(dir_b, dir_c);
    assert_eq!(svc.running.lock().unwrap().len(), 3, "three independent nodes are claimed concurrently");
    let leader_name = svc.lock().get_employee(LEADER_ID).unwrap().unwrap().name;
    for (mut turn, output) in [
        (first.clone(), "full delivery A"),
        (second.clone(), "full delivery B"),
        (third.clone(), "full delivery C"),
    ] {
        turn.status = TurnStatus::Done;
        turn.output = Some(output.into());
        assert!(svc.lock().settle_managed(&turn).unwrap());
    }
    let messages = svc.list_messages("r", None, 50).unwrap();
    let employee_messages: Vec<_> = messages
        .iter()
        .filter(|m| m.author_kind == AuthorKind::Employee)
        .collect();
    assert_eq!(employee_messages.len(), 1, "only the first finisher posts a completion bubble");
    let anchor = employee_messages[0];
    assert_eq!(anchor.body, format!("@{} 做好了", leader_name));
    let mut reactors: Vec<_> = anchor
        .reactions
        .iter()
        .filter(|r| r.emoji == "+1")
        .map(|r| r.employee_id.clone())
        .collect();
    reactors.sort();
    let mut expected = vec![second.employee_id.clone(), third.employee_id.clone()];
    expected.sort();
    assert_eq!(reactors, expected, "later completions append +1 avatars");
    let board = svc.work_plans("r").unwrap().remove(0);
    assert_eq!(board.turns[0].as_ref().unwrap().output.as_deref(), Some("full delivery A"));
    assert_eq!(board.turns[1].as_ref().unwrap().output.as_deref(), Some("full delivery B"));
    assert_eq!(board.turns[2].as_ref().unwrap().output.as_deref(), Some("full delivery C"));
}
