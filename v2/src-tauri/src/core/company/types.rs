//! core/company/types — 契约结构。字段命名 camelCase 直出前端（与 fleet 一致）。

use serde::{Deserialize, Serialize};

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// 员工头像：dicebear 的「风格 + 种子 + 覆盖项」三元组。
/// 同一 seed 恒定同脸；options 里写死的属性会盖掉随机结果。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct AgentAvatar {
    pub style: String,
    pub seed: String,
    #[serde(default)]
    pub options: serde_json::Value,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "kebab-case")]
pub enum EmployeeStatus {
    Idle,
    Working,
    Ask,
    Paused,
}

impl Default for EmployeeStatus {
    fn default() -> Self {
        Self::Idle
    }
}

/// 数字员工。id 稳定（改名不变），是记忆目录的键。
/// 员工。所有字段都带 serde 默认值：渲染层「招纳」只传名字/岗位/职责/模型链/头像，
/// 其余由服务层补齐——缺任何一个字段就整体反序列化失败是之前踩过的坑。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Employee {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub name: String,
    /// 岗位短名，如「逆向 · 二进制分析」
    #[serde(default)]
    pub role: String,
    /// 一句话职责（招纳单里的「职责」）
    #[serde(default)]
    pub purpose: String,
    /// 模型链（主模型失败自动降级到下一个）
    #[serde(default)]
    pub model_chain: Vec<String>,
    #[serde(default)]
    pub avatar: Option<AgentAvatar>,
    #[serde(default)]
    pub status: EmployeeStatus,
    /// 当前在做什么（工作中/待确认时的一句话）
    #[serde(default)]
    pub task: String,
    /// 人格层：进入群聊时拼进上下文的最前面（可空）
    #[serde(default)]
    pub system_prompt: String,
    /// 技能/工具名的短标签，仅作展示
    #[serde(default)]
    pub skills: Vec<String>,
    #[serde(default)]
    pub builtin: bool,
    #[serde(default)]
    pub created_at: u64,
    #[serde(default)]
    pub updated_at: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "kebab-case")]
pub enum RoomKind {
    Group,
    Dm,
}

/// 群内无 @ 时的默认应答策略。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "kebab-case")]
pub enum ReplyMode {
    /// 只当通知，谁都不回
    Mentions,
    /// 全员都回
    All,
    /// 值班人回（默认）
    Duty,
}

impl Default for ReplyMode {
    fn default() -> Self {
        Self::Duty
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Room {
    pub id: String,
    pub kind: RoomKind,
    pub title: String,
    pub project_id: Option<String>,
    pub cwd: Option<String>,
    pub employee_ids: Vec<String>,
    pub duty_employee_id: Option<String>,
    pub reply_mode: ReplyMode,
    pub relay_depth_limit: u32,
    pub parallel_limit: u32,
    /// 早期消息的滚动摘要（有界）
    pub digest: Option<String>,
    pub digest_upto_seq: i64,
    pub last_message_at: Option<u64>,
    pub last_preview: Option<String>,
    pub archived: bool,
    pub unread: u32,
    pub created_at: u64,
    pub updated_at: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "kebab-case")]
pub enum AuthorKind {
    Owner,
    Employee,
    System,
}

/// 一条 @提及。`all` = 所有人。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "kind", rename_all = "kebab-case")]
pub enum Mention {
    Employee { id: String, name: String },
    All,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Message {
    pub id: String,
    pub room_id: String,
    pub seq: i64,
    pub author_kind: AuthorKind,
    pub author_id: Option<String>,
    pub body: String,
    pub mentions: Vec<Mention>,
    pub turn_id: Option<String>,
    pub created_at: u64,
}

impl Message {
    pub fn new(room_id: &str, seq: i64, author_kind: AuthorKind, author_id: Option<&str>, body: &str) -> Self {
        Self {
            id: uuid::Uuid::new_v4().to_string(),
            room_id: room_id.to_string(),
            seq,
            author_kind,
            author_id: author_id.map(|s| s.to_string()),
            body: body.to_string(),
            mentions: Vec::new(),
            turn_id: None,
            created_at: now_ms(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "kebab-case")]
pub enum TurnStatus {
    Queued,
    Running,
    Done,
    Failed,
    Aborted,
    Blocked,
}

/// 为什么这个员工被叫起来。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "kebab-case")]
pub enum TurnReason {
    OwnerDm,
    Mention,
    All,
    Duty,
    Handoff,
}

/// 一条工具调用轨迹：名字 + 一句话摘要 + 耗时。
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct TurnTool {
    pub name: String,
    #[serde(default)]
    pub summary: String,
    #[serde(default)]
    pub duration_ms: u64,
    /// 工具本身报错（pi 的 `tool_execution_end.isError`）
    #[serde(default)]
    pub failed: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Turn {
    pub id: String,
    pub room_id: String,
    /// 触发链 = 那条老板消息的 id；同链不重复叫人
    pub chain_id: String,
    pub trigger_message_id: String,
    pub employee_id: String,
    pub reason: TurnReason,
    pub depth: u32,
    pub status: TurnStatus,
    pub session_id: Option<String>,
    pub output: Option<String>,
    pub error: Option<String>,
    pub tool_count: u32,
    /// 本回合的工具轨迹（有界：只留最近 50 条，供「执行过程」展开）
    #[serde(default)]
    pub tools: Vec<TurnTool>,
    pub duration_ms: Option<u64>,
    pub started_at: Option<u64>,
    pub ended_at: Option<u64>,
    pub created_at: u64,
}

/// 员工记忆的对外视图（正文在文件里，这里只给 UI 需要的那部分）。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MemorySnapshot {
    pub employee_id: String,
    pub facts: Vec<String>,
    pub topics: Vec<String>,
    pub archived: u32,
    pub pending: Vec<PendingMemory>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PendingMemory {
    pub id: String,
    pub employee_id: String,
    pub text: String,
    pub room_id: Option<String>,
    pub turn_id: Option<String>,
    pub created_at: u64,
}
