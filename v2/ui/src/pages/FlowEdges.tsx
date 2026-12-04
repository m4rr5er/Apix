// FlowEdges — SVG overlay drawing producer→consumer dependency edges between
// subtask cards across war room lanes. Card-level measurement, re-measured on
// scroll/resize. Edges carry state: completed (ok), active flow (accent, animated
// dash — producer delivered & consumer running), or latent (dim).
import { useLayoutEffect, useRef, useState } from "react";
import type { FleetSubtask } from "../bridge";

interface Edge {
  key: string;
  d: string;
  tone: "active" | "done" | "latent";
  /** backward edges are feedback loops (reviewer→executor) — routed as sagging
   *  underside arcs, tinted amber: iteration, not forward progress */
  back?: boolean;
}

function edgeTone(producer: FleetSubtask, consumer: FleetSubtask): Edge["tone"] {
  const produced = producer.status === "done" || producer.status === "skipped";
  if (produced && (consumer.status === "running" || consumer.status === "consulting")) return "active";
  if (produced && consumer.status === "done") return "done";
  return "latent";
}

export function FlowEdges({ subtasks, containerRef }: { subtasks: FleetSubtask[]; containerRef: React.RefObject<HTMLDivElement | null> }) {
  const [edges, setEdges] = useState<Edge[]>([]);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const rafRef = useRef(0);

  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const measure = () => {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = requestAnimationFrame(() => {
        const rect = container.getBoundingClientRect();
        const byNode = new Map<string, FleetSubtask>();
        for (const sub of subtasks) byNode.set(sub.nodeId, sub);

        const out: Edge[] = [];
        for (const consumer of subtasks) {
          for (const depNodeId of consumer.deps) {
            const producer = byNode.get(depNodeId);
            if (!producer) continue;
            const fromEl = container.querySelector(`[data-node-id="${CSS.escape(depNodeId)}"]`);
            const toEl = container.querySelector(`[data-node-id="${CSS.escape(consumer.nodeId)}"]`);
            if (!fromEl || !toEl) continue;
            const fr = fromEl.getBoundingClientRect();
            const tr = toEl.getBoundingClientRect();
            // coordinates in container space (container is the scroll content box)
            const x1 = fr.right - rect.left;
            const y1 = fr.top + fr.height / 2 - rect.top;
            const x2 = tr.left - rect.left;
            const y2 = tr.top + tr.height / 2 - rect.top;
            if (x2 <= x1 + 4) {
              // backward or same-lane: lanes flow left→right, so a right-to-left dep is
              // a feedback loop. Route bottom-center → bottom-center as a sagging arc
              // beneath the cards instead of hiding the relation entirely.
              const bx1 = fr.left + fr.width / 2 - rect.left;
              const by1 = fr.bottom - rect.top;
              const bx2 = tr.left + tr.width / 2 - rect.left;
              const by2 = tr.bottom - rect.top;
              const span = Math.abs(bx1 - bx2);
              if (span < 8) continue; // vertically stacked in one column — no meaningful arc
              const sag = 26 + Math.min(34, span / 8);
              const d = `M ${bx1} ${by1} C ${bx1} ${by1 + sag}, ${bx2} ${by2 + sag}, ${bx2} ${by2 + 2}`;
              out.push({ key: `${depNodeId}->${consumer.nodeId}`, d, tone: edgeTone(producer, consumer), back: true });
              continue;
            }
            const dx = Math.max(24, (x2 - x1) / 2);
            const d = `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2 - 2} ${y2}`;
            out.push({ key: `${depNodeId}->${consumer.nodeId}`, d, tone: edgeTone(producer, consumer) });
          }
        }
        setEdges(out);
        setSize({ w: container.scrollWidth, h: container.scrollHeight });
      });
    };

    measure();
    const observers: ResizeObserver[] = [];
    const ro = new ResizeObserver(measure);
    ro.observe(container);
    observers.push(ro);

    // lane bodies scroll independently — re-measure on any scroll inside container
    const onScroll = () => measure();
    container.addEventListener("scroll", onScroll, { capture: true, passive: true });
    window.addEventListener("resize", measure);

    // positions settle after fonts/layout — one deferred re-measure
    const timer = setTimeout(measure, 300);

    return () => {
      cancelAnimationFrame(rafRef.current);
      clearTimeout(timer);
      ro.disconnect();
      container.removeEventListener("scroll", onScroll, { capture: true } as EventListenerOptions);
      window.removeEventListener("resize", measure);
    };
    // deps identity changes whenever subtasks reload — cheap enough
  }, [subtasks, containerRef]);

  if (edges.length === 0 || size.w === 0) return null;

  return (
    <svg className="warroom-flow" width={size.w} height={size.h} aria-hidden="true">
      {edges.map((edge) => (
        <path key={edge.key} d={edge.d} className={`flow-edge flow-${edge.tone}${edge.back ? " flow-back" : ""}`} fill="none" />
      ))}
    </svg>
  );
}
