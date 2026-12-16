// TitleBar — frameless window chrome replacement. The native white strip read
// cheap against the dark instrument panel; this one is 32px of pure drag surface
// with linear window controls, double-click to maximize/restore like the native strip.
import { useEffect, useState, type ReactNode } from "react";
import { useAtom } from "jotai";
import {MIcon} from './MIcon';
import {useT} from '../i18n';
import { sidebarCollapsedAtom } from "../atoms";
import { getCurrentWindow } from "@tauri-apps/api/window";

const win = getCurrentWindow();

export function TitleBar({ children, notebook = false, trailing }: { children?: ReactNode; notebook?: boolean; trailing?: ReactNode }) {
  const t=useT();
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
      <div hidden={notebook} id="room-title-slot" className="workbench-scope" />
      {children}
      <div
        className="titlebar-drag titlebar-drag-fill"
        data-tauri-drag-region
        onDoubleClick={() => void win.toggleMaximize().catch(() => {})}
      />
      {!notebook && collapsed && <button
        className="titlebar-btn titlebar-sidebar-toggle"
        data-tip={t('显示左侧栏')+' (Ctrl+B)'} aria-label={t('显示左侧栏')} onClick={()=>setCollapsed(false)}>
        <MIcon name="left_panel_open" size={18}/>
      </button>}
      {trailing}
      <div className="titlebar-controls">
        <button className="titlebar-btn" data-tip={t("最小化")} onClick={() => void win.minimize().catch(() => {})}>
          <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden>
            <path d="M2 6h8" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
          </svg>
        </button>
        <button
          className="titlebar-btn"
          data-tip={maximized ? t("还原") : t("最大化")}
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
        <button className="titlebar-btn titlebar-close" data-tip={t("关闭")} onClick={() => void win.close().catch(() => {})}>
          <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden>
            <path d="M2.5 2.5l7 7M9.5 2.5l-7 7" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
          </svg>
        </button>
      </div>
    </div>
  );
}
