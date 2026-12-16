import { useEffect, useRef, useState } from "react";
import { useT } from "../i18n";

// zoom is implemented by RESIZING the svg (width/height), never by scaling
// the wrapper with transform: transform-scale composites the layer as a
// scale-1 bitmap and stretches it — the exact blur the user reported. svg is
// vector; re-rendering at larger dimensions rasterizes crisply at any zoom.
// the zoom-to-cursor math is identical either way since tx/ty are screen-px.
// pan/zoom lightbox for rendered diagrams — wheel zooms toward the cursor,
// left-drag pans, double-click zooms in, esc / backdrop click closes.
// the svg is static markup so the whole thing is just transform math on a
// wrapper div; zoom-to-cursor keeps the point under the mouse stationary:
//   tx' = cx - (cx - tx) * (next/scale)
interface Props {
  svg: string;
  onClose: () => void;
  onCopyImage: () => void;
}

interface View {
  scale: number;
  tx: number;
  ty: number;
}

function naturalSize(svg: string): { w: number; h: number } {
  const m = /<svg[^>]*\bwidth="([\d.]+)"[^>]*\bheight="([\d.]+)"/.exec(svg);
  return m ? { w: +m[1], h: +m[2] } : { w: 800, h: 600 };
}

const MIN_SCALE = 0.2;
const MAX_SCALE = 5;

export function DiagramLightbox({ svg, onClose, onCopyImage }: Props) {
  const t = useT();
  const viewportRef = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<View>({ scale: 1, tx: 0, ty: 0 });
  const [dragging, setDragging] = useState(false);
  const dragRef = useRef<{ x: number; y: number } | null>(null);
  const viewRef = useRef(view);
  viewRef.current = view;
  const { w, h } = naturalSize(svg);

  const fit = (): View => {
    const vp = viewportRef.current;
    if (!vp) return { scale: 1, tx: 0, ty: 0 };
    const cw = vp.clientWidth - 48;
    const ch = vp.clientHeight - 48;
    const scale = Math.max(MIN_SCALE, Math.min(cw / w, ch / h, MAX_SCALE));
    return { scale, tx: (vp.clientWidth - w * scale) / 2, ty: (vp.clientHeight - h * scale) / 2 };
  };

  // initial fit once mounted (viewport has real dimensions only then)
  useEffect(() => {
    setView(fit());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // esc closes
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  // wheel zoom must be a native non-passive listener — react attaches wheel
  // passively at the root since v17, so onWheel cannot preventDefault and the
  // page would scroll behind the lightbox
  useEffect(() => {
    const vp = viewportRef.current;
    if (!vp) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = vp.getBoundingClientRect();
      const cx = e.clientX - rect.left;
      const cy = e.clientY - rect.top;
      const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
      setView((v) => {
        const next = Math.max(MIN_SCALE, Math.min(v.scale * factor, MAX_SCALE));
        const ratio = next / v.scale;
        return { scale: next, tx: cx - (cx - v.tx) * ratio, ty: cy - (cy - v.ty) * ratio };
      });
    };
    vp.addEventListener("wheel", onWheel, { passive: false });
    return () => vp.removeEventListener("wheel", onWheel);
  }, []);

  const zoomAtCenter = (factor: number) => {
    const vp = viewportRef.current;
    if (!vp) return;
    const cx = vp.clientWidth / 2;
    const cy = vp.clientHeight / 2;
    setView((v) => {
      const next = Math.max(MIN_SCALE, Math.min(v.scale * factor, MAX_SCALE));
      const ratio = next / v.scale;
      return { scale: next, tx: cx - (cx - v.tx) * ratio, ty: cy - (cy - v.ty) * ratio };
    });
  };

  return (
    <div className="dgx-backdrop" onClick={onClose}>
      <div className="dgx-panel" onClick={(e) => e.stopPropagation()}>
        <div className="dgx-toolbar">
          <button type="button" className="mmd-tool" onClick={() => zoomAtCenter(1 / 1.3)} title={t("缩小")}>−</button>
          <span className="dgx-zoom-pct">{Math.round(view.scale * 100)}%</span>
          <button type="button" className="mmd-tool" onClick={() => zoomAtCenter(1.3)} title={t("放大")}>+</button>
          <button type="button" className="mmd-tool" onClick={() => setView(fit())}>{t("适应窗口")}</button>
          <button type="button" className="mmd-tool" onClick={onCopyImage}>{t("复制图片")}</button>
          <button type="button" className="mmd-tool dgx-close" onClick={onClose} title={t("关闭 (Esc)")}>✕</button>
        </div>
        <div
          ref={viewportRef}
          className={`dgx-viewport${dragging ? " dragging" : ""}`}
          onPointerDown={(e) => {
            if (e.button !== 0) return;
            dragRef.current = { x: e.clientX, y: e.clientY };
            (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
            setDragging(true);
          }}
          onPointerMove={(e) => {
            const last = dragRef.current;
            if (!last) return;
            const dx = e.clientX - last.x;
            const dy = e.clientY - last.y;
            dragRef.current = { x: e.clientX, y: e.clientY };
            setView((v) => ({ ...v, tx: v.tx + dx, ty: v.ty + dy }));
          }}
          onPointerUp={(e) => {
            dragRef.current = null;
            setDragging(false);
            (e.target as HTMLElement).releasePointerCapture?.(e.pointerId);
          }}
          onPointerCancel={() => {
            dragRef.current = null;
            setDragging(false);
          }}
          onDoubleClick={(e) => {
            const vp = viewportRef.current;
            if (!vp) return;
            const rect = vp.getBoundingClientRect();
            const cx = e.clientX - rect.left;
            const cy = e.clientY - rect.top;
            setView((v) => {
              const next = Math.max(MIN_SCALE, Math.min(v.scale * 1.6, MAX_SCALE));
              const ratio = next / v.scale;
              return { scale: next, tx: cx - (cx - v.tx) * ratio, ty: cy - (cy - v.ty) * ratio };
            });
          }}
        >
          <div
            className="dgx-stage"
            style={{ transform: `translate(${view.tx}px, ${view.ty}px)`, width: w * view.scale, height: h * view.scale }}
            dangerouslySetInnerHTML={{ __html: svg }}
          />
        </div>
      </div>
    </div>
  );
}
