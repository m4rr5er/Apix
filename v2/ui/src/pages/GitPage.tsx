// GitPage — tool-grade density: changes pane (stage/commit) + diff/history main.
// Operates on the active project's path; non-repo projects get an honest empty state.
import { useCallback, useEffect, useMemo, useState } from "react";
import { useAtomValue } from "jotai";
import { activeProjectIdAtom, projectsAtom } from "../atoms";
import { bridge, type GitCommitEntry, type GitStatusEntry } from "../bridge";
import { invoke } from "@tauri-apps/api/core";

type ViewMode = "changes" | "history";

export function GitPage() {
  const projects = useAtomValue(projectsAtom);
  const activeProjectId = useAtomValue(activeProjectIdAtom);
  const project = projects.find((p) => p.id === activeProjectId) ?? projects[0];
  const cwd = project?.path ?? null;

  const [isRepo, setIsRepo] = useState<boolean | null>(null);
  const [branch, setBranch] = useState("");
  const [entries, setEntries] = useState<GitStatusEntry[]>([]);
  const [commits, setCommits] = useState<GitCommitEntry[]>([]);
  const [mode, setMode] = useState<ViewMode>("changes");
  const [selected, setSelected] = useState<GitStatusEntry | null>(null);
  const [diff, setDiff] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [remoteNote, setRemoteNote] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!cwd) return;
    try {
      const repo = await bridge.gitIsRepo(cwd);
      setIsRepo(repo);
      if (!repo) return;
      const [branches, status, log] = await Promise.all([bridge.gitBranches(cwd), bridge.gitStatus(cwd), bridge.gitLog(cwd, 80)]);
      setBranch(branches.current);
      setEntries(status);
      setCommits(log);
      setError(null);
    } catch (e) {
      setError(String(e));
    }
  }, [cwd]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // remote operations surface their outcome as a transient note — push/pull
  // failures (auth, divergence, no upstream) must be visible, not silent
  const remoteOp = async (op: "fetch" | "pull" | "push") => {
    if (!cwd) return;
    setRemoteNote(`${op === "fetch" ? "取回" : op === "pull" ? "拉取" : "推送"}中…`);
    try {
      if (op === "fetch") await invoke("git_fetch", { cwd });
      if (op === "pull") await invoke("git_pull", { cwd });
      if (op === "push") await invoke("git_push", { cwd });
      setRemoteNote(`${op === "fetch" ? "取回" : op === "pull" ? "拉取" : "推送"}完成`);
      void refresh();
    } catch (e) {
      setRemoteNote(`失败：${String(e).slice(0, 120)}`);
    }
    setTimeout(() => setRemoteNote(null), 5000);
  };

  useEffect(() => {
    if (!selected || !cwd) {
      setDiff(null);
      return;
    }
    let cancelled = false;
    void bridge
      .gitDiffFile(cwd, selected.group, selected.path)
      .then((d) => {
        if (!cancelled) setDiff(d);
      })
      .catch(() => {
        if (!cancelled) setDiff(null);
      });
    return () => {
      cancelled = true;
    };
  }, [selected, cwd]);

  const groups = useMemo(() => {
    const staged = entries.filter((e) => e.group === "staged");
    const working = entries.filter((e) => e.group === "workingTree");
    const untracked = entries.filter((e) => e.group === "untracked");
    const conflicted = entries.filter((e) => e.group === "conflicted");
    return { staged, working, untracked, conflicted };
  }, [entries]);

  if (!cwd) {
    return (
      <div className="page">
        <div className="state-block">
          <div className="state-title">没有活动项目</div>
        </div>
      </div>
    );
  }

  if (isRepo === false) {
    return (
      <div className="page">
        <header className="page-header">
          <h1 className="page-title">Git</h1>
        </header>
        <div className="state-block">
          <div className="state-title">当前项目不是 Git 仓库</div>
          <div className="state-detail fleet-mono">{cwd}</div>
        </div>
      </div>
    );
  }

  return (
    <div className="page git-page">
      <header className="page-header">
        <h1 className="page-title">Git</h1>
        <div className="git-branch-strip fleet-mono">{branch || "…"}</div>
        <div className="git-remote-actions">
          <button
            className="git-remote-btn"
            data-tip="git fetch——拉取远端引用"
            onClick={() => void remoteOp("fetch")}
          >
            取回
          </button>
          <button
            className="git-remote-btn"
            data-tip="git pull——拉取并合并远端变更"
            onClick={() => void remoteOp("pull")}
          >
            拉取
          </button>
          <button
            className="git-remote-btn"
            data-tip="git push——推送本地提交到远端"
            onClick={() => void remoteOp("push")}
          >
            推送
          </button>
        </div>
        <div className="git-mode-switch">
          <button className={`git-mode${mode === "changes" ? " active" : ""}`} onClick={() => setMode("changes")}>
            变更 {entries.length > 0 ? entries.length : ""}
          </button>
          <button className={`git-mode${mode === "history" ? " active" : ""}`} onClick={() => setMode("history")}>
            历史
          </button>
        </div>
      </header>
      {remoteNote && <div className="git-remote-note">{remoteNote}</div>}

      {error && (
        <div className="state-block state-error">
          <div className="state-title">Git 操作失败</div>
          <div className="state-detail">{error}</div>
        </div>
      )}

      {mode === "changes" ? (
        <div className="git-body">
          <div className="git-changes">
            {entries.length === 0 && isRepo && (
              <div className="git-clean">
                <div className="state-title">工作区干净</div>
                <div className="state-detail">没有未提交的变更。</div>
              </div>
            )}
            {groups.conflicted.length > 0 && <ChangeGroup title="冲突" tone="err" entries={groups.conflicted} selected={selected} onSelect={setSelected} cwd={cwd} onChanged={refresh} />}
            <ChangeGroup title="已暂存" tone="ok" entries={groups.staged} selected={selected} onSelect={setSelected} cwd={cwd} onChanged={refresh} />
            <ChangeGroup title="工作区" tone="warn" entries={groups.working} selected={selected} onSelect={setSelected} cwd={cwd} onChanged={refresh} />
            <ChangeGroup title="未跟踪" tone="neutral" entries={groups.untracked} selected={selected} onSelect={setSelected} cwd={cwd} onChanged={refresh} />
            <CommitBox cwd={cwd} stagedCount={groups.staged.length} onCommitted={refresh} />
          </div>
          <div className="git-diff">
            {selected ? (
              diff !== null ? (
                <DiffView diff={diff} path={selected.path} />
              ) : (
                <div className="state-block">
                  <div className="state-spinner" />
                </div>
              )
            ) : (
              <div className="git-diff-empty">
                <div className="state-detail">选择左侧文件查看差异</div>
              </div>
            )}
          </div>
        </div>
      ) : (
        <div className="git-history">
          {commits.map((c) => (
            <div key={c.hash} className="git-commit-row">
              <span className="git-commit-hash fleet-mono">{c.shortHash}</span>
              <span className="git-commit-subject">{c.subject}</span>
              <span className="git-commit-author">{c.author}</span>
              <span className="git-commit-time fleet-mono">{formatRel(c.timestamp)}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

const XY_LABEL: Record<string, string> = {
  "M": "M",
  "A": "A",
  "D": "D",
  "R": "R",
  "?": "U",
  "C": "C",
};

function xyLetter(xy: string): string {
  const c = xy.trim().charAt(0) || xy.charAt(1) || "?";
  return XY_LABEL[c] ?? c.toUpperCase().slice(0, 1);
}

function ChangeGroup({
  title,
  tone,
  entries,
  selected,
  onSelect,
  cwd,
  onChanged,
}: {
  title: string;
  tone: string;
  entries: GitStatusEntry[];
  selected: GitStatusEntry | null;
  onSelect: (e: GitStatusEntry) => void;
  cwd: string;
  onChanged: () => void;
}) {
  if (entries.length === 0) return null;
  const isStaged = title === "已暂存";
  const stageAll = async () => {
    if (isStaged) {
      await bridge.gitUnstage(cwd, entries.map((e) => e.path));
    } else {
      await bridge.gitStage(cwd, entries.map((e) => e.path));
    }
    onChanged();
  };
  return (
    <div className="git-group">
      <div className="git-group-head">
        <span className={`git-group-title tone-${tone}`}>{title}</span>
        <span className="git-group-count fleet-mono">{entries.length}</span>
        <button className="git-group-action fleet-mono" onClick={() => void stageAll()}>
          {isStaged ? "全部移出" : "全部暂存"}
        </button>
      </div>
      {entries.map((e) => (
        <div
          key={`${e.group}:${e.path}`}
          className={`git-file-row${selected?.path === e.path && selected?.group === e.group ? " active" : ""}`}
          onClick={() => onSelect(e)}
          role="button"
          tabIndex={0}
          onKeyDown={(ev) => {
            if (ev.key === "Enter") onSelect(e);
          }}
        >
          <span className={`git-file-xy tone-${tone} fleet-mono`}>{xyLetter(e.xy)}</span>
          <span className="git-file-path">{e.path}</span>
          <span className="git-file-actions" onClick={(ev) => ev.stopPropagation()}>
            <button
              className="git-file-action"
              data-tip={isStaged ? "移出暂存" : "暂存"}
              onClick={() => {
                void (isStaged ? bridge.gitUnstage(cwd, [e.path]) : bridge.gitStage(cwd, [e.path])).then(onChanged);
              }}
            >
              {isStaged ? "−" : "+"}
            </button>
            {!isStaged && e.group !== "untracked" && (
              <button
                className="git-file-action git-file-discard"
                data-tip="丢弃此文件的改动——不可恢复"
                onClick={() => {
                  if (!window.confirm("丢弃 " + e.path + " 的全部改动？此操作不可恢复。")) return;
                  void invoke("git_discard", { cwd, group: e.group, filePath: e.path }).then(onChanged);
                }}
              >
                ×
              </button>
            )}
          </span>
        </div>
      ))}
    </div>
  );
}

function CommitBox({ cwd, stagedCount, onCommitted }: { cwd: string; stagedCount: number; onCommitted: () => void }) {
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    if (!message.trim() || busy || stagedCount === 0) return;
    setBusy(true);
    try {
      await bridge.gitCommit(cwd, message.trim());
      setMessage("");
      onCommitted();
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="git-commit-box">
      <textarea
        className="git-commit-input"
        placeholder={stagedCount > 0 ? `提交 ${stagedCount} 个已暂存变更…` : "先暂存变更再提交"}
        value={message}
        onChange={(e) => setMessage(e.target.value)}
        rows={3}
        disabled={stagedCount === 0}
      />
      <button className="btn btn-primary git-commit-btn" disabled={!message.trim() || stagedCount === 0 || busy} onClick={() => void submit()}>
        {busy ? "提交中…" : "提交"}
      </button>
    </div>
  );
}

function DiffView({ diff, path }: { diff: string; path: string }) {
  const lines = diff.split("\n");
  return (
    <div className="git-diff-scroll">
      <div className="git-diff-path fleet-mono">{path}</div>
      <pre className="git-diff-pre">
        {lines.map((line, i) => {
          let cls = "diff-ctx";
          if (line.startsWith("+") && !line.startsWith("+++")) cls = "diff-add";
          else if (line.startsWith("-") && !line.startsWith("---")) cls = "diff-del";
          else if (line.startsWith("@@")) cls = "diff-hunk";
          else if (line.startsWith("diff ") || line.startsWith("index ") || line.startsWith("---") || line.startsWith("+++")) cls = "diff-meta";
          return (
            <div key={i} className={`diff-line ${cls}`}>
              {line || " "}
            </div>
          );
        })}
      </pre>
    </div>
  );
}

function formatRel(ts: number): string {
  const ms = ts > 1e12 ? ts : ts * 1000;
  const diff = Date.now() - ms;
  const min = Math.floor(diff / 60000);
  if (min < 1) return "刚刚";
  if (min < 60) return `${min}m`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h}h`;
  const d = Math.floor(h / 24);
  if (d < 30) return `${d}d`;
  return new Date(ms).toLocaleDateString("zh-CN", { month: "numeric", day: "numeric" });
}
