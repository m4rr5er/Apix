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

impl FleetWorkspace {
    /// Initialize workspace: create if absent; force it to be a git repo. Returns normalized path.
    pub async fn init(dir: &Path) -> Result<PathBuf, String> {
        let abs = dir.canonicalize().unwrap_or_else(|_| dir.to_path_buf());
        tokio::fs::create_dir_all(&abs).await.map_err(|e| format!("mkdir failed: {e}"))?;
        // canonicalize before mkdir races on missing dirs — re-canonicalize after creation.
        let abs = abs.canonicalize().unwrap_or(abs);
        // Windows verbatim paths (\\?\C:\...) break downstream consumers: pi encodes the
        // cwd into its session dir name and `?` is illegal in Windows filenames (ENOENT
        // on mkdir — the same trap as host_script_path, git-rs#windows-verbatim).
        let abs = strip_verbatim_prefix(&abs);
        let inside = exec_git(&["rev-parse", "--is-inside-work-tree"], &abs).await.ok();
        if inside.map(|s| s.trim() != "true").unwrap_or(true) {
            exec_git(&["init"], &abs).await?;
        }
        Ok(abs)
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
    /// Baseline commit of a workspace: the root commit `init` created.
    async fn base_sha(dir: &Path) -> Result<String, String> {
        let out = exec_git(&["rev-list", "--max-parents=0", "HEAD"], dir).await?;
        Ok(out.lines().last().unwrap_or("").trim().to_string())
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
        let out = exec_git(&["-c", "core.quotepath=false", "diff", "--name-only", &format!("{base}..HEAD")], dir).await?;
        Ok(out.lines().map(str::trim).filter(|l| !l.is_empty()).map(str::to_string).collect())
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

    #[tokio::test]
    async fn init_creates_git_repo() {
        let nanos = std::time::SystemTime::now().duration_since(std::time::SystemTime::UNIX_EPOCH).unwrap().as_nanos();
        let dir = std::env::temp_dir().join(format!("apix-ws-{nanos}"));
        let result = FleetWorkspace::init(&dir).await.unwrap();
        assert!(result.join(".git").exists(), "workspace must be a git repo");
        // Re-init is idempotent.
        let again = FleetWorkspace::init(&dir).await.unwrap();
        assert_eq!(again, result);
        std::fs::remove_dir_all(&dir).ok();
    }

    #[tokio::test]
    async fn checkpoint_commits_changes_and_skips_empty() {
        let nanos = std::time::SystemTime::now().duration_since(std::time::SystemTime::UNIX_EPOCH).unwrap().as_nanos();
        let dir = std::env::temp_dir().join(format!("apix-ws-{nanos}"));
        FleetWorkspace::init(&dir).await.unwrap();

        // Empty checkpoint is a no-op success.
        FleetWorkspace::checkpoint(&dir, "empty").await.unwrap();

        // Real change gets committed.
        std::fs::write(dir.join("artifact.txt"), "deliverable").unwrap();
        FleetWorkspace::checkpoint(&dir, "fleet: test - artifact").await.unwrap();
        let log = exec_git(&["log", "--oneline"], &dir).await.unwrap();
        assert!(log.contains("fleet: test - artifact"), "commit must exist: {log}");
        // Second checkpoint with no changes skips cleanly.
        FleetWorkspace::checkpoint(&dir, "nothing").await.unwrap();
        std::fs::remove_dir_all(&dir).ok();
    }
}
