/**
 * Minimal line-diff for tool cards — edit/write tools show what actually changed,
 * not a wall of result text. Classic LCS over lines; tool diffs are small (edit
 * hunks, single-file writes) so O(n·m) with a hard cap is correct engineering,
 * not a compromise. Beyond the cap we fall back to replace-all rendering —
 * honest, never wrong.
 */

export interface DiffLine {
  kind: "add" | "del" | "ctx";
  text: string;
}

const CAP = 400; // lines per side — beyond this LCS cost stops being trivial

export function diffLines(oldText: string, newText: string): DiffLine[] {
  const a = oldText.split("\n");
  const b = newText.split("\n");
  if (a.length > CAP || b.length > CAP) {
    return [
      ...a.slice(0, 80).map((text): DiffLine => ({ kind: "del", text })),
      ...(a.length > 80 ? [{ kind: "del", text: `…（旧内容共 ${a.length} 行）` } as DiffLine] : []),
      ...b.slice(0, 160).map((text): DiffLine => ({ kind: "add", text })),
      ...(b.length > 160 ? [{ kind: "add", text: `…（新内容共 ${b.length} 行）` } as DiffLine] : []),
    ];
  }

  // LCS table over line equality
  const m = a.length;
  const n = b.length;
  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }

  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      out.push({ kind: "ctx", text: a[i] });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      out.push({ kind: "del", text: a[i] });
      i++;
    } else {
      out.push({ kind: "add", text: b[j] });
      j++;
    }
  }
  while (i < m) out.push({ kind: "del", text: a[i++] });
  while (j < n) out.push({ kind: "add", text: b[j++] });

  // Collapse long context runs — the diff's job is the change, not the file.
  // Keep 2 lines of context around each change, ellide the rest.
  const KEEP = 2;
  const collapsed: DiffLine[] = [];
  let run: DiffLine[] = [];
  const flush = (atBoundary: "change" | "end") => {
    if (run.length === 0) return;
    if (run.length <= KEEP * 2 + 1) {
      collapsed.push(...run);
    } else if (atBoundary === "end") {
      collapsed.push(...run.slice(0, KEEP), { kind: "ctx", text: "…" });
    } else if (collapsed.length === 0) {
      collapsed.push({ kind: "ctx", text: "…" }, ...run.slice(-KEEP));
    } else {
      collapsed.push(...run.slice(0, KEEP), { kind: "ctx", text: "…" }, ...run.slice(-KEEP));
    }
    run = [];
  };
  for (const line of out) {
    if (line.kind === "ctx") {
      run.push(line);
    } else {
      flush("change");
      collapsed.push(line);
    }
  }
  flush("end");
  return collapsed;
}

/** Extract the diff target from tool args: edit = old→new hunks, write/create =
 *  whole-file addition. Returns null when args can't reconstruct a diff. */
export function toolDiffTarget(name: string, args: Record<string, unknown> | undefined): { path: string; lines: DiffLine[] } | null {
  if (!args) return null;
  const key = name.toLowerCase();
  const path = (args.file_path ?? args.filePath ?? args.path) as string | undefined;

  if (key === "edit" || key === "multi_edit") {
    const oldStr = (args.old_string ?? args.oldString ?? args.old_text ?? args.oldText) as string | undefined;
    const newStr = (args.new_string ?? args.newString ?? args.new_text ?? args.newText) as string | undefined;
    if (typeof oldStr === "string" && typeof newStr === "string") {
      return { path: path ?? "", lines: diffLines(oldStr, newStr) };
    }
    // pi multi-edit shape: edits array of {old_string, new_string}
    const edits = args.edits;
    if (Array.isArray(edits) && edits.length > 0) {
      const lines: DiffLine[] = [];
      for (const e of edits.slice(0, 5)) {
        const o = (e as Record<string, unknown>)?.old_string ?? (e as Record<string, unknown>)?.oldText;
        const nn = (e as Record<string, unknown>)?.new_string ?? (e as Record<string, unknown>)?.newText;
        if (typeof o === "string" && typeof nn === "string") {
          lines.push(...diffLines(o, nn));
        }
      }
      if (lines.length > 0) return { path: path ?? "", lines };
    }
    return null;
  }

  if (key === "write" || key === "create") {
    const content = (args.content ?? args.text) as string | undefined;
    if (typeof content === "string" && content) {
      const raw = content.split("\n");
      const lines = raw.slice(0, 200).map((text): DiffLine => ({ kind: "add", text }));
      if (raw.length > 200) lines.push({ kind: "add", text: `…（共 ${raw.length} 行）` });
      return { path: path ?? "", lines };
    }
  }
  return null;
}
