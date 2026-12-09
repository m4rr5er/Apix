//! core/fleet/workspace — task workspace management, port of FleetWorkspace.ts.
//! Mandatory git init per workspace (docs/fleet-plan.md §6): every subtask completion
//! checkpoints — artifact diffs are the audit trail, rework can roll back to last checkpoint.

use std::path::{Path, PathBuf};
use std::process::Stdio;

/// Byte-exact variant for file content comparisons (binary-safe).
async fn exec_git_bytes(args: &[&str], cwd: &Path) -> Result<Vec<u8>, String> {
    let output = tokio::process::Command::new("git")
        .args(args)
        .current_dir(cwd)
        .stdin(Stdio::null())
        .output()
        .await
        .map_err(|e| format!("git spawn failed: {e}"))?;
    if !output.status.success() {
        return Err(format!("git {:?} failed", args));
    }
    Ok(output.stdout)
}

/// Run git with args in cwd; returns stdout on success. Mirrors TS execGit minimal surface.
async fn exec_git(args: &[&str], cwd: &Path) -> Result<String, String> {
    let output = tokio::process::Command::new("git")
        .args(args)
        .current_dir(cwd)
        .stdin(Stdio::null())
        .output()
        .await
        .map_err(|e| format!("git spawn failed: {e}"))?;
    if !output.status.success() {
        return Err(format!("git {:?} failed: {}", args, String::from_utf8_lossy(&output.stderr).chars().take(300).collect::<String>()));
    }
    Ok(String::from_utf8_lossy(&output.stdout).to_string())
}

/// Strip the Windows \\?\ verbatim prefix canonicalize() produces — same trap as
/// host_script_path in ipc.rs: downstream consumers (pi session dir encoding, node)
/// cannot handle the prefix. Only strips the standard drive-letter form; UNC paths
/// (\\?\UNC\...) are left verbatim since stripping those changes semantics.
fn strip_verbatim_prefix(path: &Path) -> PathBuf {
    let s = path.to_string_lossy();
    if s.starts_with(r"\\?\UNC\") {
        return path.to_path_buf();
    }
    match s.strip_prefix(r"\\?\") {
        Some(stripped) => PathBuf::from(stripped),
        None => path.to_path_buf(),
    }
}

pub struct FleetWorkspace;

/// Marker file holding the task's baseline commit.
const BASELINE_FILE: &str = ".fleet-baseline";

/// Directories never worth copying into a task workspace.
const COPY_EXCLUDES: [&str; 9] = [".git", ".fleet", "node_modules", "target", "dist", "build", ".next", ".turbo", "vendor"];

/// Filtered recursive copy for non-git projects. Skips heavy build/dependency
/// directories and caps the walk so a runaway tree cannot fill the disk.
fn copy_project_tree(src: &Path, dst: &Path) -> Result<(), String> {
    const MAX_FILES: usize = 20_000;
    let mut copied = 0usize;
    let mut stack = vec![src.to_path_buf()];
    while let Some(dir) = stack.pop() {
        // Unreadable subtrees (system dirs, permission-denied folders) are skipped:
        // a snapshot must not fail because one directory refuses to be read.
        let Ok(entries) = std::fs::read_dir(&dir) else { continue };
        for entry in entries.flatten() {
            let path = entry.path();
            let name = entry.file_name().to_string_lossy().to_string();
            if COPY_EXCLUDES.iter().any(|x| *x == name) {
                continue;
            }
            let rel = match path.strip_prefix(src) {
                Ok(rel) => rel,
                Err(_) => continue,
            };
            let target = dst.join(rel);
            let Ok(meta) = entry.metadata() else { continue };
            if meta.is_dir() {
                std::fs::create_dir_all(&target).map_err(|e| e.to_string())?;
                stack.push(path);
            } else if meta.is_file() {
                if let Some(parent) = target.parent() {
                    std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
                }
                std::fs::copy(&path, &target).map_err(|e| format!("copy {} failed: {e}", path.display()))?;
                copied += 1;
                if copied > MAX_FILES {
                    return Err(format!("project too large to snapshot (> {MAX_FILES} files)"));
                }
            }
        }
    }
    Ok(())
}

impl FleetWorkspace {
    /// Initialize workspace: create if absent; force it to be a git repo. Returns normalized path.
    /// Initialize the task workspace and put the project's code in it.
    ///
    /// Git project → a detached worktree at the current HEAD (full history, cheap).
    /// Non-git project → a filtered copy (no node_modules/target/.git/.fleet),
    /// then a fresh repo whose first commit is the baseline.
    ///
    /// The baseline sha is written to `.fleet-baseline`: with a worktree the repo
    /// root commit is the project's first commit, so diffing against it would show
    /// the entire history instead of this task's changes.
    pub async fn init(project_dir: &Path, task_id: &str) -> Result<PathBuf, String> {
        let dir = Self::default_dir(project_dir, task_id);
        let marker = dir.join(BASELINE_FILE);
        if marker.exists() {
            // Resuming an existing task: workspace already prepared.
            return Ok(strip_verbatim_prefix(&dir.canonicalize().unwrap_or(dir)));
        }

        let project_is_git = exec_git(&["rev-parse", "--is-inside-work-tree"], project_dir)
            .await
            .map(|out| out.trim() == "true")
            .unwrap_or(false);

        if project_is_git {
            if let Some(parent) = dir.parent() {
                tokio::fs::create_dir_all(parent).await.map_err(|e| format!("mkdir failed: {e}"))?;
            }
            // `.fleet/` lives inside the project; keep it out of the operator's
            // `git status` via the repo-local exclude file.
            let exclude = project_dir.join(".git").join("info").join("exclude");
            if let Ok(existing) = std::fs::read_to_string(&exclude) {
                if !existing.lines().any(|l| l.trim() == ".fleet/") {
                    let mut next = existing;
                    if !next.ends_with('\n') && !next.is_empty() {
                        next.push('\n');
                    }
                    next.push_str(".fleet/\n");
                    let _ = std::fs::write(&exclude, next);
                }
            }
            let dir_str = strip_verbatim_prefix(&dir).to_string_lossy().to_string();
            // --detach: no branch bookkeeping in the operator's repo.
            exec_git(&["worktree", "add", "--detach", &dir_str, "HEAD"], project_dir)
                .await
                .map_err(|e| format!("worktree add failed: {e}"))?;
            let sha = exec_git(&["rev-parse", "HEAD"], &dir).await?;
            std::fs::write(&marker, sha.trim()).map_err(|e| e.to_string())?;
            let _ = Self::ignore_baseline_marker(&dir).await;
            return Ok(strip_verbatim_prefix(&dir.canonicalize().unwrap_or(dir)));
        }

        // Copy mode: a filtered snapshot, then a repo whose root commit is the baseline.
        tokio::fs::create_dir_all(&dir).await.map_err(|e| format!("mkdir failed: {e}"))?;
        let src = project_dir.to_path_buf();
        let dst = dir.clone();
        tokio::task::spawn_blocking(move || copy_project_tree(&src, &dst))
            .await
            .map_err(|e| e.to_string())??;
        exec_git(&["init"], &dir).await?;
        exec_git(&["add", "-A"], &dir).await?;
        exec_git(
            &["-c", "user.name=fleet", "-c", "user.email=fleet@local", "commit", "-m", "fleet baseline"],
            &dir,
        )
        .await?;
        let sha = exec_git(&["rev-parse", "HEAD"], &dir).await?;
        std::fs::write(&marker, sha.trim()).map_err(|e| e.to_string())?;
        let _ = Self::ignore_baseline_marker(&dir).await;
        Ok(strip_verbatim_prefix(&dir.canonicalize().unwrap_or(dir)))
    }

    /// Checkpoint: git add -A + commit; no-change skip (nothing-to-commit is not failure).
    pub async fn checkpoint(dir: &Path, message: &str) -> Result<(), String> {
        exec_git(&["add", "-A"], dir).await?;
        let status = exec_git(&["status", "--porcelain"], dir).await?;
        if status.trim().is_empty() {
            return Ok(());
        }
        exec_git(&["-c", "user.name=fleet", "-c", "user.email=fleet@local", "commit", "-m", message], dir).await?;
        Ok(())
    }

    /// Default workspace path: `<projectDir>/.fleet/<taskId>/` — inside the project,
    /// not userData (artifacts belong with the project they serve).
    /// Baseline commit of a workspace: the marker written at init (worktree mode
    /// would otherwise diff against the project's first commit), falling back to
    /// the root commit for workspaces created before the marker existed.
    async fn base_sha(dir: &Path) -> Result<String, String> {
        let marker = dir.join(BASELINE_FILE);
        if let Ok(text) = std::fs::read_to_string(&marker) {
            let sha = text.trim();
            if !sha.is_empty() {
                return Ok(sha.to_string());
            }
        }
        let out = exec_git(&["rev-list", "--max-parents=0", "HEAD"], dir).await?;
        Ok(out.lines().last().unwrap_or("").trim().to_string())
    }

    /// Keep the baseline marker out of commits without touching the project's
    /// tracked `.gitignore` (a worktree shares that file with the operator).
    async fn ignore_baseline_marker(dir: &Path) -> Result<(), String> {
        let git_dir = exec_git(&["rev-parse", "--git-dir"], dir).await?;
        let git_dir = git_dir.trim();
        if git_dir.is_empty() {
            return Ok(());
        }
        let git_dir_path = if std::path::Path::new(git_dir).is_absolute() {
            std::path::PathBuf::from(git_dir)
        } else {
            dir.join(git_dir)
        };
        let info = git_dir_path.join("info");
        std::fs::create_dir_all(&info).map_err(|e| e.to_string())?;
        let exclude = info.join("exclude");
        let existing = std::fs::read_to_string(&exclude).unwrap_or_default();
        if !existing.lines().any(|l| l.trim() == BASELINE_FILE) {
            let mut next = existing;
            if !next.ends_with('\n') && !next.is_empty() {
                next.push('\n');
            }
            next.push_str(BASELINE_FILE);
            next.push('\n');
            std::fs::write(&exclude, next).map_err(|e| e.to_string())?;
        }
        Ok(())
    }

    /// Current HEAD — the baseline a single node's diff is measured against.
    pub async fn head_sha(dir: &Path) -> Result<String, String> {
        let out = exec_git(&["rev-parse", "HEAD"], dir).await?;
        Ok(out.trim().to_string())
    }

    /// Paths this node changed since its own baseline (spawn HEAD).
    pub async fn changed_files(dir: &Path, base: &str) -> Result<Vec<String>, String> {
        if base.is_empty() {
            return Ok(vec![]);
        }
        // Working tree vs baseline (not base..HEAD): a node's work is still
        // uncommitted when settlement measures it, so a commit-range diff is empty.
        let out = exec_git(&["-c", "core.quotepath=false", "diff", "--name-only", base], dir).await?;
        let mut files: Vec<String> = out
            .lines()
            .map(str::trim)
            .filter(|l| !l.is_empty())
            .map(str::to_string)
            .collect();
        // Brand-new files are untracked, so `git diff` never lists them.
        let untracked = exec_git(&["-c", "core.quotepath=false", "ls-files", "--others", "--exclude-standard"], dir)
            .await
            .unwrap_or_default();
        files.extend(
            untracked
                .lines()
                .map(str::trim)
                .filter(|l| !l.is_empty())
                .map(str::to_string),
        );
        files.sort();
        files.dedup();
        Ok(files)
    }

    /// What the task actually produced: changed files + stat + a bounded patch.
    pub async fn diff_summary(dir: &Path, patch_limit: usize) -> Result<serde_json::Value, String> {
        let base = Self::base_sha(dir).await?;
        if base.is_empty() {
            return Ok(serde_json::json!({ "base": "", "stat": "", "files": [], "patch": "" }));
        }
        let range = format!("{base}..HEAD");
        let stat = exec_git(&["-c", "core.quotepath=false", "diff", "--stat", &range], dir).await.unwrap_or_default();
        let names = exec_git(&["-c", "core.quotepath=false", "diff", "--name-status", &range], dir).await.unwrap_or_default();
        let patch = exec_git(&["diff", &range], dir).await.unwrap_or_default();
        let files: Vec<String> = names
            .lines()
            .filter(|l| !l.trim().is_empty())
            .map(|l| l.trim().to_string())
            .collect();
        let patch = if patch.chars().count() > patch_limit {
            let clipped: String = patch.chars().take(patch_limit).collect();
            format!("{clipped}\n…（补丁已截断）")
        } else {
            patch
        };
        Ok(serde_json::json!({ "base": base, "stat": stat, "files": files, "patch": patch }))
    }

    /// Copy the task's changed files back into the project.
    ///
    /// Conflict rule: a project file that no longer matches the workspace baseline
    /// was edited by someone else since the task started — skip it instead of
    /// silently overwriting. `dry_run` returns the plan without touching disk.
    pub async fn apply_to_project(
        workspace: &Path,
        project: &Path,
        backup_dir: &Path,
        dry_run: bool,
    ) -> Result<serde_json::Value, String> {
        let base = Self::base_sha(workspace).await?;
        if base.is_empty() {
            return Ok(serde_json::json!({ "applied": [], "conflicts": [], "missing": [] }));
        }
        let range = format!("{base}..HEAD");
        let names = exec_git(&["-c", "core.quotepath=false", "diff", "--name-only", &range], workspace).await?;
        let mut applied: Vec<String> = vec![];
        let mut conflicts: Vec<String> = vec![];
        let mut missing: Vec<String> = vec![];
        for rel in names.lines().map(str::trim).filter(|l| !l.is_empty()) {
            let src = workspace.join(rel);
            let dst = project.join(rel);
            let baseline = exec_git_bytes(&["show", &format!("{base}:{rel}")], workspace).await.ok();
            let src_exists = src.exists();
            if !src_exists {
                // file removed by the task: only delete when the project copy still
                // matches the baseline, otherwise it is someone else's edit
                if !dst.exists() {
                    continue;
                }
                match (&baseline, std::fs::read(&dst)) {
                    (Some(base_bytes), Ok(current)) if base_bytes.as_slice() == current.as_slice() => {
                        if !dry_run {
                            if let Err(e) = std::fs::remove_file(&dst) {
                                return Err(format!("remove {rel} failed: {e}"));
                            }
                        }
                        applied.push(format!("-{rel}"));
                    }
                    _ => conflicts.push(rel.to_string()),
                }
                continue;
            }
            let src_bytes = match std::fs::read(&src) {
                Ok(b) => b,
                Err(_) => {
                    missing.push(rel.to_string());
                    continue;
                }
            };
            if dst.exists() {
                let current = std::fs::read(&dst).unwrap_or_default();
                // Project already carries exactly this content — nothing to do,
                // and definitely not a conflict.
                if current == src_bytes {
                    applied.push(rel.to_string());
                    continue;
                }
                let unchanged = match &baseline {
                    Some(base_bytes) => base_bytes.as_slice() == current.as_slice(),
                    None => false,
                };
                if !unchanged {
                    conflicts.push(rel.to_string());
                    continue;
                }
                if !dry_run {
                    let backup = backup_dir.join(rel);
                    if let Some(parent) = backup.parent() {
                        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
                    }
                    std::fs::copy(&dst, &backup).map_err(|e| format!("backup {rel} failed: {e}"))?;
                }
            }
            if !dry_run {
                if let Some(parent) = dst.parent() {
                    std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
                }
                std::fs::copy(&src, &dst).map_err(|e| format!("copy {rel} failed: {e}"))?;
                // keep the executable bit on unix (scripts would silently lose +x)
                #[cfg(unix)]
                {
                    use std::os::unix::fs::PermissionsExt;
                    if let Ok(meta) = std::fs::metadata(&src) {
                        let _ = std::fs::set_permissions(&dst, std::fs::Permissions::from_mode(meta.permissions().mode()));
                    }
                }
            }
            applied.push(rel.to_string());
        }
        Ok(serde_json::json!({ "applied": applied, "conflicts": conflicts, "missing": missing, "dryRun": dry_run }))
    }

    pub fn default_dir(project_dir: &Path, task_id: &str) -> PathBuf {
        project_dir.join(".fleet").join(task_id)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_project(tag: &str) -> std::path::PathBuf {
        let nanos = std::time::SystemTime::now().duration_since(std::time::SystemTime::UNIX_EPOCH).unwrap().as_nanos();
        let dir = std::env::temp_dir().join(format!("apix-proj-{tag}-{nanos}"));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[tokio::test]
    async fn init_snapshots_the_project_into_a_repo() {
        let project = temp_project("init");
        std::fs::write(project.join("app.txt"), "hello").unwrap();

        let ws = FleetWorkspace::init(&project, "t1").await.unwrap();
        assert!(ws.join(".git").exists(), "workspace must be a git repo");
        assert!(ws.join("app.txt").exists(), "project files must be present");
        assert!(ws.join(BASELINE_FILE).exists(), "baseline marker must exist");

        // Re-init is idempotent and does not rebuild the workspace.
        let again = FleetWorkspace::init(&project, "t1").await.unwrap();
        assert_eq!(again, ws);
        std::fs::remove_dir_all(&project).ok();
    }

    #[tokio::test]
    async fn checkpoint_commits_changes_and_skips_empty() {
        let project = temp_project("checkpoint");
        std::fs::write(project.join("app.txt"), "hello").unwrap();
        let ws = FleetWorkspace::init(&project, "t1").await.unwrap();

        // Empty checkpoint is a no-op success.
        FleetWorkspace::checkpoint(&ws, "empty").await.unwrap();

        // Real change gets committed.
        std::fs::write(ws.join("artifact.txt"), "deliverable").unwrap();
        FleetWorkspace::checkpoint(&ws, "fleet: test - artifact").await.unwrap();
        let log = exec_git(&["log", "--oneline"], &ws).await.unwrap();
        assert!(log.contains("fleet: test - artifact"), "commit must exist: {log}");
        // Second checkpoint with no changes skips cleanly.
        FleetWorkspace::checkpoint(&ws, "nothing").await.unwrap();
        std::fs::remove_dir_all(&project).ok();
    }

    #[tokio::test]
    async fn diff_and_apply_use_the_task_baseline() {
        let project = temp_project("apply");
        std::fs::write(project.join("app.txt"), "v1").unwrap();
        let ws = FleetWorkspace::init(&project, "t1").await.unwrap();

        std::fs::write(ws.join("app.txt"), "v2").unwrap();
        std::fs::write(ws.join("new.txt"), "added").unwrap();
        FleetWorkspace::checkpoint(&ws, "work").await.unwrap();

        let diff = FleetWorkspace::diff_summary(&ws, 10_000).await.unwrap();
        let files = diff.get("files").and_then(|f| f.as_array()).cloned().unwrap_or_default();
        assert!(files.iter().any(|f| f.as_str().unwrap_or("").contains("app.txt")));

        let backup = project.join(".backup");
        let plan = FleetWorkspace::apply_to_project(&ws, &project, &backup, true).await.unwrap();
        let applied = plan.get("applied").and_then(|a| a.as_array()).cloned().unwrap_or_default();
        assert!(applied.len() >= 2, "dry-run must list both changed files");

        FleetWorkspace::apply_to_project(&ws, &project, &backup, false).await.unwrap();
        assert_eq!(std::fs::read_to_string(project.join("app.txt")).unwrap(), "v2");
        assert!(project.join("new.txt").exists());
        std::fs::remove_dir_all(&project).ok();
    }

    #[tokio::test]
    async fn git_project_uses_a_worktree_at_the_current_head() {
        let project = temp_project("worktree");
        // make it a real repo with one commit
        let _ = std::process::Command::new("git").args(["init", "-q"]).current_dir(&project).output();
        std::fs::write(project.join("app.txt"), "hello").unwrap();
        let _ = std::process::Command::new("git")
            .args(["-c", "user.name=t", "-c", "user.email=t@t", "add", "-A"])
            .current_dir(&project)
            .output();
        let _ = std::process::Command::new("git")
            .args(["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "init"])
            .current_dir(&project)
            .output();

        let ws = FleetWorkspace::init(&project, "t1").await.unwrap();
        assert!(ws.join("app.txt").exists(), "worktree must carry the project tree");
        assert!(ws.join(BASELINE_FILE).exists(), "baseline marker must exist");
        // The operator's tracked .gitignore must not be rewritten by the workspace.
        assert!(!ws.join(".gitignore").exists() || std::fs::read_to_string(ws.join(".gitignore")).unwrap() != ".fleet-baseline\n");
        std::fs::remove_dir_all(&project).ok();
    }

    #[tokio::test]
    async fn changed_files_sees_uncommitted_work() {
        let project = temp_project("changes");
        std::fs::write(project.join("app.txt"), "v1").unwrap();
        let ws = FleetWorkspace::init(&project, "t1").await.unwrap();
        let base = FleetWorkspace::head_sha(&ws).await.unwrap();

        std::fs::write(ws.join("app.txt"), "v2").unwrap();
        std::fs::write(ws.join("brand-new.txt"), "x").unwrap();

        let files = FleetWorkspace::changed_files(&ws, &base).await.unwrap();
        assert!(files.iter().any(|f| f == "app.txt"), "modified file must be seen before commit");
        assert!(files.iter().any(|f| f == "brand-new.txt"), "new file must be seen before commit");
        std::fs::remove_dir_all(&project).ok();
    }
}
