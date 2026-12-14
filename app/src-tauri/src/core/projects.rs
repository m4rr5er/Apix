//! core/projects — multi-project workspace store, v2 simplification of ProjectStore.ts.
//!
//! v2 scope decisions (per blueprint §7):
//! - projects are EXPLICIT: no cwd-based auto-import, no dismissed-paths bookkeeping
//!   (v1's auto-import complexity served tray-menu era UX; v2 is session-first)
//! - WSL cut for phase 1; paths are plain Windows paths, normalized for dedup
//! - builtin chat project kept: ad-hoc pi sessions need a default workspace home
//!
//! Persistence: `<userData>/projects.json`, atomic write (tmp+rename, settings.rs pattern).

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use super::settings::write_json_atomic;

pub const CHAT_PROJECT_ID: &str = "builtin-chat";
pub const CHAT_PROJECT_NAME: &str = "Chat";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Project {
    pub id: String,
    pub name: String,
    pub path: String,
    #[serde(default)]
    pub pinned: bool,
    /// Archived workspaces hide from the tree along with their sessions —
    /// nothing on disk moves; the flag is the whole semantics.
    #[serde(default)]
    pub archived: bool,
    #[serde(default)]
    pub last_opened_at: u64,
    #[serde(default)]
    pub sort_order: u32,
}

pub struct ProjectStore {
    file_path: PathBuf,
    chat_path_file: PathBuf,
    chat_project_path: PathBuf,
    projects: Vec<Project>,
}

/// Path dedup key: normalized lowercase without trailing separators — Windows paths
/// are case-insensitive, and `C:\a` vs `C:\a\` must be the same project.
fn path_key(path: &str) -> String {
    path.replace('/', "\\").trim_end_matches('\\').to_lowercase()
}

impl ProjectStore {
    pub fn new(user_data_dir: &Path) -> Self {
        Self {
            file_path: user_data_dir.join("projects.json"),
            chat_path_file: user_data_dir.join("chat-path.json"),
            chat_project_path: user_data_dir.join("chat-workspace"),
            projects: vec![],
        }
    }

    /// Load from disk; ensure the builtin chat project exists. Idempotent.
    pub fn load(&mut self) -> Result<(), String> {
        self.projects = match std::fs::read_to_string(&self.file_path) {
            Ok(raw) => serde_json::from_str(&raw).unwrap_or_default(),
            Err(_) => vec![],
        };
        // Custom chat path override (user relocated the chat workspace).
        if let Ok(raw) = std::fs::read_to_string(&self.chat_path_file) {
            if let Ok(parsed) = serde_json::from_str::<serde_json::Value>(&raw) {
                if let Some(p) = parsed.get("path").and_then(|v| v.as_str()) {
                    if !p.trim().is_empty() {
                        self.chat_project_path = PathBuf::from(p);
                    }
                }
            }
        }
        self.ensure_chat_project();
        // Assign stable sort orders to legacy entries missing them.
        let max_order = self.projects.iter().map(|p| p.sort_order).max().unwrap_or(0);
        let mut next = max_order + 1;
        for p in self.projects.iter_mut() {
            if p.sort_order == 0 {
                p.sort_order = next;
                next += 1;
            }
        }
        let _ = std::fs::create_dir_all(&self.chat_project_path);
        self.save()
    }

    fn ensure_chat_project(&mut self) {
        let chat_path = self.chat_project_path.to_string_lossy().to_string();
        match self.projects.iter_mut().find(|p| p.id == CHAT_PROJECT_ID) {
            Some(chat) => chat.path = chat_path,
            None => self.projects.push(Project {
                id: CHAT_PROJECT_ID.into(),
                name: CHAT_PROJECT_NAME.into(),
                path: chat_path,
                pinned: true,
                archived: false,
                last_opened_at: 0,
                sort_order: 0,
            }),
        }
    }

    /// Sorted view: chat first, then pinned, then explicit order, then recency.
    pub fn list(&self) -> Vec<Project> {
        let mut out = self.projects.clone();
        out.sort_by(|a, b| {
            let a_chat = (a.id == CHAT_PROJECT_ID) as i32;
            let b_chat = (b.id == CHAT_PROJECT_ID) as i32;
            b_chat
                .cmp(&a_chat)
                .then((b.pinned as i32).cmp(&(a.pinned as i32)))
                .then(a.sort_order.cmp(&b.sort_order))
                .then(b.last_opened_at.cmp(&a.last_opened_at))
        });
        out
    }

    pub fn get(&self, id: &str) -> Option<&Project> {
        self.projects.iter().find(|p| p.id == id)
    }

    /// Add a project; dedup by normalized path returns the existing entry instead.
    pub fn add(&mut self, path: &str, name: Option<&str>) -> Result<Project, String> {
        let normalized = normalize_path(path);
        if normalized.is_empty() {
            return Err("project path is empty".into());
        }
        if let Some(existing) = self.projects.iter().find(|p| path_key(&p.path) == path_key(&normalized)) {
            return Ok(existing.clone());
        }
        let display = name
            .map(|n| n.trim().to_string())
            .filter(|n| !n.is_empty())
            .unwrap_or_else(|| {
                Path::new(&normalized)
                    .file_name()
                    .map(|n| n.to_string_lossy().to_string())
                    .unwrap_or_else(|| normalized.clone())
            });
        let sort_order = self.projects.iter().map(|p| p.sort_order).max().unwrap_or(0) + 1;
        let project = Project {
            id: uuid::Uuid::new_v4().to_string(),
            name: display,
            path: normalized,
            pinned: false,
            archived: false,
            last_opened_at: now_ms(),
            sort_order,
        };
        self.projects.push(project.clone());
        self.save()?;
        Ok(project)
    }

    /// Remove a project. The builtin chat project cannot be removed.
    pub fn remove(&mut self, id: &str) -> Result<bool, String> {
        if id == CHAT_PROJECT_ID {
            return Err("builtin chat project cannot be removed".into());
        }
        let before = self.projects.len();
        self.projects.retain(|p| p.id != id);
        let removed = self.projects.len() != before;
        if removed {
            self.save()?;
        }
        Ok(removed)
    }

    /// Archive or restore a workspace. Unlike remove this never validates against
    /// the builtin chat project — hiding the catch-all is a legitimate user choice;
    /// creating a fresh session there auto-restores it (sidebar-side logic).
    pub fn set_archived(&mut self, id: &str, archived: bool) -> Result<(), String> {
        let Some(p) = self.projects.iter_mut().find(|p| p.id == id) else {
            return Err(format!("project not found: {id}"));
        };
        p.archived = archived;
        self.save()
    }

    pub fn rename(&mut self, id: &str, name: &str) -> Result<(), String> {
        let name = name.trim();
        if name.is_empty() {
            return Err("project name is empty".into());
        }
        let Some(p) = self.projects.iter_mut().find(|p| p.id == id) else {
            return Err(format!("project not found: {id}"));
        };
        p.name = name.to_string();
        self.save()
    }

    pub fn set_pinned(&mut self, id: &str, pinned: bool) -> Result<(), String> {
        let Some(p) = self.projects.iter_mut().find(|p| p.id == id) else {
            return Err(format!("project not found: {id}"));
        };
        p.pinned = pinned;
        self.save()
    }

    /// Recency stamp — sessions opening under a project bubble it up in the list.
    pub fn touch(&mut self, id: &str) -> Result<(), String> {
        let Some(p) = self.projects.iter_mut().find(|p| p.id == id) else {
            return Ok(()); // unknown project touch is not an error — sessions outlive projects
        };
        p.last_opened_at = now_ms();
        self.save()
    }

    /// Reorder: explicit id sequence assigns sort_order 1..n; unlisted keep relative order after.
    pub fn reorder(&mut self, ordered_ids: &[String]) -> Result<(), String> {
        for (i, id) in ordered_ids.iter().enumerate() {
            if let Some(p) = self.projects.iter_mut().find(|p| &p.id == id) {
                p.sort_order = (i + 1) as u32;
            }
        }
        let base = ordered_ids.len() as u32;
        let mut extra = 1;
        let mut unordered: Vec<usize> = self
            .projects
            .iter()
            .enumerate()
            .filter(|(_, p)| !ordered_ids.contains(&p.id) && p.id != CHAT_PROJECT_ID)
            .map(|(i, _)| i)
            .collect();
        unordered.sort_by_key(|&i| self.projects[i].sort_order);
        for i in unordered {
            self.projects[i].sort_order = base + extra;
            extra += 1;
        }
        self.save()
    }

    pub fn chat_project_path(&self) -> &Path {
        &self.chat_project_path
    }

    fn save(&self) -> Result<(), String> {
        write_json_atomic(&self.file_path, &serde_json::json!(self.projects))
    }
}

fn normalize_path(path: &str) -> String {
    let trimmed = path.trim().trim_matches('"');
    trimmed.replace('/', "\\").trim_end_matches('\\').to_string()
}

fn now_ms() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::SystemTime::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn store() -> (ProjectStore, PathBuf) {
        let nanos = std::time::SystemTime::now().duration_since(std::time::SystemTime::UNIX_EPOCH).unwrap().as_nanos();
        let dir = std::env::temp_dir().join(format!("apix-projects-{nanos}"));
        std::fs::create_dir_all(&dir).unwrap();
        (ProjectStore::new(&dir), dir)
    }

    #[test]
    fn chat_project_always_present_and_first() {
        let (mut s, dir) = store();
        s.load().unwrap();
        s.add(r"C:\projects\alpha", None).unwrap();
        let list = s.list();
        assert_eq!(list[0].id, CHAT_PROJECT_ID, "chat must sort first");
        assert!(list.iter().any(|p| p.path.contains("alpha")));
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn add_dedups_by_normalized_path() {
        let (mut s, dir) = store();
        s.load().unwrap();
        let a = s.add(r"C:\Projects\Alpha", None).unwrap();
        // Different casing + trailing slash + forward slashes = same project.
        let b = s.add("c:/projects/alpha/", None).unwrap();
        assert_eq!(a.id, b.id, "path normalization must dedup");
        assert_eq!(s.list().iter().filter(|p| p.id != CHAT_PROJECT_ID).count(), 1);
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn persistence_roundtrip_and_chat_immunity() {
        let nanos = std::time::SystemTime::now().duration_since(std::time::SystemTime::UNIX_EPOCH).unwrap().as_nanos();
        let dir = std::env::temp_dir().join(format!("apix-projects-{nanos}"));
        std::fs::create_dir_all(&dir).unwrap();
        let id;
        {
            let mut s = ProjectStore::new(&dir);
            s.load().unwrap();
            let p = s.add(r"C:\projects\beta", Some("贝塔")).unwrap();
            id = p.id;
            s.set_pinned(&id, true).unwrap();
        }
        {
            let mut s = ProjectStore::new(&dir);
            s.load().unwrap();
            let p = s.get(&id).expect("project must persist across reload");
            assert_eq!(p.name, "贝塔");
            assert!(p.pinned);
            assert!(s.remove(CHAT_PROJECT_ID).is_err(), "chat project is immutable");
            assert!(s.remove(&id).unwrap());
            assert!(s.get(&id).is_none());
        }
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn reorder_assigns_explicit_sequence() {
        let (mut s, dir) = store();
        s.load().unwrap();
        let a = s.add(r"C:\a", None).unwrap();
        let b = s.add(r"C:\b", None).unwrap();
        let c = s.add(r"C:\c", None).unwrap();
        s.reorder(&[c.id.clone(), a.id.clone()]).unwrap();
        let list = s.list();
        let pos = |id: &str| list.iter().position(|p| p.id == id).unwrap();
        assert!(pos(&c.id) < pos(&a.id), "explicit order must lead");
        assert!(pos(&a.id) < pos(&b.id), "unlisted trail after listed");
        std::fs::remove_dir_all(&dir).ok();
    }
}
