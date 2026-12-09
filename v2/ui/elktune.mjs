// offline elk parameter sweep — numeric quality metrics, zero packaging cost.
// replicates DiagramBlock's graph construction with a realistic zigzag-prone
// input (3 groups, bidirectional cross-group edges — exactly what AI produces)
import ELK from "elkjs/lib/elk.bundled.js";
const elk = new ELK();

// realistic input mimicking the deployed test diagram
const nodes = [
  { id: "ui", label: "Apix 前端 (React)", w: 150, h: 40 },
  { id: "render", label: "会话时间线渲染", w: 140, h: 40 },
  { id: "bridge", label: "pi-host 桥接进程", w: 150, h: 40 },
  { id: "store", label: "会话与状态存储", w: 140, h: 40 },
  { id: "pi", label: "pi Agent 运行时", w: 140, h: 40 },
  { id: "tools", label: "工具与 Skill 执行", w: 150, h: 40 },
  { id: "llm", label: "LLM 供应商", w: 120, h: 40 },
];
const groups = [
  { id: "fe", label: "前端层", nodes: ["ui", "render"] },
  { id: "host", label: "宿主层", nodes: ["bridge", "store"] },
  { id: "core", label: "引擎层", nodes: ["pi", "tools"] },
];
const edges = [
  { from: "ui", to: "bridge", label: "JSON-RPC" },
  { from: "bridge", to: "ui", label: "事件流" },
  { from: "bridge", to: "pi", label: "命令下发" },
  { from: "pi", to: "bridge", label: "事件回传" },
  { from: "pi", to: "tools", label: "工具调用" },
  { from: "tools", to: "pi", label: "执行结果" },
  { from: "pi", to: "llm", label: "api 请求" },
  { from: "render", to: "ui", label: "" },
];

function buildGraph(params, perGroupPadding) {
  const groupOf = new Map();
  for (const g of groups) for (const ref of g.nodes) groupOf.set(ref, g);
  const children = [];
  for (const g of groups) {
    const members = nodes.filter((n) => groupOf.get(n.id)?.id === g.id);
    if (!members.length) continue;
    const child = {
      id: "__g_" + g.id,
      labels: [{ text: g.label }],
      children: members.map((n) => ({ id: n.id, width: n.w, height: n.h })),
    };
    if (perGroupPadding) child.layoutOptions = { "elk.padding": perGroupPadding };
    children.push(child);
  }
  const loose = nodes.filter((n) => !groupOf.has(n.id));
  children.push(...loose.map((n) => ({ id: n.id, width: n.w, height: n.h })));
  return {
    id: "root",
    layoutOptions: params,
    children,
    edges: edges.map((e, i) => ({
      id: "e" + i,
      sources: [e.from],
      targets: [e.to],
      labels: e.label ? [{ text: e.label, width: 70, height: 18 }] : undefined,
    })),
  };
}

function absolutize(laid) {
  const out = new Map();
  const gs = [];
  const walk = (n, ox, oy) => {
    for (const c of n.children ?? []) {
      const ax = ox + (c.x ?? 0), ay = oy + (c.y ?? 0);
      if (c.id.startsWith("__g_")) gs.push({ id: c.id, ax, ay, w: c.width, h: c.height });
      else out.set(c.id, { ax, ay, w: c.width, h: c.height });
      walk(c, ax, ay);
    }
  };
  walk(laid, 0, 0);
  return { nodes: out, groups: gs, edges: laid.edges ?? [], W: laid.width, H: laid.height };
}

function metrics(laid) {
  const { nodes, groups, W, H } = absolutize(laid);
  // 1. containment violation: how far nodes poke outside their group
  let viol = 0;
  for (const g of groups) {
    const members = [...nodes.entries()].filter(([,]) => true);
    void members;
  }
  // group membership via original groups def
  const gm = new Map();
  for (const g of groups) for (const ref of (groupsDef.find((x) => "__g_" + x.id === g.id)?.nodes ?? [])) gm.set(ref, g);
  for (const [nid, r] of nodes) {
    const g = gm.get(nid);
    if (!g) continue;
    const dx = Math.max(0, g.ax - r.ax, r.ax + r.w - (g.ax + g.w));
    const dy = Math.max(0, g.ay - r.ay, r.ay + r.h - (g.ay + g.h));
    viol += dx + dy;
  }
  // 2. node-node overlap area
  let overlap = 0;
  const arr = [...nodes.values()];
  for (let i = 0; i < arr.length; i++)
    for (let j = i + 1; j < arr.length; j++) {
      const a = arr[i], b = arr[j];
      const ox = Math.max(0, Math.min(a.ax + a.w, b.ax + b.w) - Math.max(a.ax, b.ax));
      const oy = Math.max(0, Math.min(a.ay + a.h, b.ay + b.h) - Math.max(a.ay, b.ay));
      overlap += ox * oy;
    }
  // 3. compactness: bounding area per node
  const area = (W * H) / nodes.size;
  // 4. aspect balance (huge empty horizontal bands are ugly)
  const aspect = W / Math.max(1, H);
  return { viol, overlap, area: Math.round(area), aspect: aspect.toFixed(2), W, H };
}
const groupsDef = groups;

const VARIANTS = {
  current: {
    "elk.algorithm": "layered",
    "elk.direction": "DOWN",
    "elk.hierarchyHandling": "INCLUDE_CHILDREN",
    "elk.edgeRouting": "ORTHOGONAL",
    "elk.spacing.nodeNode": "36",
    "elk.layered.spacing.nodeNodeBetweenLayers": "56",
    "elk.spacing.componentComponent": "48",
    "elk.padding": "[top=36,left=20,bottom=20,right=20]",
    "elk.spacing.edgeLabel": "6",
    "elk.layered.spacing.edgeNodeBetweenLayers": "24",
  },
  brandes: {
    "elk.algorithm": "layered",
    "elk.direction": "DOWN",
    "elk.hierarchyHandling": "INCLUDE_CHILDREN",
    "elk.edgeRouting": "ORTHOGONAL",
    "elk.layered.nodePlacement.strategy": "BRANDES_KOEPF",
    "elk.layered.cycleBreaking.strategy": "GREEDY",
    "elk.layered.layering.strategy": "NETWORK_SIMPLEX",
    "elk.spacing.nodeNode": "32",
    "elk.layered.spacing.nodeNodeBetweenLayers": "48",
    "elk.spacing.componentComponent": "40",
    "elk.padding": "[top=34,left=18,bottom=16,right=18]",
    "elk.spacing.edgeLabel": "6",
    "elk.layered.spacing.edgeNodeBetweenLayers": "20",
    "elk.layered.nodePlacement.bk.fixedAlignment": "BALANCED",
  },
  thorough: {
    "elk.algorithm": "layered",
    "elk.direction": "DOWN",
    "elk.hierarchyHandling": "INCLUDE_CHILDREN",
    "elk.edgeRouting": "ORTHOGONAL",
    "elk.layered.nodePlacement.strategy": "BRANDES_KOEPF",
    "elk.layered.cycleBreaking.strategy": "GREEDY_MODEL_ORDER",
    "elk.layered.layering.strategy": "NETWORK_SIMPLEX",
    "elk.layered.crossingMinimization.strategy": "LAYER_SWEEP",
    "elk.layered.crossingMinimization.semiInteractive": "true",
    "elk.spacing.nodeNode": "28",
    "elk.layered.spacing.nodeNodeBetweenLayers": "44",
    "elk.spacing.componentComponent": "36",
    "elk.padding": "[top=32,left=16,bottom=14,right=16]",
    "elk.spacing.edgeLabel": "5",
    "elk.layered.spacing.edgeNodeBetweenLayers": "16",
    "elk.layered.nodePlacement.bk.fixedAlignment": "BALANCED",
    "elk.layered.compaction.connectedComponents": "true",
  },
};

const which = process.argv[2] ? [process.argv[2]] : Object.keys(VARIANTS);
for (const name of which) {
  const g = buildGraph(VARIANTS[name], "[top=30,left=14,bottom=12,right=14]");
  const laid = await elk.layout(g);
  const m = metrics(laid);
  console.log(name, JSON.stringify(m));
}
// dump detailed positions for the best variant when asked
if (process.argv[3] === "dump") {
  const g = buildGraph(VARIANTS[process.argv[2]], "[top=30,left=14,bottom=12,right=14]");
  const laid = await elk.layout(g);
  const { nodes: an, groups: ag } = absolutize(laid);
  for (const g of ag) console.log("GROUP", g.id, g.ax, g.ay, g.w, g.h);
  for (const [id, r] of an) console.log("NODE", id, r.ax, r.ay, r.w, r.h);
}
