import test from "node:test";
import assert from "node:assert/strict";
import { includeBudgetExtension, workHandoff } from "../v2/pi-host/work-handoff.mjs";

function setup() {
	const gate = workHandoff("company-r-e:work:abc-123", true);
	const tools = new Map();
	gate.factory({ registerTool: (t) => tools.set(t.name, t) });
	const request = (percent = 81, signal) => tools.get("work_handoff").execute("call", { progress: "first draft", next: "verify" }, signal, null, { getContextUsage: () => ({ percent }) });
	const settle = () => gate.observe({ type: "agent_settled", aborted: false });
	const session = { sessionId: "s", isIdle: true, model: { provider: "local", id: "a" }, pendingMessageCount: 0, compact: async () => ({ summary: "compressed" }) };
	return { gate, request, settle, session };
}

test("handoff is restricted to opted-in work attempts and ordinary chat retains the budget extension", () => {
	for (const id of ["company-r-e", "company-r-e:vision:abc", "apix-hr"]) {
		assert.equal(workHandoff(id, true), null);
		assert.equal(includeBudgetExtension(id, "pi-deck-context-budget.ts"), false);
		assert.equal(includeBudgetExtension(id, "pi-deck-todo.ts"), true);
	}
	assert.equal(includeBudgetExtension("chat", "pi-deck-context-budget.ts"), true);
	assert.equal(workHandoff("company-r-e:work:abc", false), null);
});

test("unknown usage, low pressure and a cancelled call cannot reserve a continuation", async () => {
	const { request, settle } = setup();
	for (const usage of [null, NaN, 79.99]) await assert.rejects(request(usage));
	await assert.rejects(request(93, AbortSignal.abort()));
	assert.equal(settle().workRequest, undefined);
});

test("a checkpoint needs settlement, a matching tool receipt and an idle session", async () => {
	const { gate, request, settle, session } = setup();
	assert.equal((await request()).terminate, true);
	await assert.rejects(gate.compact(session, "call"));
	assert.equal(settle().workRequest.call, "call");
	await assert.rejects(gate.compact(session, "other"));
	for (const patch of [{ isIdle: false }, { pendingMessageCount: 1 }, { isCompacting: true }, { isRetrying: true }]) await assert.rejects(gate.compact({ ...session, ...patch }, "call"));
	assert.equal((await gate.compact(session, "call")).ready, true);
	assert.throws(() => gate.consume({ ...session, sessionId: "new" }, "call"));
	gate.consume(session, "call");
	assert.throws(() => gate.consume(session, "call"));
	assert.equal(settle().workRequest, undefined);
	await assert.rejects(request());
});

test("automatic compaction is reused, without paying for another summary", async () => {
	const { gate, request, settle, session } = setup();
	await request();
	gate.observe({ type: "compaction_end", aborted: false, willRetry: false, result: { summary: "completed" } });
	settle();
	session.compact = () => assert.fail("duplicate compaction");
	await gate.compact(session, "call");
	gate.consume(session, "call");
});

test("failed compaction, cancellation and runtime changes do not release the next prompt", async () => {
	for (const kind of ["empty", "short", "cancel", "change"]) {
		const { gate, request, settle, session } = setup();
		await request();
		settle();
		session.compact = async () => {
			if (kind === "empty") return { summary: "" };
			if (kind === "short") throw Error("Nothing to compact");
			if (kind === "cancel") gate.cancel();
			if (kind === "change") session.model.id = "b";
			return { summary: "ready" };
		};
		await assert.rejects(gate.compact(session, "call"));
		assert.throws(() => gate.consume(session, "call"));
		await assert.rejects(gate.compact(session, "call"));
	}
});

test("a retry or another tool invalidates a handoff before settlement", async () => {
	for (const event of [{ type: "agent_end", willRetry: true }, { type: "tool_execution_start" }, { type: "auto_retry_start" }, { type: "tool_execution_end", isError: true }]) {
		const { gate, request, settle } = setup();
		await request();
		gate.observe(event);
		assert.equal(settle().workRequest.invalid, true);
	}
});
