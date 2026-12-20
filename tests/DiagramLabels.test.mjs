// Diagram edge-label wrapping plus the Graphviz WASM integration: long lists
// become multiline labels, and Graphviz reserves their space during layout.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const labels = loadTsCommonJs("app/ui/src/components/diagramLabels.ts");

test("labels wrap at semantic separators and never exceed the chip width", () => {
	const measure = (text) => text.length * 8;
	const lines = labels.wrapDiagramLabel("可能的爱 8.6 / 黑球 8.7 / 欢迎来龙餐馆 8.7", labels.DIAGRAM_LABEL_MAX_WIDTH, measure);
	assert.ok(lines.length >= 3);
	for (const line of lines) assert.ok(measure(line) <= labels.DIAGRAM_LABEL_MAX_WIDTH, line);
});

test("an unbroken long label wraps by character and empty labels stay one line", () => {
	const measure = (text) => text.length * 8;
	const lines = labels.wrapDiagramLabel("这是一个没有分隔符的超长电影标签", 80, measure);
	assert.ok(lines.length >= 2);
	assert.equal(JSON.stringify(labels.wrapDiagramLabel("", 80, measure)), JSON.stringify([""]));
	const source = readFileSync(new URL("../app/ui/src/components/DiagramBlock.tsx", import.meta.url), "utf8");
	assert.match(source, /@hpcc-js\/wasm-graphviz/);
	assert.match(source, /Graphviz\.load\(\)/);
	assert.match(source, /wrappedDotLabel/);
	assert.match(source, /paint-order: stroke/);
	assert.match(source, /EDGE_COLOR_TOKENS/);
	assert.match(source, /fontcolor=\$\{dotQuote\(color\)\}/);
	assert.match(source, /splines=ortho/);
	assert.match(source, /ranksep=1.2/);
});
