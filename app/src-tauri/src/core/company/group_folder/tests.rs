use super::super::{service::RoomPatch, work_tests::fixture};
use super::*;
fn input() -> CreateRoomInput {
    CreateRoomInput {
        leader_id: None,
        address: None,
        kind: RoomKind::Group,
        title: "Test".into(),
        employee_ids: vec!["chen".into(), "xu".into()],
        project_id: None,
        cwd: None,
    }
}
fn author() -> Author {
    Author {
        name: "测试 Author".into(),
        email: "test@example.invalid".into(),
    }
}
fn setup() -> (tempfile::TempDir, Arc<CompanyService>, PathBuf) {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().join("工作 room");
    fs::create_dir(&dir).unwrap();
    let data = tmp.path().join("app");
    fs::create_dir(&data).unwrap();
    let svc = CompanyService::new(
        fixture(),
        data.join("memory"),
        data.join("rooms"),
        None,
        None,
        true,
    );
    svc.ensure_core_staff().unwrap();
    (tmp, svc, dir)
}
fn pick(service: &CompanyService, dir: &Path) -> Selection {
    let grant = Grant::new(dir, service.workspace_root.parent().unwrap()).unwrap();
    let ticket = grant.ticket.clone();
    let author = grant.repo.is_none().then(author);
    *service.group_folder.lock().unwrap() = Some(grant);
    Selection {
        ticket,
        author,
        github: None,
    }
}
#[tokio::test]
async fn create_in_place_preserves_files_and_rename_preserves_binding() {
    let (_tmp, service, dir) = setup();
    fs::write(dir.join("mine.txt"), "keep me").unwrap();
    let selection = pick(&service, &dir);
    let ticket = selection.ticket.clone();
    assert!(!dir.join(".git").exists());
    let room = service
        .create_folder_room(input(), selection)
        .await
        .unwrap();
    assert_eq!(
        handle(Path::new(room.cwd.as_ref().unwrap())).unwrap(),
        handle(&dir).unwrap()
    );
    assert_eq!(fs::read_to_string(dir.join("mine.txt")).unwrap(), "keep me");
    assert_eq!(run_git(&["ls-files"], &dir).await.unwrap().stdout, "");
    assert!(run_git(&["rev-parse", "--verify", "HEAD"], &dir)
        .await
        .is_err());
    let mut authors = vec![];
    add_author(&mut authors, &dir).await;
    assert_eq!(authors, vec![author()]);
    assert!(service
        .create_folder_room(
            input(),
            Selection {
                ticket,
                author: Some(author()),
                github: None
            }
        )
        .await
        .is_err());
    let rename = |s: &str| {
        service.update_room(
            &room.id,
            RoomPatch {
                title: Some(s.into()),
                ..Default::default()
            },
        )
    };
    assert!(rename(" \n ").is_err());
    assert!(rename(&"x".repeat(81)).is_err());
    rename(" 新群名 ").unwrap();
    let after = service.get_room(&room.id).unwrap();
    assert_eq!(after.title, "新群名");
    assert!(service
        .update_room(
            &room.id,
            RoomPatch {
                title: Some("stale".into()),
                expected_title: Some(room.title.clone()),
                ..Default::default()
            }
        )
        .is_err());
    assert_eq!(service.get_room(&room.id).unwrap().title, "新群名");
    assert_eq!(after.cwd, room.cwd);
    assert_eq!(after.employee_ids, room.employee_ids);
    run_git(&["add", "--", "mine.txt"], &dir).await.unwrap();
    fs::write(dir.join("mine.txt"), "unstaged").unwrap();
    fs::write(dir.join("other.txt"), "untracked").unwrap();
    let index = fs::read(dir.join(".git/index")).unwrap();
    let git_head = fs::read(dir.join(".git/HEAD")).unwrap();
    let before = fs::read(dir.join(".git/config")).unwrap();
    let reuse = pick(&service, &dir);
    assert!(reuse.author.is_none());
    service.create_folder_room(input(), reuse).await.unwrap();
    assert_eq!(fs::read(dir.join(".git/config")).unwrap(), before);
    assert_eq!(fs::read(dir.join(".git/index")).unwrap(), index);
    assert_eq!(fs::read(dir.join(".git/HEAD")).unwrap(), git_head);
    assert_eq!(fs::read(dir.join("mine.txt")).unwrap(), b"unstaged");
    assert_eq!(fs::read(dir.join("other.txt")).unwrap(), b"untracked");
    let sub = dir.join("sub");
    fs::create_dir(&sub).unwrap();
    assert!(Grant::new(&sub, service.workspace_root.parent().unwrap()).is_err());
}
#[tokio::test]
async fn invalid_team_cannot_initialize_git() {
    let (_tmp, svc, dir) = setup();
    let mut invalid = input();
    invalid.leader_id = Some("chen".into());
    assert!(svc
        .create_folder_room(invalid, pick(&svc, &dir))
        .await
        .is_err());
    let mut invalid = input();
    invalid.address = Some("@all".into());
    assert!(svc
        .create_folder_room(invalid, pick(&svc, &dir))
        .await
        .is_err());
    assert!(!dir.join(".git").exists());
}
#[tokio::test]
async fn stale_or_incomplete_request_cannot_initialize() {
    let (_tmp, svc, dir) = setup();
    let mut selection = pick(&svc, &dir);
    selection.author = None;
    assert!(svc.create_folder_room(input(), selection).await.is_err());
    let mut selection = pick(&svc, &dir);
    selection.author.as_mut().unwrap().name = "unsafe\nvalue".into();
    assert!(svc.create_folder_room(input(), selection).await.is_err());
    let mut invalid = input();
    invalid.employee_ids[0] = "missing".into();
    assert!(svc
        .create_folder_room(invalid, pick(&svc, &dir))
        .await
        .is_err());
    let selection = pick(&svc, &dir);
    fs::write(dir.join("new.txt"), "changed").unwrap();
    assert!(svc.create_folder_room(input(), selection).await.is_err());
    assert!(!dir.join(".git").exists());
    let selection = pick(&svc, &dir);
    fs::create_dir(dir.join(".git")).unwrap();
    assert!(svc.create_folder_room(input(), selection).await.is_err());
    assert!(!dir.join(".git/config").exists());
    assert_eq!(svc.list_rooms(true).unwrap().len(), 1);
}
#[tokio::test]
async fn github_author_is_rechecked_and_applied_only_to_new_repositories() {
    use crate::core::github_authors::{change, Profile};
    let (_tmp, svc, dir) = setup();
    let root = svc.workspace_root.parent().and_then(Path::parent).unwrap();
    let p:Profile=serde_json::from_str(r#"{"id":"152","login":"octo","name":"Octo Dev","email":"152+octo@users.noreply.github.com"}"#).unwrap();
    let choose = || {
        let mut selection = pick(&svc, &dir);
        selection.author = None;
        selection.github = Some(p.clone());
        selection
    };
    change(root, 0, Some(p.clone()), None).unwrap();
    let stale = choose();
    change(root, 1, None, Some("152".into())).unwrap();
    assert!(svc.create_folder_room(input(), stale).await.is_err());
    assert!(!dir.join(".git").exists());
    change(root, 2, Some(p.clone()), None).unwrap();
    svc.create_folder_room(input(), choose()).await.unwrap();
    let saved = GitService::identity(&dir).await.unwrap();
    assert_eq!(saved.name.as_ref(), Some(&p.name));
    assert_eq!(saved.email.as_ref(), Some(&p.email));
    assert!(svc.create_folder_room(input(), choose()).await.is_err());
}
#[test]
fn group_requires_reviewed_workspace_but_hr_and_dm_keep_their_flow() {
    let mut group = input();
    assert!(validate(&group, false, false).is_err());
    assert!(validate(&group, true, true).is_err());
    assert!(validate(&group, false, true).is_ok());
    group.cwd = Some("arbitrary".into());
    assert!(validate(&group, true, false).is_err());
    group.cwd = None;
    group.employee_ids = vec![HR_EMPLOYEE_ID.into()];
    assert!(validate(&group, false, false).is_ok());
    assert!(validate(&group, true, false).is_err());
    group.kind = RoomKind::Dm;
    group.employee_ids = vec!["chen".into()];
    assert!(validate(&group, false, false).is_ok());
}
