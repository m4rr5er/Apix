/**
 * Semantic tool phrasing — ported from v1's timeline/toolPhrase.ts (ZCode-style
 * quiet process rows). Pure functions, no dependencies.
 *
 * The collapsed tool row reads 「verb + mono object」 — "读取 foo.ts" instead of
 * the raw tool name — so the process layer scans as a work narrative, not a
 * machine log. The raw tool name retreats to the row tooltip.
 */

function filename(path: string): string {
  return path.split(/[/\\]/).pop() || path;
}

function truncate(text: string, max: number): string {
  return text.length > max ? text.slice(0, max) + "…" : text;
}

function firstString(...values: unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) return value;
    if (Array.isArray(value) && value.length > 0 && typeof value[0] === "string") {
      return value[0];
    }
  }
  return undefined;
}

function pickPath(input: Record<string, unknown>): string | undefined {
  return firstString(input.file_path, input.filePath, input.path, input.file, input.target, input.destination, input.dest_path);
}

export interface ToolPhrase {
  /** Human verb (「读取」「执行」…) — row main label, UI font */
  verb: string;
  /** Target object (filename/command/URL…) — mono chip preview, truncated */
  object?: string;
}


/** Keyword → zh verb dictionary for host MCP tools (cua_*, browser_*) and common
 *  third-party extension tools. Order-sensitive: more specific keys first. */
const KEYWORD_PHRASES: ReadonlyArray<readonly [keyword: string, verb: string]> = [
  ["click", "点击"],
  ["press_key", "按键"],
  ["type", "输入"],
  ["navigate", "打开页面"],
  ["goto", "跳转"],
  ["screenshot", "截图"],
  ["capture", "截屏"],
  ["snapshot", "获取快照"],
  ["scroll", "滚动"],
  ["wait", "等待"],
  ["list_windows", "列出窗口"],
  ["state", "读取状态"],
  ["subagent_result", "领取子代理结果"],
  ["agent", "派出子代理"],
  ["git", "Git 操作"],
];

/** Compose the semantic phrase for a tool call. Built-in tools get zh verb-object
 *  phrasing; keyword dictionary covers MCP/extension tools; fallback is the raw
 *  tool name plus its most readable argument. */
export function getToolPhrase(toolName: string, input: Record<string, unknown> = {}, tr: (s: string) => string = (s) => s): ToolPhrase {
  const phraseFor = (verb: string, object: string | undefined) => ({ verb: tr(verb), object });
  const key = toolName.toLowerCase();
  const path = pickPath(input);
  const file = path ? filename(path) : undefined;

  if (key === "read") {
    if (!file) return phraseFor("读取文件", undefined);
    const offset = firstString(input.offset, input.start_line);
    const range = offset === undefined ? "" : tr("行起") === "行起" ? `（${offset} 行起）` : ` (${tr("行起")} ${offset})`;
    return phraseFor("读取", `${file}${range}`);
  }
  if (key === "edit" || key === "multi_edit") {
    return file ? phraseFor("编辑", file) : phraseFor("编辑文件", undefined);
  }
  if (key === "write" || key === "create") {
    return file ? phraseFor("写入", file) : phraseFor("写入文件", undefined);
  }
  if (key === "bash" || key === "shell" || key === "run") {
    return phraseFor("执行", firstString(input.command, input.cmd));
  }
  if (key === "grep" || key === "search") {
    return phraseFor("搜索", firstString(input.pattern, input.query, input.q));
  }
  if (key === "glob" || key === "find") {
    return phraseFor("查找", firstString(input.pattern, input.glob, input.query));
  }
  if (key === "ls" || key === "list") {
    return phraseFor("列目录", path);
  }
  if (key === "fetch" || key === "fetch_content" || key === "web_search" || key === "url" || key === "http" || key.includes("fetch")) {
    return phraseFor("获取", firstString(input.url, input.urls, input.query));
  }
  if (key === "todo" || key === "todolist" || key === "task") {
    return phraseFor("待办", firstString(input.action, input.text));
  }
  if (key === "image" || key === "vision" || key.includes("image")) {
    return phraseFor("查看图片", file);
  }

  for (const [keyword, verb] of KEYWORD_PHRASES) {
    if (key.includes(keyword)) {
      const param = firstString(input.text, input.url, input.query, input.prompt, input.selector, input.target, input.path, input.file_path, input.filePath, input.command, input.pattern);
      return phraseFor(verb, param ? truncate(String(param), 60) : undefined);
    }
  }

  const paramSummary = firstString(input.command, input.cmd, input.pattern, input.query, input.url, input.file_path, input.filePath, input.path);
  return phraseFor(toolName || "工具", paramSummary ? truncate(String(paramSummary), 60) : undefined);
}
