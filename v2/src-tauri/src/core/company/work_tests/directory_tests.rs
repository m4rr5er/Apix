//! Exercise the real claim path without running a model. On the single-threaded
//! executor no spawned worker advances until the test explicitly yields.
use super::*;
use crate::core::company::{
    service::{CreateRoomInput, RoomPatch},
    CompanyService,
};
use std::path::Path;

fn create(s: &CompanyService, dir: &Path) -> Room {
    s.create_room(CreateRoomInput {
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
