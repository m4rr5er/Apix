//! core/fleet/workspace — task workspace management, port of FleetWorkspace.ts.
//! Mandatory git init per workspace (docs/fleet-plan.md §6): every subtask completion
//! checkpoints — artifact diffs are the audit trail, rework can roll back to last checkpoint.

use std::path::{Path, PathBuf};
use std::process::Stdio;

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
