import type { TimelineEntry } from "../atoms";

export interface FileChange {
  path: string;
  name: string;
  add: number;
  del: number;
}

function lineCount(value: unknown): number {
  if (typeof value !== "string" || value.length === 0) return 0;
  return value.replace(/\n$/, "").split("\n").length;
}

function baseName(path: string): string {
  const segs = path.split(/[\\/]/).filter(Boolean);
  return segs[segs.length - 1] ?? path;
}

function readPath(args: Record<string, unknown> | undefined): string {
  if (!args) return "";
  for (const key of ["path", "filePath", "file_path", "file"]) {
    const v = args[key];
    if (typeof v === "string" && v.trim()) return v;
  }
  return "";
}

function applyTool(acc: Map<string, FileChange>, tool: NonNullable<TimelineEntry["tool"]>) {
  const name = tool.name.toLowerCase();
  if (!["write", "edit", "create", "apply_patch", "str_replace"].some((x) => name.includes(x))) return;
  const path = readPath(tool.args);
  if (!path) return;
  const cur = acc.get(path) ?? { path, name: baseName(path), add: 0, del: 0 };
  if (name.includes("write") || name.includes("create")) {
    cur.add += lineCount(tool.args?.content);
  } else if (Array.isArray(tool.args?.edits)) {
    for (const item of tool.args.edits) {
      if (!item || typeof item !== "object") continue;
      const e = item as Record<string, unknown>;
      cur.del += lineCount(e.oldText ?? e.old_string ?? e.old);
      cur.add += lineCount(e.newText ?? e.new_string ?? e.new);
    }
  } else {
    cur.del += lineCount(tool.args?.oldText ?? tool.args?.old_string ?? tool.args?.old);
    cur.add += lineCount(tool.args?.newText ?? tool.args?.new_string ?? tool.args?.new);
    if (cur.add === 0 && cur.del === 0) cur.add += lineCount(tool.args?.content);
  }
  acc.set(path, cur);
}

/**
 * Collect the files written/edited in each settled turn, keyed by the turn's
 * final assistant entry key. Used by the reply-end file change summary card.
 */
export function buildTurnFileChanges(entries: TimelineEntry[]): Map<number, FileChange[]> {
  const out = new Map<number, FileChange[]>();
  const turns: TimelineEntry[][] = [];
  let cur: TimelineEntry[] = [];
  for (const e of entries) {
    if (e.role === "user") {
      if (cur.length) turns.push(cur);
      cur = [];
    } else {
      cur.push(e);
    }
  }
  if (cur.length) turns.push(cur);
  for (const turn of turns) {
    const files = new Map<string, FileChange>();
    let finalKey: number | null = null;
    for (const e of turn) {
      if (e.role === "tool" && e.tool) applyTool(files, e.tool);
      if (e.role === "assistant" && !e.streaming) finalKey = e.key;
    }
    if (finalKey !== null && files.size > 0) out.set(finalKey, [...files.values()]);
  }
  return out;
}
