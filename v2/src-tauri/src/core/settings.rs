//! core/settings — v2 settings storage + PiDeck-dev migration.
//!
//! Contract: docs/apix-v2-implementation.md Phase 2 数据布局与迁移契约
//! - lean v2 schema (legacy PiDeck UI settings intentionally dropped)
//! - atomic writes: temp file + rename
//! - migration is non-destructive (copy only, source untouched)

use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

/// v2 settings schema — only what v2 actually implements.
/// Everything else from PiDeck-dev is intentionally dropped.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct Settings {
    pub theme: String,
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
    /// Multi-agent runtime guardrails (concurrency, worker security, delivery gate).
    pub fleet: FleetRuntimeSettings,
    /// 「数字员工」模式：true = 侧栏用「数字员工 / 活跃·消息·项目」，
    /// false = 退回旧的「智能体 / 多智能体任务」导航。默认 ON（P0 已验收），
    /// 留这个开关是为了出问题能一键回退到旧界面，不需要回滚二进制。
    pub company_mode_enabled: bool,
}

/// Fleet runtime guardrails. Defaults are the safe side: bounded concurrency,
/// workers pinned to the constrained security level, unattended approvals denied.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct FleetRuntimeSettings {
    /// Per-task worker cap when the plan card carries no budget.concurrencyCap.
    pub concurrency_default: u32,
    /// How many tasks may hold worker slots at once (global worker budget =
    /// max_concurrent_tasks × concurrency_default).
    pub max_concurrent_tasks: u32,
    /// Security level pinned onto every worker session.
    pub worker_security_level: String,
    /// Deny (instead of waiting for a human) when a worker trips the security gate.
    pub auto_deny_worker_approvals: bool,
    /// When true, a passing review stops at awaiting-deliverable-approval.
    pub require_deliverable_approval: bool,
    /// Rework rounds a node may take before the leader is consulted for a new
    /// approach (0 = never consult, rework unbounded).
    pub max_rework_rounds: u32,
    /// Worker security asks: "deny" (unattended, fail-closed) or "ask" (forward
    /// to the approval layer and wait for the operator).
    pub worker_approval_mode: String,
    /// Optional leader persona id (agent role/name) injected into leader prompts.
    pub leader_persona: String,
}

impl Default for FleetRuntimeSettings {
    fn default() -> Self {
        Self {
            concurrency_default: 3,
            max_concurrent_tasks: 2,
            worker_security_level: "fleet-worker".into(),
            auto_deny_worker_approvals: true,
            require_deliverable_approval: false,
            max_rework_rounds: 3,
            worker_approval_mode: "deny".into(),
            leader_persona: String::new(),
        }
    }
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            theme: "dark".into(),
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
            fleet: FleetRuntimeSettings::default(),
            company_mode_enabled: true,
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

    pub fn save(&self) -> Result<(), String> {
        let value = serde_json::to_value(&self.settings).map_err(|e| e.to_string())?;
        write_json_atomic(&self.path(), &value)
    }
}

/// Files migrated verbatim from PiDeck-dev (v2 uses them unchanged), as relative
/// paths — fleet.db lives in the fleet/ subdirectory in BOTH versions (the root-level
/// fleet.db in old userData dirs is a 0-byte stray artifact, not real data).
/// SQLite WAL companions travel together: copying the .db alone loses everything
/// still in the write-ahead log.
const VERBATIM_MIGRATIONS: &[&str] = &[
    "session-catalog.json",
    "agent-profiles.json",
    "fleet/fleet.db",
    "fleet/fleet.db-wal",
    "fleet/fleet.db-shm",
];

/// Migration marker file content version — bump when migration logic changes.
/// v2: fleet.db path fix (fleet/ subdirectory + WAL companions).
/// v3: projects.json transform migration (fleet tasks reference v1 project ids).
/// v4: projects merge semantics — clobber-or-nothing skipped whenever v2 already had projects.
pub const MIGRATION_VERSION: u32 = 4;

pub struct MigrationReport {
    pub copied: Vec<String>,
    pub skipped_missing: Vec<String>,
    pub already_done: bool,
}

/// Non-destructive migration: copy designated files from PiDeck-dev into Apix dir.
/// Idempotent: skips when migration.json already at current version.
pub fn migrate_from_pideck(apix_dir: &Path, pideck_dir: &Path) -> Result<MigrationReport, String> {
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
        let src = pideck_dir.join(name);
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
    if let Ok(legacy_projects) = read_json(&pideck_dir.join("projects.json")) {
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
        let legacy = read_json(&pideck_dir.join("settings.json")).unwrap_or(serde_json::Value::Null);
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
    fn company_mode_defaults_on_and_roundtrips() {
        // 缺字段的老配置必须落到「开」——否则升级后界面会退回旧导航
        let legacy: Settings = serde_json::from_str(r#"{"theme":"dark"}"#).unwrap();
        assert!(legacy.company_mode_enabled, "老配置缺字段时应默认为开");

        // 显式关掉要能存住并读回
        let dir = temp_dir("company-mode");
        let mut store = SettingsStore::load(dir.clone());
        store.settings.company_mode_enabled = false;
        store.save().unwrap();
        let reloaded = SettingsStore::load(dir);
        assert!(!reloaded.settings.company_mode_enabled);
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
    fn atomic_write_leaves_no_temp() {
        let dir = temp_dir("atomic");
        let path = dir.join("x.json");
        write_json_atomic(&path, &serde_json::json!({"a": 1})).unwrap();
        assert!(path.exists());
        assert!(!path.with_extension("tmp").exists());
    }

    #[test]
    fn migration_copies_verbatim_and_transforms_settings() {
        let pideck = temp_dir("pideck");
        let apix = temp_dir("apix");
        // seed legacy data
        fs::write(pideck.join("session-catalog.json"), r#"{"sessions":[]}"#).unwrap();
        fs::write(pideck.join("agent-profiles.json"), r#"{"agents":[]}"#).unwrap();
        fs::create_dir_all(pideck.join("fleet")).unwrap();
        fs::write(pideck.join("fleet").join("fleet.db"), b"sqlite-bytes").unwrap();
        fs::write(
            pideck.join("settings.json"),
            r#"{"theme":"dark","accent":"default","sendShortcut":"ctrl-enter","logoStyle":"classic","themeSkin":"x"}"#,
        )
        .unwrap();

        let report = migrate_from_pideck(&apix, &pideck).unwrap();
        assert_eq!(report.copied.len(), 3);
        assert!(!report.already_done);
        assert!(apix.join("fleet").join("fleet.db").exists());
        // legacy content untouched
        assert!(pideck.join("fleet").join("fleet.db").exists());

        let store = SettingsStore::load(apix.clone());
        // ctrl shapes are retired — load-time migration rewrites to the
        // nearest living shape (shift-enter-send) before anyone can read it
        assert_eq!(store.settings.send_shortcut, "shift-enter-send");
        assert_eq!(store.settings.migration_version, MIGRATION_VERSION);

        // idempotent: second run reports already_done
        let again = migrate_from_pideck(&apix, &pideck).unwrap();
        assert!(again.already_done);
    }

    #[test]
    fn migration_never_clobbers_existing_v2_data() {
        let pideck = temp_dir("pideck2");
        let apix = temp_dir("apix2");
        fs::create_dir_all(pideck.join("fleet")).unwrap();
        fs::create_dir_all(apix.join("fleet")).unwrap();
        fs::write(pideck.join("fleet").join("fleet.db"), b"old").unwrap();
        fs::write(apix.join("fleet").join("fleet.db"), b"new-v2-data").unwrap();

        migrate_from_pideck(&apix, &pideck).unwrap();
        let body = fs::read(apix.join("fleet").join("fleet.db")).unwrap();
        assert_eq!(body, b"new-v2-data");
    }
}
