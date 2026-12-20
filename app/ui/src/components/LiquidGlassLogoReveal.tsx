// Liquid-glass logo reveal — WebGL2 shell around the adapted zanwei /
// 21st.dev engine. The canvas paints its own theme backdrop and animates a
// droplet spreading into a glass tile that refracts the supplied Apix wordmark.
import { useEffect, useRef, useState } from "react";
import {
  LIQUID_GLASS_DARK,
  LIQUID_GLASS_LIGHT,
  buildLiquidGlassLogo,
  createLiquidGlassRenderer,
  liquidGlassEndTime,
  liquidGlassFrameAt,
  type LiquidGlassRenderer,
} from "./liquidGlassEngine";

export function LiquidGlassLogoReveal({
  svg,
  mode,
  onDone,
}: {
  svg: string;
  mode: "dark" | "light";
  onDone?: () => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [failed, setFailed] = useState(false);
  const onDoneRef = useRef(onDone);
  onDoneRef.current = onDone;

  useEffect(() => {
    setFailed(false);
    const canvas = canvasRef.current;
    if (!canvas) return;
    const reduced = typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduced) {
      setFailed(true);
      return;
    }
    const params = mode === "dark" ? LIQUID_GLASS_DARK : LIQUID_GLASS_LIGHT;
    let cancelled = false;
    let raf = 0;
    let renderer: LiquidGlassRenderer | null = null;
    let resizeHandler: (() => void) | null = null;

    const boot = async () => {
      try {
        const logo = await buildLiquidGlassLogo(svg);
        if (cancelled) return;
        const created = createLiquidGlassRenderer(canvas);
        if (!created) {
          setFailed(true);
          return;
        }
        renderer = created;
        renderer.setLogo(logo);
      } catch {
        if (!cancelled) setFailed(true);
        return;
      }

      let tilePx = 1;
      let cx = 1;
      let cy = 1;
      const resize = () => {
        if (!canvas) return;
        const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
        const cssW = Math.max(1, canvas.clientWidth);
        const cssH = Math.max(1, canvas.clientHeight);
        const pw = Math.round(cssW * dpr);
        const ph = Math.round(cssH * dpr);
        if (canvas.width !== pw || canvas.height !== ph) {
          canvas.width = pw;
          canvas.height = ph;
        }
        const tileCss = Math.min(params.tileSize, Math.min(cssW, cssH) / 2.35);
        tilePx = tileCss * dpr;
        cx = pw / 2;
        cy = ph / 2;
      };
      resizeHandler = resize;
      resize();
      window.addEventListener("resize", resize);

      const total = liquidGlassEndTime(params);
      const start = performance.now();
      let finished = false;
      const draw = (now: number) => {
        if (cancelled || !renderer) return;
        const t = Math.min(total, Math.max(0, (now - start) / 1000));
        renderer.render(liquidGlassFrameAt(t, params), canvas.width, canvas.height, tilePx, cx, cy);
        if (t >= total) {
          if (!finished) {
            finished = true;
            onDoneRef.current?.();
          }
          return;
        }
        raf = requestAnimationFrame(draw);
      };
      raf = requestAnimationFrame(draw);
    };
    void boot();

    return () => {
      cancelled = true;
      cancelAnimationFrame(raf);
      if (resizeHandler) window.removeEventListener("resize", resizeHandler);
      renderer?.dispose();
    };
  }, [svg, mode]);

  useEffect(() => {
    if (!failed) return;
    const t = window.setTimeout(() => onDoneRef.current?.(), 1200);
    return () => window.clearTimeout(t);
  }, [failed]);

  if (failed) {
    return <div className="splash-fallback-logo" aria-label="Apix" dangerouslySetInnerHTML={{ __html: svg }} />;
  }
  return <canvas ref={canvasRef} className="splash-glass-canvas" aria-label="Apix" />;
}
