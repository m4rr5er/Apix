//! core/fleet/models — the fleet's model chain: an ordered preference list
//! (index 0 preferred, later entries are failover targets), persisted in
//! `<userData>/fleet-models.json`.
//!
//! Two scopes live in one file on purpose: `agents` holds the per-agent chains
//! the operator edits from the roster, `defaultChain` is the task-wide fallback
//! used when a task is not scoped to agents. A chain is the unit of failover —
//! one model can never express "what to do when the provider is down".

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use super::types::AgentModelRef;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct FleetModels {
    /// Task-wide ordered chain — index 0 preferred.
    pub default_chain: Vec<AgentModelRef>,
    /// Per-agent chains (persona/agent id → ordered chain).
    pub agents: HashMap<String, Vec<AgentModelRef>>,
}

pub fn models_path(user_data_dir: &Path) -> PathBuf {
    user_data_dir.join("fleet-models.json")
}

/// Missing or corrupt file degrades to the product default — the fleet must
/// still run on a fresh install.
pub fn load(user_data_dir: &Path) -> FleetModels {
    std::fs::read_to_string(models_path(user_data_dir))
        .ok()
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_default()
}

pub fn save(user_data_dir: &Path, models: &FleetModels) -> Result<(), String> {
    let value = serde_json::to_value(models).map_err(|e| e.to_string())?;
    crate::core::settings::write_json_atomic(&models_path(user_data_dir), &value)
}

/// Ship default: qoder's DeepSeek-Flash leads (fast, already authenticated),
/// the operator's AI-VBV copy is the failover target when qoder is down.
pub fn product_default_chain() -> Vec<AgentModelRef> {
    vec![
        AgentModelRef {
            provider: "qoder".into(),
            model_id: "DeepSeek-Flash".into(),
            thinking_level: None,
        },
        AgentModelRef {
            provider: "AI-VBV".into(),
            model_id: "deepseek-v4.1-flash-1017".into(),
            thinking_level: None,
        },
    ]
}

/// Resolve the chain a task should run on: an agent-scoped chain wins, then the
/// operator's default chain, then the product default. Never returns empty —
/// the leader and workers always have somewhere to run.
pub fn resolve_chain(models: &FleetModels, agent_ids: Option<&[String]>) -> Vec<AgentModelRef> {
    if let Some(ids) = agent_ids {
        for id in ids {
            if let Some(chain) = models.agents.get(id) {
                if !chain.is_empty() {
                    return chain.clone();
                }
            }
        }
    }
    if !models.default_chain.is_empty() {
        return models.default_chain.clone();
    }
    product_default_chain()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn model(provider: &str, id: &str) -> AgentModelRef {
        AgentModelRef { provider: provider.into(), model_id: id.into(), thinking_level: None }
    }

    #[test]
    fn empty_config_still_yields_a_chain() {
        let chain = resolve_chain(&FleetModels::default(), None);
        assert_eq!(chain.len(), 2, "product default must always be runnable");
        assert_eq!(chain[0].provider, "qoder");
    }

    #[test]
    fn agent_scope_beats_default_chain() {
        let mut models = FleetModels::default();
        models.default_chain = vec![model("qoder", "Fast")];
        models.agents.insert("arch".into(), vec![model("AI-VBV", "deepseek-v4.1-flash-1017")]);
        let chain = resolve_chain(&models, Some(&["arch".to_string()]));
        assert_eq!(chain[0].provider, "AI-VBV");
    }

    #[test]
    fn unknown_agent_falls_back_to_default() {
        let mut models = FleetModels::default();
        models.default_chain = vec![model("qoder", "Fast")];
        let chain = resolve_chain(&models, Some(&["missing".to_string()]));
        assert_eq!(chain[0].model_id, "Fast");
    }
}
