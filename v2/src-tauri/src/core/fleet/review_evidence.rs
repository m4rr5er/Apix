//! core/fleet/review_evidence — acceptance evidence collection.
//! Faithful port of fleetReviewEvidence.ts: the Leader is a pure-text completion with
//! no filesystem access — all evidence for review (file inventory / contents / check
//! output) must be collected by the orchestrator and fed into the prompt, or it can
//! only hallucinate "I ran ls and the file doesn't exist" (real incident, 2026-11 postmortem).

use std::path::Path;

pub const MAX_FILE_CONTENT_CHARS: usize = 6000;
pub const MAX_TOTAL_CONTENT_CHARS: usize = 24_000;
pub const MAX_FILES: usize = 200;

const SKIP_DIRS: &[&str] = &[".git", "node_modules"];
const TEXT_EXTENSIONS: &[&str] =
    &[".js", ".cjs", ".mjs", ".ts", ".json", ".md", ".txt", ".html", ".css", ".py", ".sh", ".har", ".yml", ".yaml", ".toml", ".sql", ".csv"];

#[derive(Debug, Clone)]
pub struct EvidenceFile {
    pub path: String,
    pub size: u64,
}

#[derive(Debug, Clone)]
pub struct EvidenceContent {
    pub path: String,
    pub text: String,
    pub truncated: bool,
}

#[derive(Debug, Clone)]
pub struct ReviewEvidence {
    /// Workspace file inventory (relative path + size) — proof artifacts really exist.
    pub files: Vec<EvidenceFile>,
    /// Text artifact contents (truncated) — for itemized quality/consistency verification.
    pub contents: Vec<EvidenceContent>,
    /// Collection failure note (missing dir etc.) — presented as evidence too.
    pub note: Option<String>,
}

fn ext_of(path: &str) -> String {
    match path.rfind('.') {
        Some(idx) if idx > 0 => path[idx..].to_lowercase(),
        _ => String::new(),
    }
}

fn walk(dir: &Path, root: &Path, out: &mut Vec<EvidenceFile>) {
    if out.len() >= MAX_FILES {
        return;
    }
    let entries = match std::fs::read_dir(dir) {
        Ok(e) => e,
        Err(_) => return,
    };
    for entry in entries.flatten() {
        if out.len() >= MAX_FILES {
            return;
        }
        let full = entry.path();
        let name = entry.file_name().to_string_lossy().to_string();
        if full.is_dir() {
            if !SKIP_DIRS.contains(&name.as_str()) {
                walk(&full, root, out);
            }
        } else if full.is_file() {
            if let Ok(meta) = full.metadata() {
                let rel = full.strip_prefix(root).unwrap_or(&full).to_string_lossy().replace('\\', "/");
                out.push(EvidenceFile { path: rel, size: meta.len() });
            }
        }
    }
}

pub fn collect_review_evidence(workspace_dir: Option<&str>) -> ReviewEvidence {
    let Some(dir_str) = workspace_dir else {
        return ReviewEvidence { files: vec![], contents: vec![], note: Some("workspace 目录未记录".into()) };
    };
    let root = Path::new(dir_str);
    let mut files = Vec::new();
    walk(root, root, &mut files);
    if files.is_empty() {
        return ReviewEvidence {
            files: vec![],
            contents: vec![],
            note: Some(if root.exists() { "workspace 为空（目录存在但没有任何文件）".into() } else { "workspace 读取失败：目录不存在".into() }),
        };
    }

    let mut contents = Vec::new();
    let mut total = 0usize;
    for f in &files {
        if total >= MAX_TOTAL_CONTENT_CHARS {
            break;
        }
        if !TEXT_EXTENSIONS.contains(&ext_of(&f.path).as_str()) {
            continue;
        }
        if let Ok(raw) = std::fs::read_to_string(root.join(&f.path)) {
            let clipped: String = raw.chars().take(MAX_FILE_CONTENT_CHARS).collect();
            let truncated = raw.chars().count() > MAX_FILE_CONTENT_CHARS;
            total += clipped.len();
            contents.push(EvidenceContent { path: f.path.clone(), text: clipped, truncated });
        }
    }
    ReviewEvidence { files, contents, note: None }
}

pub fn format_review_evidence(evidence: &ReviewEvidence) -> String {
    let inventory = evidence.files.iter().map(|f| format!("- {} ({} bytes)", f.path, f.size)).collect::<Vec<_>>().join("\n");
    let contents = evidence
        .contents
        .iter()
        .map(|c| format!("--- {}{} ---\n{}", c.path, if c.truncated { "（截断）" } else { "" }, c.text))
        .collect::<Vec<_>>()
        .join("\n\n");
    let note = evidence.note.as_ref().map(|n| format!("\n\n【采集备注】{n}")).unwrap_or_default();
    format!(
        "【workspace 文件清单（真实采集，非幻觉）】\n{}\n\n【文本产物内容】\n{}{}",
        if inventory.is_empty() { "（空）" } else { &inventory },
        if contents.is_empty() { "（无文本产物）".to_string() } else { contents },
        note
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn seed_workspace() -> std::path::PathBuf {
        let nanos = std::time::SystemTime::now().duration_since(std::time::SystemTime::UNIX_EPOCH).unwrap().as_nanos();
        let dir = std::env::temp_dir().join(format!("apix-evidence-{nanos}"));
        std::fs::create_dir_all(dir.join("out")).unwrap();
        std::fs::create_dir_all(dir.join(".git")).unwrap();
        std::fs::write(dir.join("out/data.json"), r#"{"rows": 42}"#).unwrap();
        std::fs::write(dir.join("README.md"), "# report".repeat(100)).unwrap();
        std::fs::write(dir.join(".git/ignored.json"), "should not appear").unwrap();
        std::fs::write(dir.join("binary.bin"), [0u8, 1, 2, 3]).unwrap();
        dir
    }

    #[test]
    fn collects_inventory_and_text_contents() {
        let dir = seed_workspace();
        let evidence = collect_review_evidence(Some(dir.to_str().unwrap()));
        assert!(evidence.files.iter().any(|f| f.path == "out/data.json"));
        // .git excluded.
        assert!(!evidence.files.iter().any(|f| f.path.contains("ignored")));
        // Text files have contents; binary does not.
        assert!(evidence.contents.iter().any(|c| c.path == "out/data.json"));
        assert!(!evidence.contents.iter().any(|c| c.path == "binary.bin"));
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn missing_workspace_is_evidence_too() {
        let evidence = collect_review_evidence(Some("C:\\nonexistent-apix-test-dir"));
        assert!(evidence.note.is_some());
        assert!(evidence.files.is_empty());
    }

    #[test]
    fn format_marks_non_hallucination() {
        let dir = seed_workspace();
        let evidence = collect_review_evidence(Some(dir.to_str().unwrap()));
        let text = format_review_evidence(&evidence);
        assert!(text.contains("真实采集，非幻觉"));
        assert!(text.contains("out/data.json"));
        std::fs::remove_dir_all(&dir).ok();
    }
}
