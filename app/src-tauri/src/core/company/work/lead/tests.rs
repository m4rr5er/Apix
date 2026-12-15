use super::*;
fn fixture() -> CompanyStore {
    let db = crate::core::company::work_tests::fixture();
    db.ensure_leader().unwrap();
    db.conn
        .execute(
            "INSERT INTO room_teams(room,leader) VALUES('r',?1)",
            [LEADER_ID],
        )
        .unwrap();
    db
}
fn answer() -> String {
    json!({"understanding":"Create an offline report","questions":[],"criteria":"Preview works offline","nodes":[{"title":"Build preview","owner":"chen","after":[]},{"title":"Check sample data","owner":"xu","after":[0]}]}).to_string()
}
#[test]
fn changing_address_preserves_scope_but_handover_invalidates_it() {
    let s = fixture();
    let (scope, _) = s.lead_input("r", "report").unwrap();
    s.conn
        .execute(
            "UPDATE room_teams SET address='Alex',revision=revision+1",
            [],
        )
        .unwrap();
    assert_eq!(scope, s.lead_input("r", "report").unwrap().0);
    s.conn
        .execute("UPDATE room_teams SET generation=generation+1", [])
        .unwrap();
    assert!(s
        .lead_result("r", scope, "report".into(), &answer())
        .is_err());
}
#[test]
fn lead_preview_is_tool_free_and_does_not_dispatch() {
    let s = fixture();
    let mut member = s.get_employee("xu").unwrap().unwrap();
    member.model_chain = vec!["fixture/worker".into()];
    s.upsert_employee(&member).unwrap();
    assert!(s.lead_model("r", "fixture/worker").is_err());
    let mut lead = s.manager(LEADER_ID).unwrap();
    lead.model_chain = vec!["fixture/plan".into()];
    s.upsert_employee(&lead).unwrap();
    assert!(s.lead_model("r", "fixture/plan").is_ok());
    assert!(s.lead_model("r", "fixture/unknown").is_err());
    let (scope, prompt) = s.lead_input("r", "Offline report").unwrap();
    assert!(!prompt.contains("fixture/plan"));
    let data: serde_json::Value = serde_json::from_str(&prompt).unwrap();
    assert_eq!(data["people"].as_array().unwrap().len(), 2);
    assert!(!prompt.contains("system_prompt"));
    assert!(!prompt.contains("\"lin\""));
    let result = s
        .lead_result("r", scope.clone(), "Offline report".into(), &answer())
        .unwrap();
    let p = result.plan.unwrap();
    assert_eq!(p.nodes[1].after, vec![0]);
    assert_eq!(p.goal, "Offline report");
    assert!(s.plans("r").unwrap().is_empty());
    assert!(s.active_turns("r").unwrap().is_empty());
    let mut question: serde_json::Value = serde_json::from_str(&answer()).unwrap();
    question["questions"] = json!(["Which format?"]);
    assert!(s
        .lead_result(
            "r",
            scope.clone(),
            "Offline report".into(),
            &question.to_string()
        )
        .unwrap()
        .plan
        .is_none());
    assert!(s
        .lead_result(
            "r",
            scope.clone(),
            "report".into(),
            &answer().replace("xu", "lin")
        )
        .is_err());
    assert!(s
        .lead_result(
            "r",
            scope.clone(),
            "report".into(),
            &answer().replace("[0]", "[1]")
        )
        .is_err());
    assert!(s
        .lead_result(
            "r",
            scope.clone(),
            "report".into(),
            &answer().replace("criteria", "command")
        )
        .is_err());
    let m = Message::new(
        "r",
        s.next_seq("r").unwrap(),
        AuthorKind::Owner,
        None,
        "new instruction",
    );
    s.insert_message(&m).unwrap();
    assert!(s.check_lead("r", &scope, &p.nodes).is_err());
}
#[test]
fn reviewed_plan_queues_only_ready_nodes_and_does_not_duplicate_or_resume_a_main_task() {
    let s = fixture();
    let draft = || {
        let (scope, _) = s.lead_input("r", "offline report").unwrap();
        s.lead_result("r", scope, "offline report".into(), &answer())
            .unwrap()
    };
    let proposal = draft();
    s.create_reviewed("r", proposal.plan.unwrap(), &proposal.scope)
        .unwrap();
    let work = s.active_turns("r").unwrap();
    assert_eq!(work.len(), 1);
    assert_eq!(work[0].employee_id, "chen");
    for state in ["active", "paused"] {
        s.conn
            .execute("UPDATE work_plans SET state=?1", [state])
            .unwrap();
        let duplicate = draft();
        assert!(s
            .create_reviewed("r", duplicate.plan.unwrap(), &duplicate.scope)
            .is_err());
        assert_eq!(s.plans("r").unwrap().len(), 1);
    }
}
#[test]
fn lead_scope_rejects_membership_changes_paused_staff_and_archives() {
    let s = fixture();
    let (scope, _) = s.lead_input("r", "report").unwrap();
    let mut e = s.get_employee("xu").unwrap().unwrap();
    e.status = EmployeeStatus::Paused;
    s.upsert_employee(&e).unwrap();
    assert!(s
        .lead_result("r", scope, "report".into(), &answer())
        .is_err());
    let (scope, _) = s.lead_input("r", "report").unwrap();
    assert!(s
        .lead_result("r", scope, "report".into(), &answer())
        .is_err());
    let mut room = s.get_room("r").unwrap().unwrap();
    room.employee_ids.push(HR_EMPLOYEE_ID.into());
    s.update_room(&room).unwrap();
    assert!(s.lead_input("r", "report").is_err());
    room.employee_ids.pop();
    room.archived = true;
    s.update_room(&room).unwrap();
    assert!(s.lead_input("r", "report").is_err());
}
