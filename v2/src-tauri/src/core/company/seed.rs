//! core/company/seed — 首次启动迁移：把旧 fleet 的员工与团队接进「公司」结构。
//!
//! 幂等：company.employees 非空就什么都不做（之后由用户在 UI 里增删）。
//! 数据源优先级：fleet.db#agents（有 system_prompt） → agent-profiles.json（旧人格档案）。
//! 头像不落固定值：按 id 派生一个稳定的「风格 + 种子」，第一印象连贯且每人不同。

use std::path::Path;

use rusqlite::Connection;
use serde_json::Value;

use super::store::{now_ms, CompanyStore};
use super::types::*;

/// 首启迁移时用的风格池：都是「人味」风格，避免一上来混进像素/几何风。
const SEED_STYLES: &[&str] = &[
    "notionists", "personas", "lorelei", "micah", "avataaars", "adventurer", "bigSmile", "openPeeps",
];
const SEED_BG: &[&str] = &["b6e3f4", "c0aede", "d1d4f9", "ffd5dc", "ffdfbf", "c8f7c5", "ffe8a3"];

fn hash32(s: &str) -> u32 {
    let mut h: u32 = 2166136261;
    for b in s.as_bytes() {
        h ^= *b as u32;
        h = h.wrapping_mul(16777619);
    }
    h
}

fn avatar_for(id: &str) -> AgentAvatar {
    let h = hash32(id);
    let style = SEED_STYLES[(h as usize) % SEED_STYLES.len()].to_string();
    let bg = SEED_BG[((h >> 8) as usize) % SEED_BG.len()].to_string();
    AgentAvatar {
        style,
        seed: format!("{:x}", h),
        options: serde_json::json!({ "backgroundColor": [bg] }),
    }
}

struct SeedAgent {
    id: String,
    name: String,
    /// 展示用岗位（description 的首段）
    role: String,
    /// 完整职责（description 全文）
    purpose: String,
    /// 旧数据里的原始 role 键——团队成员是按它引用的
    raw_role: String,
    system_prompt: String,
    model: Option<String>,
}

fn from_fleet(db: &Path) -> Vec<SeedAgent> {
    if !db.exists() {
        return vec![];
    }
    let Ok(conn) = Connection::open_with_flags(db, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY) else {
        return vec![];
    };
    let Ok(mut stmt) = conn.prepare("SELECT id,name,role,description,system_prompt,model_chain FROM agents ORDER BY created_at ASC") else {
        return vec![];
    };
    let rows = stmt.query_map([], |r| {
        let chain: String = r.get(5).unwrap_or_else(|_| "[]".into());
        let model = serde_json::from_str::<Vec<String>>(&chain).ok().and_then(|v| v.first().cloned());
        let role: String = r.get(2).unwrap_or_default();
        let desc: String = r.get(3).unwrap_or_default();
        // fleet 的 role 列在实践里存的是内部键（UUID 形状），不能当岗位名展示；
        // 优先用 description，其次回落到 name，最后才是 role。
        let source = if !desc.trim().is_empty() { desc.trim().to_string() } else if looks_like_key(&role) { String::new() } else { role.trim().to_string() };
        let (short, _) = split_role_purpose(&source);
        Ok(SeedAgent {
            id: r.get(0)?,
            name: r.get(1)?,
            role: short,
            purpose: source,
            raw_role: role,
            system_prompt: r.get(4)?,
            model,
        })
    });
    rows.map(|r| r.filter_map(|x| x.ok()).collect()).unwrap_or_default()
}

/// 形如 `2f1b8c3a-...` 的内部键（fleet.role 的历史遗留）。
fn looks_like_key(s: &str) -> bool {
    let t = s.trim();
    t.len() >= 32 && t.chars().filter(|c| *c == '-').count() >= 4 && t.chars().all(|c| c.is_ascii_hexdigit() || c == '-')
}

/// 把「Android 协议逆向：garlic 解 Java 层……」拆成 (岗位, 职责)——
/// 岗位取第一个标点前的短段，职责留全句（检查器里展示）。
fn split_role_purpose(text: &str) -> (String, String) {
    let t = text.trim();
    if t.is_empty() {
        return (String::new(), String::new());
    }
    let cut = t
        .char_indices()
        .find(|(_, c)| matches!(c, '：' | ':' | '。' | '，' | ',' | '、' | '|'))
        .map(|(i, _)| i)
        .unwrap_or(t.len());
    let head = t[..cut].trim();
    let role: String = if head.is_empty() { t.chars().take(12).collect() } else { head.chars().take(16).collect() };
    (role, t.to_string())
}

fn from_profiles(path: &Path) -> Vec<SeedAgent> {
    let Ok(raw) = std::fs::read_to_string(path) else {
        return vec![];
    };
    let Ok(parsed) = serde_json::from_str::<Value>(&raw) else {
        return vec![];
    };
    parsed
        .get("agents")
        .and_then(|a| a.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|a| {
                    let id = a.get("id")?.as_str()?.to_string();
                    let name = a.get("name")?.as_str()?.to_string();
                    Some(SeedAgent {
                        id,
                        name,
                        raw_role: a.get("icon").and_then(|d| d.as_str()).unwrap_or("").to_string(),
                        purpose: a.get("description").and_then(|d| d.as_str()).unwrap_or("").to_string(),
                        role: a.get("description").and_then(|d| d.as_str()).map(split_role_purpose).map(|(r, _)| r).unwrap_or_default(),
                        system_prompt: a.get("systemPrompt").and_then(|s| s.as_str()).unwrap_or("").to_string(),
                        model: a
                            .get("model")
                            .and_then(|m| m.get("modelId"))
                            .and_then(|s| s.as_str())
                            .map(|s| s.to_string()),
                    })
                })
                .collect()
        })
        .unwrap_or_default()
}

/// 旧 team → 群聊。roles 是岗位名数组，按 role 反查员工 id。
fn teams_from_fleet(db: &Path) -> Vec<(String, Vec<String>)> {
    if !db.exists() {
        return vec![];
    }
    let Ok(conn) = Connection::open_with_flags(db, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY) else {
        return vec![];
    };
    let Ok(mut stmt) = conn.prepare("SELECT name, roles FROM teams ORDER BY created_at ASC") else {
        return vec![];
    };
    let rows = stmt.query_map([], |r| {
        let name: String = r.get(0)?;
        let roles: String = r.get(1).unwrap_or_else(|_| "[]".into());
        Ok((name, serde_json::from_str::<Vec<String>>(&roles).unwrap_or_default()))
    });
    rows.map(|r| r.filter_map(|x| x.ok()).collect()).unwrap_or_default()
}

/// 执行首启迁移，返回 (新员工数, 新群聊数)。
pub fn seed_if_empty(store: &CompanyStore, user_data_dir: &Path) -> Result<(usize, usize), String> {
    let existing = store.list_employees().unwrap_or_default();
    if !existing.is_empty() {
        return Ok((0, 0));
    }

    let fleet_db = user_data_dir.join("fleet").join("fleet.db");
    let mut agents = from_fleet(&fleet_db);
    if agents.is_empty() {
        agents = from_profiles(&user_data_dir.join("agent-profiles.json"));
    }

    let now = now_ms();
    // 团队表用「原始 role 键」引用成员，所以键要留原样；展示岗位另存
    let mut by_raw_role: Vec<(String, String)> = Vec::new(); // (rawRole, employeeId)
    let mut by_name: Vec<(String, String)> = Vec::new();
    let mut created = 0usize;

    for a in &agents {
        // 旧 agent id 已是稳定身份，直接沿用（会话/记忆键不受影响）
        let emp = Employee {
            id: a.id.clone(),
            name: a.name.clone(),
            role: if a.role.trim().is_empty() { a.name.clone() } else { a.role.clone() },
            purpose: a.purpose.clone(),
            // 空 = 用 pi 的默认模型；编一个假 id 会让 spawn 直接失败
            model_chain: a.model.clone().map(|m| vec![m]).unwrap_or_default(),
            avatar: Some(avatar_for(&a.id)),
            status: EmployeeStatus::Idle,
            task: String::new(),
            system_prompt: a.system_prompt.clone(),
            skills: vec![],
            builtin: false,
            created_at: now,
            updated_at: now,
        };
        by_raw_role.push((a.raw_role.clone(), emp.id.clone()));
        by_name.push((a.name.clone(), emp.id.clone()));
        store.upsert_employee(&emp)?;
        created += 1;
    }

    let mut rooms = 0usize;
    for (name, roles) in teams_from_fleet(&fleet_db) {
        let members: Vec<String> = roles
            .iter()
            .filter_map(|r| {
                by_raw_role
                    .iter()
                    .find(|(role, _)| role == r)
                    .or_else(|| by_name.iter().find(|(n, _)| n == r))
                    .map(|(_, id)| id.clone())
            })
            .collect();
        if members.len() < 1 {
            continue;
        }
        let room = Room {
            id: uuid::Uuid::new_v4().to_string(),
            kind: RoomKind::Group,
            title: name,
            project_id: None,
            cwd: None,
            duty_employee_id: members.first().cloned(),
            employee_ids: members,
            reply_mode: ReplyMode::Duty,
            relay_depth_limit: 3,
            parallel_limit: 3,
            digest: None,
            digest_upto_seq: 0,
            last_message_at: None,
            last_preview: None,
            archived: false,
            unread: 0,
            pending_approvals: 0,
            created_at: now,
            updated_at: now,
        };
        store.insert_room(&room)?;
        rooms += 1;
    }

    Ok((created, rooms))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn avatar_is_stable_per_id() {
        let a = avatar_for("e1");
        let b = avatar_for("e1");
        assert_eq!(a.style, b.style);
        assert_eq!(a.seed, b.seed);
        assert_ne!(avatar_for("e2").seed, a.seed);
    }

    #[test]
    fn seeding_is_idempotent_and_skips_when_populated() {
        let store = CompanyStore::open_memory().unwrap();
        let tmp = std::env::temp_dir().join(format!("apix-seed-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&tmp).unwrap();
        // 没有 fleet.db / profiles → 什么都不建
        let (e, r) = seed_if_empty(&store, &tmp).unwrap();
        assert_eq!((e, r), (0, 0));

        // 手工放一个员工进去后再调用，必须无副作用
        let mut emp = Employee {
            id: "x".into(),
            name: "X".into(),
            role: "R".into(),
            purpose: String::new(),
            model_chain: vec!["m".into()],
            avatar: None,
            status: EmployeeStatus::Idle,
            task: String::new(),
            system_prompt: String::new(),
            skills: vec![],
            builtin: false,
            created_at: 1,
            updated_at: 1,
        };
        store.upsert_employee(&emp).unwrap();
        let (e2, _) = seed_if_empty(&store, &tmp).unwrap();
        assert_eq!(e2, 0);
        emp.name = "Y".into();
        let _ = std::fs::remove_dir_all(tmp);
    }

    #[test]
    fn splits_role_from_purpose() {
        let (r, p) = split_role_purpose("Android 协议逆向：garlic 解 Java 层、rizin 解 so 层");
        assert_eq!(r, "Android 协议逆向");
        assert!(p.contains("rizin"));
        let (r2, _) = split_role_purpose("纯协议实现");
        assert_eq!(r2, "纯协议实现");
    }

    #[test]
    fn uuid_roles_are_not_treated_as_job_titles() {
        assert!(looks_like_key("5140607d-17f5-4d4b-80a1-324d61cb3e05"));
        assert!(!looks_like_key("逆向 · 二进制分析"));
        assert!(!looks_like_key(""));
    }

    #[test]
    fn seeds_from_profiles_json() {
        let store = CompanyStore::open_memory().unwrap();
        let tmp = std::env::temp_dir().join(format!("apix-seed2-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&tmp).unwrap();
        let profiles = serde_json::json!({
            "agents": [
                { "id": "a1", "name": "逆向分析师", "description": "逆向 · 二进制", "systemPrompt": "你是逆向分析师" },
                { "id": "a2", "name": "协议工程师", "description": "协议 · 加密", "systemPrompt": "" }
            ]
        });
        std::fs::write(tmp.join("agent-profiles.json"), profiles.to_string()).unwrap();
        let (n, _) = seed_if_empty(&store, &tmp).unwrap();
        assert_eq!(n, 2);
        let list = store.list_employees().unwrap();
        assert_eq!(list[0].name, "逆向分析师");
        assert!(list[0].avatar.is_some());
        assert_eq!(list[0].system_prompt, "你是逆向分析师");
        let _ = std::fs::remove_dir_all(tmp);
    }
}
