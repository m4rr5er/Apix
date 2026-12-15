//! Only temporary repositories. Never use an operator's checkout or identity.
use super::{scene::*, *};
use crate::core::company::{service::CreateRoomInput, types::RoomKind};
use std::collections::BTreeMap;

async fn setup() -> (tempfile::TempDir, std::sync::Arc<CompanyService>, String, PathBuf, PathBuf) {
    let tmp = tempfile::tempdir().unwrap();
    let repo = tmp.path().join("original");
    fs::create_dir(&repo).unwrap();
    run_git(&["init", "-b", "main"], &repo).await.unwrap();
    for f in ["a.txt", "b.txt"] {
        fs::write(
            repo.join(f),
            "base
",
        )
        .unwrap();
    }
    run_git(&["add", "--", "a.txt", "b.txt"], &repo).await.unwrap();
    run_git(
        &[
            "-c",
            "user.name=Fixture",
            "-c",
            "user.email=test@example.invalid",
            "-c",
            "core.hooksPath=/dev/null",
            "-c",
            "commit.gpgsign=false",
            "commit",
            "-m",
            "Initial fixture",
        ],
        &repo,
    )
    .await
    .unwrap();
    let head = crate::core::company::workspace::inspect(&repo).await.unwrap().head;
    let svc = CompanyService::new(
        crate::core::company::work_tests::fixture(),
        tmp.path().join("mem"),
        tmp.path().join("ws"),
        None,
        None,
        true,
    );
    svc.ensure_core_staff().unwrap();
    let room = svc
        .create_project_room(
            CreateRoomInput {
                leader_id:None,address:None,
                kind: RoomKind::Group,
                title: "team".into(),
                employee_ids: vec!["chen".into(), "xu".into()],
                project_id: Some("p".into()),
                cwd: None,
            },
            &repo,
            &head,
        )
        .await
        .unwrap();
    (tmp, svc, room.id, repo, PathBuf::from(room.cwd.unwrap()))
}
#[tokio::test]
async fn scene_restore_is_scoped_reviewed_and_reversible() {
    let (_tmp, svc, id, repo, cwd) = setup().await;
    let call = |action| svc.scene(&id, &repo, action);
    let original = fs::read(repo.join("a.txt")).unwrap();
    let saved = fs::read(cwd.join("a.txt")).unwrap();
    let old = call(SceneAction::Save).await.unwrap()["id"].as_str().unwrap().to_owned();
    for f in ["a.txt", "b.txt"] {
        fs::write(cwd.join(f), "edited").unwrap()
    }
    let preview = || SceneAction::Preview {
        id: old.clone(),
        merge: false,
    };
    let view = call(preview()).await.unwrap();
    let apply = |v: &serde_json::Value| SceneAction::Apply {
        id: old.clone(),
        merge: false,
        token: v["token"].as_str().unwrap().to_owned(),
        choices: BTreeMap::new(),
    };
    fs::write(cwd.join("b.txt"), "later").unwrap();
    assert!(call(apply(&view)).await.is_err());
    assert_eq!(fs::read_to_string(cwd.join("a.txt")).unwrap(), "edited");
    let updated = call(preview()).await.unwrap();
    let receipt = call(apply(&updated)).await.unwrap();
    assert_eq!(fs::read(cwd.join("a.txt")).unwrap(), saved);
    assert_eq!(fs::read(repo.join("a.txt")).unwrap(), original);
    let undo = call(SceneAction::Preview {
        id: receipt["before"].as_str().unwrap().into(),
        merge: false,
    })
    .await
    .unwrap();
    assert_eq!(undo["changes"].as_array().unwrap().len(), 2);
    assert!(svc.scene("r", &repo, preview()).await.is_err());
    assert_eq!(
        run_git(&["branch", "--show-current"], &repo).await.unwrap().stdout.trim(),
        "main"
    );
}
#[tokio::test]
async fn scene_fork_from_dirty_room_merges_without_touching_source() {
    let (_tmp, svc, id, repo, cwd) = setup().await;
    let call = |a| svc.scene(&id, &repo, a);
    fs::write(cwd.join("a.txt"), "uncommitted").unwrap();
    let origin = call(SceneAction::Save).await.unwrap()["id"].as_str().unwrap().to_owned();
    let fork = call(SceneAction::Fork { id: origin }).await.unwrap();
    let path = PathBuf::from(fork["path"].as_str().unwrap());
    assert_eq!(fs::read_to_string(path.join("a.txt")).unwrap(), "uncommitted");
    fs::write(path.join("a.txt"), "incoming").unwrap();
    fs::write(cwd.join("a.txt"), "current").unwrap();
    let candidate = call(SceneAction::Capture {
        id: fork["id"].as_str().unwrap().into(),
    })
    .await
    .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let view = call(SceneAction::Preview {
        id: candidate.clone(),
        merge: true,
    })
    .await
    .unwrap();
    assert_eq!(view["changes"][0]["conflict"], true);
    let apply = |choices| SceneAction::Apply {
        id: candidate.clone(),
        merge: true,
        token: view["token"].as_str().unwrap().to_owned(),
        choices,
    };
    assert!(call(apply(BTreeMap::new())).await.is_err());
    call(apply(BTreeMap::from([("a.txt".into(), Choice::Incoming)])))
        .await
        .unwrap();
    assert_eq!(fs::read_to_string(cwd.join("a.txt")).unwrap(), "incoming");
    assert_eq!(fs::read_to_string(repo.join("a.txt")).unwrap(), "base\n");
}

#[tokio::test]
async fn scene_interrupted_apply_survives_reopen_and_refuses_unknown_bytes() {
    let (tmp, svc, id, repo, cwd) = setup().await;
    let origin = svc.scene(&id, &repo, SceneAction::Save).await.unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();
    for f in ["a.txt", "b.txt"] {
        fs::write(cwd.join(f), "preserved").unwrap()
    }
    let view = svc
        .scene(
            &id,
            &repo,
            SceneAction::Preview {
                id: origin.clone(),
                merge: false,
            },
        )
        .await
        .unwrap();
    svc.lock()
        .conn
        .execute_batch("CREATE TEMP TRIGGER no_receipt BEFORE INSERT ON scene_applied BEGIN SELECT RAISE(ABORT,'disk full'); END")
        .unwrap();
    assert!(svc
        .scene(
            &id,
            &repo,
            SceneAction::Apply {
                id: origin,
                merge: false,
                token: view["token"].as_str().unwrap().into(),
                choices: BTreeMap::new()
            }
        )
        .await
        .is_err());
    assert_ne!(fs::read_to_string(cwd.join("a.txt")).unwrap(), "preserved");
    assert_eq!(fs::read_to_string(cwd.join("b.txt")).unwrap(), "preserved");
    let db = tmp.path().join("reopen.db");
    svc.lock().conn.execute("VACUUM INTO ?1", [db.to_str().unwrap()]).unwrap();
    drop(svc);
    let svc = CompanyService::new(
        CompanyStore::open(&db).unwrap(),
        tmp.path().join("mem"),
        tmp.path().join("ws"),
        None,
        None,
        true,
    );
    let board = svc.scene(&id, &repo, SceneAction::List).await.unwrap();
    let op = board["pending"].as_str().unwrap();
    assert!(svc.scene(&id, &repo, SceneAction::Save).await.is_err());
    let recovery = || SceneAction::Recover {
        id: op.into(),
        undo: true,
    };
    fs::write(cwd.join("b.txt"), "outside").unwrap();
    assert!(svc.scene(&id, &repo, recovery()).await.is_err());
    assert_eq!(fs::read_to_string(cwd.join("b.txt")).unwrap(), "outside");
    fs::write(cwd.join("b.txt"), "preserved").unwrap();
    svc.scene(&id, &repo, recovery()).await.unwrap();
    assert_eq!(fs::read_to_string(cwd.join("a.txt")).unwrap(), "preserved");
    assert!(!svc.lock().scene_pending(&id).unwrap());
    assert!(svc.scene(&id, &repo, recovery()).await.is_err());
}
#[tokio::test]
async fn scene_node_handoff_uses_immutable_candidate_and_guards_acceptance() {
    use crate::core::company::types::TurnStatus;
    let (_tmp, svc, id, repo, cwd) = setup().await;
    let room = svc.get_room(&id).unwrap();
    let original = fs::read(cwd.join("a.txt")).unwrap();
    let origin = svc.scene(&id, &repo, SceneAction::Save).await.unwrap();
    let plan=serde_json::from_value(serde_json::json!({"id":"isolated","kind":"main","goal":"write","criteria":"verify","workspace_version":origin["id"],"nodes":[{"title":"A","owner":"chen","after":[]},{"title":"B","owner":"xu","after":[0]}]})).unwrap();
    svc.lock().create_plan(&id, plan).unwrap();
    let mut paths = vec![];
    for i in 0..2 {
        let mut t = svc.lock().dispatchable(&id).unwrap().remove(0);
        t.status = TurnStatus::Running;
        svc.lock().update_turn(&t).unwrap();
        let path = svc.prepare_node_copy(&room, &t).await.unwrap().unwrap();
        svc.verify_node_copy(&room, &t, &path).await.unwrap();
        let root = PathBuf::from(path);
        assert_ne!(cwd, root);
        let file = root.join("a.txt");
        if i == 1 {
            assert_eq!(fs::read_to_string(&file).unwrap(), "sealed")
        }
        fs::write(&file, "sealed").unwrap();
        svc.seal_node_copy(&room, &t).await.unwrap();
        t.status = TurnStatus::Done;
        t.output = Some("done".into());
        assert!(svc.lock().settle_managed(&t).unwrap());
        fs::write(file, "later").unwrap();
        paths.push(root);
    }
    assert_ne!(paths[0], paths[1]);
    assert_eq!(fs::read(cwd.join("a.txt")).unwrap(), original);
    svc.lock()
        .conn
        .execute("UPDATE scene_objects SET body='changed' WHERE body='sealed'", [])
        .unwrap();
    assert!(svc.lock().accept_plan(&id, "isolated", 1, "checked").is_err());
}
#[tokio::test]
async fn artifact_checks_block_dependents_until_a_revised_candidate_passes() {
    use crate::core::company::{types::TurnStatus, work::Plan};
    use serde_json::{json, to_value};
    let (_tmp, svc, room_id, repo, cwd) = setup().await;
    let room = svc.get_room(&room_id).unwrap();
    let original = fs::read(cwd.join("a.txt")).unwrap();
    let origin = svc.scene(&room_id, &repo, SceneAction::Save).await.unwrap();
    let make_plan = |title: &str| -> Plan {
        serde_json::from_value(json!({
            "id":"checked","kind":"main","goal":"produce JSON","criteria":"report conforms",
            "workspace_version":origin["id"],"quality_checks":[{"node":0,"file":"a.txt","rule":"json"}],
            "execution":{"rework_limit":1,"dispatch_limit":4},
            "nodes":[{"title":title,"owner":"chen","after":[]},{"title":"read report","owner":"xu","after":[0]}]
        }))
        .unwrap()
    };
    svc.lock().create_plan(&room_id, make_plan("draft report")).unwrap();
    for (n, body) in ["not JSON", "still invalid", "{}", "{}"].into_iter().enumerate() {
        let mut t = svc.lock().dispatchable(&room_id).unwrap().remove(0);
        t.status = TurnStatus::Running;
        svc.lock().update_turn(&t).unwrap();
        if n == 3 {
            let store = svc.lock();
            assert!(store.check_quality_dispatch(&t).is_ok());
            store
                .conn
                .execute(
                    "UPDATE scene_objects SET body='damaged' WHERE room=?1 AND body='{}'",
                    [&room_id],
                )
                .unwrap();
            assert!(store.check_quality_dispatch(&t).is_err());
            store
                .conn
                .execute(
                    "UPDATE scene_objects SET body='{}' WHERE room=?1 AND body='damaged'",
                    [&room_id],
                )
                .unwrap();
        }
        let path = svc.prepare_node_copy(&room, &t).await.unwrap().unwrap();
        let target = PathBuf::from(path).join("a.txt");
        if n == 3 {
            assert_eq!(fs::read_to_string(&target).unwrap(), "{}");
        }
        fs::write(target, body).unwrap();
        svc.seal_node_copy(&room, &t).await.unwrap();
        t.status = TurnStatus::Done;
        t.output = Some("delivered".into());
        let s = svc.lock();
        assert!(s.settle_managed(&t).unwrap());
        let view = to_value(s.plans(&room_id).unwrap().remove(0)).unwrap();
        if n == 0 {
            assert_eq!(view["quality"]["results"][0]["state"], "invalid_json");
            assert!(s.dispatchable(&room_id).unwrap().is_empty());
            assert!(s.accept_plan(&room_id, "checked", 1, "checked").is_err());
            s.rework_quality(&room_id, "checked", 1, 0, &t.id, "repair JSON report")
                .unwrap();
            assert!(s.rework_quality(&room_id, "checked", 1, 0, &t.id, "repeat").is_err());
        } else if n == 1 {
            assert!(s.rework_quality(&room_id, "checked", 2, 0, &t.id, "second repair").is_err());
            assert_eq!(view["reworks"], 1);
            s.revise_plan(&room_id, 2, make_plan("manually repair JSON")).unwrap();
        } else {
            assert_eq!(view["quality"]["results"][0]["state"], "passed");
            assert_eq!(view["quality"]["rev"], 3);
        }
    }
    let s = svc.lock();
    assert!(s.accept_plan(&room_id, "checked", 1, "old").is_err());
    s.accept_plan(&room_id, "checked", 3, "verified fixture").unwrap();
    let view = to_value(s.plans(&room_id).unwrap().remove(0)).unwrap();
    assert_eq!(view["quality"]["results"][0]["state"], "passed");
    assert!(view["quality"]["results"][0]["digest"].as_str().is_some());
    assert_eq!(fs::read(cwd.join("a.txt")).unwrap(), original);
}
#[tokio::test]
async fn scene_declines_staging_untracked_files_binary_and_aliases() {
    let (_tmp, svc, id, repo, cwd) = setup().await;
    let save = || svc.scene(&id, &repo, SceneAction::Save);
    fs::write(cwd.join("a.txt"), [0, 1]).unwrap();
    assert!(save().await.is_err());
    fs::write(cwd.join("a.txt"), "mine").unwrap();
    fs::write(cwd.join("extra.txt"), "not tracked").unwrap();
    assert!(save().await.is_err());
    run_git(&["add", "--", "extra.txt"], &cwd).await.unwrap();
    assert!(save().await.is_err());
    let staged = run_git(&["diff", "--cached", "--name-only"], &cwd).await.unwrap();
    assert_eq!(staged.stdout.trim(), "extra.txt");
    assert!(svc.scene(&id, &cwd.join("missing"), SceneAction::List).await.is_err());
}

#[test]
fn scene_three_way_conflicts_are_explicit() {
    let map = |a: &str, b: &str| BTreeMap::from([("a".to_string(), a.to_string()), ("b".into(), b.into())]);
    let base = map("0", "0");
    let theirs = map("2", "0");
    let ours = map("1", "3");
    let (files, conflicts) = combine(&base, &ours, &theirs, &BTreeMap::new()).unwrap();
    assert_eq!(files, ours);
    assert_eq!(conflicts, ["a"]);
    assert_eq!(
        combine(&base, &ours, &theirs, &BTreeMap::from([("a".into(), Choice::Incoming)]))
            .unwrap()
            .0,
        map("2", "3")
    );
    assert!(combine(&base, &ours, &theirs, &BTreeMap::from([("b".into(), Choice::Incoming)])).is_err());
    assert_eq!(
        combine(&base, &map("0", "3"), &theirs, &BTreeMap::new()).unwrap().0,
        map("2", "3")
    );
}
