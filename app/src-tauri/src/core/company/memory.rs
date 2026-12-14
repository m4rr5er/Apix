//! core/company/memory — 员工全局记忆（文件层）。
//!
//! 布局（与既有 experience 目录同处，不新增第二套约定）：
//! ```text
//! ~/.pi/agent/experience/<employeeId>/memory/
//! ├── core.md      # 常驻注入，一行一条 `- 事实`
//! ├── archive.md   # 溢出归档
//! └── topics/*.md  # 主题文件（按需读）
//! ```
//! 写入纪律：读全文 → 内存改 → 写 `.tmp` → rename（同目录原子替换），并留一份 `.bak`。
//! 去重借 mem0 的 ADD/UPDATE/DELETE/NONE：有模型时由调用方给判定，没有则用
//! 归一化相等 + 3-gram Jaccard 兜底。

use std::io::Write;
use std::path::{Path, PathBuf};

use super::store::now_ms;

pub const CORE_CAP: usize = 200;
pub const ARCHIVE_BATCH: usize = 50;

#[derive(Debug, Clone, PartialEq)]
pub enum MemoryOp {
    /// 新事实
    Add,
    /// 已有等价事实
    Same,
    /// 替换第 n 行（0-based）
    Update(usize),
    /// 与新事实矛盾，移除第 n 行
    Delete(usize),
}

fn normalize(s: &str) -> String {
    s.chars()
        .filter(|c| !c.is_whitespace() && !matches!(c, '，' | '。' | ',' | '.' | '：' | ':' | '；' | ';'))
        .flat_map(|c| c.to_lowercase())
        .collect()
}

/// 相似度：归一化后的**最长公共子序列占比**（CJK 友好）。
/// 不用 n-gram Jaccard：中文虚词会稀释交集，同一件事换个说法会掉到 0.4 以下。
pub fn similarity(a: &str, b: &str) -> f64 {
    let x: Vec<char> = normalize(a).chars().take(400).collect();
    let y: Vec<char> = normalize(b).chars().take(400).collect();
    if x.is_empty() || y.is_empty() {
        return 0.0;
    }
    let lcs = lcs_len(&x, &y);
    lcs as f64 / x.len().max(y.len()) as f64
}

fn lcs_len(a: &[char], b: &[char]) -> usize {
    if a.is_empty() || b.is_empty() {
        return 0;
    }
    let mut prev = vec![0usize; b.len() + 1];
    let mut cur = vec![0usize; b.len() + 1];
    for i in 1..=a.len() {
        for j in 1..=b.len() {
            cur[j] = if a[i - 1] == b[j - 1] {
                prev[j - 1] + 1
            } else {
                prev[j].max(cur[j - 1])
            };
        }
        std::mem::swap(&mut prev, &mut cur);
    }
    prev[b.len()]
}

/// 无模型时的兜底判定。
pub fn classify_fallback(new_fact: &str, existing: &[String], allow_delete: bool) -> MemoryOp {
    let n = normalize(new_fact);
    for old in existing.iter() {
        if normalize(old) == n {
            return MemoryOp::Same;
        }
    }
    for (i, old) in existing.iter().enumerate() {
        let sim = similarity(old, new_fact);
        if sim >= 0.95 {
            return MemoryOp::Same;
        }
        if sim >= 0.62 {
            // 「同一件事换了说法」：旧内容包含于新内容时视为同义，否则视为补充/修正
            let o = normalize(old);
            if o.contains(&n) {
                return MemoryOp::Same;
            }
            return MemoryOp::Update(i);
        }
    }
    let _ = allow_delete; // 矛盾判定需要语义，fallback 不做删除
    MemoryOp::Add
}

pub struct MemoryStore {
    root: PathBuf,
}

impl MemoryStore {
    /// `root` = experience 根目录（`agentExperienceDir` 的父级），例如
    /// `<home>/.pi/agent/experience`。
    pub fn new(root: impl Into<PathBuf>) -> Self {
        Self { root: root.into() }
    }

    pub fn dir_for(&self, employee_id: &str) -> PathBuf {
        self.root.join(employee_id).join("memory")
    }

    fn core_path(&self, employee_id: &str) -> PathBuf {
        self.dir_for(employee_id).join("core.md")
    }

    fn archive_path(&self, employee_id: &str) -> PathBuf {
        self.dir_for(employee_id).join("archive.md")
    }

    fn ensure_dir(&self, employee_id: &str) -> Result<(), String> {
        std::fs::create_dir_all(self.dir_for(employee_id).join("topics")).map_err(|e| format!("memory dir: {e}"))
    }

    pub fn read_core(&self, employee_id: &str) -> Vec<String> {
        let raw = std::fs::read_to_string(self.core_path(employee_id)).unwrap_or_default();
        parse_facts(&raw)
    }

    pub fn list_topics(&self, employee_id: &str) -> Vec<String> {
        let dir = self.dir_for(employee_id).join("topics");
        let mut out: Vec<String> = std::fs::read_dir(dir)
            .map(|rd| {
                rd.filter_map(|e| e.ok())
                    .map(|e| e.file_name().to_string_lossy().to_string())
                    .filter(|n| n.ends_with(".md"))
                    .collect()
            })
            .unwrap_or_default();
        out.sort();
        out
    }

    pub fn archive_facts(&self, id: &str) -> Result<Vec<String>, String> {
        self.read_document(&self.archive_path(id)).map(|s| parse_facts(&s))
    }

    fn read_document(&self, path: &Path) -> Result<String, String> {
        match std::fs::read_to_string(path) {
            Ok(s) => Ok(s),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(String::new()),
            Err(e) => Err(e.to_string()),
        }
    }

    /// Write destination first. If the second write fails, retrying cannot lose a fact.
    pub fn move_fact(&self, id: &str, fact: &str, restore: bool) -> Result<(), String> {
        let core = self.core_path(id);
        let archive = self.archive_path(id);
        let (from, to) = if restore { (archive, core) } else { (core, archive) };
        let src = self.read_document(&from)?;
        let mut dest = self.read_document(&to)?;
        let mut found = false;
        let mut remaining = String::new();
        for line in src.split_inclusive('\n') {
            if !found && line.trim().strip_prefix("- ").is_some_and(|s| format!("- {}", s.trim()) == fact) {
                found = true;
            } else {
                remaining.push_str(line);
            }
        }
        if !found { return Err("memory changed, refresh and retry".into()); }
        let existing = parse_facts(&dest);
        if !existing.iter().any(|s| s == fact) {
            if restore && existing.len() >= CORE_CAP { return Err("memory full".into()); }
            if !restore { dest.push_str(&format!("\n## {}\n", stamp_today())); }
            if !dest.ends_with('\n') { dest.push('\n'); }
            dest.push_str(fact);
            dest.push('\n');
            Self::write_atomic(&to, &dest)?;
        }
        Self::write_atomic(&from, &remaining)
    }

    fn read_archive_count(&self, employee_id: &str) -> u32 {
        let raw = std::fs::read_to_string(self.archive_path(employee_id)).unwrap_or_default();
        parse_facts(&raw).len() as u32
    }

    /// 原子写：`.tmp` → rename，并留一份 `.bak`。
    fn write_atomic(path: &Path, content: &str) -> Result<(), String> {
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir).map_err(|e| format!("memory write dir: {e}"))?;
        }
        if path.exists() {
            let _ = std::fs::copy(path, path.with_extension("md.bak"));
        }
        let tmp = path.with_extension("md.tmp");
        {
            let mut f = std::fs::File::create(&tmp).map_err(|e| format!("memory tmp: {e}"))?;
            f.write_all(content.as_bytes()).map_err(|e| format!("memory write: {e}"))?;
            f.sync_all().ok();
        }
        std::fs::rename(&tmp, path).map_err(|e| format!("memory rename: {e}"))
    }

    fn write_core(&self, employee_id: &str, facts: &[String]) -> Result<(), String> {
        self.ensure_dir(employee_id)?;
        Self::write_atomic(&self.core_path(employee_id), &render_facts(facts))
    }

    /// 应用一条新事实（含兜底去重 + 溢出归档）。
    pub fn apply(&self, employee_id: &str, fact: &str, allow_delete: bool) -> Result<MemoryOp, String> {
        let text = fact.trim();
        if text.is_empty() {
            return Ok(MemoryOp::Same);
        }
        let mut facts = self.read_core(employee_id);
        let op = classify_fallback(text, &facts, allow_delete);
        match &op {
            MemoryOp::Add => facts.push(format!("- {text}")),
            MemoryOp::Same => return Ok(op),
            MemoryOp::Update(i) => {
                if *i < facts.len() {
                    facts[*i] = format!("- {text}");
                }
            }
            MemoryOp::Delete(i) => {
                if *i < facts.len() {
                    facts.remove(*i);
                }
            }
        }
        let facts = self.archive_overflow_in_memory(employee_id, facts)?;
        self.write_core(employee_id, &facts)?;
        Ok(op)
    }

    pub fn forget(&self, employee_id: &str, index: usize) -> Result<Vec<String>, String> {
        let mut facts = self.read_core(employee_id);
        if index < facts.len() {
            facts.remove(index);
            self.write_core(employee_id, &facts)?;
        }
        Ok(parse_facts(&render_facts(&facts)))
    }

    fn archive_overflow_in_memory(&self, employee_id: &str, facts: Vec<String>) -> Result<Vec<String>, String> {
        if facts.len() <= CORE_CAP {
            return Ok(facts);
        }
        let overflow = facts.len() - CORE_CAP + ARCHIVE_BATCH;
        let moved: Vec<String> = facts.iter().take(overflow).cloned().collect();
        let kept: Vec<String> = facts.iter().skip(overflow).cloned().collect();
        self.ensure_dir(employee_id)?;
        let stamp = stamp_today();
        let mut body = std::fs::read_to_string(self.archive_path(employee_id)).unwrap_or_default();
        body.push_str(&format!("\n## {stamp}\n"));
        for line in &moved {
            body.push_str(line);
            body.push('\n');
        }
        Self::write_atomic(&self.archive_path(employee_id), &body)?;
        Ok(kept)
    }

    pub fn snapshot(&self, employee_id: &str) -> super::types::MemorySnapshot {
        super::types::MemorySnapshot {
            employee_id: employee_id.to_string(),
            facts: self.read_core(employee_id),
            topics: self.list_topics(employee_id),
            archived: self.read_archive_count(employee_id),
            pending: Vec::new(),
        }
    }

    pub fn updated_at(&self, employee_id: &str) -> u64 {
        std::fs::metadata(self.core_path(employee_id))
            .and_then(|m| m.modified())
            .ok()
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as u64)
            .unwrap_or(now_ms())
    }
}

pub fn parse_facts(raw: &str) -> Vec<String> {
    raw.lines()
        .filter_map(|l| {
            let t = l.trim();
            if let Some(rest) = t.strip_prefix("- ") {
                if !rest.trim().is_empty() {
                    return Some(format!("- {}", rest.trim()));
                }
            }
            None
        })
        .collect()
}

fn render_facts(facts: &[String]) -> String {
    let mut out = String::from("# 全局记忆\n\n");
    for f in facts {
        out.push_str(f);
        out.push('\n');
    }
    out
}

fn stamp_today() -> String {
    let secs = now_ms() / 1000;
    // 粗粒度日期（不引 chrono）：从 epoch 天数推 y-m-d
    let days = secs / 86_400;
    let (mut y, mut d) = (1970i64, days as i64);
    loop {
        let leap = (y % 4 == 0 && y % 100 != 0) || y % 400 == 0;
        let len = if leap { 366 } else { 365 };
        if d >= len {
            d -= len;
            y += 1;
        } else {
            break;
        }
    }
    let months = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    let leap = (y % 4 == 0 && y % 100 != 0) || y % 400 == 0;
    let mut m = 0usize;
    let mut rest = d;
    while m < 12 {
        let len = months[m] + if m == 1 && leap { 1 } else { 0 };
        if rest < len as i64 {
            break;
        }
        rest -= len as i64;
        m += 1;
    }
    format!("{:04}-{:02}-{:02}", y, m + 1, rest + 1)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp_store() -> (MemoryStore, PathBuf) {
        let dir = std::env::temp_dir().join(format!("apix-mem-{}", uuid::Uuid::new_v4()));
        (MemoryStore::new(dir.clone()), dir)
    }

    #[test]
    fn archive_and_restore_match_exact_fact() {
        let (s, dir) = tmp_store();
        s.apply("e1", "design review", false).unwrap();
        s.move_fact("e1", "- design review", false).unwrap();
        assert!(s.read_core("e1").is_empty());
        assert_eq!(s.archive_facts("e1").unwrap(), ["- design review"]);
        assert!(s.move_fact("e1", "- other", true).is_err());
        s.move_fact("e1", "- design review", true).unwrap();
        assert_eq!(s.read_core("e1"), ["- design review"]);
        assert!(s.archive_facts("e1").unwrap().is_empty());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn adds_and_reads_back() {
        let (s, d) = tmp_store();
        s.apply("e1", "登录接口先看 x-sig 头", true).unwrap();
        s.apply("e1", "nonce 窗口期 120 秒", true).unwrap();
        let facts = s.read_core("e1");
        assert_eq!(facts.len(), 2);
        assert!(facts[0].contains("x-sig"));
        let _ = std::fs::remove_dir_all(d);
    }

    #[test]
    fn exact_duplicate_is_same() {
        let (s, d) = tmp_store();
        s.apply("e1", "nonce 窗口期 120 秒", true).unwrap();
        let op = s.apply("e1", "nonce 窗口期 120 秒。", true).unwrap();
        assert_eq!(op, MemoryOp::Same);
        assert_eq!(s.read_core("e1").len(), 1);
        let _ = std::fs::remove_dir_all(d);
    }

    #[test]
    fn near_duplicate_updates_in_place() {
        let (s, d) = tmp_store();
        s.apply("e1", "登录接口使用 XXTEA 变体加密，轮数 24", true).unwrap();
        let op = s.apply("e1", "登录接口使用 XXTEA 变体加密，轮数改成 24 且密钥来自设备号", true).unwrap();
        assert!(matches!(op, MemoryOp::Update(_)), "{op:?}");
        assert_eq!(s.read_core("e1").len(), 1);
        let _ = std::fs::remove_dir_all(d);
    }

    #[test]
    fn forget_removes_line() {
        let (s, d) = tmp_store();
        s.apply("e1", "a 事实一", true).unwrap();
        s.apply("e1", "b 事实二", true).unwrap();
        let left = s.forget("e1", 0).unwrap();
        assert_eq!(left.len(), 1);
        assert!(left[0].contains("事实二"));
        let _ = std::fs::remove_dir_all(d);
    }

    #[test]
    fn overflow_archives_oldest() {
        let (s, d) = tmp_store();
        // 每条都带唯一片段，避免被「近似去重」并成一条（真实场景里事实本就各不相同）
        for i in 0..(CORE_CAP + 5) {
            let uniq = uuid::Uuid::new_v4().to_string();
            s.apply("e1", &format!("第 {i} 号事实，唯一标识 {uniq}"), true).unwrap();
        }
        let facts = s.read_core("e1");
        assert!(facts.len() <= CORE_CAP, "cap enforced, got {}", facts.len());
        assert!(s.read_archive_count("e1") >= ARCHIVE_BATCH as u32);
        let _ = std::fs::remove_dir_all(d);
    }

    #[test]
    fn similarity_prefers_related_over_unrelated() {
        let a = similarity("nonce 窗口期 120 秒", "nonce 的窗口期是 120 秒");
        let b = similarity("nonce 窗口期 120 秒", "今天天气很好");
        assert!(a > b, "a={a} b={b}");
        assert!(a > 0.5);
    }

    #[test]
    fn parse_ignores_headings_and_blanks() {
        let raw = "# 全局记忆\n\n- 一个事实\n   缩进不算\n- 另一个\n";
        let facts = parse_facts(raw);
        assert_eq!(facts, vec!["- 一个事实", "- 另一个"]);
    }

    #[test]
    fn date_stamp_is_iso_shaped() {
        let s = stamp_today();
        assert_eq!(s.len(), 10);
        assert_eq!(s.chars().filter(|c| *c == '-').count(), 2);
    }
}
