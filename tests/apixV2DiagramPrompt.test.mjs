// Apix v2 diagram-first prompt contract.
// The prompt is behavior-critical host configuration: if it regresses, models
// flatten branching repair plans into unreadable inline-code arrow chains even
// though the v2 renderer has a native diagram pipeline.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { DIAGRAM_APPEND } from "../v2/pi-host/prompts/diagram-append.mjs";

test("diagram prompt makes implicit branching structures diagram-first", () => {
	assert.match(DIAGRAM_APPEND, /even if the user did not explicitly ask/i);
	assert.match(DIAGRAM_APPEND, /如果\/否则\/成功\/失败\/重试\/回退/);
	assert.match(DIAGRAM_APPEND, /NEVER flatten[\s\S]*inline-code chain/i);
	assert.match(DIAGRAM_APPEND, /ordinary flowcharts, branching logic and architecture diagrams, do not use Mermaid/i);
});

test("diagram prompt embeds a valid renderer-compatible JSON example", () => {
	const fence = DIAGRAM_APPEND.match(/```diagram\s*([\s\S]*?)```/);
	assert.ok(fence, "prompt must show the exact diagram fence shape");
	const example = JSON.parse(fence[1]);
	assert.ok(Array.isArray(example.nodes) && example.nodes.length >= 2);
	assert.ok(Array.isArray(example.edges) && example.edges.length >= 1);
	const ids = new Set(example.nodes.map((node) => node.id));
	for (const node of example.nodes) {
		assert.match(node.id, /^[A-Za-z0-9]+$/, "example node ids must follow the renderer-safe ASCII contract");
		assert.equal(typeof node.label, "string");
	}
	for (const edge of example.edges) {
		assert.ok(ids.has(edge.from), `edge references missing source ${edge.from}`);
		assert.ok(ids.has(edge.to), `edge references missing target ${edge.to}`);
		assert.equal(typeof edge.label, "string", "branch examples should label their condition");
	}
});

test("pi-host wires the shared diagram append into interactive session prompts", () => {
	const source = readFileSync(new URL("../v2/pi-host/host.mjs", import.meta.url), "utf8");
	assert.match(source, /import\s*\{\s*DIAGRAM_APPEND\s*\}\s*from\s*["']\.\/prompts\/diagram-append\.mjs["']/);
	assert.match(source, /const\s+appends\s*=\s*\[[^\]]*\bDIAGRAM_APPEND\b[^\]]*\]/);
});
