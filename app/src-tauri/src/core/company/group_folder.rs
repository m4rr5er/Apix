//! The native picker grants a single, short-lived selection. A renderer path
//! alone never authorizes creating a repository or replacing its configuration.
use super::{
    service::CreateRoomInput,
    types::{Room, RoomKind, HR_EMPLOYEE_ID},
    CompanyService,
};
use crate::{
    core::git::{run_git_env, GitService},
    ipc::AppState,
};
use same_file::Handle;
use serde::{Deserialize, Serialize};
use std::{
    collections::HashSet,
    fs,
    path::{Path, PathBuf},
    sync::Arc,
    time::{Duration, Instant},
};
use uuid::Uuid;

#[derive(Serialize, Deserialize, Clone, PartialEq, Debug)]
#[serde(deny_unknown_fields)]
pub struct Author {
    name: String,
    email: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Selection {
    ticket: String,
    author: Option<Author>,
    pub(crate) github: Option<crate::core::github_authors::Profile>,
}
#[derive(Serialize)]
pub struct Preview {
    ticket: String,
    path: String,
    existing: bool,
    nonempty: bool,
    authors: Vec<Author>,
    github: Vec<crate::core::github_authors::Profile>,
}
pub(super) struct Grant {
    ticket: String,
    root: PathBuf,
    handle: Handle,
    repo: Option<Handle>,
    nonempty: bool,
    created: Instant,
}

pub(super) fn title(raw: &str) -> Result<String, String> {
    let value = raw.trim();
    if value.is_empty() || value.chars().count() > 80 || value.chars().any(char::is_control) {
        return Err("群聊名称须为 1 至 80 个字符".into());
    }
    Ok(value.into())
}
fn valid(author: &Author) -> bool {
    let safe = |s: &str| {
        !s.is_empty()
            && s == s.trim()
            && !s.starts_with('-')
            && !s.contains(['<', '>'])
            && !s.chars().any(char::is_control)
    };
    safe(&author.name)
        && author.name.chars().count() <= 100
        && safe(&author.email)
        && author.email.len() <= 254
        && !author.email.chars().any(char::is_whitespace)
        && author
            .email
            .split_once('@')
            .is_some_and(|(a, b)| !a.is_empty() && !b.is_empty() && !b.contains('@'))
}
pub fn validate(input: &CreateRoomInput, folder: bool, tree: bool) -> Result<(), String> {
    let ids = &input.employee_ids;
    let hr = ids.len() == 1 && ids[0] == HR_EMPLOYEE_ID;
    if input.kind == RoomKind::Dm || hr {
        if ids.len() != 1 || folder || tree || input.cwd.is_some() || input.project_id.is_some() {
            return Err("Invalid private conversation".into());
        }
        return Ok(());
    }
    title(&input.title)?;
    if input.cwd.is_some()
        || folder == tree
        || ids.len() < 2
        || ids.iter().collect::<HashSet<_>>().len() != ids.len()
    {
        return Err("请选择工作区和至少两位不同的员工".into());
    }
    Ok(())
}
fn handle(dir: &Path) -> Result<Handle, String> {
    Handle::from_path(dir).map_err(|_| "请重新选择工作区".into())
}
fn present(path: &Path) -> Result<bool, String> {
    match fs::symlink_metadata(path) {
        Ok(_) => Ok(true),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(_) => Err("无法检查目录权限".into()),
    }
}
fn inspect(root: &Path) -> Result<Option<Handle>, String> {
    if !root.is_absolute()
        || !root.is_dir()
        || root.parent().is_none()
        || root
            .components()
            .any(|c| c.as_os_str().eq_ignore_ascii_case(".git"))
    {
        return Err("请选择普通工作文件夹".into());
    }
    let git = root.join(".git");
    if present(&git)? {
        if !git.is_dir() || git.canonicalize().ok() != Some(git.clone()) {
            return Err("请选择普通 Git 仓库根目录".into());
        }
        return handle(&git).map(Some);
    }
    for dir in root.ancestors() {
        if present(&dir.join(".git"))?
            || (present(&dir.join("HEAD"))?
                && present(&dir.join("objects"))?
                && present(&dir.join("refs"))?)
        {
            return Err("当前目录位于仓库内，请选择仓库根目录".into());
        }
    }
    Ok(None)
}
fn nonempty(root: &Path) -> Result<bool, String> {
    Ok(fs::read_dir(root)
        .map_err(|_| "无法检查目录权限")?
        .next()
        .is_some())
}
impl Grant {
    fn new(path: &Path, data: &Path) -> Result<Self, String> {
        let root = path.canonicalize().map_err(|_| "请重新选择工作区")?;
        let data = data.canonicalize().map_err(|_| "无法检查目录权限")?;
        if root.starts_with(&data) || data.starts_with(&root) {
            return Err("工作区不能与 Apix 数据目录重叠".into());
        }
        let repo = inspect(&root)?;
        Ok(Self {
            ticket: Uuid::new_v4().to_string(),
            handle: handle(&root)?,
            repo,
            nonempty: nonempty(&root)?,
            root,
            created: Instant::now(),
        })
    }
    fn check(&self) -> Result<(), String> {
        if self.created.elapsed() > Duration::from_secs(900)
            || handle(&self.root)? != self.handle
            || inspect(&self.root)? != self.repo
        {
            return Err("目录已变更，请重新选择工作区".into());
        }
        Ok(())
    }
    fn path(&self) -> Result<String, String> {
        let value = self.root.to_str().ok_or("请重新选择工作区")?;
        #[cfg(windows)]
        let value = value
            .strip_prefix(r"\\?\")
            .filter(|p| p.as_bytes().get(1) == Some(&b':'))
            .ok_or("请选择本机文件夹")?;
        Ok(value.to_string())
    }
}
async fn add_author(authors: &mut Vec<Author>, path: &Path) {
    if let Ok(identity) = GitService::identity(path).await {
        if let (Some(name), Some(email)) = (identity.name, identity.email) {
            let a = Author { name, email };
            if valid(&a) && !authors.contains(&a) {
                authors.push(a)
            }
        }
    }
}
async fn verify_root(path: &Path) -> Result<(), String> {
    let root = GitService::repo_root(path)
        .await
        .map_err(|_| "请选择普通 Git 仓库根目录")?;
    if handle(Path::new(&root))? != handle(path)? {
        return Err("请选择普通 Git 仓库根目录".into());
    }
    Ok(())
}
#[tauri::command]
pub async fn company_pick_group_folder(
    state: tauri::State<'_, Arc<AppState>>,
) -> Result<Option<Preview>, String> {
    let Some(folder) = crate::ipc::pick_folder().await? else {
        return Ok(None);
    };
    let grant = Grant::new(Path::new(&folder), &state.user_data_dir)?;
    let path = grant.path()?;
    if grant.repo.is_some() {
        verify_root(Path::new(&path)).await?
    }
    let mut authors = vec![];
    add_author(&mut authors, Path::new(&path)).await;
    if grant.repo.is_none() {
        let projects = state.projects.lock().await.list();
        // Registered project identities are suggestions, not a reason to block
        // selection when a drive is offline or Git is slow.
        let _ = tokio::time::timeout(Duration::from_secs(4), async {
            for project in projects
                .into_iter()
                .filter(|p| !p.archived && p.id != crate::core::projects::CHAT_PROJECT_ID)
                .take(24)
            {
                let source = Path::new(&project.path);
                if source.is_absolute()
                    && tokio::fs::metadata(source.join(".git"))
                        .await
                        .is_ok_and(|m| m.is_dir())
                {
                    add_author(&mut authors, source).await
                }
            }
        })
        .await;
    }
    grant.check()?;
    let preview = Preview {
        ticket: grant.ticket.clone(),
        path,
        existing: grant.repo.is_some(),
        nonempty: grant.nonempty,
        authors,
        github: if grant.repo.is_some() {
            vec![]
        } else {
            crate::core::github_authors::list(&state.user_data_dir)
                .map(|r| r.profiles)
                .unwrap_or_default()
        },
    };
    *state
        .company
        .group_folder
        .lock()
        .map_err(|_| "Workspace unavailable")? = Some(grant);
    Ok(Some(preview))
}

// Build just the metadata in a new directory on the same volume. No staging,
// hooks, initial commit, or writes to a pre-existing .git directory.
async fn prepare(root: &Path, author: &Author) -> Result<tempfile::TempDir, String> {
    let temp = tempfile::Builder::new()
        .prefix(".apix-init-")
        .tempdir_in(root)
        .map_err(|_| "无法写入所选工作区")?;
    let env = [
        ("GIT_CONFIG_NOSYSTEM", "1"),
        (
            "GIT_CONFIG_GLOBAL",
            if cfg!(windows) { "NUL" } else { "/dev/null" },
        ),
        ("GIT_CONFIG_COUNT", "0"),
    ];
    run_git_env(
        &[
            "init",
            "--quiet",
            "--template=",
            "--initial-branch=main",
            ".",
        ],
        temp.path(),
        &env,
    )
    .await?;
    for (key, val) in [("user.name", &author.name), ("user.email", &author.email)] {
        run_git_env(&["config", "--local", key, val], temp.path(), &env).await?;
        if run_git_env(&["config", "--local", "--get", key], temp.path(), &env)
            .await?
            .stdout
            .trim()
            != val
        {
            return Err("Git 身份校验失败".into());
        }
    }
    Ok(temp)
}
impl CompanyService {
    pub async fn create_folder_room(
        &self,
        mut input: CreateRoomInput,
        mut selection: Selection,
    ) -> Result<Room, String> {
        if input.kind != RoomKind::Group || input.employee_ids.len() < 2 {
            return Err("Invalid group".into());
        }
        validate(&input, true, false)?;
        self.lock().team_for(&input)?;
        let grant = {
            let mut pending = self
                .group_folder
                .lock()
                .map_err(|_| "Workspace unavailable")?;
            if pending
                .as_ref()
                .is_none_or(|g| g.ticket != selection.ticket)
            {
                return Err("请重新选择工作区".into());
            }
            pending.take().ok_or("请重新选择工作区")?
        };
        grant.check()?;
        let path = grant.path()?;
        let root = Path::new(&path);
        {
            let store = self.lock();
            for id in &input.employee_ids {
                store.get_employee(id)?.filter(|e|e.executor()).ok_or("员工不可用")?;
            }
            if self.directory_busy(&store, root)? {
                return Err("工作区正在使用，请稍后重试".into());
            }
        }
        if let Some(profile) = selection.github {
            let data = self
                .workspace_root
                .parent()
                .and_then(Path::parent)
                .ok_or("Missing data root")?;
            if grant.repo.is_some()
                || selection.author.is_some()
                || !crate::core::github_authors::list(data)?
                    .profiles
                    .contains(&profile)
            {
                return Err("GitHub 身份已变化，请重新选择工作区".into());
            }
            selection.author = Some(Author {
                name: profile.name,
                email: profile.email,
            });
        }
        if grant.repo.is_some() {
            if selection.author.is_some() {
                return Err("已有仓库会保留原有身份".into());
            }
            verify_root(root).await?;
            grant.check()?;
        } else {
            let author = selection
                .author
                .filter(valid)
                .ok_or("请填写有效的 Git 姓名和邮箱")?;
            if !grant.nonempty && nonempty(root)? {
                return Err("目录已变更，请重新选择工作区".into());
            }
            let temp = prepare(root, &author).await?;
            let store = self.lock();
            grant.check()?;
            if self.directory_busy(&store, root)? {
                return Err("工作区正在使用，请稍后重试".into());
            }
            fs::rename(temp.path().join(".git"), root.join(".git"))
                .map_err(|_| "无法创建仓库，请重新检查文件夹")?;
        }
        input.cwd = Some(path);
        self.create_room(input).map_err(|e| {
            if grant.repo.is_some() {
                e
            } else {
                format!("Git 已初始化，群聊未保存。请重新选择该仓库。{e}")
            }
        })
    }
}
#[cfg(test)]
use crate::core::git::run_git;
#[cfg(test)]
mod tests;
