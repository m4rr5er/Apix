import test from "node:test";
import assert from "node:assert/strict";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";
const { progress, validExecution, affectedSteps } = loadTsCommonJs("app/ui/src/workbench/policy.ts");
const plan = {
	id: "report",
	delivery_owner: "chen",
	nodes: [
		{ owner: "chen", title: "layout", after: [] },
		{ owner: "xu", title: "read", after: [0] },
	],
};
const board = {
	plan,
	state: "active",
	rev: 2,
	turns: [
		{ status: "done", output: "report" },
		{ status: "done", output: "notes" },
	],
};
test("answers, holds and obsolete packets cannot unlock sign-off", () => {
	for (const delivery of [undefined, { phase: "held" }, { phase: "invalid" }, { phase: "ready", rev: 2, digest: "abc" }, { phase: "submitted", rev: 1, digest: "abc" }]) assert.equal(progress({ ...board, delivery }).review, false);
	const submitted = { ...board, delivery: { phase: "submitted", rev: 2, digest: "abc" } };
	assert.ok(progress(submitted).review);
	assert.equal(progress({ ...submitted, prior_operations: [{}] }).review, false);
	assert.equal(progress({ ...submitted, plan: { ...plan, independent_review: true }, review_passed: false }).review, false);
});
test("accepted status requires the matching signed package when a delivery owner is present", () => {
	const accepted = { ...board, state: "accepted", acceptance: { accepted: 1, evidence: "checked" } };
	for (const delivery of [null, { phase: "accepted", rev: 1, digest: "old" }, { phase: "invalid", rev: 2 }, { phase: "accepted", rev: 2 }]) assert.equal(progress({ ...accepted, delivery }).label, "交付依据待核对");
	assert.equal(progress({ ...accepted, delivery: { phase: "accepted", rev: 2, digest: "current" } }).label, "已完成");
});
test("correction preserves unrelated outputs and reruns the final review", () => {
	const nodes = [{ after: [] }, { after: [] }, { after: [0] }, { after: [2] }, { after: [0, 1, 2, 3] }];
	assert.deepEqual([...affectedSteps(nodes, 0)], [0, 2, 3, 4]);
	assert.deepEqual([...affectedSteps(nodes, 1)], [1, 4]);
});
test("text review rework requires independent review and excludes devices", () => {
	const p = { ...plan, independent_review: true, execution: { rework_limit: 1 } };
	assert.ok(validExecution(p));
	assert.ok(!validExecution({ ...p, independent_review: false }));
	assert.ok(!validExecution({ ...p, execution: { ...p.execution, device: "lab" } }));
});
