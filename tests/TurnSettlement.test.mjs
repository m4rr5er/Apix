// Regression: premature turn settlement in long chat turns.
//
// Reported symptom (2026-12): while the agent was still working the timeline
// looked finished — the composer's stop button turned back into send, the turn
// signature (model · duration · time) sat on a mid-turn narration, and the work
// that continued afterwards rendered as a SECOND "执行过程" band with no reply.
//
// Cause: settlement was a countdown, not a verification. pi legitimately
// continues a turn after agent_end/agent_settled (compaction, retry, a queued
// followUp from goal mode or compaction recovery), and on a large context the
// gap is tens of seconds of silence — so the UI settled mid-turn and the later
// segment had nowhere to fold into.
//
// These tests pin the two primitives the fix is built on.
import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const events = loadTsCommonJs("app/ui/src/pages/sessionDetailEvents.ts");
const { runtimeStillWorking, maySettle, reopenRun, settleTimelineRun } = events;

test("a streaming runtime is never treated as settled, even with no events on the wire", () => {
	assert.equal(runtimeStillWorking({ isStreaming: true, isIdle: false }), true);
});

test("a compacting runtime blocks settlement — compaction is minutes of legitimate silence", () => {
	assert.equal(runtimeStillWorking({ isStreaming: false, isIdle: false, isCompacting: true }), true);
});

test("an idle, non-compacting runtime is the only settled verdict", () => {
	assert.equal(runtimeStillWorking({ isStreaming: false, isIdle: true, isCompacting: false }), false);
});

test("an unreadable or empty runtime state counts as working — never invent an ending", () => {
	assert.equal(runtimeStillWorking(undefined), true);
	assert.equal(runtimeStillWorking(null), true);
	assert.equal(runtimeStillWorking({}), true);
});

const entry = (key, extra) => ({ key, role: "assistant", text: `row-${key}`, ...extra });

test("a queued followUp blocks settlement — another segment is already promised", () => {
	assert.equal(maySettle({ state: { isIdle: true }, queued: 1 }), false);
	assert.equal(maySettle({ state: { isIdle: true }, queued: 0 }), true);
});

test("compaction in flight blocks settlement even when the state looks idle", () => {
	assert.equal(maySettle({ state: { isIdle: true, isCompacting: false }, compacting: true }), false);
});

test("settlement is allowed only when every witness agrees the turn is over", () => {
	assert.equal(maySettle({ state: { isIdle: true, isStreaming: false, isCompacting: false }, queued: 0, compacting: false }), true);
	assert.equal(maySettle({ state: { isIdle: true, isStreaming: true } }), false);
	assert.equal(maySettle({ state: undefined }), false, "unknown state never settles a turn");
});

test("re-opening a settled run drops the turn signature stamped at the false boundary", () => {
	const entries = [{ key: 1, role: "user", text: "q" }, entry(2, { text: "Core API 还要等 17 分钟才恢复", meta: { model: "qoder/DeepSeek-Flash", durationMs: 97000, endedAt: 1 } }), { key: 3, role: "tool", text: "", tool: { id: "t1", name: "bash", summary: "s", running: false } }];
	const reopened = reopenRun(entries, 2);
	assert.equal(entries[1].meta.model, "qoder/DeepSeek-Flash", "the input array is not mutated");
	assert.equal(reopened[1].meta, undefined, "the premature stamp is gone");
	assert.equal(reopened[0], entries[0], "rows before the run keep their identity");
});

test("re-opening strips meta only from the run's own key range", () => {
	const entries = [entry(10, { meta: { model: "a/b", durationMs: 5, endedAt: 2 } }), entry(11, { meta: { model: "c/d", durationMs: 9, endedAt: 3 } })];
	const reopened = reopenRun(entries, 11);
	assert.ok(reopened[0] === entries[0], "earlier turns are untouched (identity kept)");
	assert.equal(reopened[1].meta, undefined);
});

test("a continuation must not inherit the aborted pill of the false boundary", () => {
	const entries = [
		{ key: 5, role: "assistant", text: "partial", streaming: false },
		{ key: 6, role: "aborted", text: "" },
	];
	const reopened = reopenRun(entries, 5);
	assert.deepEqual(
		reopened.map((e) => e.key),
		[5],
		"the interruption marker belongs to a turn that resumed",
	);
});

test("reopenRun is a no-op (same array) when the run carries no stamp — no needless rerenders", () => {
	const entries = [{ key: 1, role: "user", text: "q" }, entry(2, { streaming: true })];
	assert.equal(reopenRun(entries, 2), entries);
});

test("the folded continuation keeps exactly one turn signature at the true end", () => {
	// one turn: process rows, a mid-turn narration, then the resume segment
	const entries = [
		{ key: 1, role: "user", text: "q" },
		{ key: 2, role: "tool", text: "", tool: { id: "t1", name: "bash", summary: "s", running: false } },
		entry(3, { text: "Core API 还要等 17 分钟才恢复" }),
		{ key: 4, role: "tool", text: "", tool: { id: "t2", name: "bash", summary: "s", running: false } },
		entry(5, { text: "真正的最终答复" }),
	];
	const settled = settleTimelineRun(entries, 2, 100, { model: "qoder/DeepSeek-Flash", durationMs: 300000, endedAt: 100 });
	const stamped = settled.filter((e) => e.meta);
	assert.equal(stamped.length, 1, "one signature per turn");
	assert.equal(stamped[0].key, 5, "the signature lands on the turn's final reply, not the narration");
	assert.equal(stamped[0].meta.durationMs, 300000, "the wall clock spans the whole turn, resumptions included");
});
