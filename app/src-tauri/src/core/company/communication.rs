//! A manager's optional display block is part of one settled reply. It has no
//! recipient, tool, approval or task fields, and never enters a planning goal.
use serde::Deserialize;

#[derive(Deserialize, Clone)]
#[serde(deny_unknown_fields)]
pub(super) struct Visual {
    after: usize,
    markdown: String,
}

/// Model output is untrusted and often wraps a long sentence or adds an extra
/// paragraph. Trim/normalize lines before the strict display composer so a
/// cosmetic formatting slip cannot abort planning or chat delivery.
pub(super) fn normalize_lines(raw: &[String], limit: usize, max_chars: usize) -> Vec<String> {
    let mut out = Vec::new();
    for raw_line in raw {
        for piece in raw_line.split(['\n', '\r']) {
            let mut cleaned: String = piece
                .chars()
                .map(|c| if c.is_control() { ' ' } else { c })
                .collect();
            cleaned = cleaned.split_whitespace().collect::<Vec<_>>().join(" ");
            if cleaned.is_empty() {
                continue;
            }
            if cleaned.chars().count() > max_chars {
                let mut truncated: String = cleaned.chars().take(max_chars.saturating_sub(1)).collect();
                truncated = truncated.trim_end().to_string();
                truncated.push('…');
                cleaned = truncated;
            }
            if out.len() < limit {
                out.push(cleaned);
            }
        }
    }
    out
}

/// Collapse untrusted model text into one short chat line.
pub(super) fn clean_line(text: &str) -> String {
    text.chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

pub(super) fn clip_chars(text: &str, max: usize) -> String {
    let count = text.chars().count();
    if count <= max {
        text.to_string()
    } else {
        let mut out: String = text.chars().take(max.saturating_sub(1)).collect();
        out = out.trim_end().to_string();
        out.push('…');
        out
    }
}

/// Prefer a clause boundary over cutting a word/sentence in half.
pub(super) fn clip_chat(text: &str, max: usize) -> String {
    let chars: Vec<char> = text.chars().collect();
    if chars.len() <= max {
        return text.to_string();
    }
    let end = max.saturating_sub(1).min(chars.len());
    let start = end / 2;
    for i in (start..end).rev() {
        let c = chars[i];
        if matches!(c, '，' | ',' | '；' | ';' | '、' | ' ' | '。' | '.' | '！' | '!' | '？' | '?') {
            if matches!(c, '。' | '.' | '！' | '!' | '？' | '?') {
                return chars[..=i].iter().collect();
            }
            let mut out: String = chars[..i].iter().collect();
            out = out.trim_end_matches(['，', ',', '；', ';', '、', ' ']).to_string();
            if !out.is_empty() {
                out.push('…');
                return out;
            }
        }
    }
    clip_chars(text, max)
}

/// Short task phrase used for dispatch lines and completion receipts.
pub(super) fn short_task(title: &str, max: usize) -> String {
    let trimmed = title.trim();
    // Prefer the complete task phrase before a title separator; keep drive/path
    // colons (C:\..., http://...) intact.
    let body = if let Some((prefix, _)) = trimmed.split_once('：') {
        if !prefix.trim().is_empty() && prefix.chars().count() <= 60 {
            prefix.trim()
        } else {
            trimmed
        }
    } else if let Some((prefix, tail)) = trimmed.split_once(':') {
        if !prefix.trim().is_empty()
            && prefix.chars().count() <= 60
            && !tail.trim_start().starts_with(['/', '\\'])
        {
            prefix.trim()
        } else {
            trimmed
        }
    } else {
        trimmed
    };
    let body = body.split(" 并").next().unwrap_or(body).trim();
    let clause = body
        .split(['，', '。', '；', ';', '\n', '\r'])
        .map(str::trim)
        .find(|part| !part.is_empty())
        .unwrap_or(body);
    clip_chars(&clean_line(clause), max)
}

/// The owner mention used whenever the leader is speaking to the owner.
/// A custom room address replaces the default placeholder in chat.
pub(super) fn owner_mention(address: Option<&str>, chinese: bool) -> String {
    match address.map(str::trim).filter(|value| !value.is_empty()) {
        Some(value) => format!("@{}", value),
        None => if chinese { "@老板".into() } else { "@Boss".into() },
    }
}

fn is_owner_boundary(c: char) -> bool {
    c.is_whitespace() || matches!(c, '，' | ',' | '：' | ':' | '！' | '!' | '。' | '.')
}

fn without_owner_prefix(text: &str, mention: &str) -> String {
    let trimmed = text.trim_start();
    for prefix in [mention, "@老板", "@Boss"] {
        if let Some(tail) = trimmed.strip_prefix(prefix) {
            if tail.is_empty() || tail.chars().next().is_some_and(is_owner_boundary) {
                return tail
                    .trim_start_matches(|c: char| c.is_whitespace() || matches!(c, '，' | ',' | '：' | ':'))
                    .to_string();
            }
        }
    }
    for prefix in ["老板，", "老板,", "老板：", "老板:", "Boss, ", "Boss，", "Boss：", "Boss:"] {
        if let Some(tail) = trimmed.strip_prefix(prefix) {
            return tail.trim_start().to_string();
        }
    }
    for prefix in ["老板", "Boss"] {
        if let Some(tail) = trimmed.strip_prefix(prefix) {
            if tail.chars().next().is_some_and(|c| c.is_whitespace()) {
                return tail.trim_start().to_string();
            }
        }
    }
    trimmed.to_string()
}

/// Normalize a newly generated group message's leading owner salutation to
/// the current room address before storing it (preview and bubble stay aligned).
pub(super) fn apply_owner_address(text: &str, address: Option<&str>) -> String {
    let chinese = text.chars().any(|c| ('\u{4e00}'..='\u{9fff}').contains(&c));
    let next = address
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| if chinese { "老板" } else { "Boss" });
    for name in ["老板", "Boss"] {
        let at = format!("@{}", name);
        if let Some(rest) = text.strip_prefix(&at) {
            if rest
                .chars()
                .next()
                .is_none_or(|c| c.is_whitespace() || "，,：:！!。.".contains(c))
            {
                return format!("@{}{}", next, rest);
            }
        }
        if let Some(rest) = text.strip_prefix(name) {
            if rest.chars().next().is_some_and(|c| "，,：:".contains(c)) {
                return format!("{}{}", next, rest);
            }
        }
    }
    text.to_string()
}

/// Only messages addressed TO the owner (chat/ask/revise/completion) start
/// with the owner's @mention. Dispatch messages use only assignee mentions.
pub(super) fn ensure_owner_mention(lines: &mut Vec<String>, mention: &str) {
    if lines.is_empty() {
        lines.push(format!("{} 我在。", mention));
        return;
    }
    let rest = without_owner_prefix(&lines[0], mention);
    let line = if rest.is_empty() {
        mention.to_string()
    } else {
        format!("{} {}", mention, rest)
    };
    lines[0] = clip_chars(&clean_line(&line), 72);
}

pub(super) fn mention_text(mention: &str, body: &str) -> String {
    clip_chars(&clean_line(&format!("{} {}", mention, body)), 72)
}

/// Review reasons are shown in chat, so keep one short sentence.
pub(super) fn chat_reason(raw: &str, max: usize) -> String {
    let cleaned = raw
        .replace("**", "")
        .replace('`', "")
        .split(['\n', '\r'])
        .map(clean_line)
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join(" ");
    clip_chat(&cleaned, max)
}

/// Ordinary group chat stays conversational; rich blocks are preserved.
/// Non-rich replies collapse to at most three short sentence bubbles.
pub(super) fn clamp_group_chat(body: &str) -> String {
    if body.contains("```") || body.contains("\n|") || body.contains("![") {
        return body.to_string();
    }
    let mut sentences: Vec<String> = Vec::new();
    let mut buf = String::new();
    let mut chars = body.chars().peekable();
    while let Some(ch) = chars.next() {
        if ch == '\n' || ch == '\r' {
            if !buf.trim().is_empty() {
                sentences.push(buf.trim().to_string());
                buf.clear();
            }
            continue;
        }
        if ch.is_control() {
            buf.push(' ');
            continue;
        }
        buf.push(ch);
        let end = matches!(ch, '。' | '！' | '？' | '!' | '?')
            || (ch == '.' && chars.peek().is_some_and(|next| next.is_whitespace()));
        if end && !buf.trim().is_empty() {
            sentences.push(buf.trim().to_string());
            buf.clear();
        }
    }
    if !buf.trim().is_empty() {
        sentences.push(buf.trim().to_string());
    }
    let parts: Vec<String> = sentences
        .into_iter()
        .map(|part| clip_chars(&clean_line(&part), 72))
        .filter(|part| !part.is_empty())
        .take(3)
        .collect();
    if parts.is_empty() { body.to_string() } else { parts.join("\n\n") }
}

pub(super) fn compose(
    lines: &[String],
    limit: usize,
    visual: Option<Visual>,
    conversation: bool,
) -> Result<String, String> {
    if !(1..=limit).contains(&lines.len())
        || lines.iter().any(|s| {
            s.trim().is_empty() || s.chars().count() > 120 || s.chars().any(char::is_control)
        })
    {
        return Err("Invalid response lines".into());
    }
    let mut parts: Vec<_> = lines.iter().map(String::as_str).collect();
    if let Some(ref block) = visual {
        let source = block.markdown.trim();
        if !conversation
            || !(1..=lines.len()).contains(&block.after)
            || source.is_empty()
            || block.markdown.len() > 12 * 1024
            || source
                .chars()
                .any(|c| c.is_control() && !matches!(c, '\n' | '\r' | '\t'))
        {
            return Err("Invalid display block".into());
        }
        parts.insert(block.after, source);
    }
    Ok(parts.join("\n\n"))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn chat_mentions_and_short_receipts_stay_concise() {
        assert_eq!(owner_mention(None, true), "@老板");
        assert_eq!(owner_mention(None, false), "@Boss");
        assert_eq!(owner_mention(Some(" 林总 "), true), "@林总");
        assert_eq!(apply_owner_address("@老板 我负责协议实现。", Some("林总")), "@林总 我负责协议实现。");
        assert_eq!(apply_owner_address("@Boss ready.", None), "@Boss ready.");
        assert_eq!(apply_owner_address("老板，收到。", Some("林总")), "林总，收到。");
        assert_eq!(apply_owner_address("@林总 我负责", Some("林总")), "@林总 我负责");
        assert_eq!(apply_owner_address("@项目经理 做好了", Some("林总")), "@项目经理 做好了");
        let mut lines = vec!["老板，好的。".to_string()];
        ensure_owner_mention(&mut lines, "@林总");
        assert_eq!(lines[0], "@林总 好的。");
        let mut lines = vec!["@Boss On it.".to_string()];
        ensure_owner_mention(&mut lines, "@Sam");
        assert_eq!(lines[0], "@Sam On it.");
        assert_eq!(
            short_task("创建 docs/群聊协作测试.md，含目标、参与人、结果三节", 24),
            "创建 docs/群聊协作测试.md"
        );
        assert_eq!(
            short_task("创建 docs/群聊协作测试.md：目标、参与人、结果三节", 24),
            "创建 docs/群聊协作测试.md"
        );
        assert_eq!(
            short_task("创建 docs/主线.md 并写入 1 条主线说明", 24),
            "创建 docs/主线.md"
        );
        assert_eq!(short_task("C:\\work\\a.md 创建", 24), "C:\\work\\a.md 创建");
        let summary = "已按计划完成 docs/群聊协作测试.md，含三节各 2 条，且未联网、提交、推送或发外部消息。";
        assert_eq!(chat_reason(summary, 64), summary);
        let short = chat_reason(summary, 32);
        assert!(short.chars().count() <= 32);
        assert!(!short.contains("未联网"));
        assert_eq!(chat_reason("  **太长了**\n第二句 ", 56), "太长了 第二句");
        assert_eq!(chat_reason(&"长".repeat(80), 56).chars().count(), 56);
        let clamped = clamp_group_chat("第一句。\n\n第二句！\n\n第三句？\n\n第四句。");
        assert!(!clamped.contains("第四句"));
        assert_eq!(clamped.split("\n\n").count(), 3);
        assert!(clamped.split("\n\n").all(|part| part.chars().count() <= 72));
        let rich = "```mermaid\nflowchart LR\nA-->B\n```";
        assert_eq!(clamp_group_chat(rich), rich);
    }

    #[test]
    fn display_does_not_relax_lines_or_authorize_actions() {
        let lines = ["Short answer.".to_string()];
        let block = |after, markdown: &str| {
            Some(Visual {
                after,
                markdown: markdown.into(),
            })
        };
        assert_eq!(compose(&lines, 4, None, true).unwrap(), lines[0]);
        for (i, text) in [(0, "x"), (2, "x"), (1, "\0"), (1, " ")] {
            assert!(compose(&lines, 4, block(i, text), true).is_err());
        }
        assert!(compose(&lines, 4, block(1, &"x".repeat(12289)), true).is_err());
        assert!(compose(&lines, 4, block(1, "x"), false).is_err());
        assert!(compose(&["a\nb".into()], 4, block(1, "x"), true).is_err());
        assert!(
            serde_json::from_str::<Visual>(r#"{"after":1,"markdown":"x","tool":"write"}"#).is_err()
        );
    }
}
