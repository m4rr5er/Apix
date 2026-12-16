import test from "node:test";
import assert from "node:assert/strict";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";
const { progress, readyToStart, removeNode, contextPercent, mergeMessages, primaryPlan } = loadTsCommonJs("app/ui/src/workbench/policy.ts");
test("approval IDs match employee and room, never pieces of UUIDs", () => {
	const { ownsApproval } = loadTsCommonJs("app/ui/src/workbench/policy.ts");
	const match = (sid) => ownsApproval(sid, "team-alpha", "employee-1");
	assert.ok(match("company-team-alpha-employee-1"));
	assert.ok(match("company-team-alpha-employee-1:work:1234-abcd"));
	assert.ok(match("company-team-alpha-employee-1:vision:1234-abcd"));
	assert.ok(!match("company-team-alpha-employee-11:work:1234-abcd"));
	assert.ok(!match("company-team-beta-employee-1"));
	assert.ok(!match("company-team-alpha-employee-1:work:"));
});
test("replacing a publication requires an explicit selection and stale work cannot be signed off", () => {
	const { selectReference } = loadTsCommonJs("app/ui/src/workbench/policy.ts");
	const old = { key: "list", rev: 1, digest: "a" },
		next = { ...old, rev: 2, digest: "b" };
	assert.deepEqual(JSON.parse(JSON.stringify(selectReference([old], next))), [next]);
	assert.equal(selectReference([next], next).length, 0);
	const done = { status: "done", output: "ok" };
	const board = { plan, state: "active", turns: [done, done], knowledge_stale: true };
	assert.equal(progress(board).review, false);
	assert.equal(progress(board).label, "依据待核对");
});
const node = (owner, after = []) => ({ title: "step", owner, after });
const plan = { id: "abc", goal: "read", criteria: "trace", kind: "quick", nodes: [node("a"), node("b", [0])] };
test("file checks fail closed for missing, stale or mismatched evidence", () => {
	const check = { node: 0, rule: "json", file: "report.json" };
	const spec = { ...plan, workspace_version: "scene", quality_checks: [check] };
	const done = { status: "done", output: "ready" };
	const board = { plan: spec, state: "active", rev: 2, turns: [done, done] };
	assert.equal(progress(board).review, false);
	const result = { check, state: "passed", candidate: "id", digest: "digest" };
	assert.equal(progress({ ...board, quality: { rev: 1, results: [result] } }).review, false);
	assert.equal(progress({ ...board, quality: { rev: 2, results: [{ ...result, check: { ...check, file: "other.json" } }] } }).review, false);
	assert.equal(progress({ ...board, quality: { rev: 2, results: [result] } }).review, true);
	assert.equal(readyToStart({ ...spec, quality_checks: [{ ...check, file: "../report.json" }] }, ["a", "b"]), false);
	assert.equal(readyToStart(spec, ["a", "b"]), true);
});
test("one employee reply is not a verified delivery", () => {
	const reply = { status: "done", output: "ready" };
	const p = { plan, state: "active", turns: [reply, null] };
	assert.equal(progress(p).review, false);
	p.turns[1] = reply;
	assert.equal(progress(p).review, true);
	assert.notEqual(progress(p).label, progress({ ...p, state: "accepted" }).label);
	assert.equal(progress({ ...p, state: "cancelled" }).review, false);
});
test("independent review covers every author and rejects missing or negative verdicts", () => {
	const spec = { ...plan, independent_review: true };
	assert.ok(readyToStart(spec, ["a", "b"]));
	assert.ok(!readyToStart({ ...spec, nodes: [node("a"), node("a", [0])] }, ["a", "b"]));
	assert.ok(!readyToStart({ ...spec, nodes: [node("a"), node("b")] }, ["a", "b"]));
	const reply = { status: "done", output: "reviewed" };
	const board = { plan: spec, state: "active", turns: [reply, reply] };
	assert.equal(progress(board).review, false);
	assert.equal(progress({ ...board, review_passed: false }).review, false);
	assert.equal(progress({ ...board, review_passed: true }).review, true);
});
test("reject non members and forward edges", () => {
	assert.ok(readyToStart(plan, ["a", "b"]));
	assert.ok(!readyToStart(plan, ["a"]));
	assert.ok(!readyToStart({ ...plan, nodes: [node("a", [0])] }, ["a"]));
	assert.ok(!readyToStart({ ...plan, nodes: [node("builtin-hr")] }, ["builtin-hr"]));
});
test("removing an earlier node renumbers retained edges", () => {
	assert.equal(JSON.stringify(removeNode([...plan.nodes, node("a", [0, 1])], 0)[1].after), "[0]");
});
test("workbench features the main task after acceptance and only promotes a live side task", () => {
	const row = (id, kind, state) => ({ plan: { id, kind }, state });
	const acceptedMain = row("main", "main", "accepted");
	const acceptedSide = row("side", "quick", "accepted");
	const liveSide = row("live", "quick", "active");
	assert.equal(primaryPlan([acceptedSide, acceptedMain])?.plan.id, "main");
	assert.equal(primaryPlan([liveSide, acceptedMain])?.plan.id, "live");
	assert.equal(primaryPlan([liveSide, row("paused", "main", "paused")])?.plan.id, "paused");
	assert.equal(primaryPlan([acceptedSide])?.plan.id, "side");
	assert.equal(primaryPlan([]), undefined);
});
test("context pending readback is not zero", () => {
	assert.equal(contextPercent(null), null);
	assert.equal(contextPercent(0), 0);
	assert.equal(contextPercent(86.5), 87);
});
test("refresh preserves earlier history and drops a foreign room", () => {
	const row = (seq, room_id = "r") => ({ id: String(seq), room_id, seq });
	const list = mergeMessages("r", [row(1), row(2)], [row(2), row(3), row(4, "other")]);
	assert.equal(list.map((x) => x.seq).join(","), "1,2,3");
});
