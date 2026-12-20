import type { TimelineEntry } from "../atoms";

export type TodoStatus = "pending" | "in_progress" | "completed";

export interface TodoPlanItem {
  id: number;
  text: string;
  status: TodoStatus;
  /** Parent item id for nested subtasks (hierarchical thought chain). */
  parentId?: number;
  /** Depth parsed from indented history text (0 = top-level, 1 = subtask, 2 = grand-subtask). */
  depth?: number;
}

function isStatus(value: unknown): value is TodoStatus {
  return value === "pending" || value === "in_progress" || value === "completed";
}

function parsePlanText(text: string): TodoPlanItem[] {
  const items: TodoPlanItem[] = [];
  const re = /^([ \t]*)\[(pending|in_progress|completed)\]\s+#(\d+):\s*(.*)$/gm;
  const stack: number[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const body = m[4].trim();
    if (!body) continue;
    const indent = m[1].replace(/\t/g, "  ").length;
    const depth = Math.max(0, Math.floor(indent / 2));
    const id = Number(m[3]);
    const parentId = depth > 0 ? stack[depth - 1] : undefined;
    items.push({
      id,
      status: m[2] as TodoStatus,
      text: body,
      depth,
      ...(parentId !== undefined ? { parentId } : {}),
    });
    stack[depth] = id;
    stack.length = depth + 1;
  }
  return items;
}

/** Reconstruct the apix-todo plan state up to an end index in the timeline.
 * History carries the todo tool's result text (full plan snapshot per change);
 * live frames may only have args yet, so the reducer applies args as a fallback.
 */
export function readTodoPlan(entries: TimelineEntry[], endIndex = entries.length): { items: TodoPlanItem[]; touched: boolean } {
  let items: TodoPlanItem[] = [];
  let touched = false;
  for (let i = 0; i < Math.min(endIndex, entries.length); i++) {
    const e = entries[i];
    if (e.role !== "tool" || !e.tool || e.tool.name !== "todo") continue;
    touched = true;
    const result = e.tool.result_text ?? "";
    const parsed = parsePlanText(result);
    if (parsed.length > 0) {
      items = parsed;
      continue;
    }
    if (result.includes("No todos")) {
      items = [];
      continue;
    }
    const args = (e.tool.args ?? {}) as Record<string, unknown>;
    const action = typeof args.action === "string" ? args.action : "";
    if (action === "clear") {
      items = [];
    } else if (action === "replace" && Array.isArray(args.items)) {
      const next: TodoPlanItem[] = [];
      const stack: number[] = [];
      let index = 0;
      for (const raw of args.items) {
        index++;
        if (!raw || typeof raw !== "object") continue;
        const it = raw as Record<string, unknown>;
        const text = typeof it.text === "string" ? it.text.trim() : "";
        if (!text) continue;
        const depth =
          typeof it.depth === "number" && Number.isInteger(it.depth) && it.depth >= 0
            ? Math.min(it.depth, 10)
            : 0;
        const parentId = depth > 0 ? stack[depth - 1] : undefined;
        next.push({
          id: index,
          status: isStatus(it.status) ? it.status : "pending",
          text,
          depth,
          ...(parentId !== undefined ? { parentId } : {}),
        });
        stack[depth] = index;
        stack.length = depth + 1;
      }
      items = next;
    } else if (action === "update" && typeof args.id === "number") {
      items = items.map((it) =>
        it.id !== args.id
          ? it
          : {
              ...it,
              text: typeof args.text === "string" && args.text.trim() ? args.text.trim() : it.text,
              status: isStatus(args.status) ? args.status : it.status,
            },
      );
    } else if (action === "add" && typeof args.text === "string" && args.text.trim()) {
      const nextId = items.reduce((m, it) => Math.max(m, it.id), 0) + 1;
      const parentId =
        typeof args.parentId === "number" && items.some((it) => it.id === args.parentId) ? args.parentId : undefined;
      const parentDepth = parentId !== undefined ? items.find((it) => it.id === parentId)?.depth ?? 0 : -1;
      items = [
        ...items,
        {
          id: nextId,
          status: isStatus(args.status) ? args.status : "pending",
          text: args.text.trim(),
          depth: parentId !== undefined ? parentDepth + 1 : 0,
          ...(parentId !== undefined ? { parentId } : {}),
        },
      ];
    } else if (action === "delete" && typeof args.id === "number") {
      const remove = new Set<number>([args.id]);
      let grew = true;
      while (grew) {
        grew = false;
        for (const it of items) {
          if (it.parentId !== undefined && remove.has(it.parentId) && !remove.has(it.id)) {
            remove.add(it.id);
            grew = true;
          }
        }
      }
      items = items.filter((it) => !remove.has(it.id));
    }
  }
  return { items, touched };
}

/**
 * UI status for one plan node. A parent is effectively completed when all of
 * its children are completed, even if the model forgot to mark the parent
 * itself. This makes the collapsible top-level row turn green with its
 * descendants instead of staying active/pending forever.
 */
export function effectiveTodoStatus(item: TodoPlanItem, all: readonly TodoPlanItem[]): TodoStatus {
	if (item.status === "completed") return "completed";
	const children = all.filter((candidate) => candidate.parentId === item.id);
	if (children.length > 0) {
		const statuses = children.map((child) => effectiveTodoStatus(child, all));
		if (statuses.every((status) => status === "completed")) return "completed";
		if (statuses.some((status) => status === "in_progress")) return "in_progress";
	}
	return item.status;
}

function planSignature(items: readonly TodoPlanItem[]): string {
	return items.map((item) => `${item.depth ?? 0}:${item.text}`).join("\n");
}

/**
 * Plans superseded by a `replace` during the current turn. Status-only
 * replacements (the common "mark every item completed at the end" pattern)
 * keep the same route signature and are not listed as abandoned routes.
 */
export function readAbandonedPlans(
	entries: TimelineEntry[],
	endIndex = entries.length,
	startIndex = 0,
): TodoPlanItem[][] {
	const abandoned: TodoPlanItem[][] = [];
	const seen = new Set<string>();
	for (let i = Math.max(0, startIndex); i < Math.min(endIndex, entries.length); i++) {
		const entry = entries[i];
		if (entry.role !== "tool" || !entry.tool || entry.tool.name !== "todo") continue;
		const args = (entry.tool.args ?? {}) as Record<string, unknown>;
		if (args.action !== "replace" || !Array.isArray(args.items)) continue;
		const identity = entry.tool.id || String(entry.key);
		if (seen.has(identity)) continue;
		seen.add(identity);
		const before = readTodoPlan(entries, i).items;
		const after = readTodoPlan(entries, i + 1).items;
		if (before.length === 0 || after.length === 0) continue;
		if (!before.some((item) => item.status !== "completed")) continue;
		if (planSignature(before) === planSignature(after)) continue;
		abandoned.push(before);
	}
	return abandoned;
}

/** The currently active top-level task and its active child, if any. */
export function activeTodoPath(all: readonly TodoPlanItem[]): { root: TodoPlanItem; active: TodoPlanItem } | undefined {
	// Prefer the currently active subtask over its in-progress parent.
	const active = [...all].reverse().find((item) => item.status === "in_progress");
	if (!active) return undefined;
	const byId = new Map(all.map((item) => [item.id, item]));
	let root = active;
	const seen = new Set<number>();
	while (root.parentId !== undefined && !seen.has(root.id)) {
		seen.add(root.id);
		const parent = byId.get(root.parentId);
		if (!parent) break;
		root = parent;
	}
	return { root, active };
}

/** Split "采集系统基线：磁盘/内存…" into a title and an optional detail line. */
export function splitTodoLabel(text: string): { title: string; detail?: string } {
  const colon = text.search(/[：:]/);
  if (colon >= 2 && colon <= 30) {
    const title = text.slice(0, colon).trim();
    const detail = text.slice(colon + 1).trim();
    if (title && detail) return { title, detail };
  }
  return { title: text };
}
