// FileChip — a file path rendered as a tactile object, not dead text.
// left-click reveals the file in the system file manager; right-click opens a
// menu with the type's default launcher. long-form deliverables land on disk
// and the chat carries these chips as the affordance to reach them.
import { bridge } from "../bridge";

/// windows absolute (C:/ or C:\) or unix absolute (/…) — conservative: the
/// text must look like a path, never a sentence
const WIN_ABS = /^[a-zA-Z]:[\\/]/;
const UNIX_ABS = /^\/(?!\/)/;

/// the gateway scheme: markdown pipelines wage war on bare drive letters —
/// rehype-sanitize strips the `c:` protocol as an unknown scheme, and once the
/// href is gone the hardening layer indicts the anchor. `https://local-file/`
/// is invincible by construction (https passes every sanitizer) and trivially
/// reversible back into the real path at render time
const GATEWAY = "https://local-file/";

export function filePathToGatewayLink(path: string): string {
  return GATEWAY + path;
}

/// interpret a markdown link href as a local file path — or null when the
/// link is an ordinary web/anchor link and must render as one
export function linkAsFilePath(href: string | undefined): string | null {
  if (!href) return null;
  if (href.startsWith(GATEWAY)) {
    const rest = href.slice(GATEWAY.length);
    try {
      return decodeURIComponent(rest);
    } catch {
      return rest;
    }
  }
  if (href.startsWith("file:///")) return decodeURIComponent(href.slice("file://".length));
  if (WIN_ABS.test(href) || UNIX_ABS.test(href)) return href;
  return null;
}

/// inline-code path detection is stricter than link detection: bare inline
/// code is usually NOT a path, so demand an absolute root AND a file
/// extension — `C:/x/y.md` yes, `npm run dev` obviously never matches
const PATH_LIKE = /^([a-zA-Z]:[\\/]|\/)[^\s<>|*?"`]*\.\w{1,10}$/;
export function textAsFilePath(text: string): string | null {
  const t = text.trim();
  if (t.length < 5 || t.length > 260) return null;
  return PATH_LIKE.test(t) ? t : null;
}

/// basename for the chip label — paths are noise, the name is the object
export function fileBaseName(p: string): string {
  const parts = p.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? p;
}

export function FileChip({
  path,
  label,
  onMenu,
}: {
  path: string;
  label: string;
  onMenu: (e: React.MouseEvent, path: string) => void;
}) {
  return (
    <a
      className="file-chip"
      data-tip={`${path}\n点击在文件管理器中定位 · 右键更多操作`}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        void bridge.revealPath(path).catch(() => {});
      }}
      onContextMenu={(e) => {
        e.stopPropagation();
        onMenu(e, path);
      }}
    >
      <svg className="file-chip-icon" width="11" height="11" viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path
          d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8l-5-5z"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinejoin="round"
        />
        <path d="M14 3v5h5" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" />
      </svg>
      <span className="file-chip-name">{label}</span>
    </a>
  );
}

/// the right-click menu items for a file chip — default launcher first,
/// reveal second (it is already the click action), path copy last
export function fileChipMenuItems(path: string, tr: (s: string) => string = (s) => s): { label: string; action: () => void }[] {
  return [
    { label: tr("用默认程序打开"), action: () => void bridge.openPath(path).catch(() => {}) },
    { label: tr("在文件管理器中显示"), action: () => void bridge.revealPath(path).catch(() => {}) },
    { label: tr("复制路径"), action: () => void navigator.clipboard.writeText(path) },
  ];
}
