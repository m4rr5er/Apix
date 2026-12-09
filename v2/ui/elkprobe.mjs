import ELK from 'elkjs/lib/elk.bundled.js';
const elk = new ELK();
const graph = {
  id: "root",
  layoutOptions: {
    "elk.algorithm": "layered",
    "elk.direction": "DOWN",
    "elk.hierarchyHandling": "INCLUDE_CHILDREN",
    "elk.edgeRouting": "ORTHOGONAL",
    "elk.padding": "[top=36,left=20,bottom=20,right=20]",
  },
  children: [
    { id: "__g_host", labels: [{text:"宿主层"}], children: [
      { id: "bridge", width: 120, height: 40 },
      { id: "store", width: 130, height: 40 },
    ]},
    { id: "ui", width: 110, height: 40 },
  ],
  edges: [
    { id: "e0", sources: ["ui"], targets: ["bridge"] },
    { id: "e1", sources: ["bridge"], targets: ["store"] },
  ],
};
const r = await elk.layout(graph);
console.log(JSON.stringify(r, null, 1).slice(0, 1600));
