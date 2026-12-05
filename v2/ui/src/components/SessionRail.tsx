import { useMemo, useState } from "react";
import { createPortal } from "react-dom";

export interface RailTurn {
  key: number;
  text: string;
  ts?: string;
  volume: number;
  index: number;
}

interface Cluster {
  indices: number[];
  yRatio: number;
  volume: number;
  keys: number[];
}

/// SessionRail — the tick-map of the operator's own prompts riding the
/// timeline's right edge. vertical position = scroll-truthful ratio, tick
/// length = turn volume. hover previews the prompt, click jumps with a flash.
/// ticks are the OPERATOR's timeline — tools and thinking earn no mark.
export function SessionRail(props: {
  turns: RailTurn[];
  positions: number[];
  activeIndex: number;
  height: number;
  onJump: (key: number) => void;
}) {
  const [hover, setHover] = useState<{ x: number; y: number; lines: string[] } | null>(null);

  const clusters = useMemo<Cluster[]>(() => {
    const out: Cluster[] = [];
    const minGap = props.height > 0 ? 4 / props.height : 0;
    props.turns.forEach((t, i) => {
      const y = props.positions[i] ?? -1;
      if (y < 0) return;
      const last = out[out.length - 1];
      if (last && y - last.yRatio < minGap) {
        last.indices.push(i);
        last.keys.push(t.key);
        last.volume += t.volume;
        // cluster anchor drifts to the centroid — truth of position over truth of any single member
        last.yRatio = (last.yRatio * (last.indices.length - 1) + y) / last.indices.length;
      } else {
        out.push({ indices: [i], yRatio: y, volume: t.volume, keys: [t.key] });
      }
    });
    return out;
  }, [props.turns, props.positions, props.height]);

  const fmtTime = (ts?: string) => {
    if (!ts) return "";
    const d = new Date(ts);
    return `${String(d.getMonth() + 1).padStart(2, "0")}/${String(d.getDate()).padStart(2, "0")} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  };

  const showHover = (e: React.MouseEvent, c: Cluster) => {
    const lines: string[] = [];
    if (c.indices.length === 1) {
      const t = props.turns[c.indices[0]];
      const preview = t.text.replace(/\s+/g, " ").trim().slice(0, 140);
      lines.push(`#${c.indices[0] + 1} · ${fmtTime(t.ts)}`);
      lines.push(preview + (t.text.length > 140 ? "…" : ""));
    } else {
      lines.push(`#${c.indices[0] + 1} – #${c.indices[c.indices.length - 1] + 1} · 共 ${c.indices.length} 轮`);
      const first = props.turns[c.indices[0]];
      lines.push(first.text.replace(/\s+/g, " ").trim().slice(0, 60) + "…");
    }
    setHover({ x: e.clientX, y: e.clientY, lines });
  };

  return (
    <div className="session-rail" style={{ height: props.height }} onMouseLeave={() => setHover(null)}>
      {clusters.map((c, ci) => {
        // absolute scale, sqrt-spread: 10px for a terse command, 28px at ~400+
        // chars — relative-to-max scaling lied whenever one huge prompt dwarfed
        // the rest; the operator reads length as prompt size, full stop
        const len = 8 + Math.sqrt(Math.min(1, c.volume / 400)) * 14;
        const isActive = c.indices.includes(props.activeIndex);
        return (
          <div
            key={ci}
            className={`rail-tick${isActive ? " is-active" : ""}${c.indices.length > 1 ? " is-cluster" : ""}`}
            style={{ top: c.yRatio * props.height, width: len }}
            onMouseMove={(e) => showHover(e, c)}
            onClick={() => props.onJump(c.keys[0])}
          />
        );
      })}
      {hover && createPortal(
        <div className="rail-tip" style={{ left: hover.x - 20, top: hover.y, transform: "translate(-100%, -50%)" }}>
          {hover.lines.map((l, i) => (
            <div key={i} className={i === 0 ? "rail-tip-head" : "rail-tip-text"}>{l}</div>
          ))}
        </div>,
        document.body
      )}
    </div>
  );
}
