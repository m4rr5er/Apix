//! Phase 1 gate: pi-host multiplexing integration test.
//!
//! Covers: spawn/sessions/prompt round-trip/event routing/4-session memory budget/
//! shutdown + cold wake-up resume continuity.
//!
//! Run: cargo test --test pihost_integration -- --nocapture
//! Requires: real pi installation (uses global pi-coding-agent SDK) and configured auth.
//! Cost: one tiny model prompt (fractions of a cent).

use std::path::PathBuf;
use std::time::Duration;

use apix_lib::core::pihost::{PiHostEvent, PiHostConfig, PiHostManager};
use serde_json::json;

fn test_config() -> PiHostConfig {
    PiHostConfig {
        host_script: PathBuf::from(r"C:\projects\Apix\v2\pi-host\host.mjs"),
        node_exe: PathBuf::from(r"C:\nvm4w\nodejs\node.exe"),
        pi_sdk_path: r"C:\nvm4w\nodejs\node_modules\@earendil-works\pi-coding-agent\dist\index.js".into(),
        idle_timeout: Duration::from_secs(20),
    }
}

#[tokio::test]
async fn multiplexed_sessions_roundtrip_and_memory() {
    let manager = PiHostManager::new(test_config());
    let mut events = manager.subscribe();

    // spawn two sessions
    let a = manager.spawn_session("alpha", r"C:\projects\tauri-spike", None).await;
    assert!(a.is_ok(), "spawn alpha failed: {:?}", a.err());
    let alpha_file = a.unwrap().get("sessionFile").and_then(|v| v.as_str()).map(String::from);
    assert!(alpha_file.is_some(), "no sessionFile returned");

    let b = manager.spawn_session("beta", r"C:\projects\tauri-spike", None).await;
    assert!(b.is_ok(), "spawn beta failed: {:?}", b.err());

    // status: 2 sessions
    let status = manager.host_status().await.expect("host_status");
    assert_eq!(status.sessions, 2);
    println!("status after 2 sessions: rss={}MB heap={}MB", status.rss_mb, status.heap_mb);

    // prompt round-trip with real model (tiny)
    let prompt_result = manager.prompt("alpha", "只回复两个字：收到。不要说任何其他内容。").await;
    assert!(prompt_result.is_ok(), "prompt failed: {:?}", prompt_result.err());

    // wait for agent_end event routed to alpha
    let wait = tokio::time::timeout(Duration::from_secs(90), async {
        loop {
            match events.recv().await {
                Ok(PiHostEvent::SessionEvent { session_id, payload }) => {
                    if session_id == "alpha" && payload.get("type").and_then(|t| t.as_str()) == Some("agent_end") {
                        break true;
                    }
                }
                Ok(_) => {}
                Err(_) => break false,
            }
        }
    })
    .await;
    assert!(matches!(wait, Ok(true)), "agent_end event not received in time");

    // state shows history
    let state = manager.call(json!({"cmd":"get_state","sessionId":"alpha"})).await.expect("get_state");
    let count = state.get("messageCount").and_then(|v| v.as_u64()).unwrap_or(0);
    assert!(count > 0, "expected message history");

    // destroy both
    manager.destroy_session("alpha").await.expect("destroy alpha");
    manager.destroy_session("beta").await.expect("destroy beta");
    let status2 = manager.host_status().await.expect("status2");
    assert_eq!(status2.sessions, 0);

    // shutdown, then cold-wake and resume alpha from file — hibernation path
    manager.shutdown().await;
    tokio::time::sleep(Duration::from_millis(500)).await;

    let file = alpha_file.unwrap();
    let resumed = manager
        .spawn_session("alpha-wake", r"C:\projects\tauri-spike", Some(&file))
        .await;
    assert!(resumed.is_ok(), "cold-wake resume failed: {:?}", resumed.err());
    let state2 = manager
        .call(json!({"cmd":"get_state","sessionId":"alpha-wake"}))
        .await
        .expect("get_state wake");
    let count2 = state2.get("messageCount").and_then(|v| v.as_u64()).unwrap_or(0);
    assert!(count2 >= count, "resumed session lost history: {count2} < {count}");

    manager.destroy_session("alpha-wake").await.ok();
    manager.shutdown().await;
    println!("pihost_integration: ALL PASS");
}

#[tokio::test]
async fn four_session_memory_budget() {
    let manager = PiHostManager::new(test_config());
    for name in ["s1", "s2", "s3", "s4"] {
        let r = manager.spawn_session(name, r"C:\projects\tauri-spike", None).await;
        assert!(r.is_ok(), "spawn {name} failed: {:?}", r.err());
    }
    tokio::time::sleep(Duration::from_millis(800)).await;
    let status = manager.host_status().await.expect("host_status");
    println!("4-session host: rss={}MB heap={}MB", status.rss_mb, status.heap_mb);
    // Phase 1 gate: 4 concurrent sessions must fit in 150MB total host footprint.
    assert!(
        status.rss_mb <= 150,
        "4-session memory budget blown: {}MB > 150MB",
        status.rss_mb
    );
    for name in ["s1", "s2", "s3", "s4"] {
        manager.destroy_session(name).await.ok();
    }
    manager.shutdown().await;
}
