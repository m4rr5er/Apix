// Regression: a queued message was never released after its turn finished.
//
// Reported symptom (2026-12): two messages sat in the queue strip after the
// turn ended ("共 9m 32s"), and the operator suspected switching sessions. That
// was exactly it — only ONE SessionDetailPage is mounted at a time, and the
// queue drain lived inside its settle handler: a turn that ended while another
// session was on screen had its settle event filtered out by sessionId, so
// nothing ever released the queue.
//
// The fix moved the drain to a module-level pump that outlives the page. These
// tests pin the pure decisions it makes (plus the reorder helper the new drag
// feature needs).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const rules = loadTsCommonJs("app/ui/src/components/queuePumpRules.ts");
const { initialQueueTurnState, queueDrainVerdict, queueProbeDelay, reduceQueueTurn } = rules;
const { moveQueueItem } = loadTsCommonJs("app/ui/src/components/queueOrder.ts");

const idleRuntime = { isStreaming: false, isCompacting: false, isIdle: true };

test("a clean turn end releases the queued head", () => {
	const state = reduceQueueTurn(initialQueueTurnState, { kind: "agent_end", stopReason: "stop", willRetry: false });
	assert.equal(queueDrainVerdict(state, idleRuntime), "drain");
});

test("aborts and model errors keep the queue where it is", () => {
	const aborted = reduceQueueTurn(initialQueueTurnState, { kind: "settled", aborted: true });
	assert.equal(queueDrainVerdict(aborted, idleRuntime), "stop");
	const failedModel = reduceQueueTurn(initialQueueTurnState, { kind: "agent_end", stopReason: "error", willRetry: false });
	assert.equal(queueDrainVerdict(failedModel, idleRuntime), "stop");
	const deadSend = reduceQueueTurn(initialQueueTurnState, { kind: "send_failed" });
	assert.equal(queueDrainVerdict(deadSend, idleRuntime), "stop");
});

test("a stale abort verdict does not veto every later turn", () => {
	// the old bug shape: stopReason latched from an earlier abort, so a later
	// clean turn never drained again
	const aborted = reduceQueueTurn(initialQueueTurnState, { kind: "settled", aborted: true });
	assert.equal(aborted.stopReason, "aborted");
	const restarted = reduceQueueTurn(aborted, { kind: "start" });
	assert.equal(restarted.stopReason, undefined);
	assert.equal(restarted.failed, false);
	assert.equal(queueDrainVerdict(restarted, idleRuntime), "drain");
});

test("a working, compacting or queue-backed runtime is never a turn end", () => {
	assert.equal(queueDrainVerdict(initialQueueTurnState, { isStreaming: true, isIdle: false }), "wait");
	assert.equal(queueDrainVerdict(initialQueueTurnState, { isIdle: true, isCompacting: true }), "wait");
	const queued = reduceQueueTurn(initialQueueTurnState, { kind: "queue", queued: 1 });
	assert.equal(queueDrainVerdict(queued, idleRuntime), "wait");
});

test("an unreadable runtime is never treated as finished", () => {
	assert.equal(queueDrainVerdict(initialQueueTurnState, null), "wait");
});

test("probes are armed only for boundaries that can end a turn", () => {
	assert.equal(queueProbeDelay({ kind: "settled", aborted: false }), 1200);
	assert.equal(queueProbeDelay({ kind: "settled", aborted: true }), null);
	assert.equal(queueProbeDelay({ kind: "agent_end", willRetry: false }), 8000);
	// pi announced a retry: a probe between attempts would settle falsely
	assert.equal(queueProbeDelay({ kind: "agent_end", willRetry: true }), null);
	assert.equal(queueProbeDelay({ kind: "start" }), null);
	assert.equal(queueProbeDelay({ kind: "queue", queued: 2 }), null);
});

test("every event advances the sequence — that is what voids an in-flight probe", () => {
	let state = initialQueueTurnState;
	for (const event of [{ kind: "start" }, { kind: "queue", queued: 3 }, { kind: "compacting", active: true }, { kind: "noise" }]) {
		const next = reduceQueueTurn(state, event);
		assert.equal(next.seq, state.seq + 1);
		state = next;
	}
});

test("reordering moves one slot and leaves the rest intact", () => {
	const items = ["a", "b", "c"];
	assert.deepEqual(moveQueueItem(items, 0, 2), ["b", "c", "a"]);
	assert.deepEqual(moveQueueItem(items, 2, 0), ["c", "a", "b"]);
	assert.deepEqual(moveQueueItem(items, 1, 2), ["a", "c", "b"]);
	assert.deepEqual(items, ["a", "b", "c"], "the input is not mutated");
});

test("out-of-range or no-op reorders are ignored without churn", () => {
	const items = ["a", "b"];
	assert.equal(moveQueueItem(items, 1, 1), items);
	assert.equal(moveQueueItem(items, -1, 0), items);
	assert.equal(moveQueueItem(items, 0, 5), items);
});

test("the drain has exactly one owner: the pump, not the page's settle handler", () => {
	const page = readFileSync(new URL("../app/ui/src/pages/SessionDetailPage.tsx", import.meta.url), "utf8");
	assert.match(page, /registerQueueSender\(sessionId/, "the open session claims its release to get an echo");
	assert.ok(!/drainQueueRef/.test(page), "a page-local pop is what stranded queues on session switch");
	// the page still triggers a release, but only after it settled the turn, and
	// it does it through the pump — the single owner of the pop
	assert.match(page, /void pump\(sessionId\)/);
	assert.match(page, /kickQueue\(sessionId\)/, "returning to a session must release a stranded queue");
	const pumpSource = readFileSync(new URL("../app/ui/src/components/queuePump.ts", import.meta.url), "utf8");
	assert.match(pumpSource, /if \(senders\.has\(sessionId\)\) return;/, "the pump must not race the page it serves");
	// self-review hardening: no queue → no runtime probe (every session, fleet
	// workers included, hits agent_settled) …
	assert.match(pumpSource, /messageQueueFamily\(sessionId\)\)\.length === 0\) return;/);
	// … and the pop removes the released item by identity, so a reorder or delete
	// that lands while the send is in flight is never undone by a stale slice
	assert.match(pumpSource, /prev\.filter\(\(item\) => item\.id !== head\.id\)/);
	assert.ok(!/store\.set\(queueAtom, rest\)/.test(pumpSource), "a snapshot write-back would drop concurrent reorders");
	const app = readFileSync(new URL("../app/ui/src/App.tsx", import.meta.url), "utf8");
	assert.match(app, /startQueuePump\(\)/, "the pump must live at app scope, above any session page");
	const strip = readFileSync(new URL("../app/ui/src/components/QueueStrip.tsx", import.meta.url), "utf8");
	assert.match(strip, /data-queue-row/);
	assert.match(strip, /onReorder/);
	assert.match(strip, /onPointerDown/, "rows reorder by dragging the grip");
	assert.match(strip, /ArrowUp/, "the grip also reorders from the keyboard");
});
