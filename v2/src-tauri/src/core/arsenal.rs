//! core/arsenal — read-only scan of the pi arsenal: skills, prompts, packages.
//!
//! v2 scope decision: the extensions center is a READ-ONLY inventory in phase 3 —
//! see what pi sees. Install/remove/enable-toggle management stays in v1 until the
//! write paths earn their complexity budget. pi's own layouts are authoritative:
//!   skills    ~/.pi/agent/skills/<name>/SKILL.md  (YAML frontmatter: name/description/when_to_use)
//!   prompts   ~/.pi/agent/prompts/*.md
//!   packages  ~/.pi/agent/settings.json -> packages[] (npm specs), skills[] (+/-path overrides)

use std::fs;
use std::path::{Path, PathBuf};

use serde::Serialize;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArsenalSkill {
    pub dir_name: String,
    pub name: String,
    pub description: String,
    pub when_to_use: String,
    pub path: String,
    /// settings.json skills[] overrides: explicit `-` disables, otherwise discovered = enabled.
    pub enabled: bool,
    pub size_bytes: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArsenalPrompt {
    pub name: String,
    pub path: String,
    pub size_bytes: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArsenalScan {
    pub skills: Vec<ArsenalSkill>,
    pub prompts: Vec<ArsenalPrompt>,
    pub packages: Vec<String>,
}

pub fn pi_agent_dir() -> PathBuf {
    let home = std::env::var("USERPROFILE").or_else(|_| std::env::var("HOME")).unwrap_or_else(|_| ".".into());
    PathBuf::from(home).join(".pi").join("agent")
}

/// Minimal YAML frontmatter field extraction — the same cheap-scan doctrine as
/// sessions.rs: no serde_yaml dependency for three flat keys. Frontmatter is the
/// `---` delimited head block; lines are `key: value` (value may be empty).
fn frontmatter_field(body: &str, key: &str) -> String {
    let fm = match body.strip_prefix("---") {
        Some(rest) => match rest.find("\n---") {
            Some(end) => &rest[..end],
            None => rest,
        },
        None => return String::new(),
    };
    let needle = format!("{key}:");
    for line in fm.lines() {
        let trimmed = line.trim_start();
        if let Some(value) = trimmed.strip_prefix(needle.as_str()) {
            return value.trim().to_string();
        }
    }
    String::new()
}

/// Parse pi settings.json skills[] overrides: entries are `+path` / `-path` / bare path.
/// Returns the set of explicitly-disabled skill file paths (normalized lowercase).
fn disabled_skill_paths(settings_raw: &str) -> Vec<String> {
    let parsed: serde_json::Value = match serde_json::from_str(settings_raw) {
        Ok(v) => v,
        Err(_) => return vec![],
    };
    let Some(skills) = parsed.get("skills").and_then(|v| v.as_array()) else { return vec![] };
    skills
        .iter()
        .filter_map(|v| v.as_str())
        .filter(|s| s.starts_with('-'))
        .map(|s| s[1..].replace('/', "\\").to_lowercase())
        .collect()
}

fn packages_from_settings(settings_raw: &str) -> Vec<String> {
    let parsed: serde_json::Value = match serde_json::from_str(settings_raw) {
        Ok(v) => v,
        Err(_) => return vec![],
    };
    parsed
        .get("packages")
        .and_then(|v| v.as_array())
        .map(|arr| arr.iter().filter_map(|v| v.as_str().map(String::from)).collect())
        .unwrap_or_default()
}

pub fn scan_arsenal(agent_dir: &Path) -> ArsenalScan {
    let settings_raw = fs::read_to_string(agent_dir.join("settings.json")).unwrap_or_default();
    let disabled = disabled_skill_paths(&settings_raw);
    let packages = packages_from_settings(&settings_raw);

    let mut skills = vec![];
    let skills_dir = agent_dir.join("skills");
    if let Ok(entries) = fs::read_dir(&skills_dir) {
        for entry in entries.flatten() {
            let dir = entry.path();
            if !dir.is_dir() {
                continue;
            }
            let skill_file = dir.join("SKILL.md");
            let Ok(body) = fs::read_to_string(&skill_file) else { continue };
            let dir_name = entry.file_name().to_string_lossy().to_string();
            let path_str = skill_file.to_string_lossy().to_string();
            let normalized = path_str.replace('/', "\\").to_lowercase();
            let enabled = !disabled.iter().any(|d| normalized.contains(d.as_str()) || d.contains(normalized.as_str()));
            let size_bytes = fs::metadata(&skill_file).map(|m| m.len()).unwrap_or(0);
            let name = frontmatter_field(&body, "name");
            skills.push(ArsenalSkill {
                name: if name.is_empty() { dir_name.clone() } else { name },
                dir_name,
                description: frontmatter_field(&body, "description"),
                when_to_use: frontmatter_field(&body, "when_to_use"),
                path: path_str,
                enabled,
                size_bytes,
            });
        }
    }
    skills.sort_by(|a, b| a.dir_name.cmp(&b.dir_name));

    let mut prompts = vec![];
    let prompts_dir = agent_dir.join("prompts");
    if let Ok(entries) = fs::read_dir(&prompts_dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if path.extension().and_then(|e| e.to_str()) != Some("md") {
                continue;
            }
            let size_bytes = entry.metadata().map(|m| m.len()).unwrap_or(0);
            prompts.push(ArsenalPrompt {
                name: entry.file_name().to_string_lossy().trim_end_matches(".md").to_string(),
                path: path.to_string_lossy().to_string(),
                size_bytes,
            });
        }
    }
    prompts.sort_by(|a, b| a.name.cmp(&b.name));

    ArsenalScan { skills, prompts, packages }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn frontmatter_extracts_flat_fields() {
        let body = "---\nname: frontend-craft\ndescription: 高级前端工艺\nwhen_to_use: 编写界面时\n---\n\n# body\n";
        assert_eq!(frontmatter_field(body, "name"), "frontend-craft");
        assert_eq!(frontmatter_field(body, "description"), "高级前端工艺");
        assert_eq!(frontmatter_field(body, "when_to_use"), "编写界面时");
        assert_eq!(frontmatter_field(body, "missing"), "");
    }

    #[test]
    fn frontmatter_absent_yields_empty() {
        assert_eq!(frontmatter_field("# no frontmatter", "name"), "");
    }

    #[test]
    fn disabled_paths_parse_minus_entries() {
        let raw = r#"{"skills":["+C:\\a\\SKILL.md","-C:\\b\\SKILL.md"]}"#;
        let disabled = disabled_skill_paths(raw);
        assert_eq!(disabled.len(), 1);
        assert!(disabled[0].ends_with("b\\skill.md"));
    }

    #[test]
    fn packages_parse_array() {
        let raw = r#"{"packages":["npm:@x/y","npm:z"]}"#;
        assert_eq!(packages_from_settings(raw), vec!["npm:@x/y", "npm:z"]);
    }

    #[test]
    fn scan_real_agent_dir() {
        let dir = pi_agent_dir();
        if !dir.exists() {
            return; // CI without pi — nothing to assert
        }
        let scan = scan_arsenal(&dir);
        // the dev machine has skills installed; shape assertions only, no counts
        for skill in &scan.skills {
            assert!(!skill.name.is_empty());
            assert!(skill.path.ends_with("SKILL.md"));
        }
    }
}
