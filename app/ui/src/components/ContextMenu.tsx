import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { MIcon } from "./MIcon";

/// Universal right-click menu primitive — one anatomy for every surface:
/// token-driven (zero hardcoded colors, both themes free), viewport-clamped,
/// dismissed by click-outside / Escape / scroll / resize. Danger items sit
/// behind a divider and paint in the danger hue on hover only — destructive
/// emphasis belongs to the committed act, not the resting list.

export interface MenuItem {
  label?: string;
  icon?: string;
  danger?: boolean;
  divider?: boolean;
  disabled?: boolean;
  hint?: string;
  action?: () => void;
  /// escape hatch for non-text rows (color swatch strips etc.) — rendered
  /// inert inside the menu column, click discipline belongs to the node
  custom?: React.ReactNode;
}

interface Props {
  x: number;
  y: number;
  items: MenuItem[];
  onClose: () => void;
}

const MENU_WIDTH = 188;

// open-menu counter for scroll-pinned surfaces: a live timeline keeps
// auto-scrolling during streaming, and those programmatic scrolls must not
// dismiss a menu the operator is actively using. pinning pauses instead —
// user-initiated scrolls still close the menu through the listener below.
let openMenus = 0;
export function anyContextMenuOpen(): boolean {
  return openMenus > 0;
}

export function ContextMenu({ x, y, items, onClose }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);

  useEffect(() => {
    openMenus += 1;
    return () => {
      openMenus -= 1;
    };
  }, []);

  // viewport clamping — measure after first paint, then pin. menus open
  // downward-right of the cursor unless that would clip, flipping as needed
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    let left = x;
    let top = y;
    if (left + rect.width > vw - 8) left = Math.max(8, vw - rect.width - 8);
    if (top + rect.height > vh - 8) top = Math.max(8, vh - rect.height - 8);
    setPos({ left, top });
  }, [x, y]);

  useEffect(() => {
    const dismiss = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    const onScroll = () => onClose();
    window.addEventListener("mousedown", dismiss, true);
    window.addEventListener("keydown", onKey);
    window.addEventListener("blur", onClose);
    window.addEventListener("resize", onClose);
    document.addEventListener("scroll", onScroll, true);
    return () => {
      window.removeEventListener("mousedown", dismiss, true);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("blur", onClose);
      window.removeEventListener("resize", onClose);
      document.removeEventListener("scroll", onScroll, true);
    };
  }, [onClose]);

  return createPortal(
    <div
      ref={ref}
      className="ctx-menu"
      role="menu"
      style={{
        left: pos?.left ?? x,
        top: pos?.top ?? y,
        visibility: pos ? "visible" : "hidden",
        minWidth: MENU_WIDTH,
      }}
      onContextMenu={(e) => e.preventDefault()}
    >
      {items.map((item, i) =>
        item.custom ? (
          <div key={i} className="ctx-menu-custom">{item.custom}</div>
        ) : item.divider ? (
          <div key={i} className="ctx-menu-divider" aria-hidden />
        ) : (
          <button
            key={i}
            role="menuitem"
            className={`ctx-menu-item${item.danger ? " is-danger" : ""}`}
            disabled={item.disabled}
            onClick={(e) => {
              e.stopPropagation();
              item.action?.();
              onClose();
            }}
          >
            {item.icon && <MIcon name={item.icon} size={15} />}
            <span className="ctx-menu-label">{item.label}</span>
            {item.hint && <span className="ctx-menu-hint">{item.hint}</span>}
          </button>
        ),
      )}
    </div>,
    document.body,
  );
}

/// convenience state hook — one-liner wiring per surface:
/// const [menu, openMenu] = useContextMenuState();
/// onContextMenu={(e) => openMenu(e, items)} … {menu && <ContextMenu {...menu} />}
export function useContextMenuState(): [
  { x: number; y: number; items: MenuItem[]; onClose: () => void } | null,
  (e: React.MouseEvent, items: MenuItem[]) => void,
] {
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null);
  // stable identity: consumers pass this into useMemo dependency arrays
  // (streamdown component maps, memoized rows) — a fresh closure per render
  // would cascade-invalidate every memo downstream for zero reason
  const open = useCallback((e: React.MouseEvent, items: MenuItem[]) => {
    e.preventDefault();
    e.stopPropagation();
    setMenu({ x: e.clientX, y: e.clientY, items });
  }, []);
  return [menu ? { ...menu, onClose: () => setMenu(null) } : null, open];
}
