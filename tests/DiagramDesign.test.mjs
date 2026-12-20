// diagram-design HTML figures render in an offline, scriptless sandbox.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("prepared diagram HTML removes active/external content and enforces a no-network CSP", () => {
	const src = readFileSync(new URL("../app/ui/src/components/diagramHtml.ts", import.meta.url), "utf8");
	assert.match(src, /script, iframe, frame, object, embed, applet, link, base/);
	assert.match(src, /name\.startsWith\("on"\)/);
	assert.match(src, /Content-Security-Policy/);
	assert.match(src, /default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src 'self' data:/);
	assert.match(src, /script-src 'none'/);
	assert.match(src, /connect-src 'none'/);
	assert.match(src, /GoogleSans-400\.woff2/);
});

test("diagram-design block uses a scriptless sandboxed iframe and measures height", () => {
	const block = readFileSync(new URL("../app/ui/src/components/DiagramDesignBlock.tsx", import.meta.url), "utf8");
	assert.match(block, /sandbox="allow-same-origin"/);
	assert.doesNotMatch(block, /sandbox="[^"]*allow-scripts/);
	assert.match(block, /scrollHeight/);
	const wrapper = readFileSync(new URL("../app/ui/src/components/DiagramBlock.tsx", import.meta.url), "utf8");
	assert.match(wrapper, /source\.trimStart\(\)\.startsWith\("<"\)/);
	assert.match(wrapper, /DiagramDesignBlock/);
});
