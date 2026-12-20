import { useEffect, useMemo, useRef } from "react";

// Thinking Orb — a small dot-matrix sphere that visualizes the agent's live
// state. Ported from the approved streaming demo; each state changes the scan
// pattern and rotation rhythm rather than using a generic spinner.
export type OrbState = "base" | "working" | "reasoning" | "searching" | "compacting" | "retrying" | "waiting";

type Point = [number, number, number];

const DURATIONS: Record<OrbState, number> = {
  base: 6500,
  working: 3000,
  reasoning: 6500,
  searching: 13000,
  retrying: 5600,
  compacting: 10000,
  waiting: 13000,
};

function makePoints(n: number): Point[] {
  const pts: Point[] = [];
  const golden = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < n; i++) {
    const y = 1 - (2 * (i + 0.5)) / n;
    const r = Math.sqrt(Math.max(0, 1 - y * y));
    const a = i * golden;
    pts.push([Math.cos(a) * r, y, Math.sin(a) * r]);
  }
  return pts;
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const easeOut = (x: number) => 1 - Math.pow(1 - x, 3);

export function ThinkingOrb({ state = "base", size = 22, className }: { state?: OrbState; size?: number; className?: string }) {
  const count = Math.max(12, Math.round(size * (state === "base" ? 3.2 : 4.0) * 1.15));
  const points = useMemo(() => makePoints(count), [count]);
  const dotsRef = useRef<Array<SVGCircleElement | null>>([]);

  useEffect(() => {
    const reduced = typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let raf = 0;
    let last: number | undefined;
    let t = 420 + Math.random() * 600;

    const draw = () => {
      const dots = dotsRef.current;
      const tilt = (20 * Math.PI) / 180;
      const sinT = Math.sin(tilt);
      const cosT = Math.cos(tilt);
      const duration = DURATIONS[state] || 6500;
      let yaw: number;
      if (state === "retrying") yaw = ((t % 1500) / 1500) * Math.PI * 2 * 2.1;
      else if (state === "compacting") yaw = (t / 7000) * Math.PI * 2;
      else yaw = ((t % duration) / duration) * Math.PI * 2;
      const sinY = Math.sin(yaw);
      const cosY = Math.cos(yaw);
      const center = size / 2;
      const scaleR = Math.pow(size / 64, 0.6) * 0.72 * 1.15;
      const tMod = t % 1700;
      const workScan = 1.3 - 2.6 * easeOut(clamp(tMod / 1200, 0, 1));
      const beamAng = ((t % 2500) / 2500) * Math.PI * 2;
      const squeeze = (t % 2800) / 2800;
      const squeezeAt = -1.15 + 2.3 * Math.min(1, squeeze / 0.7);
      const squeezeHold = squeeze < 0.7 ? 1 : Math.pow(1 - (squeeze - 0.7) / 0.3, 2);
      const dirs = state === "reasoning" ? [
        [Math.sin(t / 1700), 0.35, Math.cos(t / 1700)],
        [-Math.sin(t / 1700 + 0.8), 0.35, -Math.cos(t / 1700 + 0.8)],
      ] as const : null;

      for (let i = 0; i < points.length; i++) {
        const dot = dots[i];
        if (!dot) continue;
        const [x, y, z] = points[i];
        const rx = x * cosY + z * sinY;
        const rz = -x * sinY + z * cosY;
        let X = rx;
        const Y = y * cosT - rz * sinT;
        const Z = y * sinT + rz * cosT;
        const depth = (Z + 1) / 2;
        let radius = (0.48 + 1.35 * depth) * scaleR;
        let alpha = Math.max(0, (depth - 0.26) / 0.74);

        if (state === "working") {
          const u = X * -0.171 + Y * 0.925 + Z * 0.337;
          let g = 0;
          if (tMod < 1200) g = Math.exp(-Math.pow((u - workScan) / 0.19, 2));
          const trail = clamp((u - workScan) / 0.2, 0, 1) * (tMod < 1200 ? 1 : 1 - clamp((tMod - 1200) / 450, 0, 1));
          alpha = alpha * (0.72 - 0.18 * trail) + g * 0.5;
          radius *= 1 + 0.45 * g;
        } else if (state === "reasoning" && dirs) {
          const l1 = Math.max(0, X * dirs[0][0] + Y * dirs[0][1] + Z * dirs[0][2]);
          const l2 = Math.max(0, X * dirs[1][0] + Y * dirs[1][1] + Z * dirs[1][2]);
          const g = Math.pow(l1, 4) + Math.pow(l2, 4);
          alpha = alpha * 0.58 + g * 0.55;
          radius *= 1 + 0.55 * Math.min(1, g);
        } else if (state === "searching") {
          const cy = Math.cos(beamAng);
          const sy = Math.sin(beamAng);
          const ang = Math.abs(Math.atan2(X - cy * 0.35, Z - sy * 0.35));
          const g = Math.exp(-Math.pow(ang / 0.42, 2)) * (0.35 + 0.65 * depth);
          alpha = alpha * 0.55 + g * 0.6;
          radius *= 1 + 0.55 * g;
        } else if (state === "compacting") {
          const g = Math.exp(-Math.pow((X - squeezeAt) / 0.26, 2)) * squeezeHold;
          X *= 1 - 0.2 * g;
          radius *= 1 - 0.25 * g + 0.55 * g;
          alpha = alpha * 0.7 + g * 0.5;
        } else if (state === "retrying") {
          const pulse = 0.5 + 0.5 * Math.sin((t / 1400) * Math.PI * 2);
          alpha *= 0.7 + 0.4 * pulse;
          radius *= 1 + 0.35 * pulse;
        } else if (state === "waiting") {
          const lat = Math.asin(clamp(y, -1, 1));
          const head = (70 * Math.PI / 180) * (1 - 2 * ((t % 6000) / 6000));
          const g = Math.exp(-Math.pow((lat - head) / 0.32, 2));
          alpha = alpha * 0.55 + g * 0.55;
          radius *= 1 + 0.35 * g;
        }
        if (alpha < 0.015) {
          if (dot.dataset.vis !== "0") {
            dot.setAttribute("fill-opacity", "0");
            dot.dataset.vis = "0";
          }
          continue;
        }
        dot.dataset.vis = "1";
        dot.setAttribute("cx", (center + X * center * 0.82).toFixed(2));
        dot.setAttribute("cy", (center - Y * center * 0.82).toFixed(2));
        dot.setAttribute("r", Math.max(0.42, radius).toFixed(2));
        dot.setAttribute("fill-opacity", clamp(alpha, 0, 1).toFixed(2));
      }
    };

    if (reduced) {
      draw();
      return;
    }
    const frame = (now: number) => {
      if (last === undefined) last = now;
      const dt = Math.min(50, now - last);
      last = now;
      t += dt;
      draw();
      raf = requestAnimationFrame(frame);
    };
    draw();
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, [points, size, state]);

  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} fill="currentColor" aria-hidden="true" className={className}>
      {points.map((_, i) => (
        <circle key={i} ref={(el) => { dotsRef.current[i] = el; }} fill="currentColor" fillOpacity="0" r="0.5" data-vis="0" />
      ))}
    </svg>
  );
}
