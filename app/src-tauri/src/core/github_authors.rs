//! GitHub public profiles are commit attribution, not authentication or route configuration.
use super::extension_files;
use serde::{Deserialize, Serialize};
use std::{path::Path, time::Duration};

const FILE: &str = "github-authors.json";
const LIMIT: usize = 32 * 1024;
const BAD: &str = "GitHub 身份数据无效";
const CHANGED: &str = "提交身份已变化，请重新获取";
const OFFLINE: &str = "无法连接 GitHub，请检查网络后重试";

#[derive(Deserialize)]
struct User {
    id: u64,
    login: String,
    name: Option<String>,
    #[serde(rename = "type")]
    kind: String,
}
#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Profile {
    id: String,
    pub login: String,
    pub name: String,
    pub email: String,
}

fn valid_login(login: &str) -> bool {
    (1..=39).contains(&login.len())
        && !login.starts_with('-')
        && !login.ends_with('-')
        && !login.contains("--")
        && login
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || c == b'-')
}
fn valid_name(name: &str) -> bool {
    !name.is_empty()
        && name.trim() == name
        && name.chars().count() <= 100
        && !name.starts_with('-')
        && !name.contains(['<', '>'])
        && !name
            .chars()
            .any(|c| c.is_control() || matches!(c,'\u{202a}'..='\u{202e}'|'\u{2066}'..='\u{2069}'))
}
fn profile(user: User, requested: &str) -> Result<Profile, String> {
    if user.kind != "User" {
        return Err("请选择 GitHub 个人账号，而非组织或机器人".into());
    }
    let login = user.login;
    if !valid_login(&login) || !login.eq_ignore_ascii_case(requested) || user.id == 0 {
        return Err(BAD.into());
    }
    let name = user.name.unwrap_or_default();
    Ok(Profile {
        id: user.id.to_string(),
        email: format!("{}+{}@users.noreply.github.com", user.id, login),
        name: if valid_name(name.trim()) {
            name.trim().to_owned()
        } else {
            login.clone()
        },
        login,
    })
}
impl Profile {
    fn validate(&self) -> bool {
        let Ok(id) = self.id.parse() else {
            return false;
        };
        profile(
            User {
                id,
                login: self.login.clone(),
                name: Some(self.name.clone()),
                kind: "User".into(),
            },
            &self.login,
        )
        .as_ref()
            == Ok(self)
    }
}

pub async fn lookup(raw: &str) -> Result<Profile, String> {
    let login = raw.trim().strip_prefix('@').unwrap_or(raw.trim());
    if !valid_login(login) {
        return Err("请输入 GitHub 用户名，不要填写网址或密钥".into());
    }
    let mut client = reqwest::Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(12))
        .redirect(reqwest::redirect::Policy::none())
        .user_agent("Apix-beta");
    if let Some(proxy) = super::runtime_status::proxy_url() {
        client = client.proxy(reqwest::Proxy::https(proxy).map_err(|_| OFFLINE)?);
    }
    let mut response = client
        .build()
        .map_err(|_| OFFLINE)?
        .get(format!("https://api.github.com/users/{login}"))
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
        .map_err(|_| OFFLINE)?;
    match response.status().as_u16() {
        200 => {}
        404 => return Err("未找到此 GitHub 用户".into()),
        403 | 429 => return Err("GitHub 暂时限制了查询，请稍后再试".into()),
        _ => return Err(OFFLINE.into()),
    }
    let mut bytes = Vec::new();
    while let Some(part) = response.chunk().await.map_err(|_| OFFLINE)? {
        if bytes.len() + part.len() > LIMIT {
            return Err(BAD.into());
        }
        bytes.extend_from_slice(&part);
    }
    profile(serde_json::from_slice(&bytes).map_err(|_| BAD)?, login)
}

#[derive(Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Registry {
    pub revision: u64,
    pub profiles: Vec<Profile>,
}
fn load(dir: &Path) -> Result<(Option<String>, Registry), String> {
    let raw = extension_files::read(&dir.join(FILE), LIMIT).map_err(|_| BAD)?;
    let registry = match &raw {
        Some(s) => serde_json::from_str::<Registry>(s).map_err(|_| BAD)?,
        None => Registry::default(),
    };
    if registry.profiles.len() > 12
        || registry.profiles.iter().enumerate().any(|(i, p)| {
            !p.validate()
                || registry.profiles[..i]
                    .iter()
                    .any(|q| q.id == p.id || p.login.eq_ignore_ascii_case(&q.login))
        })
    {
        return Err(BAD.into());
    }
    Ok((raw, registry))
}
pub fn list(dir: &Path) -> Result<Registry, String> {
    load(dir).map(|(_, r)| r)
}
// Save never accepts an arbitrary author from the webview. The newly resolved
// identity must still equal the exact fields the user approved in the preview.
pub async fn confirm(expected: Profile) -> Result<Profile, String> {
    if !expected.validate() {
        return Err(BAD.into());
    }
    let actual = lookup(&expected.login).await?;
    if expected != actual {
        return Err(CHANGED.into());
    }
    Ok(actual)
}
pub fn change(
    dir: &Path,
    revision: u64,
    save: Option<Profile>,
    remove: Option<String>,
) -> Result<Registry, String> {
    let (raw, mut registry) = load(dir)?;
    if revision != registry.revision {
        return Err(CHANGED.into());
    }
    let rows = &mut registry.profiles;
    match (save, remove) {
        (Some(p), None) if p.validate() => {
            if rows
                .iter()
                .any(|x| x.id != p.id && x.login.eq_ignore_ascii_case(&p.login))
            {
                return Err(CHANGED.into());
            }
            if let Some(old) = rows.iter_mut().find(|x| x.id == p.id) {
                *old = p;
            } else if rows.len() < 12 {
                rows.push(p)
            } else {
                return Err("最多保存 12 个 GitHub 身份".into());
            }
        }
        (None, Some(id)) => {
            let i = rows.iter().position(|p| p.id == id).ok_or(CHANGED)?;
            rows.remove(i);
        }
        _ => return Err(BAD.into()),
    }
    registry.revision = revision.checked_add(1).ok_or(BAD)?;
    let data = serde_json::to_string_pretty(&registry).map_err(|_| BAD)?;
    extension_files::write(&dir.join(FILE), raw.as_deref(), &data, LIMIT)
        .map_err(|_| "保存 GitHub 身份失败，请重新打开后重试")?;
    Ok(registry)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn user() -> User {
        serde_json::from_str(r#"{"id":165,"login":"Octo-cat","name":"Octo Dev","type":"User","email":"ignored@example.invalid"}"#).unwrap()
    }
    #[test]
    fn public_profile_is_not_a_login_or_private_email() {
        let a = profile(user(), "octo-cat").unwrap();
        assert_eq!(a.email, "165+Octo-cat@users.noreply.github.com");
        assert_eq!(a.name, "Octo Dev");
        let mut unsafe_user = user();
        unsafe_user.name = Some("X\nY".into());
        assert_eq!(profile(unsafe_user, "Octo-cat").unwrap().name, "Octo-cat");
        assert!(profile(user(), "other").is_err());
        let mut org = user();
        org.kind = "Organization".into();
        assert!(profile(org, "Octo-cat").is_err());
        for name in [
            "",
            "../user",
            "a--b",
            "a-",
            "a?b",
            "https://github.com/name",
            "a@b",
            "a\n",
        ] {
            assert!(!valid_login(name))
        }
    }
    #[test]
    fn atomic_registry_preserves_other_profiles_and_fences_stale_writes() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let p = profile(user(), "Octo-cat").unwrap();
        assert!(list(root).unwrap().profiles.is_empty());
        change(root, 0, Some(p.clone()), None).unwrap();
        assert!(change(root, 0, None, Some(p.id.clone())).is_err());
        let mut other = user();
        other.id = 167;
        other.login = "team2".into();
        let second = profile(other, "team2").unwrap();
        change(root, 1, Some(second.clone()), None).unwrap();
        change(root, 2, Some(p.clone()), None).unwrap();
        assert_eq!(list(root).unwrap().profiles.len(), 2);
        change(root, 3, None, Some(p.id)).unwrap();
        assert_eq!(list(root).unwrap().profiles, vec![second]);
        std::fs::write(root.join(FILE), "invalid").unwrap();
        assert!(change(root, 4, None, Some("167".into())).is_err());
        assert_eq!(std::fs::read_to_string(root.join(FILE)).unwrap(), "invalid");
    }
}
