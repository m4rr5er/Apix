//! Bounded lexical retrieval. Filter the authorized employee and project in SQL
//! before scoring. A large memory must not turn every prompt into a full export.
use super::CompanyStore;
use std::collections::BTreeSet;

fn terms(s: &str) -> BTreeSet<String> {
    let mut keys = BTreeSet::new();
    for word in s.split(|c: char| !c.is_alphanumeric()).filter(|w| !w.is_empty()) {
        if word.is_ascii() {
            if word.len() > 1 {
                keys.insert(word.to_ascii_lowercase());
            }
        } else {
            let chars: Vec<_> = word.chars().take(128).collect();
            for pair in chars.windows(2) {
                keys.insert(pair.iter().collect());
            }
        }
        if keys.len() >= 128 {
            break;
        }
    }
    keys
}
/// Keep complete facts, not word fragments which could drop a negation.
pub(super) fn rank(query: &str, items: Vec<String>, mut chars: usize, limit: usize) -> Vec<String> {
    let tokens = terms(query);
    let mut seen = BTreeSet::new();
    let mut ranked = items
        .into_iter()
        .filter(|item| !item.trim().is_empty() && item.len() <= chars * 4 && seen.insert(item.trim().to_lowercase()))
        .map(|s| {
            let hits = terms(&s).intersection(&tokens).count();
            (std::cmp::Reverse(hits), s)
        })
        .collect::<Vec<_>>();
    ranked.sort_by_key(|(score, _)| *score);
    ranked
        .into_iter()
        .filter_map(|(_, item)| {
            let cost = item.chars().count() + 1;
            if cost > chars {
                return None;
            }
            chars -= cost;
            Some(item)
        })
        .take(limit)
        .collect()
}
impl CompanyStore {
    pub fn recall_project(&self, room: &str, employee: &str, project: &str, query: &str) -> Result<Vec<String>, String> {
        let live = self
            .get_room(room)?
            .filter(|r| !r.archived && r.project_id.as_deref() == Some(project) && r.employee_ids.iter().any(|id| id == employee))
            .ok_or("Project unavailable")?;
        if employee == super::types::HR_EMPLOYEE_ID || project.is_empty() || live.project_id.is_none() {
            return Err("Invalid memory scope".into());
        }
        let mut stmt = self
            .conn
            .prepare("SELECT body FROM work_notes WHERE project=?1 AND employee=?2 ORDER BY rowid DESC LIMIT 512")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([project, employee], |row| row.get::<_, String>(0))
            .map_err(|e| e.to_string())?;
        Ok(rank(
            query,
            rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())?,
            3200,
            12,
        ))
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn relevant_older_fact_survives_recent_noise() {
        let s = super::super::work_tests::fixture();
        s.note("r", "chen", "p", "离线预览不允许发布").unwrap();
        for i in 0..60 {
            s.note("r", "chen", "p", &format!("记录{i}")).unwrap()
        }
        let v = s.recall_project("r", "chen", "p", "改进离线预览").unwrap();
        assert_eq!(v[0], "离线预览不允许发布");
        assert_eq!(v.len(), 12);
        assert!(s.recall_project("r", "xu", "p", "离线").unwrap().is_empty());
        assert!(s.recall_project("r", "chen", "other", "离线").is_err());
    }
    #[test]
    fn bounded_no_partial_or_duplicate_facts() {
        let v = rank(
            "build",
            vec!["other".into(), "build now".into(), "BUILD NOW".into(), "x".repeat(500)],
            16,
            4,
        );
        assert_eq!(v, ["build now", "other"]);
    }
}
