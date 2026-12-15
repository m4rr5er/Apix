//! core/company/mentions — 文本里的 @提及解析。
//!
//! 借 Orca 的做法：**先把不该被当成 @ 的区间抹成等长空白**（围栏代码块、行内代码、
//! 引号内容、`>` 引用行），再在剩下的文本里找 `@`。否则员工在回复里贴一段示例代码，
//! 里面的 `@xxx` 会被误判成「要叫同事」。
//!
//! 名字匹配「最长优先」：成员里有「输入」和「输入输出」，写 `@输入输出` 不会命中「输入」。

use super::types::Mention;

/// 群内广播关键字（与 UI 一致）。
pub const ALL_KEYWORD: &str = "所有人";

/// 抹白：把不可寻址区间替换成等长空格，保持偏移不变。
pub fn blank_unaddressed(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut in_fence = false;
    let mut inline_ticks = 0usize;
    let mut in_quote_char: Option<char> = None;

    for line in text.split_inclusive('\n') {
        let trimmed = line.trim_start();
        // 围栏代码块：``` 或 ~~~ 起止（整行连内容一起抹）
        if trimmed.starts_with("```") || trimmed.starts_with("~~~") {
            in_fence = !in_fence;
            out.push_str(&" ".repeat(line.chars().count()));
            continue;
        }
        if in_fence {
            out.push_str(&" ".repeat(line.chars().count()));
            continue;
        }
        // 引用行整行抹
        if trimmed.starts_with('>') {
            out.push_str(&" ".repeat(line.chars().count()));
            continue;
        }
        // 行内代码与引号
        let mut buf = String::with_capacity(line.len());
        let mut chars = line.chars().peekable();
        while let Some(c) = chars.next() {
            match c {
                '`' => {
                    let mut n = 1;
                    while chars.peek() == Some(&'`') {
                        chars.next();
                        n += 1;
                    }
                    if inline_ticks == 0 {
                        inline_ticks = n;
                        buf.push_str(&" ".repeat(n));
                    } else if inline_ticks == n {
                        inline_ticks = 0;
                        buf.push_str(&" ".repeat(n));
                    } else {
                        // 不配对的 tick：当普通字符保留（但已抹白不等长，退化成空格）
                        buf.push_str(&" ".repeat(n));
                    }
                    continue;
                }
                '"' | '“' | '”' => {
                    let close = if c == '“' { '”' } else { '"' };
                    if inline_ticks > 0 {
                        buf.push(' ');
                        continue;
                    }
                    match in_quote_char {
                        None => {
                            in_quote_char = Some(close);
                            buf.push(' ');
                        }
                        Some(want) if c == want || c == '”' || c == '"' => {
                            in_quote_char = None;
                            buf.push(' ');
                        }
                        Some(_) => buf.push(' '),
                    }
                    continue;
                }
                _ => {}
            }
            if inline_ticks > 0 || in_quote_char.is_some() {
                buf.push(' ');
            } else {
                buf.push(c);
            }
        }
        out.push_str(&buf);
    }
    out
}

fn is_boundary_before(ch: Option<char>) -> bool {
    match ch {
        None => true,
        Some(c) => c.is_whitespace() || matches!(c, '(' | '[' | '（' | '【' | ',' | '，' | ':' | '：' | ';' | '；' | '!' | '！' | '?' | '？' | '>' | '/' | '"'),
    }
}

/// 解析结果里是否包含「所有人」。
pub fn mentions_all(text: &str) -> bool {
    let blanked = blank_unaddressed(text);
    blanked.contains(&format!("@{ALL_KEYWORD}"))
}

/// 解析 @提及。`members` = (employeeId, name)。
pub fn parse_mentions(text: &str, members: &[(String, String)]) -> Vec<Mention> {
    let blanked = blank_unaddressed(text);
    let chars: Vec<char> = blanked.chars().collect();

    // 最长名优先
    let mut sorted: Vec<&(String, String)> = members.iter().collect();
    sorted.sort_by_key(|(_, name)| std::cmp::Reverse(name.chars().count()));

    let mut found: Vec<Mention> = Vec::new();
    let mut i = 0usize;
    while i < chars.len() {
        if chars[i] != '@' {
            i += 1;
            continue;
        }
        let prev = if i == 0 { None } else { Some(chars[i - 1]) };
        if !is_boundary_before(prev) {
            i += 1;
            continue;
        }
        let rest: String = chars[i + 1..].iter().collect();
        // 最长名优先命中
        let mut hit: Option<&(String, String)> = None;
        for m in &sorted {
            if rest.starts_with(m.1.as_str()) {
                hit = Some(m);
                break;
            }
        }
        if let Some((id, name)) = hit {
            let m = Mention::Employee { id: id.clone(), name: name.clone() };
            if !found.contains(&m) {
                found.push(m);
            }
            i += 1 + name.chars().count();
            continue;
        }
        if rest.starts_with(ALL_KEYWORD) {
            if !found.contains(&Mention::All) {
                found.push(Mention::All);
            }
            i += 1 + ALL_KEYWORD.chars().count();
            continue;
        }
        i += 1;
    }
    found
}

// A table, link, diagram or code example in a reply is not a request to a colleague.
pub(super) fn reply_mentions(text: &str, members: &[(String, String)]) -> Vec<Mention> {
    if text.contains(['|', '[', ']', '<', '`']) || text.contains("~~~") || text.lines().any(|line|line.starts_with("    ") || line.starts_with('\t')) {
        return Vec::new();
    }
    parse_mentions(text, members)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn members() -> Vec<(String, String)> {
        vec![
            ("e1".into(), "逆向分析师".into()),
            ("e2".into(), "协议工程师".into()),
            ("e3".into(), "输入".into()),
            ("e4".into(), "输入输出".into()),
        ]
    }

    #[test]
    fn parses_cjk_names() {
        let m = parse_mentions("@逆向分析师 这条链路看一下", &members());
        assert_eq!(m.len(), 1);
        assert!(matches!(&m[0], Mention::Employee { id, .. } if id == "e1"));
    }

    #[test]
    fn parses_all() {
        let m = parse_mentions("@所有人 开会", &members());
        assert_eq!(m, vec![Mention::All]);
        assert!(mentions_all("@所有人 开会"));
    }

    #[test]
    fn longest_name_wins() {
        let m = parse_mentions("@输入输出 对一下", &members());
        assert!(matches!(&m[0], Mention::Employee { id, .. } if id == "e4"), "{m:?}");
    }

    #[test]
    fn ignores_fenced_code() {
        let text = "看这段：\n```\n@协议工程师 这里不该被点名\n```\n我自己来";
        let m = parse_mentions(text, &members());
        assert!(m.is_empty(), "{m:?}");
    }

    #[test]
    fn ignores_inline_code_and_quotes() {
        let m = parse_mentions("写法是 `@协议工程师` 这样，别学「@逆向分析师」", &members());
        assert!(m.is_empty(), "{m:?}");
    }

    #[test]
    fn ignores_blockquote_lines() {
        let m = parse_mentions("> @协议工程师 这是引用\n我改一下", &members());
        assert!(m.is_empty(), "{m:?}");
    }

    #[test]
    fn respects_word_boundary() {
        // email 里的 @ 不算（前一个字符是字母）
        let m = parse_mentions("发到 ops@协议工程师.com", &members());
        assert!(m.is_empty(), "{m:?}");
    }

    #[test]
    fn display_blocks_cannot_trigger_employee_relays() {
        for body in ["| Owner |\n|--|\n| @协议工程师 |", "![x @协议工程师 ](a)", "~~~mermaid\n@协议工程师\n~~~", "    @协议工程师"] {
            assert!(reply_mentions(body, &members()).is_empty());
        }
        assert_eq!(reply_mentions("@协议工程师 请看下", &members()).len(), 1);
    }
    #[test]
    fn dedupes() {
        let m = parse_mentions("@协议工程师 @协议工程师 两次", &members());
        assert_eq!(m.len(), 1);
    }

    #[test]
    fn blanking_is_length_preserving() {
        let src = "a ```b``` c";
        let out = blank_unaddressed(src);
        assert_eq!(out.chars().count(), src.chars().count());
    }
}
