//! SKILL.md management. Only top-level global skills are writable, never bundled resources.
use super::{
    arsenal::{self, ArsenalSkill},
    extension_files as files,
};
use serde::Deserialize;
use serde_json::Value;
use std::{
    fs,
    path::{Path, PathBuf},
};
pub const LIMIT: usize = 512 * 1024;

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase", deny_unknown_fields)]
pub enum Action {
    Read,
    Create { body: String },
    Edit { body: String, original: String },
    Toggle { enabled: bool },
    Remove,
}

fn valid(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 100
        && id.trim() == id
        && !id.starts_with('.')
        && !id.ends_with('.')
        && id
            .chars()
            .all(|c| c.is_alphanumeric() || "-_ .".contains(c))
}
fn checked_root(agent: &Path) -> Result<PathBuf, String> {
    let root = agent.join("skills");
    fs::create_dir_all(&root).map_err(|e| e.to_string())?;
    let target = root.canonicalize().map_err(|e| e.to_string())?;
    if !target.starts_with(agent.canonicalize().map_err(|e| e.to_string())?) {
        return Err("Linked skills directory is read only".into());
    }
    Ok(root)
}
pub fn find(agent: &Path, id: &str) -> Result<ArsenalSkill, String> {
    if !valid(id) {
        return Err("Invalid skill id".into());
    }
    arsenal::scan_arsenal(agent)
        .skills
        .into_iter()
        .find(|s| s.dir_name == id)
        .ok_or_else(|| "Skill not found".into())
}
fn validate(body: &str) -> Result<(), String> {
    if body.len() > LIMIT
        || body.contains('\0')
        || !body.starts_with("---")
        || !body.contains("\n---")
        || arsenal::frontmatter_field(body, "name").is_empty()
        || arsenal::frontmatter_field(body, "description").is_empty()
    {
        return Err("SKILL.md requires name and description".into());
    }
    Ok(())
}
/// Preserve packages, other skills and unknown settings. Pi treats '-' as an exact exclusion.
fn toggle(agent: &Path, s: &ArsenalSkill, enabled: bool) -> Result<(), String> {
    let path = agent.join("settings.json");
    let (raw, mut data) = files::config(&path)?;
    if data.get("skills").is_none() {
        data["skills"] = Value::Array(vec![])
    }
    let entries = data["skills"]
        .as_array_mut()
        .ok_or("Invalid skill settings")?;
    entries.retain(|v| {
        !v.as_str()
            .and_then(|p| p.strip_prefix('-').or_else(|| p.strip_prefix('+')))
            .is_some_and(|p| arsenal::matches_skill(p, &s.path, &s.dir_name))
    });
    if !enabled {
        entries.push(Value::String(format!("-{}", s.path.replace('\\', "/"))))
    }
    files::save_config(&path, raw.as_deref(), &data)
}
pub fn run(agent: &Path, id: &str, action: Action) -> Result<String, String> {
    if !valid(id) {
        return Err("Invalid skill id".into());
    }
    if let Action::Create { body } = action {
        validate(&body)?;
        if id.starts_with('-')
            || id.ends_with('-')
            || id.contains("--")
            || id.len() > 64
            || !id
                .chars()
                .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
            || id.starts_with("apix-")
            || arsenal::frontmatter_field(&body, "name").trim_matches(['\'', '"']) != id
        {
            return Err("Invalid or reserved name".into());
        }
        if arsenal::scan_arsenal(agent)
            .skills
            .iter()
            .any(|s| s.dir_name.eq_ignore_ascii_case(id) || s.name.eq_ignore_ascii_case(id))
        {
            return Err("Skill already exists".into());
        }
        let dir = checked_root(agent)?.join(id);
        fs::create_dir(&dir).map_err(|e| e.to_string())?;
        if let Err(e) = files::write(&dir.join("SKILL.md"), None, &body, LIMIT) {
            let _ = fs::remove_dir(&dir);
            return Err(e);
        }
        return Ok(String::new());
    }
    let skill = find(agent, id)?;
    let file = PathBuf::from(&skill.path);
    if matches!(action, Action::Read) {
        return files::read(&file, LIMIT)?.ok_or_else(|| "Skill missing".into());
    }
    if skill.builtin {
        return Err("Built-in skills are read only".into());
    }
    let root = checked_root(agent)?;
    let dir = root.join(id);
    if file != dir.join("SKILL.md")
        || dir.canonicalize().map_err(|e| e.to_string())?
            != root.canonicalize().map_err(|e| e.to_string())?.join(id)
    {
        return Err("Invalid skill directory".into());
    }
    match action {
        Action::Edit { body, original } => {
            validate(&body)?;
            if arsenal::frontmatter_field(&body, "name")
                != arsenal::frontmatter_field(&original, "name")
            {
                return Err("Use duplicate to change the skill id".into());
            }
            files::write(&file, Some(&original), &body, LIMIT)?
        }
        Action::Toggle { enabled } => toggle(agent, &skill, enabled)?,
        Action::Remove => {
            let trash = agent.join("skills-trash");
            fs::create_dir_all(&trash).map_err(|e| e.to_string())?;
            if trash.canonicalize().map_err(|e| e.to_string())?
                != agent
                    .canonicalize()
                    .map_err(|e| e.to_string())?
                    .join("skills-trash")
            {
                return Err("Invalid trash directory".into());
            }
            fs::rename(dir, trash.join(format!("{}-{}", id, uuid::Uuid::new_v4())))
                .map_err(|e| e.to_string())?;
        }
        _ => return Err("Invalid operation".into()),
    }
    Ok(String::new())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn create(dir: &Path, id: &str) {
        run(
            dir,
            id,
            Action::Create {
                body: format!("---\nname: {id}\ndescription: Example\n---\n# Example"),
            },
        )
        .unwrap();
    }
    #[test]
    fn lifecycle_keeps_unrelated_settings_and_files() {
        let d = tempfile::tempdir().unwrap();
        let a = d.path();
        create(a, "alpha");
        create(a, "alpha-plus");
        fs::write(
            a.join("settings.json"),
            r#"{"theme":"dark","skills":["+other"]}"#,
        )
        .unwrap();
        run(a, "alpha", Action::Toggle { enabled: false }).unwrap();
        assert!(!find(a, "alpha").unwrap().enabled);
        assert!(find(a, "alpha-plus").unwrap().enabled);
        run(a, "alpha", Action::Toggle { enabled: true }).unwrap();
        assert!(find(a, "alpha").unwrap().enabled);
        let data = files::config(&a.join("settings.json")).unwrap().1;
        assert_eq!(data["theme"], "dark");
        assert_eq!(data["skills"][0], "+other");
        let body = run(a, "alpha", Action::Read).unwrap();
        assert!(run(
            a,
            "alpha",
            Action::Edit {
                body: body.clone(),
                original: "old".into()
            }
        )
        .is_err());
        run(
            a,
            "alpha",
            Action::Edit {
                body: format!("{body} updated"),
                original: body,
            },
        )
        .unwrap();
        run(a, "alpha", Action::Remove).unwrap();
        assert!(find(a, "alpha").is_err());
        assert_eq!(fs::read_dir(a.join("skills-trash")).unwrap().count(), 1);
    }
    #[test]
    fn refuses_invalid_paths_and_product_skills() {
        let d = tempfile::tempdir().unwrap();
        for name in ["..", "foo/bar", "a:b", "apix-context-handoff"] {
            assert!(run(d.path(), name, Action::Remove).is_err())
        }
    }
}
