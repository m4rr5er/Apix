import ELK from "elkjs/lib/elk.bundled.js";
const elk = new ELK();
const graph = {
  id: "root",
  layoutOptions: {
    "elk.algorithm": "layered", "elk.direction": "DOWN",
    "elk.hierarchyHandling": "INCLUDE_CHILDREN",
    "elk.edgeRouting": "ORTHOGONAL",
    "elk.spacing.nodeNode": "32",
    "elk.layered.spacing.nodeNodeBetweenLayers": "48",
    "elk.spacing.componentComponent": "40",
    "elk.padding": "[top=20,left=18,bottom=18,right=18]",
    "elk.layered.nodePlacement.strategy": "BRANDES_KOEPF",
    "elk.layered.nodePlacement.bk.fixedAlignment": "BALANCED",
    "elk.layered.cycleBreaking.strategy": "GREEDY",
    "elk.layered.layering.strategy": "NETWORK_SIMPLEX",
  },
  children: [
    { id: "__g_fe", labels: [{ text: "前端层" }], layoutOptions: { "elk.padding": "[top=34,left=16,bottom=14,right=16]" },
      children: [
        { id: "ui", width: 150, height: 40 },
        { id: "render", width: 140, height: 40 },
      ] },
    { id: "__g_host", labels: [{ text: "宿主层" }], layoutOptions: { "elk.padding": "[top=34,left=16,bottom=14,right=16]" },
      children: [
        { id: "bridge", width: 150, height: 40 },
        { id: "store", width: 140, height: 40 },
      ] },
    { id: "__g_core", labels: [{ text: "引擎层" }], layoutOptions: { "elk.padding": "[top=34,left=16,bottom=14,right=16]" },
      children: [
        { id: "pi", width: 140, height: 40 },
        { id: "tools", width: 150, height: 40 },
      ] },
    { id: "llm", width: 120, height: 40 },
  ],
  edges: [
    { id: "e0", sources: ["ui"], targets: ["bridge"] },
    { id: "e1", sources: ["bridge"], targets: ["pi"] },
    { id: "e2", sources: ["pi"], targets: ["tools"] },
    { id: "e3", sources: ["pi"], targets: ["llm"] },
    { id: "e4", sources: ["ui"], targets: ["render"] },
  ],
};
const laid = await elk.layout(graph);
const allEdges = [];
const collect = (n) => { for (const e of n.edges ?? []) allEdges.push({ e, where: n.id }); for (const c of n.children ?? []) collect(c); };
collect(laid);
for (const { e, where } of allEdges) {
  console.log(e.id, "container:", where, "sections:", (e.sections ?? []).length);
  for (const s of e.sections ?? []) {
    const pts = [s.startPoint, ...(s.bendPoints ?? []), s.endPoint].map((p) => Math.round(p.x) + "," + Math.round(p.y)).join(" -> ");
    console.log("  ", pts);
  }
}
