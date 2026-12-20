import type { TimelineEntry } from "../atoms";
import type { WorkingPhase } from "../components/WorkingIndicator";

/**
 * Derive the live working phase from the actual timeline tail:
 * thinking -> reasoning, write/edit tools -> working, read/search tools ->
 * searching, running shell commands -> searching, errors -> retrying, and a
 * streaming assistant reply -> working. Phrases stay professional and true to
 * the current operation instead of rotating unrelated slogans.
 */
export function deriveWorkingPhase(
  entries: TimelineEntry[],
  opts: { working: boolean; zh: boolean; runStartKey: number | null; compacting?: boolean },
): WorkingPhase | undefined {
  if (!opts.working) return undefined;
  const zh = opts.zh;
  if (opts.compacting) {
    return {
      orb: "compacting",
      phrases: zh ? ["正在自动压缩上下文"] : ["Auto-compacting context"],
    };
  }
  const startKey = opts.runStartKey;
  const live = startKey === null ? entries : entries.filter((e) => e.key >= startKey);
  const last = live[live.length - 1];
  const phase = (orb: WorkingPhase["orb"], zhPhrases: string[], enPhrases: string[]): WorkingPhase => ({
    orb,
    phrases: zh ? zhPhrases : enPhrases,
  });

  if (!last) return phase("reasoning", ["正在理解问题与已有线索", "正在梳理下一步"], ["Understanding the request and context", "Planning the next step"]);

  if (last.role === "thinking" || (last.role === "assistant" && last.streaming && !last.text.trim())) {
    return phase("reasoning", ["正在思考与分析", "正在梳理上下文与方案", "正在核对关键约束"], ["Thinking through the problem", "Reading context and forming a plan", "Checking the key constraints"]);
  }

  if (last.role === "tool" && last.tool) {
    const name = last.tool.name.toLowerCase();
    if (last.tool.is_error) return phase("retrying", ["工具返回错误，正在核对原因", "正在分析失败并准备重试"], ["Tool returned an error, checking why", "Analyzing the failure before retrying"]);
    if (["write", "edit", "apply_patch", "str_replace", "create"].some((n) => name.includes(n))) {
      return phase("working", ["正在写入或修改文件", "正在落实代码修改"], ["Writing or editing files", "Applying the code changes"]);
    }
    if (["read", "grep", "glob", "ls", "find", "search"].some((n) => name.includes(n))) {
      return phase("searching", ["正在检索项目文件", "正在读取相关代码与上下文"], ["Searching project files", "Reading relevant code and context"]);
    }
    if (["bash", "shell", "cmd", "powershell", "run", "exec"].some((n) => name.includes(n))) {
      return phase("searching", ["正在执行命令并核对输出", "正在运行诊断或验证命令"], ["Running a command and checking output", "Running diagnostics or verification"]);
    }
    return phase("working", ["正在运行工具", "正在处理工具结果"], ["Running a tool", "Processing the tool result"]);
  }

  if (last.role === "assistant") {
    return phase("working", ["正在输出最终答复", "正在组织结论与验证建议", "正在核对关键数据与结论"], ["Writing the final answer", "Organizing conclusions and verification steps", "Checking the key figures and conclusions"]);
  }

  if (last.role === "error") {
    return phase("retrying", ["遇到错误，正在核对原因", "正在准备重试"], ["Hit an error, checking the cause", "Preparing to retry"]);
  }

  return phase("reasoning", ["正在理解问题与已有线索", "正在梳理下一步"], ["Understanding the request and context", "Planning the next step"]);
}
