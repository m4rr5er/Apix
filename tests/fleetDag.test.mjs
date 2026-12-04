import assert from "node:assert/strict";
import test from "node:test";
import { computeDagLayers, groupByLayer } from "../src/renderer/src/components/fleet/fleetDag.ts";

test("computeDagLayers: 无依赖全部第 1 层", () => {
	const layers = computeDagLayers([{ id: "a", deps: [] }, { id: "b", deps: [] }]);
	assert.equal(layers.get("a"), 1);
	assert.equal(layers.get("b"), 1);
});

test("computeDagLayers: 链式依赖逐层递增，菱形依赖正确汇流", () => {
	// a ┐
	//   ├→ c → d    b 与 a 同层并行，c 第 2 层，d 第 3 层
	// b ┘
	const layers = computeDagLayers([
		{ id: "a", deps: [] },
		{ id: "b", deps: [] },
		{ id: "c", deps: ["a", "b"] },
		{ id: "d", deps: ["c"] },
	]);
	assert.equal(layers.get("a"), 1);
	assert.equal(layers.get("b"), 1);
	assert.equal(layers.get("c"), 2);
	assert.equal(layers.get("d"), 3);
});

test("computeDagLayers: 缺失依赖按无依赖处理不崩", () => {
	const layers = computeDagLayers([{ id: "a", deps: ["ghost"] }]);
	assert.equal(layers.get("a"), 1);
});

test("computeDagLayers: 环输入不死循环，节点都有层", () => {
	const layers = computeDagLayers([
		{ id: "a", deps: ["b"] },
		{ id: "b", deps: ["a"] },
	]);
	assert.ok(layers.has("a"));
	assert.ok(layers.has("b"));
});

test("groupByLayer: 同层节点归一组并按层排序", () => {
	const groups = groupByLayer([
		{ id: "d", deps: ["c"] },
		{ id: "a", deps: [] },
		{ id: "c", deps: ["a"] },
		{ id: "b", deps: [] },
	]);
	assert.deepEqual(groups.map((g) => g.layer), [1, 2, 3]);
	assert.deepEqual(groups[0].items.map((i) => i.id), ["a", "b"]);
});
