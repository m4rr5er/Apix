import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { isLeader, configuredModels, reorder, skillOptions, memoryFactText } = loadTsCommonJs("app/ui/src/pages/staffPolicy.ts");
const rows = (value) => JSON.parse(JSON.stringify(value));

test("leaders are recognized by protected identity, not a title or a generic builtin flag", () => {
	assert.equal(isLeader({ id: "builtin-hr", builtin: true }), false);
	assert.equal(isLeader({ id: "staff", role: "Leader", name: "项目经理" }), false);
	assert.equal(isLeader({ id: "builtin-project-leader" }), true);
	assert.equal(isLeader({ id: "custom", staff_kind: "project-leader" }), true);
});

test("staff model picker respects hidden models, provider identity and configured Qoder", () => {
	const snap = { qoder: { configured: true, models: [{ id: "shared" }] }, providers: [{ name: "local", models: [{ id: "shared" }, { id: "shared" }, { id: "family/model" }] }] };
	assert.deepEqual(rows(configuredModels(snap, ["local/family/model"])), [
		{ provider: "qoder", keys: ["qoder/shared"] },
		{ provider: "local", keys: ["local/shared"] },
	]);
	snap.qoder.configured = false;
	assert.deepEqual(rows(configuredModels(snap, ["local/shared"])), [{ provider: "local", keys: ["local/family/model"] }]);
});

test("dragging to a distant index preserves relative order and leaves the saved list untouched", () => {
	const chain = ["a", "b", "c", "d"];
	assert.deepEqual(rows(reorder(chain, 3, 0)), ["d", "a", "b", "c"]);
	assert.deepEqual(rows(reorder(chain, 0, 3)), ["b", "c", "d", "a"]);
	assert.equal(reorder(chain, 2, 4), chain);
	assert.deepEqual(chain, ["a", "b", "c", "d"]);
});

test("skills retain legacy names and missing assignments without offering disabled skills", () => {
	const catalog = [
		{ dirName: "ux", name: "Design", enabled: true },
		{ dirName: "qa", name: "Test", enabled: true },
		{ dirName: "hidden", name: "Disabled", enabled: false },
	];
	const result = skillOptions(["old", "Design"], catalog);
	assert.deepEqual(rows(result.map((o) => o.id)), ["old", "Design", "qa"]);
	assert.equal(result[0].skill, undefined);
	assert.equal(result[1].skill, catalog[0]);
});

test("old duplicate assignments are displayed only once", () => {
	assert.deepEqual(rows(skillOptions(["ux", "ux"], []).map((o) => o.id)), ["ux"]);
});
test("memory facts hide the storage bullet while plain text is unchanged", () => {
	assert.equal(memoryFactText("- 对外交付前先核对 960 px 窄屏长标题。"), "对外交付前先核对 960 px 窄屏长标题。");
	assert.equal(memoryFactText("订单口径只统计已支付订单。"), "订单口径只统计已支付订单。");
	assert.equal(memoryFactText("- "), "- ");
});
