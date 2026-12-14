//! Local file versions in an explicitly linked room worktree. Git and its index
//! are read-only throughout. A restore creates a recoverable preimage first.
use super::{store::now_ms, CompanyService, CompanyStore};
use crate::core::git::run_git;
use rusqlite::params;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
};
use uuid::Uuid;

pub mod scene;
#[cfg(test)]
mod scene_tests;

const LIMIT: u64 = 512 * 1024;
fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}
fn hash(s: &str) -> String {
    Sha256::digest(s.as_bytes()).iter().map(|b| format!("{b:02x}")).collect()
}

#[derive(Serialize)]
pub struct FileVersion {
    pub id: String,
    pub file: String,
    pub digest: String,
    pub created: u64,
    pub kind: String,
}
#[derive(Serialize)]
pub struct FilePreview {
    pub digest: String,
    pub current: String,
    pub target: String,
    pub changes: Vec<Change>,
}
#[derive(Serialize, Debug, PartialEq)]
pub struct Change {
    start: usize,
    end: usize,
    from: usize,
    to: usize,
}
#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase", deny_unknown_fields)]
pub enum VersionAction {
    List,
    Inspect {
        file: String,
    },
    Save {
        file: String,
        digest: String,
    },
    Preview {
        id: String,
    },
    Restore {
        id: String,
        digest: String,
        parts: Option<Vec<usize>>,
    },
}

/// Operate on the exact checked-in path. Reject alternate spellings, hidden
/// directories, device names, reparse points and paths through nested repos.
fn location(root: &Path, file: &str) -> Result<PathBuf, String> {
    let mut out = root.to_path_buf();
    if file.len() > 500 || file.contains(['\\', ':', '\0']) || file.chars().any(char::is_control) {
        return Err("Invalid file name".into());
    }
    let mut names = file.split('/').peekable();
    while let Some(name) = names.next() {
        if name.is_empty() || name.starts_with('.') || name.trim() != name || name.ends_with('.') {
            return Err("Invalid path component".into());
        }
        out.push(name);
        let meta = fs::symlink_metadata(&out).map_err(err)?;
        if meta.is_symlink() {
            return Err("Links are not supported".into());
        }
        #[cfg(windows)]
        {
            use std::os::windows::fs::MetadataExt;
            if meta.file_attributes() & 0x400 != 0 {
                return Err("Redirected path".into());
            }
        }
        if names.peek().is_some() {
            if !meta.is_dir() || out.join(".git").try_exists().map_err(err)? {
                return Err("Invalid parent directory".into());
            }
        } else if !meta.is_file() || meta.len() > LIMIT || meta.permissions().readonly() {
            return Err("Expected a writable text file up to 512 KiB".into());
        }
    }
    if fs::canonicalize(&out).map_err(err)? != fs::canonicalize(root).map_err(err)?.join(file) {
        return Err("File path changed".into());
    }
    Ok(out)
}
fn read(root: &Path, file: &str) -> Result<String, String> {
    let mut body = String::new();
    fs::File::open(location(root, file)?)
        .map_err(err)?
        .take(LIMIT + 1)
        .read_to_string(&mut body)
        .map_err(err)?;
    if body.len() as u64 > LIMIT || body.contains('\0') || body.starts_with("version https://git-lfs.github.com/spec/") {
        return Err("Unsupported file contents".into());
    }
    Ok(body)
}

/// LCS is deliberately capped. Large files can still be restored in full.
fn changes(a: &str, b: &str) -> Vec<Change> {
    let a: Vec<_> = a.split_inclusive('\n').collect();
    let b: Vec<_> = b.split_inclusive('\n').collect();
    let (m, n) = (a.len(), b.len());
    if m > 4000 || n > 4000 || m * n > 1_000_000 {
        return vec![];
    }
    let width = n + 1;
    let mut dp = vec![0u16; (m + 1) * width];
    for i in (0..m).rev() {
        for j in (0..n).rev() {
            let k = i * width + j;
            dp[k] = if a[i] == b[j] {
                1 + dp[k + width + 1]
            } else {
                dp[k + width].max(dp[k + 1])
            };
        }
    }
    let (mut i, mut j) = (0, 0);
    let mut result = vec![];
    while i < m || j < n {
        if i < m && j < n && a[i] == b[j] {
            i += 1;
            j += 1;
            continue;
        }
        let (start, from) = (i, j);
        while (i < m || j < n) && !(i < m && j < n && a[i] == b[j]) {
            if j == n || (i < m && dp[(i + 1) * width + j] >= dp[i * width + j + 1]) {
                i += 1;
            } else {
                j += 1;
            }
        }
        result.push(Change {
            start,
            end: i,
            from,
            to: j,
        });
    }
    result
}
fn select(current: &str, target: &str, parts: Option<&[usize]>) -> Result<String, String> {
    let Some(parts) = parts else { return Ok(target.to_owned()) };
    let diff = changes(current, target);
    if parts.is_empty() || parts.len() > diff.len() || parts.windows(2).any(|w| w[0] >= w[1]) {
        return Err("Invalid selection".into());
    }
    let a: Vec<_> = current.split_inclusive('\n').collect();
    let b: Vec<_> = target.split_inclusive('\n').collect();
    let mut out = String::new();
    let mut offset = 0;
    for i in parts {
        let h = diff.get(*i).ok_or("Unknown change")?;
        out.extend(a[offset..h.start].iter().copied());
        out.extend(b[h.from..h.to].iter().copied());
        offset = h.end;
    }
    out.extend(a[offset..].iter().copied());
    if out.len() as u64 > LIMIT {
        return Err("Result exceeds file limit".into());
    }
    Ok(out)
}

impl CompanyStore {
    fn remember_file(&self, room: &str, base: &str, file: &str, body: &str, kind: &str) -> Result<String, String> {
        let used: u64 = self
            .conn
            .query_row(
                "SELECT coalesce(sum(length(CAST(body AS BLOB))),0) FROM work_files WHERE room=?1",
                [room],
                |r| r.get(0),
            )
            .map_err(err)?;
        if used + body.len() as u64 > 64 * 1024 * 1024 {
            return Err("Room version storage limit reached".into());
        }
        let id = Uuid::new_v4().to_string();
        self.conn
            .execute(
                "INSERT INTO work_files(id,room,base,file,body,digest,created,kind) VALUES(?1,?2,?3,?4,?5,?6,?7,?8)",
                params![id, room, base, file, body, hash(body), now_ms(), kind],
            )
            .map_err(err)?;
        Ok(id)
    }
    fn saved_file(&self, room: &str, base: &str, id: &str) -> Result<(String, String), String> {
        let (file, body, digest): (String, String, String) = self
            .conn
            .query_row(
                "SELECT file,body,digest FROM work_files WHERE id=?1 AND room=?2 AND base=?3 AND length(CAST(body AS BLOB))<=?4",
                params![id, room, base, LIMIT],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .map_err(err)?;
        if hash(&body) != digest {
            return Err("Damaged file version".into());
        }
        Ok((file, body))
    }
    fn file_versions(&self, room: &str, base: &str) -> Result<Vec<FileVersion>, String> {
        let mut q=self.conn.prepare("SELECT id,file,digest,created,kind FROM work_files WHERE room=?1 AND base=?2 ORDER BY created DESC,rowid DESC LIMIT 128").map_err(err)?;
        let rows = q
            .query_map(params![room, base], |r| {
                Ok(FileVersion {
                    id: r.get(0)?,
                    file: r.get(1)?,
                    digest: r.get(2)?,
                    created: r.get(3)?,
                    kind: r.get(4)?,
                })
            })
            .map_err(err)?;
        rows.collect::<Result<_, _>>().map_err(err)
    }
}

/// A literal path must be a regular file in HEAD and identical in the index.
/// Never modify staged edits, merge entries, sparse files or filter-managed data.
async fn eligible(root: &Path, file: &str) -> Result<(), String> {
    location(root, file)?;
    let entry = run_git(&["--literal-pathspecs", "ls-files", "-t", "--stage", "-z", "--", file], root)
        .await?
        .stdout;
    if !entry.starts_with("H 100644 ") || entry.matches('\0').count() != 1 || !entry.ends_with(&format!(" 0\t{file}\0")) {
        return Err("Expected one tracked regular file".into());
    }
    run_git(
        &[
            "--literal-pathspecs",
            "diff",
            "--cached",
            "--no-ext-diff",
            "--quiet",
            "HEAD",
            "--",
            file,
        ],
        root,
    )
    .await
    .map_err(|_| "Review staged changes first")?;
    let attr = run_git(&["check-attr", "-z", "filter", "--", file], root).await?.stdout;
    if !attr.ends_with("\0unspecified\0") {
        return Err("Git filters are unsupported".into());
    }
    Ok(())
}
impl CompanyService {
    /// The IPC layer holds the admission write lock for the entire replacement.
    /// Do not allow an in-flight or paused task to inherit a changed working copy.
    pub async fn file_action(&self, room_id: &str, action: VersionAction) -> Result<serde_json::Value, String> {
        use VersionAction::*;
        let room = self.get_room(room_id)?;
        if room.archived || room.employee_ids.iter().any(|e| e == super::types::HR_EMPLOYEE_ID) {
            return Err("Unavailable worktree".into());
        }
        let base: String = self
            .lock()
            .conn
            .query_row(
                "SELECT base FROM work_trees WHERE room_id=?1 AND state='ready'",
                [room_id],
                |r| r.get(0),
            )
            .map_err(err)?;
        self.check_worktree(&room).await?;
        let root = Path::new(room.cwd.as_deref().ok_or("Missing checkout")?);
        let (file, target) = match &action {
            List => return serde_json::to_value(self.lock().file_versions(room_id, &base)?).map_err(err),
            Preview { id } | Restore { id, .. } => self.lock().saved_file(room_id, &base, id)?,
            Inspect { file } | Save { file, .. } => (file.clone(), String::new()),
        };
        eligible(root, &file).await?;
        let current = read(root, &file)?;
        let actual = hash(&current);
        match action {
            Inspect { .. } => Ok(serde_json::json!({"digest":actual})),
            Save { digest, .. } if digest == actual => {
                let id = self.lock().remember_file(room_id, &base, &file, &current, "manual")?;
                Ok(serde_json::json!({"id":id}))
            }
            Preview { .. } => serde_json::to_value(FilePreview {
                digest: actual,
                changes: changes(&current, &target),
                current,
                target,
            })
            .map_err(err),
            Restore { digest, parts, .. } if digest == actual => {
                let replacement = select(&current, &target, parts.as_deref())?;
                if replacement == current {
                    return Err("Nothing to restore".into());
                }
                let path = location(root, &file)?;
                let mut temp = tempfile::NamedTempFile::new_in(path.parent().ok_or("Missing parent")?).map_err(err)?;
                temp.write_all(replacement.as_bytes()).map_err(err)?;
                temp.as_file()
                    .set_permissions(fs::metadata(&path).map_err(err)?.permissions())
                    .map_err(err)?;
                temp.as_file().sync_all().map_err(err)?;
                self.check_worktree(&room).await?;
                eligible(root, &file).await?;
                let store = self.lock();
                let live = store.get_room(room_id)?.ok_or("Missing room")?;
                if live.archived
                    || live.cwd != room.cwd
                    || live.employee_ids != room.employee_ids
                    || store.scene_pending(room_id)?
                    || self.directory_busy(&store,root)?
                    || !store.active_turns(room_id)?.is_empty()
                    || store
                        .conn
                        .query_row(
                            "SELECT EXISTS(SELECT 1 FROM work_plans WHERE room_id=?1 AND state IN ('active','paused'))",
                            [room_id],
                            |r| r.get::<_, bool>(0),
                        )
                        .map_err(err)?
                {
                    return Err("Finish or cancel outstanding work before restoring".into());
                }
                let before = store.remember_file(room_id, &base, &file, &current, "protection")?;
                if store.saved_file(room_id, &base, &before)?.1 != current || read(root, &file)? != current {
                    return Err("File changed before restore".into());
                }
                temp.persist(&path).map_err(err)?;
                if read(root, &file)? != replacement {
                    return Err("Restore requires reconciliation".into());
                }
                let id = store
                    .remember_file(room_id, &base, &file, &replacement, "restored")
                    .map_err(|_| "File replaced, but receipt failed. Check the protected copy before continuing.")?;
                Ok(serde_json::json!({"id":id,"before":before}))
            }
            _ => Err("File changed; reload the preview".into()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn selective_restore_preserves_unselected_edits_and_line_endings() {
        let old = "a\r\nb\r\nc\r\n";
        let now = "A\r\nb\r\nC";
        assert_eq!(select(now, old, Some(&[0])).unwrap(), "a\r\nb\r\nC");
        assert_eq!(select(now, old, Some(&[1])).unwrap(), "A\r\nb\r\nc\r\n");
        assert_eq!(select(now, old, Some(&[0, 1])).unwrap(), old);
        assert!(select(now, old, Some(&[1, 0])).is_err());
        assert!(select(now, old, Some(&[2])).is_err());
        assert_eq!(select("", old, Some(&[0])).unwrap(), old);
        assert_eq!(select(old, "", Some(&[0])).unwrap(), "");
    }
    #[test]
    fn saved_versions_are_room_and_baseline_scoped() {
        let s = CompanyStore::open_memory().unwrap();
        let id = s.remember_file("room", "base", "note.txt", "body", "manual").unwrap();
        assert!(s.saved_file("other", "base", &id).is_err());
        assert!(s.saved_file("room", "another", &id).is_err());
        s.conn.execute("UPDATE work_files SET body='corrupt'", []).unwrap();
        assert!(s.saved_file("room", "base", &id).is_err());
    }
}
