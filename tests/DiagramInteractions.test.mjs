// Diagram viewers share one interaction contract: click the figure to enlarge,
// copy image and save image in the toolbar; no separate enlarge button.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (path) => readFileSync(new URL("../app/ui/src/components/" + path, import.meta.url), "utf8");

test("all diagram renderers are click-to-enlarge and expose copy/save image buttons", () => {
	const engine = read("DiagramBlock.tsx");
	const design = read("DiagramDesignBlock.tsx");
	const mermaid = read("MermaidBlock.tsx");
	for (const source of [engine, design, mermaid]) {
		assert.doesNotMatch(source, /t\("放大查看"\)/);
		assert.match(source, /t\("保存图片"\)/);
		assert.match(source, /t\("复制图片"\)/);
	}
	assert.match(engine, /className="mmd-canvas dg-clickable"[\s\S]*?setLightbox\(true\)/);
	assert.match(design, /doc\.addEventListener\("click", onClick/);
	assert.match(design, /setLightbox\(true\)/);
	assert.match(design, /DiagramDesignLightbox/);
	assert.match(mermaid, /className="mmd-canvas dg-clickable"[\s\S]*?setZoom\(true\)/);
	const lightbox = read("DiagramLightbox.tsx");
	assert.match(lightbox, /onSaveImage/);
	assert.match(lightbox, /t\("保存图片"\)/);
	assert.match(lightbox, /isTextTarget/);
	const designLightbox = read("DiagramDesignLightbox.tsx");
	assert.match(designLightbox, /win\.addEventListener\("wheel"/);
	assert.match(designLightbox, /doc\.addEventListener\("pointerdown"/);
	assert.match(designLightbox, /setView\(/);
	assert.match(designLightbox, /isTextTarget/);
	assert.match(designLightbox, /MIN_SCALE/);
	assert.match(designLightbox, /event\.screenX - drag\.x/);
	assert.match(designLightbox, /selectstart/);
	assert.match(designLightbox, /hasOwnText/);
	assert.doesNotMatch(designLightbox, /instanceof Element/);
});
