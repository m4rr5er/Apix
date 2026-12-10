//! core/company/recipients — 一条消息该叫醒谁（纯函数）。
//!
//! 顺序即优先级：私聊 → @所有人 → 具名 @ → 房内 replyMode 兜底。
//! 唯一的硬规则：**同一条消息里同一个员工只派一个回合**。

use super::types::{Mention, ReplyMode, RoomKind, TurnReason};

#[derive(Debug, Clone, PartialEq)]
pub struct Recipient {
    pub employee_id: String,
    pub reason: TurnReason,
}

/// `members` 是房间当前的员工 id 列表（顺序即群成员顺序，值班人默认取第一个）。
pub fn resolve_recipients(
    kind: &RoomKind,
    members: &[String],
    duty_employee_id: Option<&str>,
    reply_mode: &ReplyMode,
    mentions: &[Mention],
) -> Vec<Recipient> {
    let push_unique = |out: &mut Vec<Recipient>, id: &str, reason: TurnReason| {
        if members.iter().any(|m| m == id) && !out.iter().any(|r| r.employee_id == id) {
            out.push(Recipient { employee_id: id.to_string(), reason });
        }
    };

    if *kind == RoomKind::Dm {
        return members
            .first()
            .map(|id| vec![Recipient { employee_id: id.clone(), reason: TurnReason::OwnerDm }])
            .unwrap_or_default();
    }

    let mut out: Vec<Recipient> = Vec::new();

    if mentions.iter().any(|m| matches!(m, Mention::All)) {
        for id in members {
            push_unique(&mut out, id, TurnReason::All);
        }
        return out;
    }

    let named: Vec<&str> = mentions
        .iter()
        .filter_map(|m| match m {
            Mention::Employee { id, .. } => Some(id.as_str()),
            Mention::All => None,
        })
        .collect();
    if !named.is_empty() {
        for id in named {
            push_unique(&mut out, id, TurnReason::Mention);
        }
        return out;
    }

    match reply_mode {
        ReplyMode::Mentions => out,
        ReplyMode::All => {
            for id in members {
                push_unique(&mut out, id, TurnReason::All);
            }
            out
        }
        ReplyMode::Duty => {
            let duty = duty_employee_id
                .map(|s| s.to_string())
                .or_else(|| members.first().cloned());
            if let Some(id) = duty {
                push_unique(&mut out, &id, TurnReason::Duty);
            }
            out
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn members() -> Vec<String> {
        vec!["e1".into(), "e2".into(), "e3".into()]
    }

    #[test]
    fn dm_targets_the_single_employee() {
        let r = resolve_recipients(&RoomKind::Dm, &members(), None, &ReplyMode::Mentions, &[]);
        assert_eq!(r.len(), 1);
        assert_eq!(r[0].reason, TurnReason::OwnerDm);
    }

    #[test]
    fn all_mentions_everyone() {
        let r = resolve_recipients(&RoomKind::Group, &members(), None, &ReplyMode::Mentions, &[Mention::All]);
        assert_eq!(r.len(), 3);
        assert!(r.iter().all(|x| x.reason == TurnReason::All));
    }

    #[test]
    fn named_mentions_win_over_mode() {
        let m = vec![Mention::Employee { id: "e2".into(), name: "协议工程师".into() }];
        let r = resolve_recipients(&RoomKind::Group, &members(), None, &ReplyMode::All, &m);
        assert_eq!(r.len(), 1);
        assert_eq!(r[0].employee_id, "e2");
        assert_eq!(r[0].reason, TurnReason::Mention);
    }

    #[test]
    fn duty_mode_falls_back_to_first_member() {
        let r = resolve_recipients(&RoomKind::Group, &members(), None, &ReplyMode::Duty, &[]);
        assert_eq!(r.len(), 1);
        assert_eq!(r[0].employee_id, "e1");
        assert_eq!(r[0].reason, TurnReason::Duty);
    }

    #[test]
    fn duty_mode_respects_explicit_duty() {
        let r = resolve_recipients(&RoomKind::Group, &members(), Some("e3"), &ReplyMode::Duty, &[]);
        assert_eq!(r[0].employee_id, "e3");
    }

    #[test]
    fn mentions_mode_is_silent() {
        let r = resolve_recipients(&RoomKind::Group, &members(), None, &ReplyMode::Mentions, &[]);
        assert!(r.is_empty());
    }

    #[test]
    fn non_member_mention_is_dropped() {
        let m = vec![Mention::Employee { id: "zzz".into(), name: "外部".into() }];
        let r = resolve_recipients(&RoomKind::Group, &members(), None, &ReplyMode::Duty, &m);
        assert!(r.is_empty(), "{r:?}");
    }
}
