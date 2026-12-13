//! core/git — git panel surface + GitHub identity connector, v2 simplification of GitService.ts.
//!
//! v2 scope: host git only (WSL cut per blueprint §7). Thin typed wrappers over the git CLI —
//! the panel's value is in the UI, the backend is honest porcelain parsing.
//!
//! GitHub identity connector: per-project repo-local user.name/user.email — the natural home
//! is .git/config itself (no parallel persistence to drift). The connector lets a project
//! commit as the user's GitHub identity while other projects keep the machine-global identity.

use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use serde::{Deserialize, Serialize};

const GIT_TIMEOUT: Duration = Duration::from_secs(30);
/// Log parsing sentinels — ASCII record/unit separators can't appear in commit metadata.
const RS: &str = "\x1e";
const US: &str = "\x1f";
const LOG_FORMAT: &str = "%H%x1f%h%x1f%an%x1f%ae%x1f%at%x1f%s%x1f%P%x1e";

#[derive(Debug, Clone)]
pub struct GitOutput {
    pub stdout: String,
    pub stderr: String,
}

/// Unified git subprocess entry: spawn semantics + timeout + no console window flash.
pub async fn run_git(args: &[&str], cwd: &Path) -> Result<GitOutput, String> {
    run_git_env(args, cwd, &[]).await
}

pub async fn run_git_env(args: &[&str], cwd: &Path, env: &[(&str, &str)]) -> Result<GitOutput, String> {
    let mut cmd = tokio::process::Command::new("git");
    cmd.args(args).current_dir(cwd).kill_on_drop(true).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    // The chosen cwd, not the environment of the launching terminal, owns the index.
    for key in ["GIT_DIR","GIT_WORK_TREE","GIT_COMMON_DIR","GIT_INDEX_FILE","GIT_OBJECT_DIRECTORY","GIT_ALTERNATE_OBJECT_DIRECTORIES"] {cmd.env_remove(key);}
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);
    for (k, v) in env {
        cmd.env(k, v);
    }
    let child = cmd.spawn().map_err(|e| format!("git spawn failed: {e}"))?;
    let output = match tokio::time::timeout(GIT_TIMEOUT, child.wait_with_output()).await {
        Ok(r) => r.map_err(|e| format!("git wait failed: {e}"))?,
        Err(_) => return Err(format!("git {:?} timeout ({}s)", args.first().unwrap_or(&""), GIT_TIMEOUT.as_secs())),
    };
    let stdout = String::from_utf8_lossy(&output.stdout).to_string();
    let stderr = String::from_utf8_lossy(&output.stderr).to_string();
    if !output.status.success() {
        return Err(format!("git {:?} failed: {}", args.first().unwrap_or(&""), stderr.trim().chars().take(300).collect::<String>()));
    }
    Ok(GitOutput { stdout, stderr })
}

// ---- types ----

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BranchInfo {
    pub current: String,
    pub local: Vec<String>,
    pub remote: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StatusEntry {
    pub path: String,
    /// staged / workingTree / untracked / conflicted — panel resource groups.
    pub group: String,
    /// porcelain XY code, e.g. "M ", " M", "A ", "??".
    pub xy: String,
    pub original_path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CommitEntry {
    pub hash: String,
    pub short_hash: String,
    pub author: String,
    pub email: String,
    pub timestamp: u64,
    pub subject: String,
    pub parents: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitIdentity {
    pub name: Option<String>,
    pub email: Option<String>,
    /// Where the effective identity comes from: local / global / system / none.
    pub source: String,
}

pub struct GitService;

impl GitService {
    pub async fn is_repo(cwd: &Path) -> bool {
        run_git(&["rev-parse", "--is-inside-work-tree"], cwd).await.map(|o| o.stdout.trim() == "true").unwrap_or(false)
    }

    /// Repo root for a cwd inside a work tree — the git panel anchors on this.
    pub async fn repo_root(cwd: &Path) -> Result<String, String> {
        let out = run_git(&["rev-parse", "--show-toplevel"], cwd).await?;
        Ok(out.stdout.trim().to_string())
    }

    // ---- branches ----

    pub async fn branches(cwd: &Path) -> Result<BranchInfo, String> {
        let current = run_git(&["branch", "--show-current"], cwd).await.map(|o| o.stdout.trim().to_string()).unwrap_or_default();
        let local_out = run_git(&["branch", "--format=%(refname:short)"], cwd).await?;
        let remote_out = run_git(&["branch", "-r", "--format=%(refname:short)"], cwd).await.unwrap_or(GitOutput { stdout: String::new(), stderr: String::new() });
        Ok(BranchInfo {
            current,
            local: local_out.stdout.lines().map(|l| l.trim().to_string()).filter(|l| !l.is_empty()).collect(),
            remote: remote_out.stdout.lines().map(|l| l.trim().to_string()).filter(|l| !l.is_empty() && !l.contains("HEAD")).collect(),
        })
    }

    pub async fn checkout(cwd: &Path, branch: &str) -> Result<(), String> {
        run_git(&["checkout", branch], cwd).await?;
        Ok(())
    }

    pub async fn create_branch(cwd: &Path, name: &str) -> Result<(), String> {
        run_git(&["checkout", "-b", name], cwd).await?;
        Ok(())
    }

    // ---- status ----

    /// porcelain v1 parse into panel resource groups. Rename lines carry `orig -> new`.
    pub async fn status(cwd: &Path) -> Result<Vec<StatusEntry>, String> {
        let out = run_git(&["status", "--porcelain=v1", "-z"], cwd).await?;
        let mut entries = Vec::new();
        let mut parts = out.stdout.split('\0').peekable();
        while let Some(part) = parts.next() {
            if part.len() < 3 {
                continue;
            }
            let xy = part[..2].to_string();
            let x = xy.chars().next().unwrap_or(' ');
            let y = xy.chars().nth(1).unwrap_or(' ');
            let raw_path = part[3..].to_string();
            if xy == "??" {
                entries.push(StatusEntry { path: raw_path, group: "untracked".into(), xy, original_path: None });
                continue;
            }
            // Rename/copy records carry the original path as the next NUL-separated field.
            let mut original_path = None;
            let path = if x == 'R' || x == 'C' || y == 'R' {
                if let Some(arrow) = raw_path.find(" -> ") {
                    original_path = Some(raw_path[..arrow].to_string());
                    raw_path[arrow + 4..].to_string()
                } else if let Some(orig) = parts.next() {
                    original_path = Some(orig.to_string());
                    raw_path.clone()
                } else {
                    raw_path.clone()
                }
            } else {
                raw_path
            };
            let conflicted = x == 'U' || y == 'U' || (x == 'A' && y == 'A') || (x == 'D' && y == 'D');
            let group = if conflicted {
                "conflicted"
            } else if x != ' ' && x != '?' {
                "staged"
            } else {
                "workingTree"
            };
            // XY with both sides dirty yields two panel entries — one per group.
            if !conflicted && x != ' ' && x != '?' && y != ' ' {
                entries.push(StatusEntry { path: path.clone(), group: "staged".into(), xy: xy.clone(), original_path: original_path.clone() });
                entries.push(StatusEntry { path, group: "workingTree".into(), xy, original_path });
            } else {
                entries.push(StatusEntry { path, group: group.into(), xy, original_path });
            }
        }
        Ok(entries)
    }

    // ---- diffs ----

    pub async fn diff_file(cwd: &Path, group: &str, file_path: &str) -> Result<String, String> {
        let args: Vec<&str> = match group {
            "staged" => vec!["diff", "--cached", "--", file_path],
            "untracked" => return Ok(String::new()), // untracked files have no diff — panel reads content directly
            _ => vec!["diff", "--", file_path],
        };
        Ok(run_git(&args, cwd).await?.stdout)
    }

    pub async fn diff_staged(cwd: &Path) -> Result<String, String> {
        Ok(run_git(&["diff", "--cached"], cwd).await?.stdout)
    }

    pub async fn diff_file_between_refs(cwd: &Path, ref1: &str, ref2: &str, file_path: &str) -> Result<String, String> {
        Ok(run_git(&["diff", ref1, ref2, "--", file_path], cwd).await?.stdout)
    }

    pub async fn diff_commit_file(cwd: &Path, commit: &str, file_path: &str) -> Result<String, String> {
        Ok(run_git(&["diff", &format!("{commit}^"), commit, "--", file_path], cwd).await?.stdout)
    }

    // ---- log ----

    pub async fn log(cwd: &Path, max_entries: usize, reference: Option<&str>, all_branches: bool) -> Result<Vec<CommitEntry>, String> {
        let mut args: Vec<String> = vec!["log".into(), format!("--format={LOG_FORMAT}"), format!("-n{max_entries}")];
        if all_branches {
            args.push("--all".into());
        }
        if let Some(r) = reference {
            args.push(r.into());
        }
        let arg_refs: Vec<&str> = args.iter().map(|s| s.as_str()).collect();
        let out = run_git(&arg_refs, cwd).await?;
        Ok(out
            .stdout
            .split(RS)
            .filter(|rec| rec.trim().len() > 10)
            .filter_map(|rec| {
                let fields: Vec<&str> = rec.trim_start_matches('\n').split(US).collect();
                if fields.len() < 7 {
                    return None;
                }
                Some(CommitEntry {
                    hash: fields[0].into(),
                    short_hash: fields[1].into(),
                    author: fields[2].into(),
                    email: fields[3].into(),
                    timestamp: fields[4].parse().unwrap_or(0),
                    subject: fields[5].trim_end().into(),
                    parents: fields[6].trim().split_whitespace().map(String::from).collect(),
                })
            })
            .collect())
    }

    // ---- mutations ----

    pub async fn stage(cwd: &Path, paths: &[String]) -> Result<(), String> {
        let mut args = vec!["add", "--"];
        args.extend(paths.iter().map(|s| s.as_str()));
        run_git(&args, cwd).await?;
        Ok(())
    }

    pub async fn unstage(cwd: &Path, paths: &[String]) -> Result<(), String> {
        let mut args = vec!["restore", "--staged", "--"];
        args.extend(paths.iter().map(|s| s.as_str()));
        run_git(&args, cwd).await?;
        Ok(())
    }

    pub async fn discard(cwd: &Path, group: &str, file_path: &str) -> Result<(), String> {
        if group == "untracked" {
            // Untracked discard = delete the file. git clean is the honest tool.
            run_git(&["clean", "-f", "--", file_path], cwd).await?;
        } else {
            run_git(&["checkout", "--", file_path], cwd).await?;
        }
        Ok(())
    }

    /// Commit staged changes. Identity resolution is git's own — repo-local first
    /// (the GitHub connector writes it), then global. Never impersonates silently.
    pub async fn commit(cwd: &Path, message: &str) -> Result<(), String> {
        run_git(&["commit", "-m", message], cwd).await?;
        Ok(())
    }

    pub async fn push(cwd: &Path) -> Result<(), String> {
        run_git(&["push"], cwd).await?;
        Ok(())
    }

    pub async fn pull(cwd: &Path) -> Result<(), String> {
        run_git(&["pull"], cwd).await?;
        Ok(())
    }

    pub async fn fetch(cwd: &Path) -> Result<(), String> {
        run_git(&["fetch"], cwd).await?;
        Ok(())
    }

    pub async fn cherry_pick(cwd: &Path, hash: &str) -> Result<(), String> {
        run_git(&["cherry-pick", hash], cwd).await?;
        Ok(())
    }

    pub async fn revert(cwd: &Path, hash: &str) -> Result<(), String> {
        run_git(&["revert", "--no-edit", hash], cwd).await?;
        Ok(())
    }

    pub async fn reset(cwd: &Path, hash: &str, mode: &str) -> Result<(), String> {
        let mode_flag = match mode {
            "hard" => "--hard",
            "mixed" => "--mixed",
            _ => "--soft",
        };
        run_git(&["reset", mode_flag, hash], cwd).await?;
        Ok(())
    }

    // ---- GitHub identity connector ----

    /// Effective identity for this repo: repo-local config wins, else global, annotated
    /// with its source so the panel can show "committing as X (GitHub)" vs "(global)".
    pub async fn identity(cwd: &Path) -> Result<GitIdentity, String> {
        let local_name = git_config_get(cwd, "user.name", true).await;
        let local_email = git_config_get(cwd, "user.email", true).await;
        if local_name.is_some() || local_email.is_some() {
            return Ok(GitIdentity { name: local_name, email: local_email, source: "local".into() });
        }
        let global_name = git_config_get(cwd, "user.name", false).await;
        let global_email = git_config_get(cwd, "user.email", false).await;
        let source = if global_name.is_some() { "global" } else { "none" };
        Ok(GitIdentity { name: global_name, email: global_email, source: source.into() })
    }

    /// GitHub connector core: write repo-local identity so this project commits as the
    /// user's GitHub account regardless of the machine-global git identity.
    pub async fn set_local_identity(cwd: &Path, name: &str, email: &str) -> Result<(), String> {
        if name.trim().is_empty() || email.trim().is_empty() {
            return Err("identity name/email must not be empty".into());
        }
        run_git(&["config", "user.name", name], cwd).await?;
        run_git(&["config", "user.email", email], cwd).await?;
        Ok(())
    }

    /// Remove repo-local identity — the project falls back to the machine-global one.
    pub async fn clear_local_identity(cwd: &Path) -> Result<(), String> {
        // Unset of an absent key errors in git — both are fine, absence is the goal.
        let _ = run_git(&["config", "--unset", "user.name"], cwd).await;
        let _ = run_git(&["config", "--unset", "user.email"], cwd).await;
        Ok(())
    }
}

async fn git_config_get(cwd: &Path, key: &str, local: bool) -> Option<String> {
    let args: Vec<&str> = if local { vec!["config", "--local", "--get", key] } else { vec!["config", "--get", key] };
    run_git(&args, cwd).await.ok().map(|o| o.stdout.trim().to_string()).filter(|v| !v.is_empty())
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn init_repo() -> PathBuf {
        let nanos = std::time::SystemTime::now().duration_since(std::time::SystemTime::UNIX_EPOCH).unwrap().as_nanos();
        let dir = std::env::temp_dir().join(format!("apix-git-{nanos}"));
        std::fs::create_dir_all(&dir).unwrap();
        run_git(&["init"], &dir).await.unwrap();
        run_git(&["-c", "user.name=test", "-c", "user.email=t@t", "commit", "--allow-empty", "-m", "init"], &dir).await.unwrap();
        dir
    }

    #[tokio::test]
    async fn status_groups_staged_unstaged_untracked() {
        let dir = init_repo().await;
        std::fs::write(dir.join("untracked.txt"), "new").unwrap();
        std::fs::write(dir.join("staged.txt"), "staged").unwrap();
        GitService::stage(&dir, &["staged.txt".into()]).await.unwrap();
        std::fs::write(dir.join("staged.txt"), "modified after staging").unwrap();
        let entries = GitService::status(&dir).await.unwrap();
        let untracked = entries.iter().find(|e| e.path == "untracked.txt").expect("untracked present");
        assert_eq!(untracked.group, "untracked");
        let staged: Vec<_> = entries.iter().filter(|e| e.path == "staged.txt").collect();
        assert!(staged.iter().any(|e| e.group == "staged"), "staged entry present");
        assert!(staged.iter().any(|e| e.group == "workingTree"), "post-stage modification lands in workingTree");
        std::fs::remove_dir_all(&dir).ok();
    }

    #[tokio::test]
    async fn log_parses_commit_metadata() {
        let dir = init_repo().await;
        GitService::set_local_identity(&dir, "tester", "tester@example.com").await.unwrap();
        std::fs::write(dir.join("a.txt"), "content").unwrap();
        GitService::stage(&dir, &["a.txt".into()]).await.unwrap();
        GitService::commit(&dir, "second commit").await.unwrap();
        let entries = GitService::log(&dir, 10, None, false).await.unwrap();
        assert!(entries.len() >= 2, "two commits in log, got {}", entries.len());
        assert_eq!(entries[0].subject, "second commit");
        assert!(!entries[0].hash.is_empty());
        assert_eq!(entries[0].author, "tester");
        std::fs::remove_dir_all(&dir).ok();
    }

    #[tokio::test]
    async fn identity_connector_local_overrides_global() {
        let dir = init_repo().await;
        // Initially no local identity.
        let before = GitService::identity(&dir).await.unwrap();
        assert_ne!(before.source, "local");
        // Connector: apply GitHub identity to this project only.
        GitService::set_local_identity(&dir, "github-user", "user@users.noreply.github.com").await.unwrap();
        let after = GitService::identity(&dir).await.unwrap();
        assert_eq!(after.source, "local");
        assert_eq!(after.name.as_deref(), Some("github-user"));
        assert_eq!(after.email.as_deref(), Some("user@users.noreply.github.com"));
        // Clearing falls back to global/none.
        GitService::clear_local_identity(&dir).await.unwrap();
        let cleared = GitService::identity(&dir).await.unwrap();
        assert_ne!(cleared.source, "local");
        std::fs::remove_dir_all(&dir).ok();
    }

}
