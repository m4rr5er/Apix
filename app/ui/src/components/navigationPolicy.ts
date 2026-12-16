import type { PageId } from "../atoms";
import type { Project, ScannedSession } from "../bridge";

/** Internal company/legacy machinery sessions never belong in the user's session lists. */
export function visibleSessions<T extends { legacy_internal?: boolean }>(sessions: T[]): T[] {
	return sessions.filter((s) => !s.legacy_internal);
}

// Session → workspace ownership: longest normalized path prefix wins.
const normalizePath = (p: string) => p.replace(/\\/g, "/").toLowerCase().replace(/\/+$/, "");

export function ownerProjectId(sessionCwd: string, projects: Project[]): string | null {
  const cwd = normalizePath(sessionCwd);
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


/** Match the project tree, not the selected sidebar segment. Switching views never closes sessions. */
export function showProjectTabs(
  page: PageId,
  session: Pick<ScannedSession, "cwd"> | null,
  projects: Project[],
  defaultId?: string | null,
  overlay = false,
) {
  if (page !== "sessions" || overlay || !session) return false;
  const owner = ownerProjectId(session.cwd, projects) ?? defaultId ?? "builtin-chat";
  return projects.some((p) => p.id === owner && !p.archived);
}
