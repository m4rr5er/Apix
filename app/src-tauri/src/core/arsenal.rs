//! core/arsenal — read-only scan of the pi arsenal: skills, prompts, packages.
//!
//! Skill edits live in skill_library. Pi's layouts are authoritative:
//!   skills    ~/.pi/agent/skills/<name>/SKILL.md  (YAML frontmatter: name/description/when_to_use)
//!   prompts   ~/.pi/agent/prompts/*.md
//!   packages  ~/.pi/agent/settings.json -> packages[] (npm specs), skills[] (+/-path overrides)

use std::collections::HashSet;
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
    /// true when the skill is shipped inside Apix (pi-host/skills) rather than
    /// installed in the user's pi home. Built-ins are read-only fallbacks; a
    /// user skill with the same name/directory takes precedence in pi itself.
    pub builtin: bool,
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
    if let Some(dir) = std::env::var_os("PI_CODING_AGENT_DIR").map(PathBuf::from).filter(|p|p.is_absolute()){return dir;}
    let home = std::env::var("USERPROFILE")
        .or_else(|_| std::env::var("HOME"))
        .unwrap_or_else(|_| ".".into());
    PathBuf::from(home).join(".pi").join("agent")
}

/// Minimal YAML frontmatter field extraction — the same cheap-scan doctrine as
/// sessions.rs: no serde_yaml dependency for three flat keys. Frontmatter is the
/// `---` delimited head block; lines are `key: value` (value may be empty).
pub(super) fn frontmatter_field(body: &str, key: &str) -> String {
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
            let value = value.trim();
            if value.starts_with('"') {
                if let Ok(text) = serde_json::from_str::<String>(value) { return text; }
            }
            return value.strip_prefix('\'').and_then(|s| s.strip_suffix('\'')).unwrap_or(value).to_string();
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
    let Some(skills) = parsed.get("skills").and_then(|v| v.as_array()) else {
        return vec![];
    };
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
        .map(|arr| {
            arr.iter()
                .filter_map(|v| v.as_str().map(String::from))
                .collect()
        })
        .unwrap_or_default()
}

/// A negative selector is exact: disabling foo must not disable foo-bar.
pub(super) fn matches_skill(pattern:&str,path:&str,id:&str)->bool{
    let norm=|p:&str|p.replace('\\',"/").to_lowercase();
    let p=norm(pattern);let p=p.trim_end_matches('/').trim_start_matches("./");
    let path=norm(path);let id=norm(id);
    p==path||path.strip_suffix("/skill.md")==Some(p)||p==format!("skills/{id}")||p==format!("skills/{id}/skill.md")
}

fn scan_skills_root(skills_dir: &Path, disabled: &[String], builtin: bool) -> Vec<ArsenalSkill> {
    let mut skills = vec![];
    if let Ok(entries) = fs::read_dir(skills_dir) {
        for entry in entries.flatten() {
            let dir = entry.path();
            if !entry.file_type().is_ok_and(|kind|kind.is_dir()) {
                continue;
            }
            let skill_file = dir.join("SKILL.md");
            let Ok(Some(body)) = super::extension_files::read(&skill_file,super::skill_library::LIMIT) else {
                continue;
            };
            let dir_name = entry.file_name().to_string_lossy().to_string();
            let path_str = skill_file.to_string_lossy().to_string();
            let enabled = !disabled.iter().any(|d|matches_skill(d,&path_str,&dir_name));
            let size_bytes = fs::metadata(&skill_file).map(|m| m.len()).unwrap_or(0);
            let name = frontmatter_field(&body, "name");
            skills.push(ArsenalSkill {
                name: if name.is_empty() {
                    dir_name.clone()
                } else {
                    name
                },
                dir_name,
                description: frontmatter_field(&body, "description"),
                when_to_use: { let v=frontmatter_field(&body,"when_to_use");if v.is_empty(){frontmatter_field(&body,"when-to-use")}else{v} },
                path: path_str,
                enabled,
                size_bytes,
                builtin,
            });
        }
    }
    skills
}

/// Bundled skills live inside the packaged pi-host resource. Probe both install
/// layouts Tauri has used in the field, then the dev-tree path for cargo test /
/// dev runs. Missing candidates are normal on partial installs and simply skip.
fn bundled_skills_dirs() -> Vec<PathBuf> {
    let mut candidates = vec![];
    if let Ok(exe) = std::env::current_exe() {
        if let Some(base) = exe.parent() {
            candidates.push(base.join("pi-host").join("skills"));
            candidates.push(base.join("resources").join("pi-host").join("skills"));
        }
    }
    candidates.push(
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("pi-host")
            .join("skills"),
    );

    let mut seen = HashSet::new();
    candidates
        .into_iter()
        .filter(|path| path.is_dir())
        .filter(|path| seen.insert(path.to_string_lossy().replace('/', "\\").to_lowercase()))
        .collect()
}

/// pi itself loads user/default skills before additional skill paths, so on a
/// name collision the user copy wins and the bundled copy is only a fallback.
/// Mirror that exact precedence in the inventory instead of showing duplicates.
fn merge_skill_lists(mut user: Vec<ArsenalSkill>, bundled: Vec<ArsenalSkill>) -> Vec<ArsenalSkill> {
    let mut seen = HashSet::new();
    for skill in &user {
        seen.insert(skill.dir_name.to_lowercase());
        seen.insert(skill.name.to_lowercase());
    }
    for skill in bundled {
        if seen.contains(&skill.dir_name.to_lowercase())
            || seen.contains(&skill.name.to_lowercase())
        {
            continue;
        }
        seen.insert(skill.dir_name.to_lowercase());
        seen.insert(skill.name.to_lowercase());
        user.push(skill);
    }
    user
}

/// Product skills are shipped by Apix, not authored by the operator: the
/// bundled copies plus anything seeded into the user dir under the `apix-`
/// namespace. They are infrastructure — the inventory must not offer a switch
/// that can break internal features, so the flag also forces them enabled.
fn mark_product_skills(skills: &mut [ArsenalSkill], bundled_names: &HashSet<String>) {
    for skill in skills.iter_mut() {
        if skill.builtin
            || skill.dir_name.to_ascii_lowercase().starts_with("apix-")
            || bundled_names.contains(&skill.dir_name.to_lowercase())
            || bundled_names.contains(&skill.name.to_lowercase())
        {
            skill.builtin = true;
            skill.enabled = true;
        }
    }
}

pub fn scan_arsenal(agent_dir: &Path) -> ArsenalScan {
    let settings_raw = super::extension_files::read(&agent_dir.join("settings.json"),super::extension_files::MAX_CONFIG).ok().flatten().unwrap_or_default();
    let disabled = disabled_skill_paths(&settings_raw);
    let packages = packages_from_settings(&settings_raw);

    let user_skills = scan_skills_root(&agent_dir.join("skills"), &disabled, false);
    let mut bundled = vec![];
    for dir in bundled_skills_dirs() {
        bundled.extend(scan_skills_root(&dir, &[], true));
    }
    let bundled_names: HashSet<String> = bundled
        .iter()
        .flat_map(|s| [s.dir_name.to_lowercase(), s.name.to_lowercase()])
        .collect();
    let mut skills = merge_skill_lists(user_skills, bundled);
    mark_product_skills(&mut skills, &bundled_names);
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
                name: entry
                    .file_name()
                    .to_string_lossy()
                    .trim_end_matches(".md")
                    .to_string(),
                path: path.to_string_lossy().to_string(),
                size_bytes,
            });
        }
    }
    prompts.sort_by(|a, b| a.name.cmp(&b.name));

    ArsenalScan {
        skills,
        prompts,
        packages,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn frontmatter_description_roundtrips_quoted_yaml() {
        let body="---\nname: example\ndescription: \"Weekly notes\"\n---\n";
        assert_eq!(frontmatter_field(body,"description"),"Weekly notes");
    }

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

    fn skill_fixture(dir_name: &str, name: &str, builtin: bool) -> ArsenalSkill {
        ArsenalSkill {
            dir_name: dir_name.into(),
            name: name.into(),
            description: String::new(),
            when_to_use: String::new(),
            path: format!("{dir_name}/SKILL.md"),
            enabled: true,
            size_bytes: 0,
            builtin,
        }
    }

    #[test]
    fn builtin_skills_are_fallbacks_and_user_copies_win() {
        let merged = merge_skill_lists(
            vec![skill_fixture("diagram-design", "diagram-design", false)],
            vec![
                skill_fixture("diagram-design", "diagram-design", true),
                skill_fixture("apix-context-handoff", "apix-context-handoff", true),
            ],
        );
        assert_eq!(merged.len(), 2);
        assert!(merged
            .iter()
            .any(|s| s.name == "apix-context-handoff" && s.builtin));
    }

    #[test]
    fn product_skills_are_builtin_and_always_enabled() {
        let mut skills = vec![
            skill_fixture("apix-doctor", "apix-doctor", false),
            skill_fixture("diagram-design", "diagram-design", false),
            skill_fixture("frontend-craft", "frontend-craft", false),
        ];
        // a stale settings.json disable must not stick to infrastructure skills
        skills[0].enabled = false;
        let bundled_names: HashSet<String> = ["diagram-design".to_string()].into_iter().collect();
        mark_product_skills(&mut skills, &bundled_names);
        assert!(
            skills[0].builtin && skills[0].enabled,
            "apix- namespace skills are product infrastructure"
        );
        assert!(
            skills[1].builtin,
            "a user copy of a bundled name is still a product skill"
        );
        assert!(
            !skills[2].builtin,
            "operator-authored skills stay switchable"
        );
    }

    #[test]
    fn scan_empty_agent_dir_surfaces_bundled_product_skills() {
        let root = std::env::temp_dir().join(format!("apix-arsenal-empty-{}", std::process::id()));
        let agent = root.join("agent");
        std::fs::create_dir_all(&agent).unwrap();
        let scan = scan_arsenal(&agent);
        assert!(scan
            .skills
            .iter()
            .any(|s| s.name == "diagram-design" && s.builtin && s.enabled));
        assert!(scan
            .skills
            .iter()
            .any(|s| s.name == "apix-context-handoff" && s.builtin && s.enabled));
        let _ = std::fs::remove_dir_all(&root);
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
