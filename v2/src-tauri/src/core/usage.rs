//! core/usage — token consumption accounting, aggregated from pi session files.
//!
//! Every assistant message line in a session JSONL carries the authoritative meter:
//!   message.usage = { input, output, cacheRead, cacheWrite, totalTokens, cost{...} }
//!   message.provider / message.model, top-level timestamp (ISO)
//! v2 scope: read-only aggregation over files modified in the scan window —
//! the user's actual question is "where did my tokens go lately", not lifetime archaeology.
//!
//! Scan cost doctrine: full-file line scans, but only lines containing `"usage"` are
//! parsed (cheap string pre-filter — same doctrine as sessions.rs head scan).

use std::fs;
use std::path::Path;

use serde::Serialize;

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct UsageTotals {
    pub input: u64,
    pub output: u64,
    pub cache_read: u64,
    pub cache_write: u64,
    pub cost: f64,
    pub turns: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageDay {
    /// YYYY-MM-DD in local time (bucketed from ISO timestamps).
    pub day: String,
    pub input: u64,
    pub output: u64,
    pub cost: f64,
    pub turns: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageModelRow {
    pub provider: String,
    pub model: String,
    pub input: u64,
    pub output: u64,
    pub cost: f64,
    pub turns: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageReport {
    pub days: Vec<UsageDay>,
    pub models: Vec<UsageModelRow>,
    pub totals: UsageTotals,
    pub sessions_scanned: u64,
    pub window_days: u64,
}

/// Extract a usage-relevant line's fields in ONE deserialization — the cheap string
/// pre-filter gates the parse, and cost_total_of handles both cost shapes in the same pass.
/// Returns (day, provider, model, input, output, cache_read, cache_write, cost).
fn parse_usage_line(line: &str) -> Option<(String, String, String, u64, u64, u64, u64, f64)> {
    if !line.contains("\"usage\"") {
        return None;
    }
    let obj: serde_json::Value = serde_json::from_str(line).ok()?;
    let msg = obj.get("message")?;
    let usage = msg.get("usage")?;
    let input = usage.get("input")?.as_u64()?;
    let output = usage.get("output")?.as_u64()?;
    let cache_read = usage.get("cacheRead").and_then(|v| v.as_u64()).unwrap_or(0);
    let cache_write = usage.get("cacheWrite").and_then(|v| v.as_u64()).unwrap_or(0);
    let cost = cost_total_of(usage);
    let ts = obj.get("timestamp").and_then(|v| v.as_str()).unwrap_or("");
    let day = ts.get(..10).unwrap_or("").to_string();
    if day.is_empty() {
        return None;
    }
    let provider = msg.get("provider").and_then(|v| v.as_str()).unwrap_or("?").to_string();
    let model = msg.get("model").and_then(|v| v.as_str()).unwrap_or("?").to_string();
    Some((day, provider, model, input, output, cache_read, cache_write, cost))
}

/// cost.total may not exist in older shapes — fall back to summing parts.
fn cost_total_of(usage: &serde_json::Value) -> f64 {
    if let Some(cost) = usage.get("cost") {
        if let Some(total) = cost.get("total").and_then(|v| v.as_f64()) {
            return total;
        }
        let parts: f64 = ["input", "output", "cacheRead", "cacheWrite"]
            .iter()
            .filter_map(|k| cost.get(k).and_then(|v| v.as_f64()))
            .sum();
        return parts;
    }
    0.0
}

pub fn scan_usage(sessions_root: &Path, window_days: u64) -> UsageReport {
    let mut by_day: std::collections::BTreeMap<String, (u64, u64, f64, u64)> = Default::default();
    let mut by_model: std::collections::BTreeMap<(String, String), (u64, u64, f64, u64)> = Default::default();
    let mut totals = UsageTotals::default();
    let mut sessions_scanned = 0u64;

    let now = std::time::SystemTime::now();
    let window = std::time::Duration::from_secs(window_days * 86400);

    let dirs = match fs::read_dir(sessions_root) {
        Ok(d) => d,
        Err(_) => {
            return UsageReport { days: vec![], models: vec![], totals, sessions_scanned, window_days };
        }
    };

    for entry in dirs.flatten() {
        let dir = entry.path();
        if !dir.is_dir() {
            continue;
        }
        let files = match fs::read_dir(&dir) {
            Ok(f) => f,
            Err(_) => continue,
        };
        for file in files.flatten() {
            let fpath = file.path();
            if fpath.extension().and_then(|e| e.to_str()) != Some("jsonl") {
                continue;
            }
            // window filter on mtime — files untouched outside the window carry no new usage
            let Ok(meta) = file.metadata() else { continue };
            let Ok(modified) = meta.modified() else { continue };
            if now.duration_since(modified).map(|d| d > window).unwrap_or(false) {
                continue;
            }
            sessions_scanned += 1;
            let Ok(body) = fs::read_to_string(&fpath) else { continue };
            for line in body.lines() {
                let Some((day, provider, model, input, output, cache_read, cache_write, cost)) = parse_usage_line(line) else { continue };
                let de = by_day.entry(day).or_default();
                de.0 += input;
                de.1 += output;
                de.2 += cost;
                de.3 += 1;
                let me = by_model.entry((provider, model)).or_default();
                me.0 += input;
                me.1 += output;
                me.2 += cost;
                me.3 += 1;
                totals.input += input;
                totals.output += output;
                totals.cache_read += cache_read;
                totals.cache_write += cache_write;
                totals.cost += cost;
                totals.turns += 1;
            }
        }
    }

    let mut days: Vec<UsageDay> = by_day
        .into_iter()
        .map(|(day, (input, output, cost, turns))| UsageDay { day, input, output, cost, turns })
        .collect();
    days.sort_by(|a, b| b.day.cmp(&a.day));
    let mut models: Vec<UsageModelRow> = by_model
        .into_iter()
        .map(|((provider, model), (input, output, cost, turns))| UsageModelRow { provider, model, input, output, cost, turns })
        .collect();
    models.sort_by(|a, b| (b.input + b.output).cmp(&(a.input + a.output)));

    UsageReport { days, models, totals, sessions_scanned, window_days }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_usage_line_full_shape() {
        let line = r#"{"type":"message","timestamp":"2026-11-29T06:27:35.462Z","message":{"role":"assistant","provider":"qoder","model":"Fast","usage":{"input":2762,"output":2,"cacheRead":0,"cacheWrite":0,"totalTokens":2764,"cost":{"input":0.001,"output":0.002,"total":0.003}}}}"#;
        let parsed = parse_usage_line(line).expect("must parse");
        assert_eq!(parsed.0, "2026-11-29");
        assert_eq!(parsed.1, "qoder");
        assert_eq!(parsed.2, "Fast");
        assert_eq!(parsed.3, 2762);
        assert_eq!(parsed.4, 2);
    }

    #[test]
    fn skips_non_usage_lines() {
        assert!(parse_usage_line(r#"{"type":"message","message":{"role":"user"}}"#).is_none());
        assert!(parse_usage_line("not json at all").is_none());
    }

    #[test]
    fn cost_fallback_sums_parts() {
        let usage = serde_json::json!({"cost": {"input": 0.1, "output": 0.2, "cacheRead": 0.3, "cacheWrite": 0.4}});
        assert!((cost_total_of(&usage) - 1.0).abs() < 1e-9);
    }
}
