// LiquidThemeToggle — Bencho liq-toggle ported into Apix's sidebar footer.
// The droplet is one body: it stretches with travel velocity and springs
// back when released. Geometry is scaled from the source block's 92×46
// track to 50×25 so the sidebar footer keeps its original footprint.
import { useEffect, useLayoutEffect, useRef, type CSSProperties, type PointerEvent as ReactPointerEvent } from "react";

const TRACK_W = 50;
const THUMB = 19;
const PAD = 3;
const SHUT_X = PAD;
const OPEN_X = TRACK_W - THUMB - PAD;
const MID_X = (SHUT_X + OPEN_X) / 2;

interface Props {
  on: boolean;
  onChange: (light: boolean) => void;
  label: string;
  tip: string;
}

interface Grip {
  id: number;
  grab: number | null;
  moved: boolean;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

export function LiquidThemeToggle({ on, onChange, label, tip }: Props) {
  const btnRef = useRef<HTMLButtonElement | null>(null);
  const thumbRef = useRef<HTMLSpanElement | null>(null);
  const onRef = useRef(on);
  onRef.current = on;
  const changeRef = useRef(onChange);
  changeRef.current = onChange;
  const state = useRef({
    x: on ? OPEN_X : SHUT_X,
    vx: 0,
    target: on ? OPEN_X : SHUT_X,
    held: false,
    hot: false,
    swell: 1,
    grab: null as Grip | null,
    raf: 0,
    last: 0,
  });

  const render = () => {
    const el = thumbRef.current;
    if (!el) return;
    const s = state.current;
    const speed = Math.abs(s.vx);
    const len = 1 + Math.min(0.4, speed / 350) * 0.36;
    const wide = len * s.swell;
    const tall = s.swell / len;
    el.style.transform = `translate3d(${s.x.toFixed(2)}px,0,0) scale(${wide.toFixed(3)},${tall.toFixed(3)})`;
  };

  const step = (now: number) => {
    const s = state.current;
    if (!s.last) s.last = now;
    const dt = Math.min(0.032, Math.max(0.001, (now - s.last) / 1000));
    s.last = now;
    if (!s.held) {
      const k = 170;
      const c = 21.5;
      const m = 0.9;
      const steps = Math.max(1, Math.ceil(dt / 0.012));
      const h = dt / steps;
      for (let i = 0; i < steps; i++) {
        const a = (k * (s.target - s.x) - c * s.vx) / m;
        s.vx += a * h;
        s.x += s.vx * h;
      }
      if (Math.abs(s.target - s.x) < 0.01 && Math.abs(s.vx) < 0.05) {
        s.x = s.target;
        s.vx = 0;
      }
    }
    const swellTarget = s.hot ? 1.035 : 1;
    s.swell += (swellTarget - s.swell) * Math.min(1, dt * 18);
    render();
    const settled = !s.held && Math.abs(s.target - s.x) < 0.02 && Math.abs(s.vx) < 0.1 && Math.abs(s.swell - swellTarget) < 0.001;
    if (settled || (s.held && Math.abs(s.swell - swellTarget) < 0.001)) {
      s.raf = 0;
      s.last = 0;
      return;
    }
    s.raf = requestAnimationFrame(step);
  };

  const kick = () => {
    const s = state.current;
    if (!s.raf) {
      s.last = 0;
      s.raf = requestAnimationFrame(step);
    }
  };

  useLayoutEffect(() => {
    render();
  }, []);

  const vtAnimates = () => typeof document !== "undefined" && typeof document.startViewTransition === "function";

  useEffect(() => {
    state.current.target = on ? OPEN_X : SHUT_X;
    // Theme flips use View Transitions: the UA morph glides the captured thumb
    // old→new; the component snaps its live state inside the VT callback so the
    // new snapshot lands at the destination and never jumps at handoff.
    if (vtAnimates()) return;
    kick();
  }, [on]);

  useEffect(() => {
    const snapToDestination = () => {
      const s = state.current;
      const dest = onRef.current ? OPEN_X : SHUT_X;
      s.target = dest;
      s.x = dest;
      s.vx = 0;
      if (s.raf) cancelAnimationFrame(s.raf);
      s.raf = 0;
      s.last = 0;
      render();
    };
    window.addEventListener("apix-theme-vt-swap", snapToDestination);
    return () => window.removeEventListener("apix-theme-vt-swap", snapToDestination);
  }, []);

  useEffect(() => {
    return () => {
      if (state.current.raf) cancelAnimationFrame(state.current.raf);
      state.current.raf = 0;
    };
  }, []);

  const apply = (next: boolean) => {
    onRef.current = next;
    changeRef.current(next);
  };

  const toggle = () => {
    apply(!onRef.current);
    state.current.target = onRef.current ? OPEN_X : SHUT_X;
    if (!vtAnimates()) kick();
  };

  const down = (e: ReactPointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const s = state.current;
    s.held = true;
    s.hot = true;
    s.grab = { id: e.pointerId, grab: null, moved: false };
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* synthetic pointer */ }
    kick();
  };

  const move = (e: ReactPointerEvent<HTMLButtonElement>) => {
    const s = state.current;
    const g = s.grab;
    if (!g || g.id !== e.pointerId) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const at = e.clientX - rect.left;
    if (g.grab === null) g.grab = at - s.x;
    const next = clamp(at - g.grab, SHUT_X, OPEN_X);
    const prev = s.x;
    if (Math.abs(next - s.x) > 0.4) g.moved = true;
    s.x = next;
    s.vx = s.vx * 0.4 + ((next - prev) * 30) * 0.6;
    const past = next > MID_X;
    if (past !== onRef.current) apply(past);
    render();
    kick();
  };

  const release = (e: ReactPointerEvent<HTMLButtonElement>, cancelled: boolean) => {
    const s = state.current;
    const g = s.grab;
    if (!g || g.id !== e.pointerId) return;
    s.grab = null;
    s.held = false;
    try {
      if (e.currentTarget.hasPointerCapture(g.id)) e.currentTarget.releasePointerCapture(g.id);
    } catch { /* already released */ }
    if (!cancelled && !g.moved) apply(!onRef.current);
    s.target = onRef.current ? OPEN_X : SHUT_X;
    if (!vtAnimates()) kick();
  };

  return (
    <button
      ref={btnRef}
      type="button"
      className="theme-switch liq-sw"
      role="switch"
      data-on={on ? "true" : "false"}
      aria-checked={on}
      aria-label={label}
      data-tip={tip}
      style={{ "--liq-thumb": `${THUMB}px` } as CSSProperties}
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={(e) => release(e, false)}
      onPointerCancel={(e) => release(e, true)}
      onPointerEnter={() => { state.current.hot = true; kick(); }}
      onPointerLeave={() => {
        if (!state.current.held) {
          state.current.hot = false;
          kick();
        }
      }}
      onClick={(e) => {
        // Keyboard/assistive click has detail 0; pointer clicks are handled by
        // the pointer gesture so a drag never double-toggles.
        if (e.detail === 0) toggle();
      }}
    >
      <span className="liq-sw-blobs" aria-hidden="true">
        <span ref={thumbRef} className="liq-thumb" />
      </span>
    </button>
  );
}
