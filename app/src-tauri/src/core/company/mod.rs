//! core/company — 数字员工（群聊 / 私聊 / 接力 / 全局记忆）。
//!
//! 边界：本域只负责「谁在哪个房间里说了什么、接下来谁该动」；
//! 员工的真实执行仍然交给 pi（`PiHostManager::spawn_session_full` + `prompt`），
//! 与旧任务台账的分工是「通讯 vs 任务记录」。
//!
//! 分层（自下而上，纯逻辑优先，便于 node 之外的单测）：
//! - `types`      契约结构（serde）
//! - `mentions`   文本 → @提及（抹白代码块/引号后解析，纯函数）
//! - `recipients` 房间 + 消息 → 该谁回（纯函数）
//! - `scheduler`  接力深度 / 同链去重 / 并发上限（纯函数）
//! - `store`      company.db（rusqlite）
//! - `memory`     员工全局记忆（文件层 + ADD/UPDATE/DELETE/NONE）
//! - `context`    上下文装配（预算内拼 prompt）
//! - `service`    运行时编排（队列 → pi 回合 → 消息 → 接力）

mod communication;
pub mod context;
pub mod cover;
pub mod hr_endpoint;
pub mod memory;
pub mod organization;
pub mod team;
pub mod mentions;
pub mod recipients;
mod recall;
pub mod pictures;
pub mod scheduler;
pub mod service;
pub mod store;
pub mod types;
pub mod work;
pub mod workspace;
pub mod group_folder;
pub mod versions;
#[cfg(test)]
mod work_tests;
#[cfg(test)]
mod organization_tests;

/// 员工记忆的根目录：`<home>/.pi/agent/experience`（与既有经验库同处）。
pub fn experience_root() -> std::path::PathBuf {
    let home = std::env::var("USERPROFILE")
        .or_else(|_| std::env::var("HOME"))
        .unwrap_or_default();
    std::path::PathBuf::from(home).join(".pi").join("agent").join("experience")
}

pub use service::CompanyService;
pub use store::CompanyStore;
