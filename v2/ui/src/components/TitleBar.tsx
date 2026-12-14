// TitleBar — frameless window chrome replacement. The native white strip read
// cheap against the dark instrument panel; this one is 32px of pure drag surface
// with linear window controls, double-click to maximize/restore like the native strip.
import { useEffect, useState, type ReactNode } from "react";
import { useAtom } from "jotai";
import { sidebarCollapsedAtom } from "../atoms";
import { getCurrentWindow } from "@tauri-apps/api/window";

const win = getCurrentWindow();

export function TitleBar({ children, notebook = false, trailing }: { children?: ReactNode; notebook?: boolean; trailing?: ReactNode }) {
  const [maximized, setMaximized] = useState(false);
  const [collapsed, setCollapsed] = useAtom(sidebarCollapsedAtom);

  // Ctrl+B — the muscle-memory sidebar toggle (VSCode discipline)
  useEffect(() => {
    if (notebook) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "b") {
        e.preventDefault();
        setCollapsed(!collapsed);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [collapsed, setCollapsed, notebook]);

  useEffect(() => {
    void win.isMaximized().then(setMaximized).catch(() => {});
    const unlisten = win.listen("tauri://resize", () => {
      void win.isMaximized().then(setMaximized).catch(() => {});
    });
    return () => {
      void unlisten.then((fn) => fn()).catch(() => {});
    };
  }, []);

  return (
    <div className="titlebar">
      <div
        className="titlebar-drag titlebar-drag-lead"
        data-tauri-drag-region
        onDoubleClick={() => void win.toggleMaximize().catch(() => {})}
      />
      {!notebook && <button
        className="titlebar-btn titlebar-sidebar-toggle"
        data-tip={collapsed ? "展开侧栏 (Ctrl+B)" : "收起侧栏 (Ctrl+B)"}
        aria-label="切换侧栏"
        onClick={() => setCollapsed(!collapsed)}
      >
        <svg width="17" height="17" viewBox="0 -960 960 960" fill="currentColor" aria-hidden>
          {/* Material Symbols left_panel_close / left_panel_open — the glyph
              always shows what the click will DO, not the current state */}
          <path d={collapsed
            ? "M500-640v320l160-160-160-160ZM200-120q-33 0-56.5-23.5T120-200v-560q0-33 23.5-56.5T200-840h560q33 0 56.5 23.5T840-760v560q0 33-23.5 56.5T760-120H200Zm120-80v-560H200v560h120Zm80 0h360v-560H400v560Zm-80 0H200h120Z"
            : "M660-320v-320L500-480l160 160ZM200-120q-33 0-56.5-23.5T120-200v-560q0-33 23.5-56.5T200-840h560q33 0 56.5 23.5T840-760v560q0 33-23.5 56.5T760-120H200Zm120-80v-560H200v560h120Zm80 0h360v-560H400v560Zm-80 0H200h120Z"} />
        </svg>
      </button>}
      <div hidden={notebook} id="room-title-slot" className="workbench-scope" />
      {children}
      <div
        className="titlebar-drag titlebar-drag-fill"
        data-tauri-drag-region
        onDoubleClick={() => void win.toggleMaximize().catch(() => {})}
      />
      {trailing}
      <div className="titlebar-controls">
        <button className="titlebar-btn" data-tip="最小化" onClick={() => void win.minimize().catch(() => {})}>
          <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden>
            <path d="M2 6h8" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
          </svg>
        </button>
        <button
          className="titlebar-btn"
          data-tip={maximized ? "还原" : "最大化"}
          onClick={() => void win.toggleMaximize().catch(() => {})}
        >
          <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden>
            {maximized ? (
              <g stroke="currentColor" strokeWidth="1.2" fill="none">
                <rect x="2" y="4" width="6" height="6" rx="0.5" />
                <path d="M4 4V2h6v6h-2" />
              </g>
            ) : (
              <rect x="2" y="2" width="8" height="8" rx="0.5" stroke="currentColor" strokeWidth="1.2" fill="none" />
            )}
          </svg>
        </button>
        <button className="titlebar-btn titlebar-close" data-tip="关闭" onClick={() => void win.close().catch(() => {})}>
          <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden>
            <path d="M2.5 2.5l7 7M9.5 2.5l-7 7" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
          </svg>
        </button>
      </div>
    </div>
  );
}
