// DiagramBlock — the post-mermaid diagram pipeline.
// AI writes ```diagram fences containing a small JSON graph DSL; we validate,
// lay out with ELK (orthogonal routing) and hand-render SVG with the app's own
// design tokens. visual quality is OURS — rounded corner smoothing, elevation
// surfaces, alignment discipline — not a library's decade-old defaults.
import { useEffect, useRef, useState, useContext } from "react";
import { MermaidStreamingContext } from "./MermaidBlock";
import { DiagramLightbox } from "./DiagramLightbox";
import { useT } from "../i18n";

type DslNode = { id: string; label: string };
type DslEdge = { from: string; to: string; label?: string };
type DslGroup = { id: string; label: string; nodes: string[] };
type Dsl = { direction?: "TD" | "LR"; nodes: DslNode[]; edges?: DslEdge[]; groups?: DslGroup[] };

function validate(raw: string, tr: (s: string) => string): { ok: true; dsl: Dsl } | { ok: false; err: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    return { ok: false, err: tr("JSON 解析失败：") + (e instanceof Error ? e.message : String(e)) };
  }
  const d = parsed as Dsl;
  if (!d || typeof d !== "object") return { ok: false, err: tr("顶层必须是 JSON 对象") };
  if (!Array.isArray(d.nodes) || d.nodes.length === 0) return { ok: false, err: tr("nodes 必须是非空数组") };
  const ids = new Set<string>();
  for (const n of d.nodes) {
    if (!n || typeof n.id !== "string" || typeof n.label !== "string") return { ok: false, err: tr("每个 node 需要 id 与 label 字符串") };
    if (ids.has(n.id)) return { ok: false, err: tr("节点 id 重复：") + n.id };
    ids.add(n.id);
  }
  for (const e of d.edges ?? []) {
    if (!ids.has(e.from) || !ids.has(e.to)) return { ok: false, err: tr("边引用了不存在的节点：") + e.from + " → " + e.to };
  }
  for (const g of d.groups ?? []) {
    if (!Array.isArray(g.nodes)) return { ok: false, err: tr("分组") + g.id + tr("缺 nodes 数组") };
    for (const ref of g.nodes) if (!ids.has(ref)) return { ok: false, err: tr("分组") + g.label + tr("引用了不存在的节点：") + ref };
  }
  return { ok: true, dsl: d };
}

type ElkApi = { layout: (g: unknown) => Promise<never> };
let elkPromise: Promise<ElkApi> | null = null;
function loadElk(): Promise<ElkApi> {
  if (!elkPromise) {
    elkPromise = import("elkjs/lib/elk.bundled.js").then((mod) => {
      const ELK = (mod as unknown as { default: new () => ElkApi }).default;
      return new ELK();
    });
  }
  return elkPromise;
}

const cache = new Map<string, string>();
function cacheSet(k: string, v: string) {
  cache.set(k, v);
  if (cache.size > 60) {
    const first = cache.keys().next().value;
    if (first !== undefined) cache.delete(first);
  }
}

function cssVar(name: string, fallback: string): string {
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return v || fallback;
}

function esc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

// measure node boxes with the real ui font so layout matches paint
let measureCtx: CanvasRenderingContext2D | null = null;
function measure(label: string): { w: number; h: number } {
  if (!measureCtx) measureCtx = document.createElement("canvas").getContext("2d");
  if (!measureCtx) return { w: 120, h: 40 };
  measureCtx.font = '500 13.5px "MiSans VF", "Segoe UI", "Microsoft YaHei", sans-serif';
  const tw = measureCtx.measureText(label).width;
  return { w: Math.ceil(tw) + 28, h: 40 };
}

type Pt = { x: number; y: number };

// orthogonal section -> svg path with rounded corners (modern workflow look)
function smoothPath(pts: Pt[], r = 10): string {
  if (pts.length < 2) return "";
  let d = `M ${pts[0].x} ${pts[0].y}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const p0 = pts[i - 1], p1 = pts[i], p2 = pts[i + 1];
    const v1 = { x: p1.x - p0.x, y: p1.y - p0.y };
    const v2 = { x: p2.x - p1.x, y: p2.y - p1.y };
    const l1 = Math.hypot(v1.x, v1.y) || 1;
    const l2 = Math.hypot(v2.x, v2.y) || 1;
    const rr = Math.min(r, l1 / 2, l2 / 2);
    const a = { x: p1.x - (v1.x / l1) * rr, y: p1.y - (v1.y / l1) * rr };
    const b = { x: p1.x + (v2.x / l2) * rr, y: p1.y + (v2.y / l2) * rr };
    d += ` L ${a.x} ${a.y} Q ${p1.x} ${p1.y} ${b.x} ${b.y}`;
  }
  const last = pts[pts.length - 1];
  d += ` L ${last.x} ${last.y}`;
  return d;
}

interface ElkN {
  id: string; x?: number; y?: number; width?: number; height?: number;
  children?: ElkN[]; edges?: ElkE[]; labels?: { text: string }[];
  layoutOptions?: Record<string, string>;
}
interface ElkE {
  id: string; sources: string[]; targets: string[];
  sections?: { startPoint: Pt; endPoint: Pt; bendPoints?: Pt[] }[];
  labels?: { text: string; x?: number; y?: number; width?: number; height?: number }[];
  // renderer-owned metadata (never read by elk): bidirectional merge state,
  // self-positioned label texts and endpoints for the LCA frame computation
  _bidir?: boolean;
  _labels?: string[];
  _from?: string;
  _to?: string;
}

// opposing edge pairs (a→b, b→a) are a bidirectional CHANNEL semantically —
// merging them into one line with arrows at both ends kills the giant outside
// loops backward edges otherwise route, and halves edge count. proven in the
// offline visual loop: this is the single biggest layout quality win
function mergeChannels(edges: DslEdge[]): { from: string; to: string; labels: string[]; bidir: boolean }[] {
  const byPair = new Map<string, { from: string; to: string; labels: string[]; bidir: boolean }>();
  const out: { from: string; to: string; labels: string[]; bidir: boolean }[] = [];
  for (const e of edges) {
    const key = [e.from, e.to].sort().join("⇹");
    const hit = byPair.get(key);
    if (hit) {
      hit.bidir = true;
      if (e.label) hit.labels.push(e.label);
    } else {
      const copy = { from: e.from, to: e.to, labels: e.label ? [e.label] : [], bidir: false };
      byPair.set(key, copy);
      out.push(copy);
    }
  }
  return out;
}

async function renderDiagram(dsl: Dsl): Promise<string> {
  const elk = await loadElk();
  const lr = dsl.direction === "LR";
  const groupOf = new Map<string, DslGroup>();
  for (const g of dsl.groups ?? []) for (const ref of g.nodes) groupOf.set(ref, g);

  const nodeKids = (list: DslNode[]): ElkN[] =>
    list.map((n) => {
      const m = measure(n.label);
      return { id: n.id, width: m.w, height: m.h };
    });
  const grouped = new Map<string, DslNode[]>();
  const loose: DslNode[] = [];
  for (const n of dsl.nodes) {
    const g = groupOf.get(n.id);
    if (g) {
      if (!grouped.has(g.id)) grouped.set(g.id, []);
      grouped.get(g.id)!.push(n);
    } else loose.push(n);
  }

  const children: ElkN[] = [];
  for (const g of dsl.groups ?? []) {
    const members = grouped.get(g.id) ?? [];
    if (members.length === 0) continue;
    children.push({
      id: "__g_" + g.id,
      labels: [{ text: g.label }],
      layoutOptions: {
        // group-internal spacing must be set on the group itself — root
        // spacing values do not reach inside compound nodes, and dual-label
        // channels need ~40px of vertical room to stack beside the line
        "elk.padding": "[top=34,left=16,bottom=14,right=16]",
        "elk.layered.spacing.nodeNodeBetweenLayers": "64",
      },
      children: nodeKids(members),
    } as ElkN);
  }
  children.push(...nodeKids(loose));

  const channels = mergeChannels(dsl.edges ?? []);
  // labels are NOT given to elk — its multi-label placement is unreliable
  // (proven: labels escape to the diagram corner). we position them ourselves
  // at collision-tested segment midpoints below
  const elkEdges = channels.map((e, i) => ({
    id: "e" + i,
    sources: [e.from],
    targets: [e.to],
    _bidir: e.bidir,
    _labels: e.labels,
    _from: e.from,
    _to: e.to,
  }));

  const graph = {
    id: "root",
    layoutOptions: {
      "elk.algorithm": "layered",
      "elk.direction": lr ? "RIGHT" : "DOWN",
      "elk.hierarchyHandling": "INCLUDE_CHILDREN",
      "elk.edgeRouting": "ORTHOGONAL",
      "elk.spacing.nodeNode": "44",
      "elk.layered.spacing.nodeNodeBetweenLayers": "56",
      "elk.spacing.componentComponent": "40",
      "elk.padding": "[top=20,left=18,bottom=18,right=18]",
      "elk.spacing.edgeLabel": "6",
      "elk.layered.spacing.edgeNodeBetweenLayers": "20",
      // tuned in the offline visual loop (layout fixtures): brandes-koepf
      // with balanced alignment avoids zigzag chains; network-simplex layering
      // keeps long spines straight
      "elk.layered.nodePlacement.strategy": "BRANDES_KOEPF",
      "elk.layered.nodePlacement.bk.fixedAlignment": "BALANCED",
      "elk.layered.cycleBreaking.strategy": "GREEDY",
      "elk.layered.layering.strategy": "NETWORK_SIMPLEX",
    },
    children,
    edges: elkEdges,
  };

  const laid = (await elk.layout(graph as never)) as unknown as ElkN;
  // canvas slack: self-positioned edge labels are not part of elk's size
  // accounting — without slack they clip at the canvas edge
  const PAD = 6;
  const W = Math.ceil((laid.width ?? 400) + 1 + PAD * 2);
  const H = Math.ceil((laid.height ?? 300) + 1 + PAD * 2);

  const light = document.documentElement.dataset.theme === "light";
  const fg = cssVar("--fg-100", light ? "#202124" : "#ecece7");
  const fg2 = cssVar("--fg-70", light ? "#4a4a4a" : "#b8b8b2");
  const fg3 = cssVar("--fg-50", light ? "#666666" : "#9a9a94");
  const bg2 = cssVar("--bg-2", light ? "#f1f1ec" : "#1c1c1e");
  const bg3 = cssVar("--bg-3", light ? "#e7e7e1" : "#262628");
  const lineStrong = cssVar("--line-strong", light ? "rgba(0,0,0,0.24)" : "rgba(236,236,231,0.28)");
  const lineSubtle = cssVar("--line-subtle", light ? "rgba(0,0,0,0.10)" : "rgba(236,236,231,0.12)");
  const clusterFill = light ? "rgba(0,0,0,0.025)" : "rgba(255,255,255,0.03)";

  const parts: string[] = [];
  parts.push(`<defs><marker id="dg-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="${fg2}"/></marker></defs>`);

  // elk INCLUDE_CHILDREN gives child coordinates RELATIVE to their parent —
  // absolute positions must accumulate down the hierarchy or every grouped
  // node lands on top of its group's origin instead of its own slot
  const nodeMap = new Map<string, { n: ElkN; ax: number; ay: number }>();
  const groupBoxes: { g: ElkN; ax: number; ay: number }[] = [];
  const groupOffset = new Map<string, { ox: number; oy: number }>();
  const allEdges: ElkE[] = [];
  const walkAbs = (n: ElkN, ox: number, oy: number) => {
    for (const e of n.edges ?? []) allEdges.push(e);
    for (const c of n.children ?? []) {
      const ax = ox + (c.x ?? 0);
      const ay = oy + (c.y ?? 0);
      if (c.id.startsWith("__g_")) {
        groupBoxes.push({ g: c, ax, ay });
        groupOffset.set(c.id, { ox: ax, oy: ay });
      } else nodeMap.set(c.id, { n: c, ax, ay });
      walkAbs(c, ax, ay);
    }
  };
  walkAbs(laid, 0, 0);

  // elk quirk proven numerically in the offline loop: intra-group edge
  // coordinates are relative to the lowest common ancestor GROUP, but elk
  // does NOT move them into the group's output edge list — they stay wherever
  // declared. container membership can't be trusted; compute the frame from
  // the DSL instead (flat groups: same group → group frame, else root frame)
  const edgeOffset = (e: ElkE): { ox: number; oy: number } => {
    const gA = e._from ? groupOf.get(e._from) : undefined;
    const gB = e._to ? groupOf.get(e._to) : undefined;
    if (gA && gB && gA.id === gB.id) return groupOffset.get("__g_" + gA.id) ?? { ox: 0, oy: 0 };
    return { ox: 0, oy: 0 };
  };

  // groups first (behind everything); captions render LAST as backed chips —
  // elk routes edges through group padding (geometrically unavoidable), bare
  // caption text got threaded by lines in the wild. the chip reads as a tab
  const captionParts: string[] = [];
  for (const { g, ax, ay } of groupBoxes) {
    const label = g.labels?.[0]?.text ?? "";
    const capW = (measure(label).w - 28) * 0.85;
    parts.push(
      `<rect x="${ax}" y="${ay}" width="${g.width}" height="${g.height}" rx="12" fill="${clusterFill}" stroke="${lineSubtle}" stroke-width="1"/>`,
    );
    captionParts.push(
      `<rect x="${ax + 6}" y="${ay + 5}" width="${capW + 16}" height="20" rx="6" fill="${bg2}" stroke="${lineSubtle}" stroke-width="1"/>`,
      `<text x="${ax + 14}" y="${ay + 19}" fill="${fg3}" font-size="11.5" font-weight="500">${esc(label)}</text>`,
    );
  }

  // edges first, labels last (a chip over a node is still readable while a
  // hidden chip is information loss); collision-tested placement below
  const labelParts: string[] = [];
  const boxes = [...nodeMap.values()].map(({ n, ax, ay }) => ({
    x1: ax - 3, y1: ay - 3, x2: ax + (n.width ?? 0) + 3, y2: ay + (n.height ?? 0) + 3,
  }));
  // group caption zones join the collision set — the caption is real text
  // painted at the group's top-left, and edge labels sliding into it read as
  // garbled overlap (caught in the wild on the first real ai diagram)
  for (const { g, ax, ay } of groupBoxes) {
    const capW = (measure(g.labels?.[0]?.text ?? "").w - 28) * 0.85;
    boxes.push({ x1: ax + 6, y1: ay + 4, x2: ax + 20 + capW, y2: ay + 28 });
  }

  // PASS 1: draw every edge path and collect its segments. label placement
  // needs the complete line geometry of ALL edges up front — a chip stamped
  // over a parallel neighbor line erases a segment of it (the "gap" defect
  // caught in the wild), and text straddling a foreign line is the other
  // half of the same complaint
  const lineSegs: { x1: number; y1: number; x2: number; y2: number; edge: string }[] = [];
  const edgeJob: { e: ElkE; sections: Pt[][] }[] = [];
  for (const e of allEdges) {
    const bidirMark = e._bidir ? ' marker-start="url(#dg-arrow)"' : "";
    const { ox, oy } = edgeOffset(e);
    const allPts: Pt[][] = [];
    for (const sec of e.sections ?? []) {
      const pts = [sec.startPoint, ...(sec.bendPoints ?? []), sec.endPoint].map((p) => ({ x: p.x + ox, y: p.y + oy }));
      parts.push(`<path d="${smoothPath(pts)}" fill="none" stroke="${fg2}" stroke-width="1.5" marker-end="url(#dg-arrow)"${bidirMark}/>`);
      for (let i = 0; i < pts.length - 1; i++) {
        lineSegs.push({ x1: pts[i].x, y1: pts[i].y, x2: pts[i + 1].x, y2: pts[i + 1].y, edge: e.id });
      }
      allPts.push(pts);
    }
    if ((e._labels ?? []).length) edgeJob.push({ e, sections: allPts });
  }
  // PASS 2: label placement with line-aware scoring
  for (const { e, sections: edgeSections } of edgeJob) {
    const labelTexts = e._labels ?? [];
    for (const pts of edgeSections) {
      if (labelTexts.length && pts.length >= 2) {
        const widths = labelTexts.map((t) => measure(t).w - 20);
        const maxTw = Math.max(...widths);
        const totalH = labelTexts.length * 18 + (labelTexts.length - 1) * 2;
        const segs: { i: number; len: number }[] = [];
        for (let i = 0; i < pts.length - 1; i++) {
          segs.push({ i, len: Math.hypot(pts[i + 1].x - pts[i].x, pts[i + 1].y - pts[i].y) });
        }
        segs.sort((a, b) => b.len - a.len);
        // candidate grid: each segment × each side × perpendicular shifts.
        // tight zigzag corridors (bidir channels especially) often have no
        // room at the exact midpoint but plenty half a node-height up or
        // down — the wide shift range reaches those pockets
        const candidates: { bx: number; by: number; w: number }[] = [];
        for (const { i } of segs) {
          const mx = (pts[i].x + pts[i + 1].x) / 2;
          const my = (pts[i].y + pts[i + 1].y) / 2;
          const vertical = Math.abs(pts[i + 1].y - pts[i].y) > Math.abs(pts[i + 1].x - pts[i].x);
          if (vertical) {
            for (const side of [1, -1]) {
              const bx = side === 1 ? mx + 8 : mx - 8 - maxTw - 10;
              for (const dy of [0, -16, 16, -32, 32]) {
                candidates.push({ bx, by: my - totalH / 2 + dy, w: maxTw + 10 });
              }
            }
          } else {
            for (const pos of [0, 1, -1]) {
              // 0 = centered on the line, 1 = below, -1 = above
              const by = pos === 0 ? my - totalH / 2 : pos === 1 ? my + 6 : my - totalH - 6;
              for (const dx of [0, -18, 18, -36, 36]) {
                candidates.push({ bx: mx - maxTw / 2 - 5 + dx, by, w: maxTw + 10 });
              }
            }
          }
        }
        // graceful degradation: score every in-canvas candidate by total
        // overlap area and take the minimum. zero overlap wins when it
        // exists; in dense corridors the chips slide to wherever they cover
        // the least instead of stamping blindly onto the midpoint
        const overlapArea = (x1: number, y1: number, x2: number, y2: number): number => {
          let area = 0;
          for (const b of boxes) {
            const ox2 = Math.min(x2, b.x2), ox1 = Math.max(x1, b.x1);
            const oy2 = Math.min(y2, b.y2), oy1 = Math.max(y1, b.y1);
            if (ox2 > ox1 && oy2 > oy1) area += (ox2 - ox1) * (oy2 - oy1);
          }
          return area;
        };
        // foreign edge lines crossing the chip count heavily — a chip stamped
        // over a parallel line erases it visually (the "gap" defect). the
        // label's own edge is exempt: straddling it on horizontal runs is
        // the classic chip-on-line look
        const linePenalty = (x1: number, y1: number, x2: number, y2: number): number => {
          let len = 0;
          for (const s of lineSegs) {
            if (s.edge === e.id) continue;
            if (s.x1 === s.x2) {
              if (s.x1 > x1 && s.x1 < x2) {
                const lo = Math.max(y1, Math.min(s.y1, s.y2)), hi = Math.min(y2, Math.max(s.y1, s.y2));
                if (hi > lo) len += hi - lo;
              }
            } else if (s.y1 === s.y2) {
              if (s.y1 > y1 && s.y1 < y2) {
                const lo = Math.max(x1, Math.min(s.x1, s.x2)), hi = Math.min(x2, Math.max(s.x1, s.x2));
                if (hi > lo) len += hi - lo;
              }
            }
          }
          return len * 8;
        };
        let placed: { bx: number; by: number; w: number } | null = null;
        let bestScore = Infinity;
        for (const c of candidates) {
          const x1 = c.bx - 5, y1 = c.by, x2 = c.bx + c.w + 5, y2 = c.by + totalH;
          if (x1 < 2 || y1 < 2 || x2 > W - 2 || y2 > H - 2) continue;
          const score = overlapArea(x1, y1, x2, y2) + linePenalty(x1, y1, x2, y2);
          if (score < bestScore) { bestScore = score; placed = c; if (score === 0) break; }
        }
        if (!placed) {
          // nothing in-canvas at all: longest segment, clamped
          const { i } = segs[0];
          const mx = (pts[i].x + pts[i + 1].x) / 2;
          const my = (pts[i].y + pts[i + 1].y) / 2;
          const vertical = Math.abs(pts[i + 1].y - pts[i].y) > Math.abs(pts[i + 1].x - pts[i].x);
          let bx = vertical ? mx + 8 : mx - maxTw / 2 - 5;
          bx = Math.max(4, Math.min(bx, W - maxTw - 14));
          placed = { bx, by: Math.max(2, Math.min(my - totalH / 2, H - totalH - 2)), w: maxTw + 10 };
        }
        labelTexts.forEach((t, li) => {
          const tw = widths[li];
          const lyy = placed!.by + li * 20;
          // center narrower labels within the stack block
          const lx = placed!.bx + (maxTw - tw) / 2;
          labelParts.push(
            `<rect x="${lx - 5}" y="${lyy}" width="${tw + 10}" height="18" rx="6" fill="${bg2}"/>`,
            `<text x="${lx + tw / 2}" y="${lyy + 13}" fill="${fg3}" font-size="11.5" text-anchor="middle">${esc(t)}</text>`,
          );
        });
        // the placed stack joins the collision set — parallel channels in
        // narrow corridors otherwise stack their labels onto the exact same
        // spot (label-label collision is invisible to node-only testing)
        boxes.push({
          x1: placed.bx - 5, y1: placed.by,
          x2: placed.bx + maxTw + 15, y2: placed.by + totalH,
        });
      }
    }
  }

  // nodes on top of edges
  for (const [nid, { n, ax, ay }] of nodeMap) {
    const label = (dsl.nodes.find((dn) => dn.id === nid)?.label) ?? nid;
    const cx = ax + (n.width ?? 0) / 2;
    const cy = ay + (n.height ?? 0) / 2;
    parts.push(
      `<rect x="${ax}" y="${ay}" width="${n.width}" height="${n.height}" rx="9" fill="${bg3}" stroke="${lineStrong}" stroke-width="1"/>`,
      `<text x="${cx}" y="${cy + 4.5}" fill="${fg}" font-size="13.5" font-weight="500" text-anchor="middle">${esc(label)}</text>`,
    );
  }
  parts.push(...labelParts);
  parts.push(...captionParts);

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="MiSans VF, Segoe UI, Microsoft YaHei, sans-serif">${parts.join("")}</svg>`;
}

export function DiagramBlock({ source }: { source: string }) {
  const t = useT();
  const streaming = useContext(MermaidStreamingContext);
  const [svg, setSvg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState<"src" | "img" | null>(null);
  const [lightbox, setLightbox] = useState(false);
  const seqRef = useRef(0);
  const epoch = useThemeEpochLite();

  useEffect(() => {
    if (streaming) return;
    const v = validate(source, t);
    if (!v.ok) {
      setError(v.err);
      setSvg(null);
      return;
    }
    const themeKey = (document.documentElement.dataset.theme === "light" ? "l:" : "d:") + source;
    const hit = cache.get(themeKey);
    if (hit) {
      setSvg(hit);
      setError(null);
      return;
    }
    let dead = false;
    const seq = ++seqRef.current;
    void (async () => {
      try {
        const rendered = await renderDiagram(v.dsl);
        if (dead || seq !== seqRef.current) return;
        cacheSet(themeKey, rendered);
        setSvg(rendered);
        setError(null);
      } catch (e) {
        if (dead || seq !== seqRef.current) return;
        setError(t("布局失败：") + (e instanceof Error ? e.message : String(e)));
      }
    })();
    return () => {
      dead = true;
    };
  }, [source, streaming, epoch]);

  if (streaming) {
    return (
      <div className="mmd-block mmd-pending">
        <div className="mmd-pending-note">{t("框架图绘制中…")}</div>
        <pre className="mmd-raw"><code>{source}</code></pre>
      </div>
    );
  }
  if (error) {
    return (
      <div className="mmd-block mmd-error">
        <div className="mmd-error-note">{t("框架图有误：")}{error}{t(" — 显示源码")}</div>
        <pre className="mmd-raw"><code>{source}</code></pre>
      </div>
    );
  }
  if (!svg) {
    return (
      <div className="mmd-block mmd-loading">
        <div className="mmd-loading-bar" />
      </div>
    );
  }
  return (
    <div className="mmd-block">
      <div className="mmd-toolbar">
        <button type="button" className="mmd-tool" onClick={() => setLightbox(true)}>{t("放大查看")}</button>
        <button type="button" className="mmd-tool" onClick={() => {
          void navigator.clipboard.writeText(source);
          setCopied("src");
          window.setTimeout(() => setCopied((c) => (c === "src" ? null : c)), 1200);
        }}>{copied === "src" ? t("已复制") : t("复制源码")}</button>
        <button type="button" className="mmd-tool" onClick={() => void copyImageOf(svg, setCopied)}>{copied === "img" ? t("已复制") : t("复制图片")}</button>
      </div>
      <div className="mmd-canvas dg-clickable" title={t("点击放大")} onClick={() => setLightbox(true)} dangerouslySetInnerHTML={{ __html: svg }} />
      {lightbox && (
        <DiagramLightbox svg={svg} onClose={() => setLightbox(false)} onCopyImage={() => void copyImageOf(svg, setCopied)} />
      )}
    </div>
  );
}

async function copyImageOf(svg: string, setCopied: (v: "img" | null) => void): Promise<void> {
  try {
    const light = document.documentElement.dataset.theme === "light";
    const blob = new Blob([svg], { type: "image/svg+xml;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    try {
      const img = new Image();
      await new Promise<void>((res, rej) => {
        img.onload = () => res();
        img.onerror = () => rej(new Error("decode"));
        img.src = url;
      });
      const scale = 2;
      const canvas = document.createElement("canvas");
      canvas.width = (img.naturalWidth || 800) * scale;
      canvas.height = (img.naturalHeight || 600) * scale;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.fillStyle = light ? "#ffffff" : "#1a1a1c";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      const png = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/png"));
      if (!png) return;
      await navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
      setCopied("img");
      window.setTimeout(() => setCopied(null), 1200);
    } finally {
      URL.revokeObjectURL(url);
    }
  } catch {
    /* clipboard needs a focused window — quiet no-op in automation */
  }
}

// shared-lite theme epoch: same observer pattern as MermaidBlock, duplicated
// small to keep the two engines independently deletable
const listeners = new Set<() => void>();
let armed = false;
function useThemeEpochLite(): number {
  const [epoch, setEpoch] = useState(0);
  useEffect(() => {
    if (!armed && typeof document !== "undefined") {
      armed = true;
      new MutationObserver(() => listeners.forEach((fn) => fn())).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    }
    const bump = () => setEpoch((n) => n + 1);
    listeners.add(bump);
    return () => {
      listeners.delete(bump);
    };
  }, []);
  return epoch;
}
