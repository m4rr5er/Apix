import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync, readdirSync } from "node:fs";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";
const { isEntryType } = loadTsCommonJs("app/pi-host/entry-types.ts");
test("session tag matching accepts canonical values but rejects unrelated namespaces", () => {
	for (const type of ["todo", "goal-mode", "plan-mode", "todo-context"]) {
		const tag = "apix-" + type;
		assert.equal(isEntryType(tag, tag), true);
		for (const other of [null, {}, "third-party-" + type, tag + "-other"]) assert.equal(isEntryType(other, tag), false);
	}
});
test("each product page resolves its own localized animations and shared brand assets", () => {
	for (const page of ["README.md", "README.zh-CN.md"]) {
		const body = readFileSync(page, "utf8");
		for (const [, url] of body.matchAll(/(?:src(?:set)?="|href="|\]\()([^"\s)]+)/g)) {
			if (!url.startsWith("#") && !url.includes("://")) assert.ok(existsSync(url.split("#")[0]), url);
		}
		const dir = page === "README.md" ? "docs/demos/" : "docs/demos/zh-CN/";
		assert.equal(body.match(/!\[.*?\]\(docs\/demos\/[^)]+\.gif\)/g)?.length, 7);
		for (const slug of ["navigation", "team", "hire", "memory", "handoff", "git", "review"]) {
			const path = dir + slug + ".gif";
			assert.ok(body.includes(path));
			const bytes = readFileSync(path);
			assert.equal(bytes.subarray(0, 6).toString(), "GIF89a");
			assert.ok(bytes.includes("NETSCAPE2.0"));
		}
		for (const logo of ["desktop", "apix-blue", "apix-white"]) assert.ok(body.includes("docs/images/" + logo + ".png"));
	}
});
test("runtime ships host-relative extensions and does not load state helpers as factories", () => {
	const host = readFileSync("app/pi-host/host.mjs", "utf8");
	const dir = "app/pi-host/extensions";
	assert.match(host, /f\s*!==\s*"apix-todo-state\.ts"/);
	for (const file of readdirSync(dir).filter((f) => f.endsWith(".ts") && f !== "apix-todo-state.ts")) assert.match(readFileSync(dir + "/" + file, "utf8"), /export\s+default\s+/);
});
