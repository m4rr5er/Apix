//! A manager's optional display block is part of one settled reply. It has no
//! recipient, tool, approval or task fields, and never enters a planning goal.
use serde::Deserialize;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Visual {
    after: usize,
    markdown: String,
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
