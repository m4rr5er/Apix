import test from "node:test";
import assert from "node:assert/strict";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";
const { evidenceBlocks, projectReply, riskExcerpts, safeDiagram, safeInlinePicture, revealDelay } = loadTsCommonJs("app/ui/src/workbench/bubblePolicy.ts");
test("one settled message projects prose, a complete GFM grid and a diagram in order", () => {
	const source = "老板，数据齐了。两种方案都能用！\n\n| 版本 | 时间 |\n|:--|--:|\n| v1.2 | 12.5 |\n| `@A` | 8 |\n\n```mermaid\nflowchart LR\nA --> B\n```\n\n我建议第二种。";
	const evidence = evidenceBlocks(source);
	assert.equal(evidence.map((n) => n.type).join(), "paragraph,table,code,paragraph");
	assert.equal(evidence[0].children[0].value, "老板，数据齐了。两种方案都能用！");
	assert.equal(evidence[1].align[1], "right");
	const { blocks } = projectReply(source, "林总");
	assert.equal(blocks.map((b) => b.node.type).join(), "paragraph,paragraph,table,code,paragraph");
	assert.equal(blocks[0].node.children[0].value, "林总，数据齐了。");
	assert.equal(blocks[2].node.children.length, 3);
	assert.equal(blocks[2].node.align[1], "right");
	assert.equal(blocks[3].node.value, "flowchart LR\nA --> B");
	assert.equal(projectReply(source).blocks[0].node.children[0].value, "老板，数据齐了。");
});
test("code, URLs, quotes, numbered items and decimal values retain meaning", () => {
	for (const source of ['`say("no.")`', "> 老板，问个问题。\n> 可以吗？", "1. 第一步。\n2. 第二步。", "https://example.test/x?a=1.2", "费用 9.8 元。", "![输入](attachment:input)"]) assert.equal(projectReply(source).blocks.length, 1);
	assert.equal(projectReply("Ready. Next?").blocks.length, 2);
	const long = projectReply("进度。".repeat(60) + "结果未知。");
	assert.ok(long.priority && long.blocks[0].report);
	assert.equal(riskExcerpts("报告正文。".repeat(160) + "结果未知，需要核对。")[0], "结果未知，需要核对。");
	assert.ok(riskExcerpts("正文".repeat(600) + "未通过")[0].includes("未通过"));
	assert.ok(revealDelay(3) < revealDelay(40));
	assert.ok(revealDelay(10000) < 1000);
});
test("only bounded diagrams and inline raster sources are eligible for preview", () => {
	assert.ok(safeDiagram("mermaid", 'flowchart LR\nA["输入"] --> B["预览"]'));
	assert.ok(safeDiagram("mermaid", "xychart-beta\n x-axis [A,B]\n line [10,20]"));
	for (const s of ["%%{init: {}}%%\nflowchart LR", 'flowchart LR\nclick A "https://example.test"', 'graph LR\nA["<img>"]', "graph LR\n" + "X".repeat(12000)]) assert.equal(safeDiagram("mermaid", s), false);
	assert.equal(safeDiagram("diagram", '{"nodes":[{}],"edges":{}}'), false);
	assert.ok(safeDiagram("diagram", '<!DOCTYPE html><html><body><svg viewBox="0 0 10 10"></svg></body></html>'));
	assert.equal(safeDiagram("diagram", "<p>not a diagram</p>"), false);
	for (const s of ["https://example.test/p.png", "file:///a.png", "data:image/svg+xml;base64,xxx", "data:image/png;base64,xxx"]) assert.equal(safeInlinePicture(s), false);
	assert.equal(safeInlinePicture("data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="), true);
});
