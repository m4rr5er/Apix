import test from "node:test";
import assert from "node:assert/strict";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";
const { progress, readyToStart, removeNode, contextPercent, mergeMessages } = loadTsCommonJs("v2/ui/src/workbench/policy.ts");
test("approval IDs match employee and room, never pieces of UUIDs", () => {
	const { ownsApproval } = loadTsCommonJs("v2/ui/src/workbench/policy.ts");
	const match = (sid) => ownsApproval(sid, "team-alpha", "employee-1");
	assert.ok(match("company-team-alpha-employee-1"));
	assert.ok(match("company-team-alpha-employee-1:work:1234-abcd"));
	assert.ok(match("company-team-alpha-employee-1:vision:1234-abcd"));
	assert.ok(!match("company-team-alpha-employee-11:work:1234-abcd"));
	assert.ok(!match("company-team-beta-employee-1"));
	assert.ok(!match("company-team-alpha-employee-1:work:"));
});
const node = (owner, after = []) => ({ title: "step", owner, after });
const plan = { id: "abc", goal: "read", criteria: "trace", kind: "quick", nodes: [node("a"), node("b", [0])] };
test("one employee reply is not a verified delivery", () => {
	const reply = { status: "done", output: "ready" };
	const p = { plan, state: "active", turns: [reply, null] };
	assert.equal(progress(p).review, false);
	p.turns[1] = reply;
	assert.equal(progress(p).review, true);
	assert.notEqual(progress(p).label, progress({ ...p, state: "accepted" }).label);
	assert.equal(progress({ ...p, state: "cancelled" }).review, false);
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
