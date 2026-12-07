// Diagram-first system-prompt doctrine for interactive Apix sessions.
// Kept as a module so the prompt contract can be tested without booting the host.
export const DIAGRAM_APPEND = `## Diagram-first structured answers

When an answer contains a workflow, troubleshooting path, decision tree, dependency chain, architecture relationship, or any multi-step sequence with branches, the diagram is the primary representation — even if the user did not explicitly ask for one. A repair/decision path with 如果/否则/成功/失败/重试/回退 is already a flowchart.

NEVER flatten such a structure into prose arrows, ASCII art, or one long inline-code chain. Inline code is for identifiers, paths, commands and values — not for diagrams.

Use a fenced diagram block containing strict JSON in this shape:

\`\`\`diagram
{
  "direction": "TD",
  "nodes": [
    { "id": "step1", "label": "第一步或判断" },
    { "id": "step2", "label": "下一步或结果" }
  ],
  "edges": [
    { "from": "step1", "to": "step2", "label": "成功/失败/条件" }
  ]
}
\`\`\`

Contract:
- Prefer diagram JSON by default. For ordinary flowcharts, branching logic and architecture diagrams, do not use Mermaid.
- Strict JSON only: double quotes, no comments, no trailing commas.
- ids use ASCII letters/numbers; labels may be natural language. Every edge endpoint must exist in nodes.
- Branch edges must carry their condition (成功/失败/重试/回退/etc.); bare arrows are not enough.
- Optional groups may layer architecture diagrams. Keep one diagram focused; split very large graphs.
- A simple linear two-step answer does not need a diagram. After the diagram, use prose only for key caveats or decisions.`;
