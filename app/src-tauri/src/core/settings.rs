//! core/settings — v2 settings storage + an explicitly selected profile migration.
//!
//! Contract: docs/architecture/repository.md Phase 2 数据布局与迁移契约
//! - lean v2 schema (unrelated UI settings intentionally dropped)
//! - atomic writes: temp file + rename
//! - migration is non-destructive (copy only, source untouched)

use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

/// v2 settings schema — only what v2 actually implements.
/// Everything else from an explicitly selected profile is intentionally dropped.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct Settings {
    pub theme: String,
    pub notebook_dir: Option<PathBuf>,
    pub accent: String,
    pub send_shortcut: String,
    pub agent_idle_timeout_secs: u64,
    pub migration_version: u32,
    /// Catch-all workspace for temporary / hard-to-classify work: sessions whose
    /// cwd matches no project group under it in the sidebar tree, and new sessions
    /// created without explicit context land here. Defaults to the builtin Chat.
    pub default_workspace_id: String,
    /// Interface font scale: "small" | "medium" | "large" — drives the token
    /// ladder overrides in the UI (html[data-font-scale]).
    pub font_scale: String,
    /// Close-button behavior: "quit" exits the app; "tray" hides the window to
    /// the system tray — agent sessions keep running in the background.
    pub close_behavior: String,
    /// Launch at OS login (applied through tauri-plugin-autostart).
    pub autostart: bool,
    /// UI language: "zh" | "en" — Chinese-as-key dictionaries, zh is fallback.
    pub language: String,
    /// Scope doctrine injection: when on, every interactive session carries the
    /// BOUNDARY_APPEND block (do exactly what was asked — no gold-plating, no
    /// corner-cutting). Default ON — the escape hatch exists for open-ended
    /// creative roaming, where rigid scope discipline works against the task.
    pub boundary_constraint: bool,
    pub hidden_models: Vec<String>,
    pub compact: bool,
    pub motion: bool,
    #[serde(rename = "autoPi")]
    pub auto_pi: bool,
    #[serde(rename = "autoApp")]
    pub auto_app: bool,
    pub route: String,
}


impl Default for Settings {
    fn default() -> Self {
        Self {
            theme: "dark".into(),
            notebook_dir: None,
            accent: "default".into(),
            send_shortcut: "enter-send".into(),
            agent_idle_timeout_secs: 300,
            migration_version: 0,
            default_workspace_id: "builtin-chat".into(),
            font_scale: "medium".into(),
            close_behavior: "quit".into(),
            autostart: false,
            language: "zh".into(),
            boundary_constraint: true,
            hidden_models: Vec::new(),
            compact: false,
            motion: false,
            auto_pi: false,
            auto_app: false,
            route: "auto".into(),
    }
    }
}

/// Atomic JSON store: write temp file in same dir then rename over target.
pub fn write_json_atomic(path: &Path, value: &serde_json::Value) -> Result<(), String> {
    let dir = path.parent().ok_or("path has no parent")?;
    fs::create_dir_all(dir).map_err(|e| format!("create dir failed: {e}"))?;
    let tmp = path.with_extension("tmp");
    let body = serde_json::to_string_pretty(value).map_err(|e| e.to_string())?;
    fs::write(&tmp, body).map_err(|e| format!("write temp failed: {e}"))?;
    fs::rename(&tmp, path).map_err(|e| format!("rename failed: {e}"))?;
    Ok(())
}

pub fn read_json(path: &Path) -> Result<serde_json::Value, String> {
    let body = fs::read_to_string(path).map_err(|e| format!("read failed: {e}"))?;
    serde_json::from_str(&body).map_err(|e| format!("parse failed: {e}"))
}

pub struct SettingsStore {
    pub dir: PathBuf,
    pub settings: Settings,
}

impl SettingsStore {
    fn path(&self) -> PathBuf {
        self.dir.join("settings.json")
    }

    /// Load settings from dir, or default if absent.
    pub fn load(dir: PathBuf) -> Self {
        let path = dir.join("settings.json");
        let mut settings = match read_json(&path) {
            Ok(value) => serde_json::from_value(value).unwrap_or_default(),
            Err(_) => Settings::default(),
        };
        // send_shortcut domain collapsed to enter-send / shift-enter-send: ctrl
        // variants are retired (IME composing hazards, terminal muscle memory).
        // ctrl shapes migrate to shift-enter-send — nearest cousin: both are
        // "modifier+Enter sends, bare Enter newlines". v1-legacy bare "enter"
        // maps to enter-send. Unknown values pass through untouched. The
        // rewrite persists immediately so the disk stops carrying dead values.
        let normalized = match settings.send_shortcut.as_str() {
            "ctrl-enter-send" | "ctrl-enter" => Some("shift-enter-send"),
            "enter" => Some("enter-send"),
            _ => None,
        };
        if let Some(target) = normalized {
            settings.send_shortcut = target.to_string();
            let store = Self { dir: dir.clone(), settings };
            let _ = store.save();
            return store;
        }
        Self { dir, settings }
    }

    /// Publish only after the atomic file replacement succeeds. Native-only
    /// fields cannot be overwritten by an older renderer snapshot.
    pub fn commit(&mut self, mut next: Settings) -> Result<(), String> {
        next.notebook_dir = self.settings.notebook_dir.clone();
        next.migration_version = self.settings.migration_version;
        if !matches!(next.route.as_str(), "auto" | "proxy" | "direct" | "mirror")
            || !matches!(next.theme.as_str(), "light" | "dark" | "system")
            || !matches!(next.close_behavior.as_str(), "quit" | "tray")
            || !matches!(next.language.as_str(), "zh" | "en")
            || !matches!(next.send_shortcut.as_str(), "enter-send" | "shift-enter-send")
            || !matches!(next.font_scale.as_str(), "small" | "medium" | "large")
            || !(60..=3600).contains(&next.agent_idle_timeout_secs)
            || next.hidden_models.len() > 16384
            || next.hidden_models.iter().any(|id| id.len()>1024 || id.contains(char::is_control)) {
            return Err("invalid settings".into());
        }
        let pending = Self { dir:self.dir.clone(), settings:next };
        pending.save()?;
        self.settings = pending.settings;
        Ok(())
    }

    pub fn save(&self) -> Result<(), String> {
        let value = serde_json::to_value(&self.settings).map_err(|e| e.to_string())?;
        write_json_atomic(&self.path(), &value)
    }
}

/// Files migrated verbatim from an explicitly selected profile (v2 uses them unchanged), as relative paths。
/// 旧的编排库与智能体档案已不再迁移——对应的子系统都已下线。
const VERBATIM_MIGRATIONS: &[&str] = &[
    "session-catalog.json",
];

/// Migration marker file content version — bump when migration logic changes.
/// v3: projects.json transform migration (fleet tasks reference v1 project ids).
/// v4: projects merge semantics — clobber-or-nothing skipped whenever v2 already had projects.
pub const MIGRATION_VERSION: u32 = 4;

pub struct MigrationReport {
    pub copied: Vec<String>,
    pub skipped_missing: Vec<String>,
    pub already_done: bool,
}

/// Non-destructive migration: copy designated files from an explicitly selected profile into Apix dir.
/// Idempotent: skips when migration.json already at current version.
pub fn import_profile(apix_dir: &Path, source_dir: &Path) -> Result<MigrationReport, String> {
    let marker = apix_dir.join("migration.json");
    if marker.exists() {
        if let Ok(value) = read_json(&marker) {
            let done = value.get("version").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
            if done >= MIGRATION_VERSION {
                return Ok(MigrationReport {
                    copied: vec![],
                    skipped_missing: vec![],
                    already_done: true,
                });
            }
        }
    }

    fs::create_dir_all(apix_dir).map_err(|e| format!("create apix dir failed: {e}"))?;
    let mut copied = vec![];
    let mut skipped_missing = vec![];

    for name in VERBATIM_MIGRATIONS {
        let src = source_dir.join(name);
        let dst = apix_dir.join(name);
        if !src.exists() {
            skipped_missing.push(name.to_string());
            continue;
        }
        if dst.exists() {
            // Never clobber existing v2 data — user may have started fresh already.
            continue;
        }
        if let Some(parent) = dst.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("create dir for {name} failed: {e}"))?;
        }
        fs::copy(&src, &dst).map_err(|e| format!("copy {name} failed: {e}"))?;
        copied.push(name.to_string());
    }

    // Projects: transform — fleet tasks reference v1 project ids, so the projects
    // must travel for the war room to find them. builtin-chat is excluded: v2's
    // ProjectStore guarantees its own with the correct Apix chat-workspace path
    // (verbatim copy would point sessions at the legacy app's workspace).
    // projects.json needs MERGE semantics, not clobber-or-nothing: the file usually
    // exists already (user added projects in v2), and both sides have unique value —
    // v2 additions must survive, v1 projects must arrive (fleet tasks reference them).
    let projects_dst = apix_dir.join("projects.json");
    if let Ok(legacy_projects) = read_json(&source_dir.join("projects.json")) {
        let arr = if legacy_projects.is_array() { legacy_projects.as_array().cloned() } else { legacy_projects.get("projects").and_then(|v| v.as_array()).cloned() };
        if let Some(items) = arr {
            let incoming: Vec<serde_json::Value> = items
                .into_iter()
                .filter(|p| p.get("id").and_then(|v| v.as_str()) != Some("builtin-chat"))
                .collect();
            if !incoming.is_empty() {
                let mut existing: Vec<serde_json::Value> = read_json(&projects_dst)
                    .ok()
                    .and_then(|v| v.as_array().cloned())
                    .unwrap_or_default();
                let known: std::collections::HashSet<String> = existing
                    .iter()
                    .filter_map(|p| p.get("id").and_then(|v| v.as_str()).map(String::from))
                    .collect();
                let mut added = 0usize;
                for project in incoming {
                    let id = project.get("id").and_then(|v| v.as_str()).unwrap_or("");
                    if !id.is_empty() && !known.contains(id) {
                        existing.push(project);
                        added += 1;
                    }
                }
                if added > 0 {
                    let _ = write_json_atomic(&projects_dst, &serde_json::Value::Array(existing));
                    copied.push(format!("projects.json(+{added})"));
                }
            }
        }
    }

    // Settings: transform — migrate the small subset v2 keeps.
    let settings_path = apix_dir.join("settings.json");
    if !settings_path.exists() {
        let legacy = read_json(&source_dir.join("settings.json")).unwrap_or(serde_json::Value::Null);
        let mut settings = Settings::default();
        if let Some(theme) = legacy.get("theme").and_then(|v| v.as_str()) {
            settings.theme = theme.to_string();
        }
        if let Some(accent) = legacy.get("accent").and_then(|v| v.as_str()) {
            settings.accent = accent.to_string();
        }
        if let Some(send) = legacy.get("sendShortcut").and_then(|v| v.as_str()) {
            settings.send_shortcut = send.to_string();
        }
        settings.migration_version = MIGRATION_VERSION;
        let store = SettingsStore { dir: apix_dir.to_path_buf(), settings };
        store.save()?;
    }

    write_json_atomic(&marker, &serde_json::json!({ "version": MIGRATION_VERSION }))?;

    Ok(MigrationReport {
        copied,
        skipped_missing,
        already_done: false,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_dir(tag: &str) -> PathBuf {
        let nanos = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        let dir = std::env::temp_dir().join(format!("apix-test-{tag}-{nanos}"));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn settings_roundtrip() {
        let dir = temp_dir("settings");
        let store = SettingsStore::load(dir.clone());
        assert_eq!(store.settings, Settings::default());
        store.save().unwrap();
        let reloaded = SettingsStore::load(dir);
        assert_eq!(reloaded.settings, store.settings);
        assert_eq!(reloaded.settings.migration_version, 0);
    }

    #[test]
    fn auto_app_defaults_false_and_roundtrips_with_old_settings() {
        let dir = temp_dir("autoapp");
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("settings.json"), r#"{"autoPi":true,"route":"direct"}"#).unwrap();
        let mut store = SettingsStore::load(dir.clone());
        assert!(store.settings.auto_pi);
        assert!(!store.settings.auto_app);
        let mut next = store.settings.clone();
        next.auto_app = true;
        store.commit(next).unwrap();
        let reloaded = SettingsStore::load(dir);
        assert!(reloaded.settings.auto_app);
        assert!(reloaded.settings.auto_pi);
    }

    #[test]
    fn atomic_write_leaves_no_temp() {
        let dir = temp_dir("atomic");
        let path = dir.join("x.json");
        write_json_atomic(&path, &serde_json::json!({"a": 1})).unwrap();
        assert!(path.exists());
        assert!(!path.with_extension("tmp").exists());
    }

    #[test]
    fn migration_copies_verbatim_and_transforms_settings() {
        let source = temp_dir("source");
        let apix = temp_dir("apix");
        // seed legacy data
        fs::write(source.join("session-catalog.json"), r#"{"sessions":[]}"#).unwrap();
        fs::write(
            source.join("settings.json"),
            r#"{"theme":"dark","accent":"default","sendShortcut":"ctrl-enter","logoStyle":"classic","themeSkin":"x"}"#,
        )
        .unwrap();

        let report = import_profile(&apix, &source).unwrap();
        assert_eq!(report.copied.len(), 1);
        assert!(!report.already_done);

        let store = SettingsStore::load(apix.clone());
        // ctrl shapes are retired — load-time migration rewrites to the
        // nearest living shape (shift-enter-send) before anyone can read it
        assert_eq!(store.settings.send_shortcut, "shift-enter-send");
        assert_eq!(store.settings.migration_version, MIGRATION_VERSION);

        // idempotent: second run reports already_done
        let again = import_profile(&apix, &source).unwrap();
        assert!(again.already_done);
    }

    #[test]
    fn migration_never_clobbers_existing_v2_data() {
        let source = temp_dir("source2");
        let apix = temp_dir("apix2");
        fs::create_dir_all(source.join("fleet")).unwrap();
        fs::create_dir_all(apix.join("fleet")).unwrap();
        fs::write(source.join("fleet").join("fleet.db"), b"old").unwrap();
        fs::write(apix.join("fleet").join("fleet.db"), b"new-v2-data").unwrap();

        import_profile(&apix, &source).unwrap();
        let body = fs::read(apix.join("fleet").join("fleet.db")).unwrap();
        assert_eq!(body, b"new-v2-data");
    }
}
