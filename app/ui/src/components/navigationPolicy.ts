import type { Project } from "../bridge";
/** Internal company/legacy machinery sessions never belong in the user's session lists. */
export function visibleSessions<T extends { legacy_internal?: boolean }>(sessions: T[]): T[] {
	return sessions.filter((s) => !s.legacy_internal);
}

// Session → workspace ownership: longest normalized path prefix wins.
const normalizePath = (p: string) => p.replace(/\\/g, "/").toLowerCase().replace(/\/+$/, "");

export function ownerProjectId(sessionCwd: string, projects: Project[]): string | null {
  const cwd = normalizePath(sessionCwd);
  if (!cwd) return null;
  let best: { id: string; len: number } | null = null;
  for (const p of projects) {
    const root = normalizePath(p.path);
    if (!root) continue;
    if (cwd === root || cwd.startsWith(root + "/")) {
      if (!best || root.length > best.len) best = { id: p.id, len: root.length };
    }
  }
  return best?.id ?? null;
}

/** Group sessions strictly by matching folder prefix; unmatched sessions never
 *  fall into the default workspace just because a default is configured. */
export function groupSessionsByProject<T extends { id: string; cwd: string; modified_ms: number }>(
  sessions: T[],
  projects: Project[],
): { byProject: Map<string, T[]>; orphans: T[]; hiddenCount: Map<string, number> } {
  const byProject = new Map<string, T[]>();
  const orphans: T[] = [];
  const hiddenCount = new Map<string, number>();
  const archivedIds = new Set(projects.filter((p) => p.archived).map((p) => p.id));
  for (const s of sessions) {
    const owner = ownerProjectId(s.cwd, projects);
    if (!owner) {
      orphans.push(s);
      continue;
    }
    if (archivedIds.has(owner)) {
      hiddenCount.set(owner, (hiddenCount.get(owner) ?? 0) + 1);
      continue;
    }
    const list = byProject.get(owner) ?? [];
    list.push(s);
    byProject.set(owner, list);
  }
  for (const list of byProject.values()) list.sort((a, b) => b.modified_ms - a.modified_ms);
  orphans.sort((a, b) => b.modified_ms - a.modified_ms);
  return { byProject, orphans, hiddenCount };
}
