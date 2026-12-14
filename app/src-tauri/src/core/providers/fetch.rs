//! core/providers/fetch — OpenAI-compatible GET {baseUrl}/models probing.
//!
//! Contract: docs/providers-ipc-contract.md command 4 — Bearer auth when a key is
//! present, 20s timeout, `data[]` parsing. Field extraction follows v1
//! parseProviderModelsResponse conventions (aliases across OpenAI/OpenRouter/Gemini
//! shapes, plausibility clamps, input-modality derivation).

use serde_json::{Map, Value};

use super::FetchedModel;

const MAX_PLAUSIBLE_CAPACITY: u64 = 100_000_000;

fn positive_int(value: Option<&Value>) -> Option<u64> {
    match value {
        Some(Value::Number(n)) => n.as_u64().filter(|v| *v > 0),
        _ => None,
    }
}

fn plausible_capacity(value: Option<u64>) -> Option<u64> {
    value.filter(|v| *v > 0 && *v <= MAX_PLAUSIBLE_CAPACITY)
}

/// maxTokens must not exceed the context window — `max > ctx` is always bad data.
fn plausible_max_tokens(value: Option<u64>, context_window: Option<u64>) -> Option<u64> {
    let sane = plausible_capacity(value)?;
    if let Some(ctx) = context_window {
        if sane > ctx {
            return None;
        }
    }
    Some(sane)
}

fn first_capacity(model: &Map<String, Value>, keys: &[&str]) -> Option<u64> {
    keys.iter().find_map(|k| plausible_capacity(positive_int(model.get(*k))))
}

fn non_empty_string(model: &Map<String, Value>, keys: &[&str]) -> Option<String> {
    keys.iter().find_map(|k| model.get(*k).and_then(|v| v.as_str()).filter(|s| !s.is_empty())).map(String::from)
}

/// v1 parseProviderModelsResponse (OpenAI-compatible scope of the v2 contract):
/// entries from `data[]` (tolerating top-level arrays / `models[]`), field aliases
/// across OpenAI/OpenRouter/Gemini shapes, capacity plausibility clamps.
pub fn parse_models_response(body: &Value) -> Vec<FetchedModel> {
    let record = body.as_object();
    let raw_data: Vec<&Value> = if let Some(arr) = record.and_then(|r| r.get("data")).and_then(|v| v.as_array()) {
        arr.iter().collect()
    } else if let Some(arr) = body.as_array() {
        arr.iter().collect()
    } else if let Some(arr) = record.and_then(|r| r.get("models")).and_then(|v| v.as_array()) {
        arr.iter().collect()
    } else {
        vec![]
    };

    let mut models = Vec::new();
    for raw in raw_data {
        let Some(model) = raw.as_object() else { continue };
        // id wins; fall back to name (Gemini `models/xxx`) — never the reverse.
        let raw_id = model.get("id").and_then(|v| v.as_str()).or_else(|| model.get("name").and_then(|v| v.as_str())).unwrap_or("");
        if raw_id.is_empty() {
            continue;
        }
        let id = raw_id.strip_prefix("models/").unwrap_or(raw_id).to_string();
        if id.is_empty() {
            continue;
        }
        let mut out = FetchedModel::new(id);
        out.name = non_empty_string(model, &["displayName", "display_name", "name"]).map(|n| n.strip_prefix("models/").unwrap_or(&n).to_string());
        out.context_window = first_capacity(model, &["context_window", "context_length", "inputTokenLimit", "contextWindow"]);
        out.max_tokens = plausible_max_tokens(first_capacity(model, &["max_output_tokens", "max_tokens", "outputTokenLimit", "maxTokens"]), out.context_window);
        out.reasoning = model.get("reasoning").and_then(|v| v.as_bool());
        // input modalities: keep only text/image; images flag derives from them.
        if let Some(input) = model.get("input").and_then(|v| v.as_array()) {
            let modalities: Vec<Value> = input.iter().filter(|v| v.as_str() == Some("text") || v.as_str() == Some("image")).cloned().collect();
            if !modalities.is_empty() {
                out.images = Some(modalities.iter().any(|v| v.as_str() == Some("image")));
                out.extra.insert("input".into(), Value::Array(modalities));
            }
        }
        if let Some(tlm) = model.get("thinkingLevelMap").cloned() {
            if tlm.is_object() {
                out.extra.insert("thinkingLevelMap".into(), tlm);
            }
        }
        models.push(out);
    }
    sort_model_rows(models)
}

/// v1 shared/modelOrder sortModelRows: by display key (name||id, lowercase),
/// ties broken by id — the dropdown/save ordering must not depend on API return order.
fn sort_model_rows(mut rows: Vec<FetchedModel>) -> Vec<FetchedModel> {
    fn key(row: &FetchedModel) -> (String, String) {
        let name = row.name.as_deref().unwrap_or("").trim().to_lowercase();
        let sort_key = if name.is_empty() { row.id.to_lowercase() } else { name };
        (sort_key, row.id.clone())
    }
    rows.sort_by(|a, b| key(a).cmp(&key(b)));
    rows
}

pub async fn fetch_models(base_url: &str, api_key: Option<&str>, api: Option<&str>) -> Result<Vec<FetchedModel>, String> {
    let base = base_url.trim().trim_end_matches('/');
    if base.is_empty() {
        return Err("baseUrl must not be empty".into());
    }
    if !base.starts_with("http://") && !base.starts_with("https://") {
        return Err("baseUrl must start with http:// or https://".into());
    }
    let url = reqwest::Url::parse(&format!("{base}/models")).map_err(|_| "invalid provider endpoint")?;
    if !url.username().is_empty() || url.password().is_some() || url.query().is_some() || url.fragment().is_some() {
        return Err("provider endpoint must not include credentials, query or fragment".into());
    }
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(std::time::Duration::from_secs(20))
        .build()
        .map_err(|e| format!("http client build failed: {e}"))?;
    let mut request = client.get(url);
    if let Some(key) = api_key.map(str::trim).filter(|s| !s.is_empty()) {
        request = match api {
            Some("anthropic-messages")=>request.header("x-api-key",key).header("anthropic-version","2023-06-01"),
            Some("google-generative-ai")=>request.header("x-goog-api-key",key),
            _=>request.header("Authorization", format!("Bearer {key}")),
        };
    }
    let mut response = request.send().await.map_err(|e| {
        if e.is_timeout() {
            "request timed out (20s)".to_string()
        } else {
            "provider request failed".to_string()
        }
    })?;
    if !response.status().is_success() {
        return Err(format!("HTTP {}", response.status()));
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| "incomplete provider response")? {
        if bytes.len() + chunk.len() > 4*1024*1024 { return Err("provider list too large".into()); }
        bytes.extend_from_slice(&chunk);
    }
    let body: Value = serde_json::from_slice(&bytes).map_err(|_| "invalid provider response")?;
    let models = parse_models_response(&body);
    if models.is_empty() {
        return Err("endpoint returned an empty model list".into());
    }
    Ok(models)
}


#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn openai_models_response_parse() {
        let body = json!({
            "data": [
                { "id": "gpt-5", "context_window": 272000, "max_output_tokens": 32000, "reasoning": true },
                { "id": "gpt-image", "input": ["text", "image"] },
                { "id": "" },
                "garbage",
                { "id": "bad-capacity", "context_window": 999_000_000_000u64, "max_output_tokens": 500000, },
                { "name": "gemini-only-name" }
            ]
        });
        let models = parse_models_response(&body);
        // empty id entry and non-object entry dropped; gemini name fallback kept.
        assert!(models.iter().any(|m| m.id == "gpt-5"));
        let gpt5 = models.iter().find(|m| m.id == "gpt-5").unwrap();
        assert_eq!(gpt5.context_window, Some(272000));
        assert_eq!(gpt5.max_tokens, Some(32000));
        assert_eq!(gpt5.reasoning, Some(true));
        let img = models.iter().find(|m| m.id == "gpt-image").unwrap();
        assert_eq!(img.images, Some(true));
        let bad = models.iter().find(|m| m.id == "bad-capacity").unwrap();
        assert_eq!(bad.context_window, None, "implausible capacity must be clamped");
        assert!(models.iter().any(|m| m.id == "gemini-only-name"));
    }

    #[test]
    fn max_tokens_never_exceeds_context() {
        let body = json!({ "data": [ { "id": "x", "context_window": 1000, "max_output_tokens": 5000 } ] });
        let models = parse_models_response(&body);
        assert_eq!(models[0].max_tokens, None);
    }

}
