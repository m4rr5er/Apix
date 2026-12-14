use super::*;
use crate::core::company::work::knowledge::*;

#[test]
fn project_archive_disables_recall_and_never_reactivates_queued_grants() {
    let s = fixture();
    s.note("r", "chen", "p", "private").unwrap();
    let mut p = plan();
    p.knowledge = vec![publish(&s, 0, "page")];
    s.create_plan("r", p).unwrap();
    s.project_access("p", false).unwrap();
    assert!(s.knowledge_board("r", "p").is_err());
    assert!(
        s.recall_project("r", "chen", "p", "private").is_err(),
        "archived project still recalled"
    );
    s.project_access("p", true).unwrap();
    assert!(s.dispatchable("r").unwrap().is_empty());
    assert!(!s.knowledge_board("r", "p").unwrap().items[0].active);
    assert!(s.control_plan("r", "ticket-one", 1, "resume").is_err());
}
#[test]
fn queued_withdrawal_pauses_only_referencing_tasks() {
    let s = fixture();
    let mut p = plan();
    p.knowledge = vec![publish(&s, 0, "page")];
    s.create_plan("r", p).unwrap();
    let mut other = plan();
    other.id = "other".into();
    s.create_plan("r", other).unwrap();
    let scope = s.knowledge_board("r", "p").unwrap().scope;
    let change = KnowledgeEdit {
        scope,
        key: "api.cursor".into(),
        expected: 1,
        body: None,
        source: "withdrawn".into(),
    };
    assert!(s.edit_knowledge("r", &change).unwrap().is_empty());
    assert!(s.edit_knowledge("r", &change).is_err());
    let q = s.dispatchable("r").unwrap();
    assert_eq!(q.len(), 1);
    assert_eq!(q[0].chain_id, "other");
    assert!(s.control_plan("r", "ticket-one", 1, "resume").is_err());
}
#[test]
fn missing_or_damaged_references_block_dispatch_and_old_review() {
    let s = fixture();
    let mut p = plan();
    p.independent_review = true;
    p.knowledge = vec![publish(&s, 0, "required-marker")];
    s.create_plan("r", p).unwrap();
    let mut t = s.dispatchable("r").unwrap().remove(0);
    for _ in 0..100 {
        s.insert_message(&Message::new("r", s.next_seq("r").unwrap(), AuthorKind::Owner, None, "chat"))
            .unwrap();
    }
    assert_eq!(s.dispatchable("r").unwrap().len(), 1);
    let input = s.trigger("r", &t.trigger_message_id).unwrap();
    assert!(input.body.contains("required-marker"));
    t.status = TurnStatus::Running;
    s.update_turn(&t).unwrap();
    t.output = Some("required-marker".into());
    t.status = TurnStatus::Done;
    assert!(s.settle_managed(&t).unwrap());
    assert!(s
        .list_messages("r", None, 120)
        .unwrap()
        .iter()
        .all(|m| !m.body.contains("required-marker")));
    let mut review = s.dispatchable("r").unwrap().remove(0);
    review.status = TurnStatus::Running;
    s.update_turn(&review).unwrap();
    let request = s.review_request(&review).unwrap().unwrap().0;
    assert!(request.contains("sharedReferences"));
    s.conn.execute("UPDATE knowledge_versions SET body='damaged'", []).unwrap();
    assert!(s.review_request(&review).is_err());
    assert!(s.checkpoint(&review, "review", "").is_err());
    assert!(s.knowledge_board("r", "p").is_err());
}
#[test]
fn missing_required_body_or_forged_digest_never_becomes_a_checkpoint() {
    let s = fixture();
    let mut p = plan();
    let k = publish(&s, 0, "page");
    p.knowledge = vec![k.clone(), k.clone()];
    assert!(s.create_plan("r", p).is_err());
    let mut p = plan();
    p.knowledge = vec![k.clone()];
    p.knowledge[0].digest.push('f');
    assert!(s.create_plan("r", p).is_err());
    let mut p = plan();
    p.knowledge = vec![k];
    s.create_plan("r", p).unwrap();
    let mut t = s.dispatchable("r").unwrap().remove(0);
    t.status = TurnStatus::Running;
    s.update_turn(&t).unwrap();
    s.conn.execute("UPDATE work_inputs SET body='lost reference'", []).unwrap();
    assert!(s.checkpoint(&t, "dispatch", "").is_err());
    assert!(s.verified_checkpoint(&t).unwrap().is_none());
}
fn publish(s: &CompanyStore, rev: i64, body: &str) -> KnowledgeRef {
    let board = s.knowledge_board("r", "p").unwrap();
    let edit = KnowledgeEdit {
        scope: board.scope,
        key: "api.cursor".into(),
        expected: rev,
        body: Some(body.into()),
        source: "owner decision".into(),
    };
    s.edit_knowledge("r", &edit).unwrap();
    assert!(s.edit_knowledge("r", &edit).is_err());
    s.knowledge_board("r", "p").unwrap().items.remove(0).reference
}
#[test]
fn same_project_other_group_dm_and_unbound_rooms_do_not_inherit_publications() {
    let s = fixture();
    s.note("r", "chen", "p", "private").unwrap();
    let reference = publish(&s, 0, "page");
    for id in ["group2", "dm", "unbound", "other", "hr"] {
        let mut r = s.get_room("r").unwrap().unwrap();
        r.id = id.into();
        match id {
            "dm" => {
                r.kind = RoomKind::Dm;
                r.employee_ids.truncate(1)
            }
            "unbound" => r.project_id = None,
            "other" => r.project_id = Some("q".into()),
            "hr" => r.employee_ids.push(HR_EMPLOYEE_ID.into()),
            _ => (),
        }
        s.insert_room(&r).unwrap();
        if id == "group2" {
            assert!(s.knowledge_board(id, "p").unwrap().items.is_empty())
        } else {
            assert!(s.knowledge_board(id, "p").is_err())
        }
        let mut p = plan();
        p.knowledge = vec![reference.clone()];
        assert!(s.create_plan(id, p).is_err());
    }
    assert_eq!(s.knowledge_board("r", "p").unwrap().items.len(), 1);
    assert!(s.list_messages("r", None, 10).unwrap().is_empty());
}
#[test]
fn membership_roundtrip_invalidates_old_edit_and_task() {
    let s = fixture();
    let mut p = plan();
    p.knowledge = vec![publish(&s, 0, "page")];
    let old = s.knowledge_board("r", "p").unwrap();
    let mut room = s.get_room("r").unwrap().unwrap();
    room.employee_ids.push("lin".into());
    s.update_room(&room).unwrap();
    room.employee_ids.pop();
    s.update_room(&room).unwrap();
    let next = s.knowledge_board("r", "p").unwrap();
    assert_ne!(old.scope.epoch, next.scope.epoch);
    assert!(!next.items[0].active);
    assert!(s.create_plan("r", p).is_err());
    assert!(s
        .edit_knowledge(
            "r",
            &KnowledgeEdit {
                scope: old.scope,
                key: "api.cursor".into(),
                expected: 1,
                body: Some("page".into()),
                source: "decision".into()
            }
        )
        .is_err());
    assert_eq!(publish(&s, 1, "page").rev, 2);
}
#[test]
fn revocation_during_work_fences_late_reply_and_requires_reconciliation() {
    let s = fixture();
    let mut p = plan();
    p.allow_continuation = true;
    p.knowledge = vec![publish(&s, 0, "page")];
    s.create_plan("r", p).unwrap();
    let mut t = s.active_turns("r").unwrap().remove(0);
    t.status = TurnStatus::Running;
    s.update_turn(&t).unwrap();
    let board = s.knowledge_board("r", "p").unwrap();
    let stop = s
        .edit_knowledge(
            "r",
            &KnowledgeEdit {
                scope: board.scope,
                key: "api.cursor".into(),
                expected: 1,
                body: None,
                source: "removed".into(),
            },
        )
        .unwrap();
    assert_eq!(stop[0].id, t.id);
    assert!(!s.continuation_enabled(&t).unwrap());
    t.status = TurnStatus::Done;
    t.output = Some("late".into());
    assert!(!s.settle_managed(&t).unwrap());
    let mut board = s.plans("r").unwrap().remove(0);
    assert!(board.knowledge_stale);
    assert_eq!(board.state, "paused");
    assert!(board.turns[1].is_none());
    board.plan.knowledge.clear();
    s.revise_plan("r", 1, board.plan).unwrap();
    assert!(s.control_plan("r", "ticket-one", 2, "resume").is_err());
    s.resume_reviewed("r", "ticket-one", 2, "verified no writes").unwrap();
    assert_eq!(s.dispatchable("r").unwrap().len(), 1);
}
#[test]
fn replaced_input_blocks_acceptance_until_new_delivery() {
    let s = fixture();
    let mut p = plan();
    p.nodes.truncate(1);
    p.knowledge = vec![publish(&s, 0, "page")];
    s.create_plan("r", p).unwrap();
    let mut t = s.active_turns("r").unwrap().remove(0);
    t.status = TurnStatus::Running;
    s.update_turn(&t).unwrap();
    t.status = TurnStatus::Done;
    t.output = Some("ok".into());
    assert!(s.settle_managed(&t).unwrap());
    let new = publish(&s, 1, "cursor");
    assert!(s.accept_plan("r", "ticket-one", 1, "old").is_err());
    let mut p = s.plans("r").unwrap().remove(0).plan;
    p.knowledge = vec![new];
    s.revise_plan("r", 1, p).unwrap();
    s.control_plan("r", "ticket-one", 2, "resume").unwrap();
    assert_ne!(s.dispatchable("r").unwrap()[0].id, t.id);
}
