//! Project worktrees are opt-in. The renderer selects a registered project and a
//! reviewed revision, never the checkout path or branch. No merge, push or cleanup.
use super::{service::CreateRoomInput, types::*, CompanyService};
use crate::core::git::{run_git, GitService};
use serde::Serialize;
use std::path::Path;

#[derive(Serialize)]
pub struct Baseline {
    pub head: String,
    pub dirty: bool,
    pub root: String,
}

/// Refuse a nested directory: silently checking out its parent would expand the
/// project selected by the operator. Optional index refreshes are suppressed.
pub async fn inspect(root: &Path) -> Result<Baseline, String> {
    if !root.is_absolute() || !root.join(".git").exists() {
        return Err("Select an existing Git repository root".into());
    }
    let actual = GitService::repo_root(root).await?;
    if std::fs::canonicalize(root).map_err(|e| e.to_string())? != std::fs::canonicalize(&actual).map_err(|e| e.to_string())? {
        return Err("Project root mismatch".into());
    }
    let head = run_git(&["rev-parse", "--verify", "HEAD^{commit}"], root)
        .await?
        .stdout
        .trim()
        .to_owned();
    if !matches!(head.len(), 40 | 64) || !head.bytes().all(|c| c.is_ascii_hexdigit()) {
        return Err("Invalid HEAD".into());
    }
    let dirty = !run_git(
        &["--no-optional-locks", "status", "--porcelain=v1", "--untracked-files=normal"],
        root,
    )
    .await?
    .stdout
    .is_empty();
    Ok(Baseline {
        head,
        dirty,
        root: actual,
    })
}

impl CompanyService {
    /// Do not let a deleted checkout silently fall through to a parent repository,
    /// or let an external branch switch redirect an already approved assignment.
    pub(super) async fn check_worktree(&self, room: &Room) -> Result<(), String> {
        let managed = self
            .lock()
            .conn
            .query_row("SELECT EXISTS(SELECT 1 FROM work_trees WHERE room_id=?1)", [&room.id], |r| {
                r.get::<_, bool>(0)
            })
            .map_err(|e| e.to_string())?;
        if !managed {
            return Ok(());
        }
        let expected = self.workspace_root.join(&room.id);
        let path = Path::new(room.cwd.as_deref().ok_or("Missing worktree")?);
        if path != expected || !path.join(".git").is_file() {
            return Err("Missing room worktree".into());
        }
        let branch = run_git(&["branch", "--show-current"], path).await?;
        if branch.stdout.trim() != format!("apix/room/{}", room.id) {
            return Err("Room branch changed; review Git before resuming".into());
        }
        Ok(())
    }
    /// A failed checkout or interrupted DB write must never fall back to the source
    /// directory. A receipt remains for manual reconciliation; never force remove.
    pub async fn create_project_room(&self, mut input: CreateRoomInput, root: &Path, expected: &str) -> Result<Room, String> {
        if input.kind != RoomKind::Group
            || input.project_id.is_none()
            || input.cwd.is_some()
            || input.employee_ids.len() < 2
            || input.employee_ids.contains(&HR_EMPLOYEE_ID.to_owned())
        {
            return Err("Invalid worktree request".into());
        }
        {
            let store = self.lock();
            for id in &input.employee_ids {
                store.get_employee(id)?.ok_or("Missing assignee")?;
            }
        }
        let check = inspect(root).await?;
        if check.dirty || check.head != expected {
            return Err("Project changed; recheck the baseline".into());
        }
        std::fs::create_dir_all(&self.workspace_root).map_err(|e| e.to_string())?;
        let base = std::fs::canonicalize(&self.workspace_root).map_err(|e| e.to_string())?;
        let source = std::fs::canonicalize(root).map_err(|e| e.to_string())?;
        if base.starts_with(&source) || source.starts_with(&base) {
            return Err("Overlapping workspaces".into());
        }
        let uuid = uuid::Uuid::new_v4();
        let path = self.workspace_root.join(uuid.to_string());
        let dest = path.to_str().ok_or("Invalid checkout location")?;
        if !path.is_absolute() || path.try_exists().map_err(|e| e.to_string())? {
            return Err("Checkout destination occupied".into());
        }
        let branch = format!("apix/room/{uuid}");
        let project = input.project_id.as_deref().ok_or("Missing project")?;
        self.lock()
            .conn
            .execute(
                "INSERT INTO work_trees(room_id,project,base,state) VALUES(?1,?2,?3,'preparing')",
                rusqlite::params![uuid.to_string(), project, check.head],
            )
            .map_err(|e| e.to_string())?;
        let error = |reason: String| format!("{reason}. Check {branch} and {dest} before retrying");
        run_git(
            &[
                "-c",
                "core.hooksPath=/dev/null",
                "worktree",
                "add",
                "-b",
                &branch,
                "--",
                dest,
                &check.head,
            ],
            root,
        )
        .await
        .map_err(&error)?;
        let checkout = inspect(&path).await.map_err(&error)?;
        if checkout.head != check.head
            || checkout.dirty
            || run_git(&["branch", "--show-current"], &path)
                .await
                .map_err(&error)?
                .stdout
                .trim()
                != branch
        {
            return Err(error("Checkout verification failed".into()));
        }
        input.cwd = Some(dest.to_owned());
        self.create_room_with_id(input, uuid, true).map_err(error)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::{engine::general_purpose::STANDARD, Engine};
    #[tokio::test]
    async fn real_git_tree_is_opt_in_pinned_and_isolated() {
        // Fixed, empty Git fixture objects. No user Git configuration or identity needed.
        let tmp = tempfile::tempdir().unwrap();
        let repo = tmp.path().join("project");
        std::fs::create_dir(&repo).unwrap();
        let head = "03afa337e9dfe6035e92d38609f22542af7aeddc";
        let git = repo.join(".git");
        std::fs::create_dir_all(git.join("refs/heads")).unwrap();
        std::fs::write(git.join("HEAD"), "ref: refs/heads/main\n").unwrap();
        std::fs::write(git.join("refs/heads/main"), format!("{head}\n")).unwrap();
        for (hash,content) in [("4b825dc642cb6eb9a060e54bf8d69288fbee4904","eJwrKUpNVTBgAAAKLAIB"),(head,"eJyVjUsKwjAURR1nFW8uSBpeYwIiLsIN5HODgcZK+ipdvijdgHdwRudw09xaFRqsO0gHiKMzY06WTYoW0QdtNUaOxWXrjXMlAuw1q7DKY+50xyJ0KXWTteOGLbTXhFN9vsNU85WGs95Hxy9V+v0J/i/VrqoPmVY3Uw==")] {
   let dir=git.join("objects").join(&hash[..2]);std::fs::create_dir_all(&dir).unwrap();std::fs::write(dir.join(&hash[2..]),STANDARD.decode(content).unwrap()).unwrap();
  }
        let service = CompanyService::new(
            super::super::work_tests::fixture(),
            tmp.path().join("memory"),
            tmp.path().join("rooms"),
            None,
            None,
            true,
        );
        let input = || CreateRoomInput {
            kind: RoomKind::Group,
            title: "team".into(),
            employee_ids: vec!["chen".into(), "xu".into()],
            project_id: Some("p".into()),
            cwd: None,
        };
        assert_eq!(inspect(&repo).await.unwrap().head, head);
        assert!(service.create_project_room(input(), &repo, "outdated").await.is_err());
        let room = service.create_project_room(input(), &repo, head).await.unwrap();
        let cwd = Path::new(room.cwd.as_ref().unwrap());
        assert_eq!(
            GitService::branches(cwd).await.unwrap().current,
            format!("apix/room/{}", room.id)
        );
        service.check_worktree(&room).await.unwrap();
        let mut redirected = room.clone();
        redirected.cwd = Some(repo.to_string_lossy().to_string());
        assert!(service.check_worktree(&redirected).await.is_err());
        assert!(service
            .update_room(
                &room.id,
                super::super::service::RoomPatch {
                    cwd: redirected.cwd,
                    ..Default::default()
                }
            )
            .is_err());
        std::fs::write(cwd.join("sample.txt"), "room only").unwrap();
        assert!(!repo.join("sample.txt").exists());
        assert!(!inspect(&repo).await.unwrap().dirty);
        std::fs::write(repo.join("owner.txt"), "do not copy").unwrap();
        assert!(service.create_project_room(input(), &repo, head).await.is_err());
        assert_eq!(std::fs::read_to_string(repo.join("owner.txt")).unwrap(), "do not copy");
        assert_eq!(GitService::branches(&repo).await.unwrap().current, "main");
    }
}
