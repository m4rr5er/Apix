use super::{types::*, CompanyService, CompanyStore};
use serde_json::json;

use super::organization::{CardAction, LeaderCard};
fn propose(svc: &CompanyService) -> (String, String, LeaderCard) {
    svc.ensure_core_staff().unwrap();
    let e = svc
        .patch_profile(
            LEADER_ID,
            serde_json::from_value(json!({"model_chain":["fixture/lead"]})).unwrap(),
        )
        .unwrap();
    let room = svc
        .create_room(
            serde_json::from_value(json!({"kind":"dm","title":"Report","employeeIds":[LEADER_ID]}))
                .unwrap(),
        )
        .unwrap();
    let msg = Message::new(
        &room.id,
        1,
        AuthorKind::Owner,
        None,
        "为离线报表项目拟一位管理者",
    );
    let t:Turn=serde_json::from_value(json!({"id":uuid::Uuid::new_v4().to_string(),"room_id":room.id,"chain_id":msg.id,"trigger_message_id":msg.id,"employee_id":LEADER_ID,"reason":"owner-dm","depth":0,"status":"running","tool_count":0,"created_at":1})).unwrap();
    {
        let s = svc.lock();
        s.insert_message(&msg).unwrap();
        s.insert_turn(&t).unwrap();
        let mut answer = json!({"lines":["好的。","请核对岗位。"],"draft":{"name":"陆川","role":"报表负责人","purpose":"分解需求，协调验收","persona":"简短直接"}});
        answer["draft"]["builtin"] = json!(true);
        assert!(s
            .publish_dialogue(&room, &e, &t, &answer.to_string())
            .is_err());
        answer["draft"].as_object_mut().unwrap().remove("builtin");
        s.publish_dialogue(&room, &e, &t, &answer.to_string())
            .unwrap();
        assert!(s
            .publish_dialogue(&room, &e, &t, &answer.to_string())
            .is_err());
    }
    let msgs = svc.list_messages(&room.id, None, 20).unwrap();
    assert_eq!(msgs.len(), 2);
    assert_eq!(msgs[1].body, "@老板 好的。\n\n请核对岗位。");
    (
        room.id,
        msgs[1].id.clone(),
        msgs[1].leader_card.clone().unwrap(),
    )
}
#[test]
fn confirmed_revision_is_idempotent_after_reopen_and_not_an_executor() {
    let dir = tempfile::tempdir().unwrap();
    let svc = service(&dir);
    let (r, m, c) = propose(&svc);
    assert_eq!(svc.list_employees().unwrap().len(), 2);
    assert!(svc
        .leader_card("other", &m, &c.revision, CardAction::Confirm)
        .is_err());
    let mut draft = c.draft;
    draft.name = "秦羽".into();
    let revised = svc
        .leader_card(&r, &m, &c.revision, CardAction::Revise { draft })
        .unwrap();
    assert!(svc
        .leader_card(&r, &m, &c.revision, CardAction::Confirm)
        .is_err());
    let id = svc
        .leader_card(&r, &m, &revised.revision, CardAction::Confirm)
        .unwrap()
        .employee
        .unwrap();
    drop(svc);
    let svc = service(&dir);
    svc.ensure_core_staff().unwrap();
    assert_eq!(
        svc.leader_card(&r, &m, &revised.revision, CardAction::Confirm)
            .unwrap()
            .employee
            .unwrap(),
        id
    );
    let e = svc.lock().get_employee(&id).unwrap().unwrap();
    assert_eq!(e.name, "秦羽");
    assert_eq!(e.staff_kind, StaffKind::ProjectLeader);
    assert!(!e.executor());
    assert!(svc
        .assign_skill("test", "test", std::slice::from_ref(&id))
        .is_err());
    assert!(svc
        .create_room(
            serde_json::from_value(
                json!({"kind":"group","title":"Reports","employeeIds":[id,"other"]})
            )
            .unwrap()
        )
        .is_err());
    let dm = svc
        .create_room(
            serde_json::from_value(json!({"kind":"dm","title":"Reports","employeeIds":[id]}))
                .unwrap(),
        )
        .unwrap();
    assert!(svc.delete_employee(&id).is_err());
    let plan=serde_json::from_value(json!({"id":"report","kind":"main","goal":"report","criteria":"done","nodes":[{"owner":id,"title":"write","after":[]}]})).unwrap();
    assert!(svc.lock().create_plan(&dm.id, plan).is_err());
    let mut spoof = e;
    spoof.staff_kind = StaffKind::Employee;
    assert!(svc.upsert_employee(spoof.clone()).is_err());
    assert_eq!(svc.list_employees().unwrap().len(), 3);
    for (table, total) in [
        ("hr_receipts", 1),
        ("work_dispatches", 0),
        ("work_plans", 0),
    ] {
        assert_eq!(
            svc.lock()
                .conn
                .query_row(&format!("SELECT count(*) FROM {table}"), [], |r| r
                    .get::<_, usize>(0))
                .unwrap(),
            total
        );
    }
    svc.archive_room(&dm.id, true).unwrap();
    svc.delete_employee(&id).unwrap();
    assert!(svc.upsert_employee(spoof).is_err());
    assert!(svc
        .leader_card(&r, &m, &revised.revision, CardAction::Confirm)
        .is_err());
}
#[test]
fn stale_cancelled_or_failed_confirmation_cannot_hire() {
    let dir = tempfile::tempdir().unwrap();
    let svc = service(&dir);
    let (r, m, c) = propose(&svc);
    svc.lock().conn.execute_batch("CREATE TRIGGER fail_receipt BEFORE INSERT ON hr_receipts BEGIN SELECT RAISE(ABORT,'disk error');END;").unwrap();
    assert!(svc
        .leader_card(&r, &m, &c.revision, CardAction::Confirm)
        .is_err());
    svc.lock()
        .conn
        .execute_batch("DROP TRIGGER fail_receipt")
        .unwrap();
    assert_eq!(
        svc.leader_card(&r, &m, &c.revision, CardAction::Cancel)
            .unwrap()
            .state,
        "cancelled"
    );
    assert!(svc
        .leader_card(&r, &m, &c.revision, CardAction::Confirm)
        .is_err());
    let (r, m, c) = propose(&svc);
    svc.lock()
        .insert_message(&Message::new(&r, 3, AuthorKind::Owner, None, "等等"))
        .unwrap();
    assert!(svc
        .leader_card(&r, &m, &c.revision, CardAction::Confirm)
        .is_err());
    assert_eq!(svc.list_employees().unwrap().len(), 2);
}
#[test]
fn v1_upgrade_and_failed_migration_preserve_old_roster_and_history() {
    for collision in [false, true] {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("v1.db");
        let store = super::work_tests::fixture();
        let mut room = store.get_room("r").unwrap().unwrap();
        for (id, kind, ids) in [
            ("b", RoomKind::Group, vec!["chen", "lin"]),
            ("d", RoomKind::Dm, vec!["chen"]),
            ("hr", RoomKind::Group, vec![HR_EMPLOYEE_ID]),
            ("mixed", RoomKind::Group, vec![HR_EMPLOYEE_ID, "lin"]),
            ("archived", RoomKind::Group, vec!["lin", "xu"]),
        ] {
            room.id = id.into();
            room.kind = kind;
            room.employee_ids = ids.into_iter().map(String::from).collect();
            room.archived = id == "archived";
            store.insert_room(&room).unwrap();
        }
        store
            .insert_message(&Message::new(
                "r",
                1,
                AuthorKind::Owner,
                None,
                "Offline report",
            ))
            .unwrap();
        store.conn.execute_batch("DROP TABLE room_teams;DROP TABLE team_transfers;DROP TABLE message_addresses;DROP TRIGGER room_address;DROP TABLE leader_cards;ALTER TABLE employees DROP COLUMN staff_kind;PRAGMA user_version=1;UPDATE employees SET name='项目经理',role='Leader' WHERE id='lin'; INSERT INTO employees(id,name,builtin,created_at,updated_at) VALUES('builtin-hr','HR',1,0,0);").unwrap();
        if collision {
            store
                .conn
                .execute("UPDATE employees SET id=?1 WHERE id='lin'", [LEADER_ID])
                .unwrap();
        }
        store
            .conn
            .execute("VACUUM INTO ?1", [path.to_str().unwrap()])
            .unwrap();
        let backup = dir.path().join("before.db");
        std::fs::copy(&path, &backup).unwrap();
        if collision {
            assert!(CompanyStore::open(&path).is_err());
            let old = rusqlite::Connection::open(&path).unwrap();
            assert_eq!(
                old.query_row("PRAGMA user_version", [], |r| r.get::<_, usize>(0))
                    .unwrap(),
                1
            );
            assert_eq!(
                old.query_row(
                    "SELECT count(*) FROM pragma_table_info('employees') WHERE name='staff_kind'",
                    [],
                    |r| r.get::<_, usize>(0)
                )
                .unwrap(),
                0
            );
        } else {
            let upgraded = CompanyStore::open(&path).unwrap();
            upgraded.ensure_leader().unwrap();
            assert!(upgraded.get_employee("lin").unwrap().unwrap().executor());
            assert_eq!(
                upgraded
                    .get_employee(HR_EMPLOYEE_ID)
                    .unwrap()
                    .unwrap()
                    .staff_kind,
                StaffKind::Hr
            );
            assert_eq!(upgraded.list_rooms(true).unwrap().len(), 6);
            assert_eq!(
                upgraded.list_messages("r", None, 10).unwrap()[0].body,
                "Offline report"
            );
        }
        let restored = dir.path().join("restore.db");
        std::fs::copy(backup, &restored).unwrap();
        let old = rusqlite::Connection::open(restored).unwrap();
        assert_eq!(
            old.query_row("PRAGMA quick_check", [], |r| r.get::<_, String>(0))
                .unwrap(),
            "ok"
        );
        assert_eq!(
            old.query_row("SELECT count(*) FROM employees", [], |r| r
                .get::<_, usize>(0))
                .unwrap(),
            4
        );
    }
}

fn service(dir: &tempfile::TempDir) -> std::sync::Arc<CompanyService> {
    CompanyService::new(
        CompanyStore::open(&dir.path().join("company.db")).unwrap(),
        dir.path().join("experience"),
        dir.path().join("rooms"),
        None,
        None,
        true,
    )
}
#[test]
fn private_visual_survives_reopen_without_a_registration() {
    let dir = tempfile::tempdir().unwrap();
    let svc = service(&dir);
    svc.ensure_core_staff().unwrap();
    let e = svc
        .patch_profile(
            LEADER_ID,
            serde_json::from_value(json!({"model_chain":["fixture/lead"]})).unwrap(),
        )
        .unwrap();
    let room = svc
        .create_room(
            serde_json::from_value(json!({"kind":"dm","title":"Visual","employeeIds":[LEADER_ID]}))
                .unwrap(),
        )
        .unwrap();
    let owner = Message::new(&room.id, 1, AuthorKind::Owner, None, "画一个流程图");
    let turn:Turn=serde_json::from_value(json!({"id":"dm-visual","room_id":room.id,"chain_id":owner.id,"trigger_message_id":owner.id,"employee_id":LEADER_ID,"reason":"owner-dm","depth":0,"status":"running","tool_count":0,"created_at":1})).unwrap();
    let graph = "```mermaid\nflowchart LR\nA --> B\n```";
    {
        let store = svc.lock();
        store.insert_message(&owner).unwrap();
        store.insert_turn(&turn).unwrap();
        let raw = json!({"lines":["分两步。"],"visual":{"after":1,"markdown":graph},"draft":null})
            .to_string();
        store.publish_dialogue(&room, &e, &turn, &raw).unwrap();
        assert!(store.publish_dialogue(&room, &e, &turn, &raw).is_err());
    }
    drop(svc);
    let reopened = service(&dir);
    let rows = reopened.list_messages(&room.id, None, 20).unwrap();
    assert_eq!(rows.len(), 2);
    assert_eq!(rows[1].body, format!("@老板 分两步。\n\n{graph}"));
    assert!(rows[1].leader_card.is_none());
    assert_eq!(reopened.list_employees().unwrap().len(), 2);
}
#[test]
fn legacy_consult_upgrade_preserves_receipts_and_never_resumes_work() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("v3.db");
    {
        let db = CompanyStore::open(&file).unwrap();
        db.conn.execute_batch("DROP TABLE work_consults;
          CREATE TABLE work_consults(plan_id TEXT PRIMARY KEY,room TEXT,rev INTEGER,source TEXT,peer TEXT,scope TEXT,turn_id TEXT,trigger_id TEXT,call_ref TEXT,request_id TEXT,answer_id TEXT,phase TEXT,recorded INTEGER);
          INSERT INTO work_consults VALUES('old','room',1,'a','b','scope','turn','trigger','ref','request','answer','received',100);
          INSERT INTO work_consults VALUES('pending','room',1,'a','b','scope','turn2','trigger2','ref','request2',NULL,'asking',101);
          PRAGMA user_version=3;").unwrap();
    }
    for _ in 0..2 {
        let db = CompanyStore::open(&file).unwrap();
        db.quarantine_interrupted().unwrap();
        assert_eq!(super::organization::version(&db.conn).unwrap(), 4);
        assert_eq!(db.conn.query_row("SELECT count(*) FROM work_consults WHERE ordinal=0 AND ((plan_id='old' AND answer_id='answer' AND phase='received') OR (plan_id='pending' AND phase='interrupted'))",[],|r|r.get::<_,usize>(0)).unwrap(),2);
        assert_eq!(
            db.conn
                .query_row("PRAGMA quick_check", [], |r| r.get::<_, String>(0))
                .unwrap(),
            "ok"
        );
        assert!(db.active_turns("room").unwrap().is_empty());
    }
}
#[test]
fn builtin_leader_is_unique_and_protected() {
    let dir = tempfile::tempdir().unwrap();
    let svc = service(&dir);
    svc.ensure_core_staff().unwrap();
    svc.ensure_core_staff().unwrap();
    let all = svc.list_employees().unwrap();
    assert_eq!(all.len(), 2, "one HR and one project leader");
    let leader = all
        .iter()
        .find(|e| e.id == "builtin-project-leader")
        .unwrap();
    assert!(leader.builtin);
    assert!(svc.delete_employee(&leader.id).is_err());
    let mut forged = leader.clone();
    forged.builtin = false;
    forged.role = "developer".into();
    assert!(svc.upsert_employee(forged).is_err());
    assert!(svc
        .patch_profile(
            &leader.id,
            serde_json::from_value(json!({"skills":["developer"]})).unwrap()
        )
        .is_err());
    svc.patch_profile(
        &leader.id,
        serde_json::from_value(json!({"model_chain":["local/report"]})).unwrap(),
    )
    .unwrap();
    drop(svc);
    let svc = service(&dir);
    svc.ensure_core_staff().unwrap();
    assert_eq!(
        svc.lock()
            .get_employee("builtin-project-leader")
            .unwrap()
            .unwrap()
            .model_chain,
        ["local/report"]
    );
}
#[test]
fn newer_company_format_is_not_initialized() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("future.db");
    let db = rusqlite::Connection::open(&file).unwrap();
    db.execute_batch("PRAGMA user_version=999").unwrap();
    assert!(CompanyStore::open(&file).is_err());
    assert_eq!(
        db.query_row("SELECT count(*) FROM sqlite_master", [], |r| r
            .get::<_, usize>(0))
            .unwrap(),
        0
    );
}
