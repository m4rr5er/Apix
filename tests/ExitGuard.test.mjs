import test from "node:test";
import { runActivity, exitActivity } from "../app/pi-host/exit-activity.mjs";

test("host snapshots cover simultaneous sessions, planning and approvals without copying content", () => {
	const sessions = new Map();
	const idle = { isIdle: true };
	for (const id of ["chat", "company-group", "company-dm", "apix-hr", "idle"]) {
		const activity = runActivity();
		sessions.set(id, { activity, session: idle });
		if (id !== "idle") activity.observe({ type: "turn_start" });
	}
	const snapshot = () => exitActivity(sessions, new Set(["plan"]), new Map([["ask", { sessionId: "chat", detail: "private" }]]));
	const first = snapshot();
	assert.deepEqual(first.busySessionIds, ["chat", "company-group", "company-dm", "apix-hr", "completion:plan"]);
	assert.deepEqual(first.approvals, ["ask"]);
	assert.equal(first.operations.length, 4);
	assert(!JSON.stringify(first).includes("private"));
	const chat = sessions.get("chat").activity;
	for (const type of ["turn_end", "agent_end", "message_update"]) chat.observe({ type });
	assert.deepEqual(first, snapshot());
	chat.observe({ type: "tool_execution_start" });
	assert.notDeepEqual(first.operations, snapshot().operations);
	for (const property of ["isCompacting", "isRetrying", "pendingMessageCount"]) assert.ok(runActivity().snapshot({ ...idle, [property]: 1 }));
});
test("terminal settlements clear accepted operation IDs; destroyed or malformed operations stay uncertain", () => {
	const events = [];
	const a = runActivity((id, phase) => events.push([id, phase]));
	const idle = { isIdle: true };
	a.begin();
	a.accept("a", "started");
	a.observe({ type: "agent_end", willRetry: true });
	a.accept("b", "queued");
	assert.ok(a.snapshot(idle));
	assert.deepEqual(events, []);
	a.observe({ type: "agent_settled", aborted: false });
	a.observe({ type: "agent_settled", aborted: false });
	assert.equal(a.snapshot(idle), null);
	a.accept("c", "started");
	a.observe({ type: "agent_settled", aborted: true });
	a.accept("d", "queued");
	a.interrupt();
	a.interrupt();
	assert.deepEqual(events, [
		["a", "settled"],
		["b", "settled"],
		["c", "settled"],
		["d", "unknown"],
	]);
});
test("operator stops and pi compaction aborts settle when tool receipts are balanced", () => {
	const stopped = [];
	const a = runActivity((id, phase) => stopped.push([id, phase]));
	a.accept("stop", "started");
	a.observe({ type: "tool_execution_start", toolCallId: "one" });
	a.observe({ type: "tool_execution_end", toolCallId: "one", isError: true });
	a.observe({ type: "agent_settled", aborted: true });
	assert.deepEqual(stopped, [["stop", "settled"]]);

	const compacted = [];
	const b = runActivity((id, phase) => compacted.push([id, phase]));
	b.accept("compact", "started");
	b.observe({ type: "agent_settled", aborted: true });
	assert.deepEqual(compacted, [["compact", "settled"]]);

	const malformed = [];
	const c = runActivity((id, phase) => malformed.push([id, phase]));
	c.accept("bad", "started");
	c.observe({ type: "agent_settled" });
	assert.deepEqual(malformed, [["bad", "unknown"]]);

	const unfinished = [];
	const d = runActivity((id, phase) => unfinished.push([id, phase]));
	d.accept("tool", "started");
	d.observe({ type: "tool_execution_start", toolCallId: "pending" });
	d.observe({ type: "agent_settled", aborted: true });
	assert.deepEqual(unfinished, [["tool", "unknown"]]);
});
import assert from "node:assert/strict";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { needsConfirmation, localRisks } = loadTsCommonJs("app/ui/src/workbench/exitPolicy.ts");
test("a tool boundary or retry must not retire activity before settlement", () => {
	const { sessionActivity } = loadTsCommonJs("app/ui/src/workbench/exitPolicy.ts");
	let active = sessionActivity(false, "agent_start");
	for (const type of ["turn_start", "turn_end", "agent_end", "auto_retry_start", "compaction_start", "compaction_end"]) {
		active = sessionActivity(active, type);
		assert.equal(active, true, type);
	}
	assert.equal(sessionActivity(active, "agent_settled"), false);
	assert.equal(sessionActivity(false, "turn_end"), false);
});
test("known tool errors and model retry errors settle; unfinished or unmatched tools stay uncertain", () => {
	for (const end of [false, true]) {
		const receipts = [];
		const a = runActivity((id, phase) => receipts.push([id, phase]));
		a.accept("request", "started");
		a.observe({ type: "tool_execution_start", toolCallId: "one" });
		a.observe({ type: "tool_execution_end", toolCallId: "one", isError: end });
		if (end === true) {
			// transient provider error before a successful retry is a known frame
			a.observe({ type: "message_end", message: { role: "assistant", stopReason: "error" } });
			a.observe({ type: "auto_retry_start" });
		}
		a.observe({ type: "agent_settled", aborted: false });
		assert.deepEqual(receipts, [["request", "settled"]]);
	}
	for (const events of [
		[{ type: "tool_execution_start", toolCallId: "one" }],
		[{ type: "tool_execution_end", toolCallId: "missing", isError: false }],
		[
			{ type: "tool_execution_start", toolCallId: "one" },
			{ type: "tool_execution_end", toolCallId: "wrong", isError: false },
		],
	]) {
		const receipts = [];
		const a = runActivity((id, phase) => receipts.push([id, phase]));
		a.accept("request", "started");
		for (const event of events) a.observe(event);
		a.observe({ type: "agent_settled", aborted: false });
		assert.deepEqual(receipts, [["request", "unknown"]]);
	}
});
const idle = { normal: 0, rooms: 0, pending: 0, unknown: false };
test("idle exit does not warn; hidden work, unknown host and unsent messages always warn", () => {
	assert.equal(needsConfirmation(idle), false);
	for (const key of ["normal", "rooms", "pending", "unknown"]) assert.equal(needsConfirmation({ ...idle, [key]: key === "unknown" ? true : 1 }), true);
});
test("include every session queue and nonempty room drafts in the exit decision", () => {
	assert.equal(localRisks([2, 0, 3], { a: "", b: " hello ", c: " " }), 6);
});

test("background ordinary composers and image drafts warn once per conversation", () => {
	const { draftRisks } = loadTsCommonJs("app/ui/src/workbench/exitPolicy.ts");
	assert.deepEqual([...draftRisks({ a: "x", b: " " }, ["a", "b"], ["hidden", "current"])], ["chat:current", "chat:hidden", "room:a", "room:b"]);
});
test("consent ignores empty queue allocations but not new drafts, requests or workers", () => {
	const { coversLocal } = loadTsCommonJs("app/ui/src/workbench/exitPolicy.ts");
	const s = { version: 3, drafts: ["b"], requests: ["a"], active: ["x"], pending: 1 };
	assert.equal(coversLocal(s, { ...s, queues: [0], active: [] }), true);
	for (const change of [{ requests: ["b"] }, { version: 4 }, { active: ["x", "y"] }, { drafts: ["c"] }]) assert.equal(coversLocal(s, { ...s, ...change }), false);
});
test("missing or failing notebook owner vetoes exit, replacement during save vetoes it too", async () => {
	const { registerNotebookFlush, flushForQuit } = loadTsCommonJs("app/ui/src/workbench/saveParticipant.ts");
	assert.equal(await flushForQuit(false), true);
	assert.equal(await flushForQuit(true), false);
	const release = registerNotebookFlush(async () => false);
	assert.equal(await flushForQuit(true), false);
	release();
	let done;
	registerNotebookFlush(async () => {
		done = registerNotebookFlush(async () => true);
		return true;
	});
	assert.equal(await flushForQuit(true), false);
	assert.equal(await flushForQuit(true), true);
	done();
});
