use super::*;
use crate::core::company::work_tests::fixture;
fn frame(id: &str, seq: u32, kind: &str) -> Value {
    json!({"scope":id,"seq":seq,"kind":kind,"tokens":[23000,4000,100,30],"failed":false,"miss":0,"gap":0,"changed":false,"usd":0.11})
}
#[test]
fn receipts_are_idempotent_bound_to_scope_and_not_chat_or_settlement() {
    let s = fixture();
    let scope = s.usage_scope("r", None, "chen", "chat").unwrap();
    assert!(!s
        .record_usage(frame(&Uuid::new_v4().to_string(), 1, "model"))
        .unwrap());
    let mut initial = frame(&scope, 1, "model");
    initial["miss"] = json!(22000);
    initial["gap"] = json!(660000);
    assert!(s.record_usage(initial.clone()).unwrap());
    assert!(!s.record_usage(initial).unwrap());
    assert!(s.record_usage(frame(&scope, 2, "retry")).unwrap());
    assert!(s.record_usage(frame(&scope, 3, "compact")).unwrap());
    assert!(s.record_usage(frame(&scope, 4, "warm")).unwrap());
    let pending = s.usage_scope("r", None, "xu", "planning").unwrap();
    let report = s.usage_report("r", None).unwrap();
    assert_eq!(report["missing"], 1);
    assert_eq!(report["miss"]["gap"], 660000);
    let mut unknown = frame(&pending, 1, "model");
    unknown["tokens"] = Value::Null;
    unknown["usd"] = Value::Null;
    assert!(s.record_usage(unknown).unwrap());
    assert!(!s.record_usage(frame(&pending, 2, "model")).unwrap());
    let report = s.usage_report("r", None).unwrap();
    assert_eq!(report["missing"], 0);
    let groups = report["groups"].as_array().unwrap();
    assert_eq!(groups.len(), 5);
    assert_eq!(groups[0]["reports"], 1);
    let planning = groups.iter().find(|g| g["kind"] == "planning").unwrap();
    assert_eq!(planning["known"], 0);
    assert!(planning["usd"].is_null());
    assert!(s.usage_report("r", Some("another-plan")).is_err());
    assert!(s.usage_report("other", None).is_err());
    assert!(s.list_messages("r", None, 5).unwrap().is_empty());
    assert!(s.plans("r").unwrap().is_empty());
}
#[test]
fn reopening_preserves_missing_and_duplicate_evidence_without_crossing_rooms() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("usage.sqlite");
    let s = CompanyStore::open(&file).unwrap();
    let mut room = fixture().get_room("r").unwrap().unwrap();
    s.insert_room(&room).unwrap();
    room.id = "second".into();
    s.insert_room(&room).unwrap();
    let old = s.usage_scope("r", None, "chen", "chat").unwrap();
    let late = s.usage_scope("r", None, "chen", "chat").unwrap();
    s.record_usage(frame(&old, 1, "model")).unwrap();
    drop(s);
    let s = CompanyStore::open(&file).unwrap();
    let next = s.usage_scope("second", None, "chen", "chat").unwrap();
    assert_eq!(s.usage_report("r", None).unwrap()["missing"], 1);
    assert!(!s.record_usage(frame(&old, 1, "model")).unwrap());
    assert!(s.record_usage(frame(&late, 1, "model")).unwrap());
    let first = s.usage_report("r", None).unwrap();
    assert_eq!(first["missing"], 0);
    assert_eq!(first["people"][0]["tokens"], 54260);
    assert_eq!(s.usage_report("second", None).unwrap()["missing"], 1);
    s.record_usage(frame(&next, 1, "model")).unwrap();
    assert_eq!(
        s.usage_report("second", None).unwrap()["people"][0]["tokens"],
        27130
    );
}
#[test]
fn input_validation_and_room_reminder_are_independent_of_dispatch() {
    let s = fixture();
    let id = s.usage_scope("r", None, "chen", "chat").unwrap();
    for (key, v) in [
        ("usd", json!(0)),
        ("miss", json!(99999)),
        ("seq", json!(0)),
        ("tokens", json!([0, 0, 0, 0])),
        ("private", json!("not allowed")),
    ] {
        let mut bad = frame(&id, 1, "model");
        bad[key] = v;
        assert!(s.record_usage(bad).is_err());
    }
    let dir = tempfile::tempdir().unwrap();
    let svc = CompanyService::new(
        s,
        dir.path().join("mem"),
        dir.path().join("ws"),
        None,
        None,
        true,
    );
    svc.set_usage_limit("r", 0, 12000).unwrap();
    assert!(svc.set_usage_limit("r", 0, 20).is_err());
    assert!(svc.set_usage_limit("r", 12000, 1000000001).is_err());
    assert_eq!(svc.company_usage("r", None).unwrap()["limit"], 12000);
    svc.set_usage_limit("r", 12000, 0).unwrap();
}
