import test from "node:test";
import assert from "node:assert/strict";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { needsConfirmation, localRisks } = loadTsCommonJs("app/ui/src/workbench/exitPolicy.ts");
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
