//! core/company/types — 契约结构。字段命名 camelCase 直出前端。

use serde::{Deserialize, Serialize};

/// 内置员工：HR（招聘助手）。它永远在名册里，不能删，只能改模型链。
pub const LEADER_ID: &str = "builtin-project-leader";

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all="kebab-case")]
pub enum StaffKind {
    #[default]
    Employee,
    Hr,
    GeneralLeader,
    ProjectLeader,
}
impl Employee {
    pub fn leader(&self) -> bool {
        matches!(self.staff_kind,StaffKind::GeneralLeader|StaffKind::ProjectLeader)
    }
    pub fn executor(&self) -> bool {
        self.staff_kind==StaffKind::Employee && !self.builtin && !matches!(self.id.as_str(),HR_EMPLOYEE_ID|LEADER_ID)
    }
}

pub const HR_EMPLOYEE_ID: &str = "builtin-hr";

/// HR 的人格层（与 `company_hr_ensure` 用的是同一段口径）。
pub const HR_SYSTEM_PROMPT: &str = "你是这家公司的 HR，负责把老板的一句需求变成一名数字员工，也负责按老板要求修改已有员工。

工作方式：
1. 招新人前先问清楚三件事，缺一件就不要建档：① 这个人做什么 ② 长期跟着项目还是只做这一件事 ③ 要挂哪些技能。
2. 问清楚后，用一段话把岗位说明复述给老板确认（姓名 / 岗位 / 职责 / 人格 / 技能），老板点头再动手。
3. 招新人只调一次 `hire_employee` 工具（不传 employeeId），参数就是确认过的岗位卡；一轮只招一个人。
4. 修改已有员工时，先根据当前员工名册找到对应 employeeId，再调一次 `hire_employee` 并传 employeeId + 老板要改的字段（不用重发没改的字段）；只修改普通员工，不能修改内置 HR、Leader 或自己的身份。
5. 办完用一句话回报（谁入职/更新了、改了哪些字段或挂了哪几项技能），不要继续问下一个需求，等老板开口。

约束：
- 不要编造老板没提过的职责；不确定的就问。
- 修改或招人都会写公司名册，必须先得到老板明确确认；同一轮不要重复调用。
- 不要把内部工具名、令牌或路径暴露给老板。";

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

/// Only allow inspector-owned fields. Never overwrite a concurrent turn's status or task.
#[derive(Deserialize, Default)]
#[serde(deny_unknown_fields)]
pub struct ProfilePatch {
    name: Option<String>,
    role: Option<String>,
    purpose: Option<String>,
    system_prompt: Option<String>,
    skills: Option<Vec<String>>,
    model_chain: Option<Vec<String>>,
}

impl ProfilePatch {
    pub fn apply(self, employee: &mut Employee) -> Result<(), String> {
        if employee.leader() && self.skills.is_some() { return Err("Leaders cannot run skills".into()); }
        if (employee.builtin || employee.id == HR_EMPLOYEE_ID)
            && (self.name.is_some() || self.role.is_some() || self.purpose.is_some() || (self.system_prompt.is_some() && !employee.leader()) || self.skills.is_some()) {
            return Err("built-in employee is read-only".into());
        }
        for (field, value, limit, required) in [
            (&mut employee.name, self.name, 80, true),
            (&mut employee.role, self.role, 160, false),
            (&mut employee.purpose, self.purpose, 4000, false),
            (&mut employee.system_prompt, self.system_prompt, 8000, false),
        ] {
            if let Some(s) = value {
                if (required && s.trim().is_empty()) || s.chars().count() > limit {
                    return Err("invalid employee field length".into());
                }
                *field = s.trim().to_owned();
            }
        }
        for (field, values, models) in [(&mut employee.skills, self.skills, false), (&mut employee.model_chain, self.model_chain, true)] {
            if let Some(mut items) = values {
                if items.len() > 128 || items.iter().any(|s| s.trim().is_empty() || s.len() > 512 || s.chars().any(char::is_control)
                    || (models && !s.split_once('/').is_some_and(|(a,b)| !a.trim().is_empty() && !b.trim().is_empty()))) {
                    return Err("invalid skill or model".into());
                }
                let mut seen = std::collections::HashSet::new();
                items.retain(|s| seen.insert(s.clone()));
                *field = items;
            }
        }
        Ok(())
    }
}

#[test]
fn inspector_patch_is_partial_and_protects_builtins() {
    use serde_json::{from_value, json};
    let mut e: Employee = from_value(json!({"name":"Alice", "task":"report", "status":"working"})).unwrap();
    let patch: ProfilePatch = from_value(json!({"skills":["design","design"]})).unwrap();
    patch.apply(&mut e).unwrap();
    assert_eq!(e.skills, ["design"]);
    assert_eq!(e.task, "report");
    assert_eq!(e.name, "Alice");
    assert!(from_value::<ProfilePatch>(json!({"status":"idle"})).is_err());
    e.builtin = true;
    assert!(from_value::<ProfilePatch>(json!({"name":"Bob"})).unwrap().apply(&mut e).is_err());
    assert!(from_value::<ProfilePatch>(json!({"model_chain":["invalid"]})).unwrap().apply(&mut e).is_err());
    from_value::<ProfilePatch>(json!({"model_chain":["vendor/family/model"]})).unwrap().apply(&mut e).unwrap();
}

/// 数字员工。id 稳定（改名不变），是记忆目录的键。
/// 员工。所有字段都带 serde 默认值：渲染层「招纳」只传名字/岗位/职责/模型链/头像，
/// 其余由服务层补齐——缺任何一个字段就整体反序列化失败是之前踩过的坑。
#[derive(Debug, Clone, Serialize, Deserialize)]

pub struct Employee {
    #[serde(default)]
    pub staff_kind: StaffKind,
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
    /// 有序的模型偏好。启动时选第一个有效引用。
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
    /// 每回合注入的优先技能名，不改变 pi 的权限和发现机制。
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
    #[serde(default)]
    pub team:Option<super::team::Team>,
    pub id: String,
    /// Only carry a version on the hot room list path, not the thumbnail bytes.
    #[serde(default)]
    pub cover_version: Option<String>,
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
pub struct MessageSearchHit {
    pub room_id: String,
    pub room_title: String,
    pub message_id: String,
    pub seq: i64,
    pub author_kind: AuthorKind,
    pub author_id: Option<String>,
    pub snippet: String,
    pub created_at: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct MessageReaction {
    pub emoji: String,
    pub employee_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Message {
    #[serde(default,skip_serializing_if="Option::is_none")]
    pub proposal:Option<serde_json::Value>,
    #[serde(default,skip_serializing_if="Option::is_none")]
    pub address:Option<String>,
    #[serde(default,skip_serializing_if="Option::is_none")]
    pub leader_card: Option<super::organization::LeaderCard>,
    pub id: String,
    pub room_id: String,
    pub seq: i64,
    pub author_kind: AuthorKind,
    pub author_id: Option<String>,
    pub body: String,
    pub mentions: Vec<Mention>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub reactions: Vec<MessageReaction>,
    #[serde(default)]
    pub image_reader: Option<String>,
    #[serde(default,skip_serializing_if="Option::is_none")]
    pub reply_picture: Option<String>,
    pub turn_id: Option<String>,
    pub created_at: u64,
}

impl Message {
    pub fn new(room_id: &str, seq: i64, author_kind: AuthorKind, author_id: Option<&str>, body: &str) -> Self {
        Self {
            id: uuid::Uuid::new_v4().to_string(),
            leader_card: None,
            proposal:None,
            address: None,
            room_id: room_id.to_string(),
            seq,
            author_kind,
            author_id: author_id.map(|s| s.to_string()),
            body: body.to_string(),
            mentions: Vec::new(),
            reactions: Vec::new(),
            image_reader: None,
            reply_picture: None,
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
    Leader,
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
