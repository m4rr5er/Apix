use super::*;
use crate::core::company::work_tests::fixture;
fn setup() -> CompanyStore {
    let s = fixture();
    s.ensure_leader().unwrap();
    s.upsert_employee(
        &serde_json::from_value(json!({"id":"lead","name":"Lu","staff_kind":"project-leader"}))
            .unwrap(),
    )
    .unwrap();
    s.conn
        .execute(
            "INSERT INTO leader_cards VALUES('m','source','dm','v','{}','created','lead')",
            [],
        )
        .unwrap();
    let r = s.get_room("r").unwrap().unwrap();
    let input =
        serde_json::from_value(json!({"kind":"group","title":"A","employeeIds":r.employee_ids}))
            .unwrap();
    let team = s.team_for(&input).unwrap().unwrap();
    assert_eq!(team.leader, LEADER_ID);
    s.bind_team(&r, &team).unwrap();
    s
}
#[test]
fn address_is_a_message_snapshot_not_an_instruction() {
    let s = setup();
    let mut room = s.get_room("r").unwrap().unwrap();
    room.id = "b".into();
    s.insert_room(&room).unwrap();
    s.bind_team(&room, room.team.as_ref().unwrap()).unwrap();
    for bad in [
        "@lin",
        "A\n",
        "A\u{202e}",
        "\u{200b}",
        "\u{3164}",
        &"a".repeat(25),
    ] {
        assert!(address(bad).is_err());
    }
    assert!(address(&"e\u{301}".repeat(24)).is_ok());
    let change = |revision, value: &str| {
        s.team_action(
            "r",
            TeamAction::Address {
                revision,
                value: value.into(),
            },
        )
    };
    let reply = |room: &str| {
        s.insert_message(&Message::new(
            room,
            s.next_seq(room).unwrap(),
            AuthorKind::Employee,
            Some("chen"),
            "老板，收到。",
        ))
    };
    reply("r").unwrap();
    change(1, " 林总 ").unwrap();
    reply("r").unwrap();
    reply("b").unwrap();
    assert!(change(1, "stale").is_err());
    change(2, " ").unwrap();
    reply("r").unwrap();
    let rows = s.list_messages("r", None, 10).unwrap();
    assert_eq!(
        rows.iter()
            .map(|m| m.address.as_deref())
            .collect::<Vec<_>>(),
        [None, Some("林总"), None]
    );
    assert!(rows
        .iter()
        .all(|m| m.body == "老板，收到。" && m.mentions.is_empty()));
    assert_eq!(s.list_messages("b", None, 10).unwrap()[0].address, None);
    assert_eq!(
        s.get_room("r").unwrap().unwrap().team.unwrap().generation,
        1
    );
}
#[test]
fn transfer_requires_current_snapshot_and_does_not_dispatch() {
    let s = setup();
    let initial = s.get_room("r").unwrap().unwrap();
    let preview = || {
        s.team_action(
            "r",
            TeamAction::Preview {
                next: "lead".into(),
            },
        )
        .unwrap()
    };
    let confirm = |v: &Value| {
        s.team_action(
            "r",
            TeamAction::Transfer {
                share:false,
                next: "lead".into(),
                scope: v["scope"].as_str().unwrap().into(),
            },
        )
    };
    let stale = preview();
    s.insert_message(&Message::new("r", 1, AuthorKind::Owner, None, "wait"))
        .unwrap();
    assert!(confirm(&stale).is_err());
    s.conn.execute("INSERT INTO work_directories(turn_id,room_id,directory,phase,updated) VALUES('uncertain','r','fixture','held',0)",[]).unwrap();
    let blocked = preview();
    assert_eq!(blocked["summary"]["blocked"], true);
    assert!(confirm(&blocked).is_err());
    s.conn
        .execute("UPDATE work_directories SET phase='reviewed'", [])
        .unwrap();
    let current = preview();
    confirm(&current).unwrap();
    assert!(confirm(&current).is_err());
    let after = s.get_room("r").unwrap().unwrap();
    assert_eq!(after.employee_ids, initial.employee_ids);
    assert_eq!(after.cwd, initial.cwd);
    let t = after.team.unwrap();
    assert_eq!(t.leader, "lead");
    assert_eq!(t.generation, 2);
    assert!(s.delete_employee("lead").is_err());
    assert!(s.active_turns("r").unwrap().is_empty());
    assert_eq!(s.next_seq("r").unwrap(), 2);
}
#[test]
fn v2_open_classifies_groups_without_replaying_work() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("v2.db");
    let s = fixture();
    let mut r = s.get_room("r").unwrap().unwrap();
    for (id, kind, ids) in [
        ("dm", RoomKind::Dm, vec!["chen"]),
        ("hr", RoomKind::Group, vec![HR_EMPLOYEE_ID]),
        ("mixed", RoomKind::Group, vec![HR_EMPLOYEE_ID, "chen"]),
        ("archived", RoomKind::Group, vec!["chen", "xu"]),
        ("paused", RoomKind::Group, vec!["chen", "xu"]),
    ] {
        r.id = id.into();
        r.kind = kind;
        r.employee_ids = ids.into_iter().map(String::from).collect();
        r.archived = id == "archived";
        s.insert_room(&r).unwrap();
    }
    s.conn.execute_batch("INSERT INTO work_plans VALUES('p','paused',1,'paused','{}',0);DROP TRIGGER room_address;DROP TABLE room_teams;DROP TABLE team_transfers;DROP TABLE message_addresses;PRAGMA user_version=2;").unwrap();
    s.conn
        .execute("VACUUM INTO ?1", [path.to_str().unwrap()])
        .unwrap();
    for _ in 0..2 {
        let s = CompanyStore::open(&path).unwrap();
        s.ensure_leader().unwrap();
        for id in ["hr", "dm", "mixed"] {
            assert!(s.get_room(id).unwrap().unwrap().team.is_none())
        }
        for id in ["archived", "paused", "r"] {
            let team = s.get_room(id).unwrap().unwrap().team.unwrap();
            assert_eq!(team.legacy, 1);
            assert_eq!(team.pending, i64::from(id != "r"));
            assert_eq!(team.generation, 1);
            assert_eq!(team.leader, LEADER_ID);
            assert!(s.active_turns(id).unwrap().is_empty())
        }
    }
}


#[test]
fn address_change_updates_the_room_preview_prefix() {
    assert_eq!(readdress_preview("@林总 任务完成。", Some("林总"), Some("Boss"), &[]), "@Boss 任务完成。");
    assert_eq!(readdress_preview("@林总 任务完成。", Some("林总"), None, &[]), "@老板 任务完成。");
    assert_eq!(readdress_preview("@Boss yes.", Some("Boss"), Some("林总"), &[]), "@林总 yes.");
    assert_eq!(readdress_preview("老板，收到。", Some("Boss"), Some("林总"), &[]), "林总，收到。");
    assert_eq!(readdress_preview("@项目经理 做好了", Some("林总"), Some("Boss"), &["项目经理".into()]), "@项目经理 做好了");
    let s = setup();
    s.conn
        .execute("UPDATE rooms SET last_preview='@林总 任务完成。' WHERE id='r'", [])
        .unwrap();
    s.team_action(
        "r",
        TeamAction::Address {
            revision: 1,
            value: "Boss".into(),
        },
    )
    .unwrap();
    assert_eq!(
        s.get_room("r").unwrap().unwrap().last_preview.as_deref(),
        Some("@Boss 任务完成。")
    );
}
