import { useEffect, useMemo, useState } from "react";
import type { RailTurn } from "./SessionRail";
import { useT } from "../i18n";

/// SessionDial — the session-as-watchface. operator turns become radial
/// ticks laid clockwise from 12 o'clock, ORDINAL-evenly spaced — the rail's
/// scroll-truthful y-positions clustered whenever prompts bunched, but a
/// dial's job is picking, and picking wants uniform spacing. tick length
/// inherits the rail's sqrt volume scale (length truth = prompt size).
/// scrubbing the ring live-switches the center readout and the preview
/// strip; clicking a tick jumps the timeline. the dead "total tok" text
/// finds its home as the dial's center complication.
export function SessionDial(props: {
  turns: RailTurn[];
  activeIndex: number;
  totalLabel: string;
  onJump: (key: number) => void;
  onClose: () => void;
}) {
  const t = useT();
  const [scrub, setScrub] = useState<number>(-1);
  const N = props.turns.length;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") props.onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [props]);

  // geometry: 264 box, ticks ride the r=112 ring reaching inward
  const C = 132;
  const RING = 112;
  const ticks = useMemo(() => {
    return props.turns.map((t, i) => {
      const angle = (i / N) * 360 - 90;
      const rad = (angle * Math.PI) / 180;
      const len = 10 + Math.sqrt(Math.min(1, t.volume / 400)) * 18;
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);
      return {
        i,
        x1: C + (RING - len) * cos,
        y1: C + (RING - len) * sin,
        x2: C + RING * cos,
        y2: C + RING * sin,
        dotX: C + (RING + 8) * cos,
        dotY: C + (RING + 8) * sin,
      };
    });
  }, [props.turns, N]);

  const nearest = (e: React.PointerEvent<SVGSVGElement>): number => {
    const rect = e.currentTarget.getBoundingClientRect();
    const dx = e.clientX - rect.left - (rect.width / 2);
    const dy = e.clientY - rect.top - (rect.height / 2);
    let deg = (Math.atan2(dy, dx) * 180) / Math.PI + 90;
    if (deg < 0) deg += 360;
    return Math.min(N - 1, Math.max(0, Math.round((deg / 360) * N) % N));
  };

  const focusIdx = scrub >= 0 ? scrub : props.activeIndex >= 0 ? props.activeIndex : N - 1;
  const focus = props.turns[focusIdx];
  const scrubbing = scrub >= 0;

  const fmtTime = (ts?: string) => {
    if (!ts) return "";
    const d = new Date(ts);
    return `${String(d.getMonth() + 1).padStart(2, "0")}/${String(d.getDate()).padStart(2, "0")} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  };

  return (
    <div className="dial-backdrop" onClick={props.onClose}>
      <div className="dial-panel" onClick={(e) => e.stopPropagation()}>
        <svg
          width="264"
          height="264"
          className="dial-svg"
          onPointerMove={(e) => setScrub(nearest(e))}
          onPointerLeave={() => setScrub(-1)}
          onClick={(e) => {
            const i = nearest(e as unknown as React.PointerEvent<SVGSVGElement>);
            const t = props.turns[i];
            if (t) {
              props.onJump(t.key);
              props.onClose();
            }
          }}
        >
          {/* the track ring — barely-there, a watch's minute track */}
          <circle cx={C} cy={C} r={RING} fill="none" className="dial-ring" />
          {ticks.map((tk) => {
            const isActive = tk.i === props.activeIndex;
            const isFocus = tk.i === focusIdx;
            return (
              <line
                key={tk.i}
                x1={tk.x1}
                y1={tk.y1}
                x2={tk.x2}
                y2={tk.y2}
                className={`dial-tick${isActive ? " is-active" : ""}${isFocus && scrubbing ? " is-focus" : ""}`}
              />
            );
          })}
          {/* active-turn dot rides just outside the ring */}
          {props.activeIndex >= 0 && ticks[props.activeIndex] && (
            <circle cx={ticks[props.activeIndex].dotX} cy={ticks[props.activeIndex].dotY} r="3" className="dial-dot" />
          )}
          {/* center complication: total at rest, turn readout while scrubbing */}
          {scrubbing && focus ? (
            <>
              <text x={C} y={C - 14} textAnchor="middle" className="dial-center-big">#{focusIdx + 1}</text>
              <text x={C} y={C + 6} textAnchor="middle" className="dial-center-small">{fmtTime(focus.ts)}</text>
              <text x={C} y={C + 24} textAnchor="middle" className="dial-center-dim">{focus.volume} {t("字符")}</text>
            </>
          ) : (
            <>
              <text x={C} y={C - 6} textAnchor="middle" className="dial-center-big">{props.totalLabel}</text>
              <text x={C} y={C + 18} textAnchor="middle" className="dial-center-dim">{t("共")} {N} {t("轮")}</text>
            </>
          )}
        </svg>
        <div className="dial-preview">
          {focus ? (
            <>
              <span className="dial-preview-head">#{focusIdx + 1}</span>
              <span className="dial-preview-text">{focus.text.replace(/\s+/g, " ").trim() || t("（空）")}</span>
            </>
          ) : (
            <span className="dial-preview-text dial-preview-dim">{t("扫过刻度查看每轮提示词，点击跳转")}</span>
          )}
        </div>
      </div>
    </div>
  );
}
