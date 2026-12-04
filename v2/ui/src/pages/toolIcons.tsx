/**
 * Linear tool icons — consistent 16px stroke set in the lucide visual language.
 * Inline SVGs avoid an icon-library dependency for twelve paths; stroke width
 * and linejoin are uniform so no icon reads heavier than its neighbors.
 */
import type { ReactNode } from "react";

function svg(paths: ReactNode): ReactNode {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {paths}
    </svg>
  );
}

const ICONS = {
  read: svg(
    <>
      <path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z" />
      <path d="M14 2v4a2 2 0 0 0 2 2h4" />
      <path d="M10 9H8" />
      <path d="M16 13H8" />
      <path d="M16 17H8" />
    </>,
  ),
  edit: svg(
    <>
      <path d="M13 4H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-7" />
      <path d="M18.375 2.625a1 1 0 0 1 3 3l-9.013 9.014a2 2 0 0 1-.853.505l-2.873.84a.5.5 0 0 1-.62-.62l.84-2.873a2 2 0 0 1 .506-.852z" />
    </>,
  ),
  terminal: svg(
    <>
      <path d="m4 17 6-6-6-6" />
      <path d="M12 19h8" />
    </>,
  ),
  search: svg(
    <>
      <circle cx="11" cy="11" r="8" />
      <path d="m21 21-4.3-4.3" />
    </>,
  ),
  folder: svg(
    <>
      <path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z" />
    </>,
  ),
  globe: svg(
    <>
      <circle cx="12" cy="12" r="10" />
      <path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20" />
      <path d="M2 12h20" />
    </>,
  ),
  check: svg(<path d="M20 6 9 17l-5-5" />),
  agent: svg(
    <>
      <rect x="16" y="16" width="6" height="6" rx="1" />
      <rect x="2" y="16" width="6" height="6" rx="1" />
      <rect x="9" y="2" width="6" height="6" rx="1" />
      <path d="M5 16v-3a1 1 0 0 1 1-1h12a1 1 0 0 1 1 1v3" />
      <path d="M12 12V8" />
    </>,
  ),
  brain: svg(
    <>
      <path d="M12 5a3 3 0 1 0-5.997.125 4 4 0 0 0-2.526 5.77 4 4 0 0 0 .556 6.588A4 4 0 1 0 12 18Z" />
      <path d="M12 5a3 3 0 1 1 5.997.125 4 4 0 0 1 2.526 5.77 4 4 0 0 1-.556 6.588A4 4 0 1 1 12 18Z" />
      <path d="M12 5v13" />
    </>,
  ),
  wrench: svg(
    <path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z" />,
  ),
};

/** Pick the tool icon by name semantics — same mapping as v1's toolIcon. */
export function toolIcon(toolName: string): ReactNode {
  const key = toolName.toLowerCase();
  if (key.includes("read") || key.includes("view")) return ICONS.read;
  if (key.includes("write") || key.includes("edit") || key.includes("apply_patch") || key.includes("patch")) return ICONS.edit;
  if (key.includes("bash") || key.includes("shell") || key.includes("terminal") || key.includes("powershell") || key.includes("cmd")) return ICONS.terminal;
  if (key.includes("grep") || key.includes("search")) return ICONS.search;
  if (key.includes("glob") || key.includes("list") || key.includes("ls") || key.includes("find")) return ICONS.folder;
  if (key.includes("task") || key.includes("subagent") || key.includes("agent")) return ICONS.agent;
  if (key.includes("web") || key.includes("fetch") || key.includes("http")) return ICONS.globe;
  if (key.includes("todo")) return ICONS.check;
  return ICONS.wrench;
}

/** Skill loads read as brain — the model pulling a SKILL.md is cognition, not file IO. */
export function skillIcon(): ReactNode {
  return ICONS.brain;
}
