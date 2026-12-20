import test from "node:test";
import assert from "node:assert/strict";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";
const root = "app/ui/src/components/settings/";
const policy = loadTsCommonJs(root + "policy.ts");
const { pages, lastPage } = loadTsCommonJs(root + "pages.ts");
const { search } = loadTsCommonJs(root + "search.ts");
const { settingsEn } = loadTsCommonJs(root + "copy.ts");

test("settings navigation resolves legacy links, preserves page names, and prefers exact Git aliases", () => {
	assert.equal(pages.length, 16);
	assert.equal(new Set(pages.map((p) => p.id)).size, 16);
	for (const p of pages) assert.equal(lastPage(p.id), p.id);
	assert.equal(lastPage("notebook"), "notes");
	assert.equal(lastPage("runtime"), "updates");
	assert.equal(lastPage("unknown"), "access");
	const lookup = (q) => search(q, (k) => settingsEn[k] ?? k)[0];
	assert.equal(lookup("Git").id, "tree");
	assert.equal(lookup("托盘").id, "close_behavior");
	assert.equal(lookup("恢复工作区").id, "projects");
	assert.equal(lookup("找回项目聊天").id, "sessions");
	assert.equal(lookup("ArchiveS").page, "archive");
	assert.equal(lookup("GitHub Copilot").page, "access");
});
test("journal accepts only typed, bounded preference fields and reverts one page at a time", () => {
	const raw = { theme: "system", menu: true, autostart: true, agent_idle_timeout_secs: 59, autoPi: "yes", autoApp: true, route: "untrusted", language: "fr", apiKey: "fixture", notebook_dir: "D:/private", default_workspace_id: "https://example.invalid/a" };
	const draft = policy.decodeJournal(JSON.stringify(raw));
	assert.deepEqual({ ...draft }, { theme: "system", autostart: true, autoApp: true });
	assert.equal("menu" in draft, false, "removed main-menu collapse preference is ignored");
	const list = policy.changed(draft, { theme: "light", autostart: false });
	assert.deepEqual({ ...policy.without(draft, policy.pageChanges("appearance", list)) }, { autostart: true, autoApp: true });
	const patch = policy.nativePatch("appearance", { ...draft, font_scale: "medium", compact: false, motion: false });
	assert.deepEqual({ ...patch }, { theme: "system", font_scale: "medium", compact: false, motion: false });
	assert.deepEqual({ ...policy.nativePatch("updates", { ...draft, autoPi: true, autoApp: true, agent_idle_timeout_secs: 300, route: "auto" }) }, { autoPi: true, autoApp: true, agent_idle_timeout_secs: 300 });
	for (const bad of ["null", "{", "[1,2]", JSON.stringify({ theme: "light", junk: "x".repeat(9000) })]) assert.deepEqual({ ...policy.decodeJournal(bad) }, {});
});
test("connection drafts do not persist keys, custom addresses, user agents, model metadata or authorization", () => {
	const cache = new Map();
	const localStorage = { getItem: (k) => cache.get(k), setItem: (k, v) => cache.set(k, v), removeItem: (k) => cache.delete(k) };
	const { connection, remember, readConnection } = loadTsCommonJs(root + "connection.ts", { globals: { localStorage } });
	const d = { ...connection("OpenRouter"), url: "https://private.invalid/service", agent: "private UA", secret: "private-value", choices: [{ id: "model", name: "private data" }], ids: ["model"] };
	assert.equal(remember(d), true);
	assert.doesNotMatch(cache.get(policy.connectionKey), /private/);
	const saved = readConnection();
	assert.equal(saved.secret, "");
	assert.equal(saved.url, "");
	assert.deepEqual(Array.from(saved.ids), ["model"]);
	assert.equal(saved.choices[0].name, undefined);
	assert.equal(remember({ ...d, name: d.secret }), false);
	assert.doesNotMatch(cache.get(policy.connectionKey), /private-value/);
	remember(null);
	assert.equal(readConnection(), null);
});
test("usage preview pads a stable 14-day sparkline and keeps small estimates visible", () => {
	const rows = policy.recentUsageDays([{ day: "2026-12-16", cost: 0.0022 }], 14, new Date("2026-12-16T12:00:00Z"));
	assert.equal(rows.length, 14);
	assert.equal(rows[0].day, "2026-12-03");
	assert.equal(rows[13].day, "2026-12-16");
	assert.equal(rows[13].cost, 0.0022);
	assert.equal(rows.filter((d) => d.cost === 0).length, 13);
	assert.equal(policy.usageCostLabel(0), "$ 0.00");
	assert.equal(policy.usageCostLabel(0.0022), "$ 0.0022");
	assert.equal(policy.usageCostLabel(1.234), "$ 1.23");
});
test("relay protocol defaults are bound to the actual host, not the URL path", () => {
	for (const v of ["file:///path", "http://external.invalid", "https://user@example.invalid", "https://x.invalid/a?query=1", "https://x.invalid/a#extra"]) assert.equal(policy.endpoint(v), null);
	assert.ok(policy.endpoint("http://127.0.0.1:7777/v1"));
	assert.equal(policy.protocol("https://api.anthropic.com/v1"), "anthropic-messages");
	assert.equal(policy.protocol("https://example.invalid/api.anthropic.com"), "openai-completions");
});
test("room pins survive absence from a group without reordering unrelated rows", () => {
	const rows = ["c", "a", "b"].map((id) => ({ id }));
	const pins = policy.togglePin(["other"], "b");
	assert.equal(
		policy
			.pinnedFirst(rows, pins)
			.map((x) => x.id)
			.join(""),
		"bca",
	);
	assert.equal(
		policy
			.pinnedFirst(rows.slice(0, 2), pins)
			.map((x) => x.id)
			.join(""),
		"ca",
	);
	assert.equal(
		policy
			.pinnedFirst(rows, policy.togglePin(pins, "b"))
			.map((x) => x.id)
			.join(""),
		"cab",
	);
	assert.equal(rows[0].id, "c");
});
