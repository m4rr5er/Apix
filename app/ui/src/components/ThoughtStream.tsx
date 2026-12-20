import { useEffect, useState, type ReactNode } from "react";
import type { TimelineEntry } from "../atoms";
import { MIcon } from "./MIcon";
import { RunCheck, type RunState } from "./RunCheck";
import { useT } from "../i18n";
import { toolDiffTarget } from "../pages/toolDiff";
import { toolVisual } from "../pages/toolDisplay";

function lineCount(value: unknown): number {
  if (typeof value !== "string" || value.length === 0) return 0;
  return value.replace(/\n$/, "").split("\n").length;
}

function toolStat(tool: NonNullable<TimelineEntry["tool"]>): { add: number; del: number } | null {
  const name = tool.name.toLowerCase();
  if (name.includes("write") || name.includes("create")) {
    return { add: lineCount(tool.args?.content), del: 0 };
  }
  if (name.includes("edit")) {
    if (Array.isArray(tool.args?.edits)) {
      let add = 0;
      let del = 0;
      for (const raw of tool.args.edits) {
        if (!raw || typeof raw !== "object") continue;
        const e = raw as Record<string, unknown>;
        del += lineCount(e.oldText ?? e.old_string ?? e.old);
        add += lineCount(e.newText ?? e.new_string ?? e.new);
      }
      return { add, del };
    }
    return {
      add: lineCount(tool.args?.newText ?? tool.args?.new_string ?? tool.args?.new),
      del: lineCount(tool.args?.oldText ?? tool.args?.old_string ?? tool.args?.old),
    };
  }
  return null;
}

function fmtDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "0.0s";
  return ms < 1000 ? `${Math.round(ms)}ms` : `${(ms / 1000).toFixed(1)}s`;
}

/** Level-2 heading "思考" — collapsed to a single line by default. */
function ThinkingStep({ entry }: { entry: TimelineEntry }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [, setTick] = useState(0);
  const running = entry.streaming === true;
  useEffect(() => {
    if (!running) return;
    const id = window.setInterval(() => setTick((v) => v + 1), 250);
    return () => window.clearInterval(id);
  }, [running]);
  const liveMs = running && entry.thinkStartMs ? Date.now() - entry.thinkStartMs : undefined;
  const meta = running
    ? `${t("正在思考")} ${fmtDuration(liveMs ?? 0)}`
    : entry.thinkMs
      ? fmtDuration(entry.thinkMs)
      : "";
  const preview = entry.text.replace(/\s+/g, " ").trim().slice(0, 240);
  return (
    <div className={`apix-exec-step is-thinking${open ? " is-open" : ""}`}>
      <button type="button" className="apix-exec-h2 apix-think-head" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <span className="apix-exec-chev">
          <MIcon name={open ? "keyboard_double_arrow_down" : "keyboard_arrow_right"} size={15} />
        </span>
        <span className="apix-exec-h2-label">{t("思考")}</span>
        {!open && preview && <span className="apix-think-preview">{preview}</span>}
        {meta && <span className="apix-exec-h2-meta">{meta}</span>}
      </button>
      {open && (
        <div className="apix-think-expanded">
          <div className="apix-exec-body apix-think-body">{entry.text}</div>
          <button type="button" className="apix-think-collapse" onClick={() => setOpen(false)}>
            <MIcon name="expand_less" size={12} />
            <span>{t("收起")}</span>
          </button>
        </div>
      )}
    </div>
  );
}

function ToolCallRow({
  entry,
  renderImage,
}: {
  entry: TimelineEntry;
  renderImage?: (tool: NonNullable<TimelineEntry["tool"]>) => ReactNode;
}) {
  const t = useT();
  const tool = entry.tool;
  const [open, setOpen] = useState(false);
  const [, setTick] = useState(0);
  const running = !!tool?.running;
  useEffect(() => {
    if (!running) return;
    const id = window.setInterval(() => setTick((v) => v + 1), 100);
    return () => window.clearInterval(id);
  }, [running]);
  if (!tool) return null;
  const visual = toolVisual(tool.name);
  const label = tool.name.charAt(0).toUpperCase() + tool.name.slice(1);
  const status: RunState = running ? "running" : tool.is_error ? "error" : "done";
  const ms = running ? (tool.startMs ? Date.now() - tool.startMs : 0) : tool.duration_ms;
  const stat = toolStat(tool);
  const diff = toolDiffTarget(tool.name, tool.args);
  const isShell = ["bash", "shell", "cmd", "powershell", "run", "exec", "execute"].includes(tool.name.toLowerCase());
  const rawCommand = isShell ? (tool.args?.command ?? tool.args?.cmd ?? tool.summary) : (tool.summary || tool.name);
  const fullTip = typeof rawCommand === "string" && rawCommand.trim() ? rawCommand : tool.summary || tool.name;
  return (
    <div className="apix-exec-step is-tool" data-state={status} data-category={visual.category} data-tool={tool.name}>
      <button type="button" className="apix-exec-h2 apix-tool-row" aria-expanded={open} data-tip={fullTip} onClick={() => setOpen((v) => !v)}>
        <span className="apix-exec-chev">
          <MIcon name={open ? "keyboard_double_arrow_down" : "keyboard_arrow_right"} size={15} />
        </span>
        <span className="apix-tool-icon">
          <MIcon name={visual.icon} size={15} />
        </span>
        <span className="apix-tool-name">{label}</span>
        <span className="apix-tool-secondary">{tool.summary}</span>
        <span className="apix-tool-state">
          <RunCheck state={status} size={14} />
        </span>
        {tool.has_image && renderImage ? <span className="apix-tool-image">{renderImage(tool)}</span> : null}
        <span className="apix-tool-time">{ms !== undefined ? fmtDuration(ms) : ""}</span>
        {stat && stat.add > 0 ? (
          <span className="apix-tool-stat">
            <span className="add">+{stat.add}</span>
            {stat.del > 0 ? <span className="del">−{stat.del}</span> : null}
          </span>
        ) : null}
      </button>
      {open && (
        <div className="apix-tool-detail">
          <div className="apix-tool-detail-inner">
            <div className="apix-tool-detail-title">
              <MIcon name={visual.icon} size={14} />
              <span>{label}</span>
              {tool.summary ? (
                <span className="apix-tool-detail-target" title={tool.summary}>
                  {tool.summary}
                </span>
              ) : null}
            </div>
            {diff && (
              <div className="apix-tool-diff">
                {diff.path ? <div className="apix-tool-diff-path">{diff.path}</div> : null}
                <pre className="apix-tool-detail-code">
                  {diff.lines.map((line, i) => (
                    <div key={i} className={`apix-diff-line is-${line.kind}`}>
                      <span className="sig">{line.kind === "add" ? "+" : line.kind === "del" ? "−" : " "}</span>
                      {line.text || " "}
                    </div>
                  ))}
                </pre>
              </div>
            )}
            {tool.result_text ? (
              <pre className={`apix-tool-detail-code${isShell ? " is-terminal" : ""}`}>{tool.result_text}</pre>
            ) : !diff ? (
              <div className="apix-tool-detail-empty">{running ? t("执行中…") : t("（无输出文本）")}</div>
            ) : null}
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * Document outline for one execution process: H1 sits on ProcessGroup, each
 * entry here is an H2 block — 思考 (collapsed one-liner by default), 工具调用
 * (collapsed detail), or 中途回复 (visible body). No box, no tiny pale rows.
 */
export function ThoughtStream({
  entries,
  renderImage,
  renderMarkdown,
}: {
  entries: TimelineEntry[];
  renderImage?: (tool: NonNullable<TimelineEntry["tool"]>) => ReactNode;
  renderMarkdown?: (text: string) => ReactNode;
}) {
  const t = useT();
  const visible = entries.filter((e) => !(e.role === "tool" && e.tool?.name === "todo"));
  const tools = visible.filter((e) => e.role === "tool" && e.tool).length;
  return (
    <div className="apix-thought-stream">
      {visible.map((e) => {
        if (e.role === "thinking") return <ThinkingStep key={e.key} entry={e} />;
        if (e.role === "tool" && e.tool) return <ToolCallRow key={e.key} entry={e} renderImage={renderImage} />;
        if (e.role === "assistant") {
          return (
            <div key={e.key} className="apix-exec-step is-reply">
              <div className="apix-interim-reply tl-markdown">{renderMarkdown ? renderMarkdown(e.text) : e.text}</div>
            </div>
          );
        }
        if (e.role === "error") {
          return (
            <div key={e.key} className="apix-exec-step is-error">
              <div className="apix-exec-h2 apix-exec-h2-static">
                <span className="apix-exec-h2-label">{t("错误")}</span>
              </div>
              <div className="apix-exec-body apix-progress-error">{e.text}</div>
            </div>
          );
        }
        return null;
      })}
      {tools > 0 && (
        <div className="apix-stream-summary">
          <MIcon name="check_circle" size={14} />
          <span>{`${t("已运行")} ${tools} ${t("个工具")}`}</span>
        </div>
      )}
    </div>
  );
}
