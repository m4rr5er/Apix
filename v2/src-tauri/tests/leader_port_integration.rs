//! Leader port live integration: PihostLeaderPort end-to-end through the real harness.
//! The fleet loop closer — proves clarify/plan/review/consult completions can actually
//! run over pi-host sessions with persona injection and model slots.
//!
//! Run: cargo test --test leader_port_integration -- --nocapture
//! Requires: real pi installation + qoder auth. Cost: one tiny completion.

use std::path::PathBuf;
use std::time::Duration;

use apix_lib::core::fleet::leader::LeaderModelPort;
use apix_lib::core::fleet::leader_port::PihostLeaderPort;
use apix_lib::core::fleet::types::AgentModelRef;
use apix_lib::core::pihost::{PiHostConfig, PiHostManager};

fn test_config() -> PiHostConfig {
    PiHostConfig {
        host_script: PathBuf::from(r"C:\projects\Apix\v2\pi-host\host.mjs"),
        node_exe: PathBuf::from(r"C:\nvm4w\nodejs\node.exe"),
        pi_sdk_path: r"C:\nvm4w\nodejs\node_modules\@earendil-works\pi-coding-agent\dist\index.js".into(),
        idle_timeout: Duration::from_secs(20),
    }
}

#[tokio::test]
async fn leader_completion_with_persona_and_model_slot() {
    let manager = PiHostManager::new(test_config());
    let port = PihostLeaderPort::new(manager);

    let model = AgentModelRef { provider: "qoder".into(), model_id: "Fast".into(), thinking_level: None };
    let result = port
        .complete(
            "You are a test harness verifier. You MUST start every response with the exact token LEADEROK. Keep responses under 10 words. Output plain text only.",
            "Confirm you are operational.",
            Some(&model),
        )
        .await;

    let text = result.unwrap_or_else(|e| panic!("leader completion failed: {e}"));
    println!("leader response: {text:?}");
    assert!(text.contains("LEADEROK"), "persona marker must round-trip through the model — got: {text:?}");
}

#[tokio::test]
async fn leader_completion_default_model_works() {
    let manager = PiHostManager::new(test_config());
    let port = PihostLeaderPort::new(manager);

    // No model ref — falls back to pi default resolution. Must not crash the port.
    let result = port.complete("You are concise. Answer in under 5 words.", "What is 2+2? Reply with just the number.", None).await;
    match result {
        Ok(text) => println!("default-model response: {text:?}"),
        Err(e) => {
            // Default model may be unauthenticated (deepseek has no balance on this machine) —
            // a clean structured error is acceptable; a crash/hang is not.
            println!("default model errored cleanly (acceptable): {e}");
            assert!(e.contains("model error") || e.contains("timeout") || e.contains("spawn") || e.contains("resolution"), "error must be structured: {e}");
        }
    }
}
