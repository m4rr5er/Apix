import { useEffect, useLayoutEffect, useRef, useState } from "react";

/// Global tooltip layer — one fixed-position surface for the whole app.
/// Any element carrying a data-tip attribute gets the styled tooltip on
/// hover; event delegation on document means zero wiring per component.
///
/// Why fixed positioning: CSS-pseudo tooltips are clipped by overflow
/// containers (sidebar trees, scrollable menus) — a viewport-level layer
/// escapes every clipping context. pointer-events:none keeps the layer
/// itself invisible to hit-testing so it never swallows the hover that
/// summoned it.
///
/// Multi-line tips split on \n: first line is the statement, the rest are
/// rendered as dimmed detail lines (paths, timestamps) — the sidebar's
/// three-line session tips stay readable instead of becoming a gray wall.
export function TooltipLayer() {
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  const [text, setText] = useState("");
  const [pos, setPos] = useState<{ x: number; y: number; below: boolean } | null>(null);
  const tipRef = useRef<HTMLDivElement>(null);
  const targetRef = useRef<HTMLElement | null>(null);
  const visibleRef = useRef(false);

  useEffect(() => {
    let timer = 0;

    const clear = () => {
      window.clearTimeout(timer);
      visibleRef.current = false;
      setAnchor(null);
      setPos(null);
    };

    const arm = (el: HTMLElement) => {
      window.clearTimeout(timer);
      // a visible tooltip re-arms fast when sweeping across siblings —
      // the first appearance alone pays the full discovery delay
      const delay = visibleRef.current ? 90 : 400;
      timer = window.setTimeout(() => {
        if (!el.isConnected) return;
        const t = el.getAttribute("data-tip");
        if (!t) return;
        setText(t);
        setAnchor(el.getBoundingClientRect());
        visibleRef.current = true;
      }, delay);
    };

    /// Runtime-generated content (streamdown's copy/download buttons, any
    /// future injected markup) still carries native title attributes — adopt
    /// them on first contact: migrate title -> data-tip before the browser's
    /// own tooltip can fire, so exactly one design language exists app-wide.
    const adopt = (el: HTMLElement): HTMLElement | null => {
      const direct = el.closest?.("[data-tip]") as HTMLElement | null;
      if (direct) return direct;
      const titled = el.closest?.("[title]") as HTMLElement | null;
      if (!titled) return null;
      const t = titled.getAttribute("title");
      if (!t) return null;
      titled.setAttribute("data-tip", t);
      titled.removeAttribute("title");
      return titled;
    };

    const onOver = (e: MouseEvent) => {
      const hit = adopt(e.target as HTMLElement);
      if (!hit || hit === targetRef.current) return;
      targetRef.current = hit;
      arm(hit);
    };

    const onOut = (e: MouseEvent) => {
      const hit = (e.target as HTMLElement).closest?.("[data-tip]") as HTMLElement | null;
      if (!hit) return;
      const to = e.relatedTarget as HTMLElement | null;
      if (to && hit.contains(to)) return;
      if (hit === targetRef.current) {
        targetRef.current = null;
        clear();
      }
    };

    document.addEventListener("mouseover", onOver);
    document.addEventListener("mouseout", onOut);
    // any scroll/mousedown/blur invalidates the anchor geometry or the
    // user's attention — hide rather than trail behind stale coordinates
    document.addEventListener("scroll", clear, true);
    document.addEventListener("mousedown", clear, true);
    window.addEventListener("blur", clear);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("mouseover", onOver);
      document.removeEventListener("mouseout", onOut);
      document.removeEventListener("scroll", clear, true);
      document.removeEventListener("mousedown", clear, true);
      window.removeEventListener("blur", clear);
    };
  }, []);

  /// measure-then-place inside the layout effect: the tooltip's height
  /// decides whether it fits above the anchor, so positioning must wait
  /// for real dimensions — all before paint, no flicker
  useLayoutEffect(() => {
    if (!anchor || !tipRef.current) return;
    const tw = tipRef.current.offsetWidth;
    const th = tipRef.current.offsetHeight;
    const GAP = 8;
    let x = anchor.left + anchor.width / 2 - tw / 2;
    x = Math.max(8, Math.min(x, window.innerWidth - tw - 8));
    let y = anchor.top - th - GAP;
    let below = false;
    if (y < 8) {
      y = anchor.bottom + GAP;
      below = true;
    }
    setPos({ x, y, below });
  }, [anchor, text]);

  if (!anchor || !text) return null;
  const lines = text.split("\n").filter((l) => l.trim().length > 0);
  return (
    <div
      ref={tipRef}
      className={`app-tooltip${pos?.below ? " below" : ""}${pos ? " placed" : ""}`}
      style={pos ? { left: pos.x, top: pos.y } : { left: -9999, top: -9999 }}
      role="tooltip"
    >
      <div className="app-tooltip-title">{lines[0]}</div>
      {lines.slice(1).map((l, i) => (
        <div key={i} className="app-tooltip-detail">{l}</div>
      ))}
    </div>
  );
}
