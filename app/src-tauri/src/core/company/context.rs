//! core/company/context — 一个回合的上下文装配（纯函数）。
//!
//! 预算纪律：**近期窗口 + 有界摘要 + 有界记忆**，永不灌全文。
//! 顺序即优先级：身份 → 记忆 → 摘要 → 近期 → 本轮任务 → 纪律。

use super::types::{AuthorKind, Employee, Message, Room};

/// 近期消息窗口。
pub const RECENT_LIMIT: i64 = 30;
/// 摘要字符上限。
pub const DIGEST_MAX_CHARS: usize = 800;
/// 注入的记忆条数上限（core.md 本身已有 200 条硬顶）。
pub const MEMORY_MAX_FACTS: usize = 200;
/// 单条消息注入时的截断长度（长回复只留开头）。
pub const MESSAGE_CLIP_CHARS: usize = 900;

pub struct ContextInput<'a> {
    pub employee: &'a Employee,
    pub room: &'a Room,
    pub trigger: &'a Message,
    pub recent: &'a [Message],
    /// (employeeId, name) —— 用于把消息作者 id 翻成人名
    pub members: &'a [(String, String)],
    pub memory_facts: &'a [String],
    pub depth: u32,
    pub baseline: &'a str,
}

fn clip(s: &str, max: usize) -> String {
    let chars: Vec<char> = s.chars().collect();
    if chars.len() <= max {
        return s.to_string();
    }
    let mut out: String = chars[..max].iter().collect();
    out.push('…');
    out
}

fn name_of(members: &[(String, String)], id: &str) -> String {
    members
        .iter()
        .find(|(eid, _)| eid == id)
        .map(|(_, n)| n.clone())
        .unwrap_or_else(|| id.to_string())
}

fn render_message(m: &Message, members: &[(String, String)], current: bool) -> String {
    let who = match m.author_kind {
        AuthorKind::Owner => "老板".to_string(),
        AuthorKind::Employee => name_of(members, m.author_id.as_deref().unwrap_or("")),
        AuthorKind::System => "系统".to_string(),
    };
    if current { format!("{who}：{}", m.body) } else { format!("{who}：{}", clip(&m.body, MESSAGE_CLIP_CHARS)) }
}

pub fn compose_turn_context(i: &ContextInput<'_>) -> String {
    let mut out = String::new();

    // 1) 身份
    out.push_str("【身份】\n");
    if !i.baseline.trim().is_empty() {
        out.push_str(i.baseline.trim());
        out.push('\n');
    }
    out.push_str(&format!("你是「{}」，岗位：{}。\n", i.employee.name, i.employee.role));
    if !i.employee.purpose.trim().is_empty() {
        out.push_str(&format!("你的职责：{}\n", i.employee.purpose.trim()));
    }
    // Per-turn preferences keep reused rooms current. Pi still owns skill discovery and permissions.
    if !i.employee.skills.is_empty() {
        out.push_str(&format!("相关任务优先使用以下已启用的 Skills（若可用）：{}。\n", i.employee.skills.join("、")));
    }
    if !i.employee.system_prompt.trim().is_empty() {
        out.push_str(i.employee.system_prompt.trim());
        out.push('\n');
    }
    out.push_str(&format!(
        "你现在在「{}」这个{}里，和老板、同事一起工作。\n",
        i.room.title,
        if i.room.kind == super::types::RoomKind::Dm { "私聊" } else { "群聊" }
    ));

    out.push_str("像真同事在聊天软件里发消息：只发关键信息，简短自然，不复述问题、不铺陈过程、不客套、不固定开场或假报进度，不输出推理过程或工具参数。每次通常 1–2 个短气泡，每气泡一句话（中文约 10–28 字，英文约 5–14 词），最多 3 个；除非老板明确要求长文，否则不要把长报告或整段清单贴进聊天，详细内容放工作区文件或工作台并给一句结论。先说结论和重要风险。用户要的表用 Markdown 表格，流程图用 diagram JSON 围栏（nodes: id,label；edges: from,to），趋势图用 mermaid xychart-beta 围栏。不要编数据。仅在需要回显本次收到的图片时用 ![原图](attachment:input)，不使用外部图片地址。\n");
    if i.room.team.is_some() {
        out.push_str("只有直接对老板说话（答复、询问、汇报完成）时，才在回复开头 @ 老板/群设置中的称呼；被安排任务给同事时只 @ 同事，不要 @ 老板，也不要带称呼、约束说明或复核流程说明。\n");
    }
    // 2) 全局记忆
    if !i.memory_facts.is_empty() {
        out.push_str("\n【你的全局记忆（跨会话，任何房间里都成立）】\n");
        for f in i.memory_facts.iter().take(MEMORY_MAX_FACTS) {
            out.push_str(f);
            out.push('\n');
        }
    }

    // 3) 早期摘要
    if let Some(digest) = i.room.digest.as_deref().filter(|d| !d.trim().is_empty()) {
        out.push_str("\n【这个房间更早发生过】\n");
        out.push_str(&clip(digest, DIGEST_MAX_CHARS));
        out.push('\n');
    }

    // 4) 近期消息（不含本轮触发那条，它单独给）
    let recent: Vec<&Message> = i
        .recent
        .iter()
        .filter(|m| m.id != i.trigger.id)
        .collect();
    if !recent.is_empty() {
        out.push_str("\n【最近的对话】\n");
        for m in recent.iter().rev().take(RECENT_LIMIT as usize).rev() {
            out.push_str(&render_message(m, i.members, false));
            out.push('\n');
        }
    }

    // 5) 本轮任务
    out.push('\n');
    out.push_str("【现在轮到你】\n");
    // Managed inputs are bounded by the task builder. Clipping can silently drop a constraint.
    if i.trigger.author_kind == AuthorKind::System {
        out.push_str(&i.trigger.body);
    } else {
        out.push_str(&render_message(i.trigger, i.members, true));
    }
    out.push('\n');
    if i.depth > 0 {
        out.push_str(&format!(
            "（你是被同事接力叫到的，第 {} 跳；只做你这部分，不要重复别人已经说过的。）\n",
            i.depth
        ));
    }

    // Managed work and images have a fixed recipient. Handoff text must not promise a relay.
    if i.trigger.author_kind == AuthorKind::System || i.trigger.image_reader.is_some() {
        out.push_str("\n只处理本轮指派的内容，不要通过 @ 转派。简短说明结果、证据和未完成项，不将猜测说成已验证的事实。涉及破坏性操作先请求确认。\n");
        return out;
    }
    // 6) 纪律
    out.push_str(
        "\n【纪律】\n\
         - 只回复与你职责相关的部分；不属于你的，用 @同事名 交给他，一句话说清要什么。\n\
         - 转交时必须在正文里原样写出对方的 @名字（不写就不算转交，对方不会被叫醒）；不要 @ 自己。\n\
         - 不要复述别人已经说过的结论；有新信息才开口。\n\
         - 涉及破坏性操作（删文件、重启服务、改线上配置）先说明再动手。\n\
         - 输出直接给结论与证据，不要客套。\n",
    );
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::core::company::types::*;

    fn emp() -> Employee {
        Employee {
            id: "e1".into(),
            name: "逆向分析师".into(),
            role: "逆向 · 二进制分析".into(),
            purpose: "静态还原协议".into(),
            model_chain: vec!["opus-4.6".into()],
            avatar: None,
            status: EmployeeStatus::Working,
            task: String::new(),
            system_prompt: "偏好证据优先。".into(),
            skills: vec![],
            staff_kind: Default::default(),
            builtin: false,
            created_at: 0,
            updated_at: 0,
        }
    }

    fn room() -> Room {
        Room {
            id: "r1".into(),
            cover_version: None,
            team:None,
            kind: RoomKind::Group,
            title: "逆向小队".into(),
            project_id: None,
            cwd: None,
            employee_ids: vec!["e1".into(), "e2".into()],
            duty_employee_id: None,
            reply_mode: ReplyMode::Duty,
            relay_depth_limit: 3,
            parallel_limit: 3,
            digest: Some("早前讨论了握手复现".into()),
            digest_upto_seq: 10,
            last_message_at: None,
            last_preview: None,
            archived: false,
            unread: 0,
            created_at: 0,
            updated_at: 0,
        }
    }

    fn members() -> Vec<(String, String)> {
        vec![("e1".into(), "逆向分析师".into()), ("e2".into(), "协议工程师".into())]
    }

    #[test]
    fn includes_identity_memory_digest_and_trigger() {
        let mut e = emp();
        e.skills = vec!["design-review".into()];
        let r = room();
        let trigger = Message::new("r1", 11, AuthorKind::Owner, None, "@逆向分析师 看下 0x8f2a");
        let recent = vec![];
        let facts = vec!["- 登录接口先看 x-sig".to_string()];
        let ctx = compose_turn_context(&ContextInput {
            employee: &e,
            room: &r,
            trigger: &trigger,
            recent: &recent,
            members: &members(),
            memory_facts: &facts,
            depth: 0,
            baseline: "【工作台账】…",
        });
        assert!(ctx.contains("逆向分析师"));
        assert!(ctx.contains("x-sig"));
        assert!(ctx.contains("design-review"));
        assert!(ctx.contains("早前讨论了握手复现"));
        assert!(ctx.contains("0x8f2a"));
        assert!(ctx.contains("只回复与你职责相关的部分"));
    }

    #[test]
    fn translates_author_ids_to_names() {
        let e = emp();
        let r = room();
        let trigger = Message::new("r1", 3, AuthorKind::Owner, None, "继续");
        let mut prev = Message::new("r1", 2, AuthorKind::Employee, Some("e2"), "握手复现完成");
        prev.id = "m2".into();
        let ctx = compose_turn_context(&ContextInput {
            employee: &e,
            room: &r,
            trigger: &trigger,
            recent: &[prev],
            members: &members(),
            memory_facts: &[],
            depth: 2,
            baseline: "",
        });
        assert!(ctx.contains("协议工程师：握手复现完成"));
        assert!(ctx.contains("第 2 跳"));
    }

    #[test]
    fn digest_is_clipped() {
        let mut r = room();
        r.digest = Some("长".repeat(DIGEST_MAX_CHARS * 2));
        let e = emp();
        let trigger = Message::new("r1", 1, AuthorKind::Owner, None, "hi");
        let ctx = compose_turn_context(&ContextInput {
            employee: &e,
            room: &r,
            trigger: &trigger,
            recent: &[],
            members: &members(),
            memory_facts: &[],
            depth: 0,
            baseline: "",
        });
        assert!(ctx.contains('…'));
        assert!(ctx.chars().count() < DIGEST_MAX_CHARS * 3);
    }

    #[test]
    fn works_without_memory_or_digest() {
        let mut r = room();
        r.digest = None;
        let e = emp();
        let trigger = Message::new("r1", 1, AuthorKind::Owner, None, "hi");
        let ctx = compose_turn_context(&ContextInput {
            employee: &e,
            room: &r,
            trigger: &trigger,
            recent: &[],
            members: &members(),
            memory_facts: &[],
            depth: 0,
            baseline: "",
        });
        assert!(ctx.contains("【身份】"));
        assert!(!ctx.contains("全局记忆"));
    }

    #[test]
    fn only_history_is_clipped_and_current_constraints_appear_once() {
        let e = emp();
        let r = room();
        let long = "x".repeat(MESSAGE_CLIP_CHARS + 100);
        let history = Message::new("r1", 1, AuthorKind::Owner, None, &format!("{long}OLD_TAIL"));
        let trigger = Message::new("r1", 2, AuthorKind::Owner, None, &format!("CHECK_ONCE{long}REQUIRED_TAIL"));
        let ctx = compose_turn_context(&ContextInput {
            employee: &e,
            room: &r,
            trigger: &trigger,
            recent: &[history, trigger.clone()],
            members: &members(),
            memory_facts: &[],
            depth: 0,
            baseline: "",
        });
        assert!(ctx.contains('…'));
        assert!(!ctx.contains("OLD_TAIL"));
        assert!(ctx.contains("REQUIRED_TAIL"));
        assert_eq!(ctx.matches("CHECK_ONCE").count(), 1);
    }
}
