// WorkingIndicator — the live "agent is working" line pinned at the timeline
// tail. Professional phase-driven phrases + the previous animated cube mark.
// Memoized so streaming deltas cannot restyle/re-mount the row (the flicker fix).
import { memo, useEffect, useMemo, useState } from "react";
import { useAtomValue } from "jotai";
import { settingsAtom } from "../atoms";
import type { OrbState } from "./ThinkingOrb";
import workingCube from "../assets/working-cube.png";
import workingCubeStill from "../assets/working-cube-still.png";

export type WorkingPhase = { orb: OrbState; phrases: readonly string[] };

function formatElapsed(ms: number): string {
  const s = Math.floor(ms / 1000);
  if (s < 90) return `${s}s`;
  const m = Math.floor(s / 60);
  return `${m}:${String(s % 60).padStart(2, "0")}`;
}

const FALLBACK: Record<"zh" | "en", WorkingPhase> = {
  zh: { orb: "reasoning", phrases: ["正在处理请求", "正在分析上下文", "正在组织结果"] },
  en: { orb: "reasoning", phrases: ["Working on the request", "Analyzing context", "Composing the result"] },
};

export const WorkingIndicator = memo(
  function WorkingIndicator({ startMs, phase }: { startMs: number; phase?: WorkingPhase }) {
    const lang = useAtomValue(settingsAtom)?.language;
    const reduceMotion = useMemo(
      () => (typeof window !== "undefined" && window.matchMedia ? window.matchMedia("(prefers-reduced-motion: reduce)").matches : false),
      [],
    );
    const [elapsed, setElapsed] = useState(0);
    const [idx, setIdx] = useState(0);
    const active = phase && phase.phrases.length > 0 ? phase : FALLBACK[lang === "en" ? "en" : "zh"];
    const phraseKey = active.phrases.join("|");
    const phrase = active.phrases[idx % active.phrases.length];

    useEffect(() => {
      setIdx(0);
    }, [phraseKey]);

    useEffect(() => {
      const t0 = startMs > 0 ? startMs : Date.now();
      setElapsed(Math.max(0, Date.now() - t0));
      const id = window.setInterval(() => setElapsed(Math.max(0, Date.now() - t0)), 250);
      return () => window.clearInterval(id);
    }, [startMs]);

    useEffect(() => {
      if (active.phrases.length < 2) return;
      const id = window.setInterval(() => setIdx((i) => (i + 1) % active.phrases.length), 3200);
      return () => window.clearInterval(id);
    }, [phraseKey, active.phrases.length]);

    return (
      <div className="working-indicator" role="status" aria-live="polite">
        <img className="working-cube" src={reduceMotion ? workingCubeStill : workingCube} alt="" draggable={false} />
        <span key={phrase} className="working-word working-phrase" aria-label={phrase}>
          <span className="working-phrase-base" aria-hidden="true">
            {Array.from(phrase).map((ch, i) => (
              <span key={i} className="working-char" style={{ animationDelay: `${Math.min(i * 16, 280)}ms` }}>
                {ch === " " ? " " : ch}
              </span>
            ))}
          </span>
          <span className="working-phrase-shine" aria-hidden="true">
            {phrase}
          </span>
        </span>
        <span className="working-sep">·</span>
        <span className="working-time">{formatElapsed(elapsed)}</span>
      </div>
    );
  },
  (prev, next) =>
    prev.startMs === next.startMs &&
    prev.phase?.orb === next.phase?.orb &&
    (prev.phase?.phrases.join("|") ?? "") === (next.phase?.phrases.join("|") ?? ""),
);
