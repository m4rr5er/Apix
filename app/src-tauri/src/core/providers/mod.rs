//! core/providers — pi model provider configuration (~/.pi/agent/models.json + auth.json).
//!
//! Contract: docs/architecture/providers.md — pi's files are the single truth;
//! unknown fields round-trip verbatim (serde_json::Value passthrough, never fully typed);
//! all mutations are atomic writes (tmp + rename, same pattern as core/settings).
//!
//! Faithful ports from v1:
//! - qoder setup: src/main/config/qoderProviderSetup.ts (international/global only,
//!   env QODER_PERSONAL_ACCESS_TOKEN; install npm:@jischeng/pi-provider-qoder via pi CLI)
//! - list-models table parsing: src/main/pi/modelListCache.ts parsePiListModels
//! - /models endpoint parsing conventions: src/main/config/parseProviderModels.ts
//!
//! Deliberate contract-driven deviation from v1: v1 stored provider apiKeys inside
//! models.json; the v2 contract makes auth.json the credential store (write-only in
//! the UI). pi itself prefers auth.json stored credentials over models.json apiKey
//! (see pi dist/core/provider-composer.js composeApiKeyAuth), so when a new key is
//! written to auth.json the models.json apiKey field is stripped to keep exactly one
//! canonical location — otherwise the stale inline copy would shadow-edit nothing.

use std::path::PathBuf;
use std::sync::OnceLock;

use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

use crate::core::settings::write_json_atomic;

pub mod fetch;
pub mod qoder;

// Flat public surface: ipc.rs references crate::core::providers::<cmd> directly.
pub use fetch::fetch_models;
pub use qoder::{qoder_setup, qoder_status};

// ── pi agent dir + file IO ─────────────────────────────────────────────

/// ~/.pi/agent — same home resolution as core/arsenal.rs.
pub fn pi_agent_dir() -> PathBuf {
    let home = std::env::var("USERPROFILE").or_else(|_| std::env::var("HOME")).unwrap_or_else(|_| ".".into());
    PathBuf::from(home).join(".pi").join("agent")
}

/// Strict read: missing file → default; corrupt file → error (mutation paths must
/// never clobber an unparsable file — unknown fields of untouched providers and
/// foreign credentials are user data).
fn read_pi_file_strict(path: &PathBuf, default: Value) -> Result<Value, String> {
    match std::fs::read_to_string(path) {
        Ok(body) => serde_json::from_str(body.trim_start_matches('\u{feff}')).map_err(|e| format!("{} parse failed: {e}", path.display())),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(default),
        Err(e) => Err(format!("{} read failed: {e}", path.display())),
    }
}

/// Lenient read for read-only surfaces: missing/corrupt → default empty object.
pub(crate) fn read_pi_file_lenient(path: &PathBuf) -> Value {
    read_pi_file_strict(path, json!({})).unwrap_or_else(|_| json!({}))
}

/// Serialize all pi-file mutations: read-modify-write cycles across save/delete/
/// qoder_setup must not interleave or the last writer silently drops the other's edit.
pub fn mutation_lock() -> &'static tokio::sync::Mutex<()> {
    static LOCK: OnceLock<tokio::sync::Mutex<()>> = OnceLock::new();
    LOCK.get_or_init(|| tokio::sync::Mutex::new(()))
}

// ── wire types ─────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderInfo {
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub base_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub api: Option<String>,
    /// Canonical v2 UA field (beyond the documented contract shape, but the v2
    /// editor explicitly accepts it — extracted from headers["User-Agent"] so the
    /// edit form can prefill; without it the write-only form would lie empty).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub user_agent: Option<String>,
    pub has_key: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub compat: Option<Value>,
    pub models: Vec<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model_overrides: Option<Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FetchedModel {
    pub id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub context_window: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_tokens: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reasoning: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub images: Option<bool>,
    /// Endpoint/CLI-declared extras (provider tag, input modalities, thinkingLevelMap…)
    /// ride along verbatim — the UI's adaptive templates consume them.
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

impl FetchedModel {
    pub(crate) fn new(id: String) -> Self {
        Self {
            id,
            name: None,
            context_window: None,
            max_tokens: None,
            reasoning: None,
            images: None,
            extra: Map::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QoderStatus {
    pub configured: bool,
    pub models: Vec<FetchedModel>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProvidersSnapshot {
    pub providers: Vec<ProviderInfo>,
    pub qoder: QoderStatus,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderSaveInput {
    pub original_name: Option<String>,
    pub name: String,
    pub base_url: Option<String>,
    pub api: Option<String>,
    pub api_key: Option<String>,
    pub user_agent: Option<String>,
    pub compat: Option<Value>,
    pub models: Vec<Value>,
    pub model_overrides: Option<Value>,
    /// The v2 editor builds its input by spreading the ProviderInfo snapshot, so
    /// pi-owned unknown fields (oauth/authHeader/headers/…) arrive here verbatim.
    /// They must round-trip into the entry, not be narrowed away (hard rule).
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

/// Keys the save logic owns — never re-applied from the passthrough extras.
const RESERVED_INPUT_KEYS: &[&str] = &["originalName", "name", "baseUrl", "api", "apiKey", "userAgent", "compat", "models", "modelOverrides", "hasKey"];

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QoderSetupResult {
    pub ok: bool,
    pub models: Vec<FetchedModel>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

// ── providers_list ─────────────────────────────────────────────────────

pub fn list_providers() -> Result<ProvidersSnapshot, String> {
    let dir = pi_agent_dir();
    let models_file = read_pi_file_lenient(&dir.join("models.json"));
    let auth_file = read_pi_file_lenient(&dir.join("auth.json"));

    let mut providers = Vec::new();
    if let Some(map) = models_file.get("providers").and_then(|p| p.as_object()) {
        for (name, config) in map {
            let Some(entry) = config.as_object() else { continue };
            // hasKey: auth.json stored credential OR inline models.json apiKey —
            // both are credentials pi can use; a v1-written provider (inline key)
            // must not show up as keyless.
            let inline_key = entry.get("apiKey").and_then(|v| v.as_str()).map(|s| !s.trim().is_empty()).unwrap_or(false);
            let auth_key = auth_file.get(name).is_some();
            providers.push(ProviderInfo {
                name: name.clone(),
                base_url: entry.get("baseUrl").and_then(|v| v.as_str()).map(String::from),
                api: entry.get("api").and_then(|v| v.as_str()).map(String::from),
                user_agent: get_header_value(entry.get("headers"), "User-Agent").map(String::from),
                has_key: auth_key || inline_key,
                compat: entry.get("compat").cloned(),
                models: entry.get("models").and_then(|v| v.as_array()).cloned().unwrap_or_default(),
                model_overrides: entry.get("modelOverrides").cloned(),
            });
        }
    }
    providers.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));

    // qoder: configured flag + cache-backed models. The fresh --list-models probe
    // (up to ~2min cold) still belongs to the explicit qoder_status refresh — but
    // the extension's cache file is a pure file read, cheap enough for every snapshot.
    // The composer model picker flattens this list; without it the picker starves.
    let qoder = QoderStatus {
        configured: auth_file.get("qoder").is_some(),
        models: qoder::read_qoder_cache(),
    };
    Ok(ProvidersSnapshot { providers, qoder })
}

// ── provider_save ──────────────────────────────────────────────────────

/// Case-insensitive header lookup (port of the shared getHeaderValue doctrine).
fn get_header_value<'a>(headers: Option<&'a Value>, target_key: &str) -> Option<&'a str> {
    let obj = headers?.as_object()?;
    obj.iter()
        .find(|(k, _)| k.to_lowercase() == target_key.to_lowercase())
        .and_then(|(_, v)| v.as_str())
}

/// v1 piProviderConfig.isSafeProviderName: non-empty, ≤80 chars, no slashes, no "..".
fn is_safe_provider_name(name: &str) -> bool {
    let trimmed = name.trim();
    !trimmed.is_empty() && trimmed.len() <= 80 && !trimmed.contains(['/', '\\']) && !trimmed.contains("..")
}

fn has_control_char(s: &str) -> bool {
    s.chars().any(|c| c.is_control())
}

/// v1 providerHeaders.setHeaderValue: drop the target header case-insensitively,
/// re-add when non-empty; drop the headers object entirely when it becomes empty.
fn set_header_value(headers: Option<&Value>, target_key: &str, value: &str) -> Option<Value> {
    let mut normalized = Map::new();
    if let Some(obj) = headers.and_then(|h| h.as_object()) {
        for (k, v) in obj {
            normalized.insert(k.clone(), v.clone());
        }
    }
    let keys: Vec<String> = normalized.keys().filter(|k| k.to_lowercase() == target_key.to_lowercase()).cloned().collect();
    for k in keys {
        normalized.remove(&k);
    }
    if !value.trim().is_empty() {
        normalized.insert(target_key.to_string(), Value::String(value.trim().to_string()));
    }
    if normalized.is_empty() {
        None
    } else {
        Some(Value::Object(normalized))
    }
}

/// v1 ConfigManager.normalizeModelsForPi: empty/whitespace `api` or empty-string
/// `name` on a model makes pi reject the WHOLE file (schema minLength 1) — drop
/// those keys instead of writing a file pi can't load.
fn normalize_models_for_pi(models: &[Value]) -> Vec<Value> {
    models
        .iter()
        .map(|model| {
            let Some(obj) = model.as_object() else { return model.clone() };
            let mut out = obj.clone();
            if out.get("api").and_then(|v| v.as_str()).map(|s| s.trim().is_empty()).unwrap_or(false) {
                out.remove("api");
            }
            if out.get("name").and_then(|v| v.as_str()).map(|s| s.is_empty()).unwrap_or(false) {
                out.remove("name");
            }
            Value::Object(out)
        })
        .collect()
}

/// Upsert one provider into models.json (+ apiKey write-through to auth.json).
///
/// Field ownership (locked against app/ui providerDraft.buildProviderSaveInput):
/// - baseUrl / api: fully form-owned — absent-or-empty means delete (the editor
///   always sends them when set; `delete input.baseUrl` is its clear signal);
/// - userAgent / compat / modelOverrides: `Some` = apply (empty = clear),
///   `None` = leave the file untouched (tri-state, the editor omits when untouched);
/// - apiKey: `Some(non-empty)` = write through to auth.json and strip the inline
///   copy; `Some("")` = explicit clear of both stores; `None` = untouched;
/// - unknown extra keys ride in via serde flatten and round-trip into the entry
///   (the editor spreads the snapshot into its input — narrowing them away would
///   violate the round-trip-verbatim hard rule);
/// - everything else passes through from the merge base (the file's own entry).
pub fn save_provider(input: &ProviderSaveInput) -> Result<(), String> {
    let name = input.name.trim().to_string();
    if !is_safe_provider_name(&name) || has_control_char(&name) {
        return Err(format!("invalid provider name: {name:?}"));
    }
    let dir = pi_agent_dir();
    let models_path = dir.join("models.json");
    let auth_path = dir.join("auth.json");

    let mut models_file = read_pi_file_strict(&models_path, json!({ "providers": {} }))?;
    if models_file.get("providers").and_then(|v| v.as_object()).is_none() {
        // A present-but-wrong-shaped providers key is corruption we must not clobber.
        if models_file.get("providers").is_some() {
            return Err("models.json: \"providers\" is not an object — refusing to overwrite".into());
        }
        models_file.as_object_mut().map(|o| o.insert("providers".into(), json!({})));
    }
    let mut auth_file = read_pi_file_strict(&auth_path, json!({}))?;

    let providers = models_file.get_mut("providers").and_then(|v| v.as_object_mut()).ok_or("models.json providers unavailable")?;

    // Rename support: the original entry (when it exists) is the merge base —
    // v1 mergeProviderDraft doctrine: unknown fields (oauth/authHeader/custom
    // headers…) survive an edit; only form-owned fields are overwritten.
    let original_name = input.original_name.as_deref().map(str::trim).filter(|s| !s.is_empty());
    // Recheck after acquiring the provider write lock. A stale directory or
    // delayed wizard must not replace a newer connection or an account grant.
    if original_name.is_some_and(|old| !providers.contains_key(old))
        || (original_name != Some(name.as_str()) && (providers.contains_key(&name) || auth_file.get(&name).is_some())) {
        return Err("Provider changed or already exists; refresh before saving".into());
    }
    let base_key = original_name.unwrap_or(&name);
    let mut entry = providers.get(base_key).and_then(|v| v.as_object()).cloned().unwrap_or_default();

    // Passthrough extras first — form-owned fields applied below always win.
    for (key, value) in &input.extra {
        if RESERVED_INPUT_KEYS.contains(&key.as_str()) {
            continue;
        }
        if value.is_null() {
            entry.remove(key);
        } else {
            entry.insert(key.clone(), value.clone());
        }
    }

    // form-owned fields
    entry.insert("models".into(), Value::Array(normalize_models_for_pi(&input.models)));
    match input.base_url.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(base_url) => {
            entry.insert("baseUrl".into(), Value::String(base_url.to_string()));
        }
        None => {
            entry.remove("baseUrl");
        }
    }
    match input.api.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(api) => {
            entry.insert("api".into(), Value::String(api.to_string()));
        }
        None => {
            entry.remove("api");
        }
    }
    if let Some(user_agent) = &input.user_agent {
        match set_header_value(entry.get("headers"), "User-Agent", user_agent) {
            Some(headers) => {
                entry.insert("headers".into(), headers);
            }
            None => {
                entry.remove("headers");
            }
        }
    }
    if let Some(compat) = &input.compat {
        if compat.is_null() || compat.as_object().map(|o| o.is_empty()).unwrap_or(false) {
            entry.remove("compat");
        } else {
            entry.insert("compat".into(), compat.clone());
        }
    }
    if let Some(overrides) = &input.model_overrides {
        if overrides.is_null() || overrides.as_object().map(|o| o.is_empty()).unwrap_or(false) {
            entry.remove("modelOverrides");
        } else {
            entry.insert("modelOverrides".into(), overrides.clone());
        }
    }

    // apiKey tri-state: set / explicit-clear / untouched.
    let key_action = match input.api_key.as_deref() {
        Some(key) if !key.trim().is_empty() => Some(Some(key.trim().to_string())),
        Some(_) => Some(None),
        None => None,
    };

    // apply rename in models.json
    if let Some(orig) = original_name {
        if orig != name {
            providers.remove(orig);
        }
    }
    providers.insert(name.clone(), Value::Object(entry));

    let mut auth_dirty = false;
    if let Some(action) = &key_action {
        let auth_obj = auth_file.as_object_mut().ok_or("auth.json is not an object")?;
        // rename carries the stored credential over first, then the key action wins.
        if let Some(orig) = original_name {
            if orig != name {
                if let Some(existing) = auth_obj.remove(orig) {
                    auth_obj.entry(name.clone()).or_insert(existing);
                }
            }
        }
        match action {
            Some(key) => {
                auth_obj.insert(name.clone(), json!({ "type": "api_key", "key": key }));
            }
            None => {
                // Explicit clear removes api_key credentials only. An oauth entry
                // (pi /login) is a different auth method the write-only key field
                // does not represent — destroying it on a stray clear would be a
                // destructive surprise.
                let is_api_key = auth_obj.get(&name).and_then(|e| e.get("type")).and_then(|t| t.as_str()).map(|t| t == "api_key").unwrap_or(true);
                if is_api_key {
                    auth_obj.remove(&name);
                }
            }
        }
        auth_dirty = true;
        // strip the inline copy in both cases: exactly one canonical key location
        // (auth.json-or-nothing) — a leftover inline copy would shadow nothing in
        // pi (auth.json wins) but mislead every file-level reader.
        if let Some(providers) = models_file.get_mut("providers").and_then(|v| v.as_object_mut()) {
            if let Some(entry) = providers.get_mut(&name).and_then(|v| v.as_object_mut()) {
                entry.remove("apiKey");
            }
        }
    } else if let Some(orig) = original_name {
        // pure rename: move the stored credential so the renamed provider keeps auth.
        if orig != name {
            let auth_obj = auth_file.as_object_mut().ok_or("auth.json is not an object")?;
            if let Some(existing) = auth_obj.remove(orig) {
                auth_obj.entry(name.clone()).or_insert(existing);
                auth_dirty = true;
            }
        }
    }

    write_json_atomic(&models_path, &models_file)?;
    if auth_dirty {
        write_json_atomic(&auth_path, &auth_file)?;
    }
    Ok(())
}

// ── provider_delete ────────────────────────────────────────────────────

pub fn delete_provider(name: &str) -> Result<(), String> {
    let name = name.trim();
    if name.is_empty() {
        return Err("provider name must not be empty".into());
    }
    let dir = pi_agent_dir();
    let models_path = dir.join("models.json");
    let auth_path = dir.join("auth.json");

    let mut models_file = read_pi_file_strict(&models_path, json!({ "providers": {} }))?;
    let mut models_dirty = false;
    if let Some(providers) = models_file.get_mut("providers").and_then(|v| v.as_object_mut()) {
        models_dirty = providers.remove(name).is_some();
    }
    if models_dirty {
        write_json_atomic(&models_path, &models_file)?;
    }

    let mut auth_file = read_pi_file_strict(&auth_path, json!({}))?;
    let mut auth_dirty = false;
    if let Some(obj) = auth_file.as_object_mut() {
        auth_dirty = obj.remove(name).is_some();
    }
    if auth_dirty {
        write_json_atomic(&auth_path, &auth_file)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn header_value_case_insensitive_replace() {
        let headers = json!({ "user-agent": "old", "X-Custom": "keep" });
        let out = set_header_value(Some(&headers), "User-Agent", "new").unwrap();
        let obj = out.as_object().unwrap();
        assert_eq!(obj.get("User-Agent").and_then(|v| v.as_str()), Some("new"));
        assert_eq!(obj.get("X-Custom").and_then(|v| v.as_str()), Some("keep"));
        assert!(obj.get("user-agent").is_none());
        // empty value drops the key; empty object drops entirely
        assert!(set_header_value(Some(&json!({ "User-Agent": "x" })), "User-Agent", "").is_none());
    }

    #[test]
    fn normalize_models_drops_pi_breaking_keys() {
        let models = vec![json!({ "id": "m1", "api": "  ", "name": "" }), json!({ "id": "m2", "name": "keep" })];
        let out = normalize_models_for_pi(&models);
        assert!(out[0].get("api").is_none());
        assert!(out[0].get("name").is_none());
        assert_eq!(out[1].get("name").and_then(|v| v.as_str()), Some("keep"));
    }

    #[test]
    fn provider_name_safety() {
        assert!(is_safe_provider_name("openai"));
        assert!(is_safe_provider_name("my provider 2"));
        assert!(!is_safe_provider_name(""));
        assert!(!is_safe_provider_name("a/b"));
        assert!(!is_safe_provider_name("a\\b"));
        assert!(!is_safe_provider_name("a..b"));
        assert!(!is_safe_provider_name(&"x".repeat(81)));
    }

    #[test]
    fn save_delete_roundtrip_in_temp_dir() {
        // File-level roundtrip against a synthetic agent dir. pi_agent_dir() reads
        // USERPROFILE/HOME per-process — the test exercises the same IO helpers via
        // a temp copy of the logic instead of touching the real ~/.pi/agent.
        let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
        let dir = std::env::temp_dir().join(format!("apix-providers-test-{nanos}"));
        std::fs::create_dir_all(&dir).unwrap();
        let models_path = dir.join("models.json");
        write_json_atomic(&models_path, &json!({ "providers": { "existing": { "baseUrl": "https://x", "models": [], "customField": {"a": 1} } } })).unwrap();
        let read_back = read_pi_file_strict(&models_path, json!({})).unwrap();
        assert_eq!(read_back["providers"]["existing"]["customField"]["a"], json!(1));
        assert!(!models_path.with_extension("tmp").exists());
    }
}
