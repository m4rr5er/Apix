//! core/fleet — fleet orchestration domain, ported from src/main/fleet/.
//! Port contract: docs/apix-v2-implementation.md 附录 A.

pub mod check_runner;
pub mod leader;
pub mod leader_port;
pub mod models;
pub mod leader_prompt;
pub mod orchestrator;
pub mod pihost_worker;
pub mod policy;
pub mod plan;
pub mod review_evidence;
pub mod service;
pub mod store;
pub mod types;
pub mod worker;
pub mod workspace;
