// offline visual loop: elk layout + exact DiagramBlock render logic -> svg file
// then msedge headless screenshots it. zero packaging iteration cost.
import ELK from "elkjs/lib/elk.bundled.js";
import { writeFileSync } from "node:fs";
import { execSync } from "node:child_process";
const elk = new ELK();

// ---- test input: default fixture, or a json file passed as argv[2] ----
import { readFileSync, existsSync } from "node:fs";
const dslFile = process.argv[2];
const dslDefault = {
  direction: "TD",
  groups: [
    { id: "fe", label: "前端层", nodes: ["ui", "render"] },
    { id: "host", label: "宿主层", nodes: ["bridge", "store"] },
    { id: "core", label: "引擎层", nodes: ["pi", "tools"] },
  ],
  nodes: [
    { id: "ui", label: "Apix 前端 (React)" },
    { id: "render", label: "会话时间线渲染" },
    { id: "bridge", label: "pi-host 桥接进程" },
    { id: "store", label: "会话与状态存储" },
    { id: "pi", label: "pi Agent 运行时" },
    { id: "tools", label: "工具与 Skill 执行" },
    { id: "llm", label: "LLM 供应商" },
  ],
  edges: [
    { from: "ui", to: "bridge", label: "JSON-RPC" },
    { from: "bridge", to: "ui", label: "事件流" },
    { from: "bridge", to: "pi", label: "命令下发" },
    { from: "pi", to: "bridge", label: "事件回传" },
    { from: "pi", to: "tools", label: "工具调用" },
    { from: "tools", to: "pi", label: "执行结果" },
    { from: "pi", to: "llm", label: "api 请求" },
    { from: "ui", to: "render", label: "写入" },
  ],
};
const dsl = dslFile && existsSync(dslFile) ? JSON.parse(readFileSync(dslFile, "utf8")) : dslDefault;

// mock of measure() — close enough approximation: cjk ~13.5px, latin ~7.5px
function measure(label) {
  let w = 0;
  for (const ch of label) w += ch.charCodeAt(0) > 255 ? 13.5 : 7.8;
  return { w: Math.ceil(w) + 28, h: 40 };
}
function esc(s) {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
function smoothPath(pts, r = 10) {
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

// opposing edge pairs (a→b, b→a) are a bidirectional CHANNEL semantically —
// merging them into one line with arrows at both ends kills the giant outside
// loops backward edges otherwise route, and halves edge count. this is the
// renderer-level semantic win custom engines can do and mermaid never will
function mergeChannels(edges) {
  const byPair = new Map();
  const out = [];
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

const params = JSON.parse(process.argv[3] ?? "{}");
async function render() {
  const lr = dsl.direction === "LR";
  const groupOf = new Map();
  for (const g of dsl.groups ?? []) for (const ref of g.nodes) groupOf.set(ref, g);
  const nodeKids = (list) => list.map((n) => { const m = measure(n.label); return { id: n.id, width: m.w, height: m.h }; });
  const grouped = new Map();
  const loose = [];
  for (const n of dsl.nodes) {
    const g = groupOf.get(n.id);
    if (g) { if (!grouped.has(g.id)) grouped.set(g.id, []); grouped.get(g.id).push(n); } else loose.push(n);
  }
  const children = [];
  for (const g of dsl.groups ?? []) {
    const members = grouped.get(g.id) ?? [];
    if (!members.length) continue;
    children.push({
      id: "__g_" + g.id,
      labels: [{ text: g.label }],
      layoutOptions: { "elk.padding": "[top=34,left=16,bottom=14,right=16]", "elk.layered.spacing.nodeNodeBetweenLayers": "64" },
      children: nodeKids(members),
    });
  }
  children.push(...nodeKids(loose));
  const channels = mergeChannels(dsl.edges ?? []);
  // labels are NOT given to elk — its multi-label placement is unreliable
  // (labels escape to the diagram corner). we keep them on the edge object
  // and position them ourselves at the dominant segment's midpoint
  const elkEdges = channels.map((e, i) => ({
    id: "e" + i, sources: [e.from], targets: [e.to],
    _bidir: e.bidir, _labels: e.labels, _from: e.from, _to: e.to,
  }));
  const base = {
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
    "elk.layered.nodePlacement.strategy": "BRANDES_KOEPF",
    "elk.layered.nodePlacement.bk.fixedAlignment": "BALANCED",
    "elk.layered.cycleBreaking.strategy": "GREEDY",
    "elk.layered.layering.strategy": "NETWORK_SIMPLEX",
  };
  const graph = { id: "root", layoutOptions: { ...base, ...params }, children, edges: elkEdges };
  const laid = await elk.layout(graph);
  if (process.env.DG_DEBUG) {
    const dump = [];
    const walkDump = (n) => {
      for (const e of n.edges ?? []) dump.push(e);
      for (const c of n.children ?? []) walkDump(c);
    };
    walkDump(laid);
    // verify the parent-relative hypothesis: print every group's origin and
    // every node's position within its parent, plus which container holds each edge
    const walkNodes = (n, path) => {
      for (const c of n.children ?? []) {
        console.log("node", c.id, "at", Math.round(c.x ?? 0) + "," + Math.round(c.y ?? 0), "in", n.id, "size", Math.round(c.width ?? 0) + "x" + Math.round(c.height ?? 0));
        walkNodes(c, path + "/" + c.id);
      }
    };
    walkNodes(laid, "");
    for (const e of dump) {
      const secs = (e.sections ?? []).map((s) =>
        [s.startPoint, ...(s.bendPoints ?? []), s.endPoint].map((p) => Math.round(p.x) + "," + Math.round(p.y)).join(" -> ")
      );
      console.log(e.id, "labels:", JSON.stringify(e._labels), "|", secs.join(" || "));
    }
  }
  // canvas padding: self-positioned edge labels are not part of elk's size
  // accounting — without slack they clip at the canvas edge
  const PAD = 6;
  const W = Math.ceil((laid.width ?? 400) + 1 + PAD * 2), H = Math.ceil((laid.height ?? 300) + 1 + PAD * 2);

  // dark theme tokens (verify dark; light is the same logic)
  const fg = "#ecece7", fg2 = "#b8b8b2", fg3 = "#9a9a94";
  const bg2 = "#1c1c1e", bg3 = "#262628";
  const lineStrong = "rgba(236,236,231,0.28)", lineSubtle = "rgba(236,236,231,0.12)";
  const clusterFill = "rgba(255,255,255,0.03)";
  const paper = "#141414";

  const parts = [];
  parts.push(`<defs><marker id="dg-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="${fg2}"/></marker></defs>`);
  parts.push(`<rect x="0" y="0" width="${W}" height="${H}" fill="${paper}"/>`);
  const nodeMap = new Map(), groupBoxes = [];
  const allEdges = [];
  const groupOffset = new Map();
  const walkAbs = (n, ox, oy) => {
    for (const e of n.edges ?? []) allEdges.push(e);
    for (const c of n.children ?? []) {
      const ax = ox + (c.x ?? 0), ay = oy + (c.y ?? 0);
      if (c.id.startsWith("__g_")) { groupBoxes.push({ g: c, ax, ay }); groupOffset.set(c.id, { ox: ax, oy: ay }); }
      else nodeMap.set(c.id, { n: c, ax, ay });
      walkAbs(c, ax, ay);
    }
  };
  walkAbs(laid, 0, 0);
  // elk quirk proven numerically: intra-group edge coordinates are relative to
  // the lowest common ancestor GROUP, but elk does NOT move them into the
  // group's output edge list — they stay wherever declared. so container
  // membership can't be trusted; compute the LCA group from the DSL instead
  // (flat groups: same group → group frame, anything else → root frame)
  const edgeOffset = (e) => {
    const gA = groupOf.get(e._from), gB = groupOf.get(e._to);
    if (gA && gB && gA.id === gB.id) return groupOffset.get("__g_" + gA.id) ?? { ox: 0, oy: 0 };
    return { ox: 0, oy: 0 };
  };
  const captionParts = [];
  for (const { g, ax, ay } of groupBoxes) {
    const label = g.labels?.[0]?.text ?? "";
    const capW = (measure(label).w - 28) * 0.85;
    parts.push(
      `<rect x="${ax}" y="${ay}" width="${g.width}" height="${g.height}" rx="12" fill="${clusterFill}" stroke="${lineSubtle}" stroke-width="1"/>`,
    );
    // caption gets a backing chip in the same design language as edge labels:
    // elk routes edges through group padding (geometrically unavoidable —
    // channels must cross the border somewhere), bare text got threaded by
    // lines in the wild. drawn LAST so lines pass underneath the chip;
    // as a bonus it reads as a proper group "tab"
    captionParts.push(
      `<rect x="${ax + 6}" y="${ay + 5}" width="${capW + 16}" height="20" rx="6" fill="${bg2}" stroke="${lineSubtle}" stroke-width="1"/>`,
      `<text x="${ax + 14}" y="${ay + 19}" fill="${fg3}" font-size="11.5" font-weight="500">${esc(label)}</text>`,
    );
  }
  const labelParts = [];
  // node boxes for collision testing (inflated by a small margin) — a label
  // hidden under a node is worse than no label, and elk knows nothing about
  // our self-positioned chips
  const boxes = [...nodeMap.values()].map(({ n, ax, ay }) => ({
    x1: ax - 3, y1: ay - 3, x2: ax + (n.width ?? 0) + 3, y2: ay + (n.height ?? 0) + 3,
  }));
  // group caption zones join the collision set — the caption is real text
  // painted at the group's top-left, and edge labels sliding into it read as
  // garbled overlap (caught in the wild: 「入口层」 under https chips)
  for (const { g, ax, ay } of groupBoxes) {
    const capW = (measure(g.labels?.[0]?.text ?? "").w - 28) * 0.85;
    boxes.push({ x1: ax + 6, y1: ay + 4, x2: ax + 20 + capW, y2: ay + 28 });
  }
  // placed label boxes join the collision set as edges are processed —
  // parallel channels in narrow corridors otherwise stack their labels
  // onto the exact same spot (label-label collision is invisible to nodes)
  const hits = (rx1, ry1, rx2, ry2) =>
    boxes.some((b) => rx1 < b.x2 && rx2 > b.x1 && ry1 < b.y2 && ry2 > b.y1);
  // PASS 1: draw every edge path and collect its segments. label placement
  // needs the complete line geometry of ALL edges up front — a chip stamped
  // over a parallel neighbor line erases a segment of it (the "gap" defect
  // caught in the wild), and text straddling a foreign line is the other
  // half of the same complaint
  const lineSegs = []; // {x1,y1,x2,y2,edge}
  const edgeJob = [];
  for (const e of allEdges) {
    const bidirMark = e._bidir ? ' marker-start="url(#dg-arrow)"' : "";
    const { ox, oy } = edgeOffset(e);
    const allPts = [];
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
        const segs = [];
        for (let i = 0; i < pts.length - 1; i++) {
          segs.push({ i, len: Math.hypot(pts[i + 1].x - pts[i].x, pts[i + 1].y - pts[i].y) });
        }
        segs.sort((a, b) => b.len - a.len);
        // candidate grid: each segment × each side × small perpendicular
        // shifts. tight zigzag corridors (bidir channels especially) often
        // have no room at the exact midpoint but plenty half a node-height
        // up or down — the shifts win those cases without covering node text
        const candidates = [];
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
        // graceful degradation: score every in-candidate by overlap — node /
        // caption / placed-label boxes count as area, FOREIGN edge lines as
        // crossing length weighted heavily (a chip stamped over a parallel
        // line erases it visually — the "gap" defect). the label's own edge
        // is exempt: straddling it on horizontal runs is the classic look
        const overlapArea = (x1, y1, x2, y2) => {
          let area = 0;
          for (const b of boxes) {
            const ox2 = Math.min(x2, b.x2), ox1 = Math.max(x1, b.x1);
            const oy2 = Math.min(y2, b.y2), oy1 = Math.max(y1, b.y1);
            if (ox2 > ox1 && oy2 > oy1) area += (ox2 - ox1) * (oy2 - oy1);
          }
          return area;
        };
        const linePenalty = (x1, y1, x2, y2) => {
          let len = 0;
          for (const s of lineSegs) {
            if (s.edge === e.id) continue;
            if (s.x1 === s.x2) {
              // vertical segment: overlap if x inside rect and y-ranges cross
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
        let placed = null, bestScore = Infinity;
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
          const lyy = placed.by + li * 20;
          // center narrower labels within the stack block
          const lx = placed.bx + (maxTw - tw) / 2;
          labelParts.push(
            `<rect x="${lx - 5}" y="${lyy}" width="${tw + 10}" height="18" rx="6" fill="${bg2}"/>`,
            `<text x="${lx + tw / 2}" y="${lyy + 13}" fill="${fg3}" font-size="11.5" text-anchor="middle">${esc(t)}</text>`,
          );
        });
        // the placed stack joins the collision set — later edges route their
        // labels around it (greedy in edge order; good enough in practice)
        boxes.push({
          x1: placed.bx - 5, y1: placed.by,
          x2: placed.bx + maxTw + 15, y2: placed.by + totalH,
        });
      }
    }
  }
  for (const [nid, { n, ax, ay }] of nodeMap) {
    const label = (dsl.nodes.find((dn) => dn.id === nid)?.label) ?? nid;
    const cx = ax + (n.width ?? 0) / 2, cy = ay + (n.height ?? 0) / 2;
    parts.push(
      `<rect x="${ax}" y="${ay}" width="${n.width}" height="${n.height}" rx="9" fill="${bg3}" stroke="${lineStrong}" stroke-width="1"/>`,
      `<text x="${cx}" y="${cy + 4.5}" fill="${fg}" font-size="13.5" font-weight="500" text-anchor="middle">${esc(label)}</text>`,
    );
  }
  // labels draw LAST — collision avoidance is best-effort, but a chip over a
  // node is still readable while a hidden chip is information loss
  parts.push(...labelParts);
  parts.push(...captionParts);
  return { svg: `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="MiSans VF, Segoe UI, Microsoft YaHei, sans-serif">${parts.join("")}</svg>`, W, H };
}

const { svg, W, H } = await render();
writeFileSync("elktest.svg", svg);
console.log("svg written", W, "x", H);
// edge headless screenshot
const edge = `"C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe"`;
try {
  execSync(`${edge} --headless --disable-gpu --screenshot="C:\\projects\\APIX\\v2\\ui\\elktest.png" --window-size=${W + 40},${H + 40} "file:///C:/projects/APIX/v2/ui/elktest.svg"`, { stdio: "pipe", shell: "cmd.exe" });
  console.log("png written");
} catch (e) {
  console.log("edge screenshot failed:", String(e).slice(0, 200));
}
