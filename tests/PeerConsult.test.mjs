import test from "node:test";
import assert from "node:assert/strict";
import { peerConsult } from "../app/pi-host/peer-consult.mjs";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";
const { validExecution } = loadTsCommonJs("app/ui/src/workbench/policy.ts");
const id = "company-room-chen:work:abc-123";
test("node grants are distinct, bounded, and budgeted per question", () => {
	const nodes = [{ owner: "chen" }, { owner: "xu" }, { owner: "li" }];
	const a = { node: 0, employee: "xu", model: "test/small" },
		b = { node: 1, employee: "chen", model: "test/small" };
	const check = (consults, dispatch_limit = 5, other = {}) => validExecution({ nodes, execution: { consults, dispatch_limit }, ...other });
	assert.ok(check([a, b]));
	assert.ok(!check([a, b], 4));
	assert.ok(!check([a, a]));
	assert.ok(!check([{ ...b, node: 0 }]));
	assert.ok(!check([{ ...b, node: 3 }]));
	assert.ok(!check([{ ...a, node: 2 }], 5, { independent_review: true }));
	assert.ok(!check([a], 5, { knowledge: [{}] }));
});
test("dynamic requests are not ordinary preapproved calls and require two spare units", async () => {
	const p = { nodes: [{ owner: "chen" }], execution: { help: { leader: "lead", model: "test/lead" }, dispatch_limit: 2 } };
	assert.equal(validExecution(p), false);
	p.execution.dispatch_limit = 3;
	assert.ok(validExecution(p));
	assert.ok(!validExecution({ ...p, knowledge: [{}] }));
	let tool, request;
	const peer = peerConsult(id, "request", (v) => {
		request = v;
	});
	peer.factory({
		registerTool: (t) => {
			tool = t;
		},
	});
	assert.equal(tool.name, "request_help");
	const result = tool.execute("one", { question: "Width?" });
	assert.equal(request.type, "help_request");
	assert.throws(() => peer.claim("one", request.nonce, false));
	peer.claim("one", request.nonce, true);
	assert.throws(() => peer.claim("one", request.nonce, true));
	peer.claim("one", request.nonce, false);
	assert.throws(() => peer.claim("one", request.nonce, false));
	peer.resolve("one", request.nonce, null);
	assert.throws(() => peer.claim("one", request.nonce, true));
	await assert.rejects(result);
	await assert.rejects(tool.execute("two", { question: "Again?" }));
});
function fixture() {
	const events = [];
	let tool;
	const peer = peerConsult(id, true, (event) => events.push(event));
	peer.factory({
		registerTool: (t) => {
			tool = t;
		},
	});
	return { events, peer, tool };
}
test("only approved work sessions can await one bound consultation", async () => {
	for (const sid of ["ordinary", "company-room-chen", "company-room-chen:vision:aaa"])
		assert.equal(
			peerConsult(sid, true, () => {}),
			null,
		);
	assert.equal(
		peerConsult(id, false, () => {}),
		null,
	);
	const { events, peer, tool } = fixture();
	const p = tool.execute("call", { question: "尺寸？" });
	assert.equal(events.length, 1);
	assert.equal(events[0].call, "call");
	assert.ok(events[0].nonce);
	assert.throws(() => peer.resolve("other", events[0].nonce, "No"));
	assert.throws(() => peer.resolve("call", "different", "No"));
	await assert.rejects(tool.execute("two", { question: "Again?" }));
	peer.resolve("call", events[0].nonce, "960 px");
	assert.match((await p).content[0].text, /960 px/);
	assert.throws(() => peer.resolve("call", events[0].nonce, "again"));
	assert.equal(events.length, 1);
});
test("invalid text, abort and session teardown cannot deliver late advice", async () => {
	for (const cancel of ["abort", "dispose"]) {
		const { events, peer, tool } = fixture();
		const c = new AbortController();
		await assert.rejects(tool.execute("bad", { question: "a\nb" }));
		const p = tool.execute("once", { question: "width?" }, c.signal);
		if (cancel === "abort") c.abort();
		else peer.cancel();
		await assert.rejects(p);
		assert.throws(() => peer.resolve("once", events[0].nonce, "late"));
	}
});
test("consultation requires a different employee, no private references or reviewer and one extra unit", () => {
	const p = { nodes: [{ owner: "chen" }, { owner: "xu" }], execution: { consult: { employee: "xu", model: "test/small" }, dispatch_limit: 3 } };
	assert.ok(validExecution(p));
	assert.ok(!validExecution({ ...p, independent_review: true }));
	assert.ok(!validExecution({ ...p, knowledge: [{}] }));
	assert.ok(!validExecution({ ...p, execution: { ...p.execution, dispatch_limit: 2 } }));
	assert.ok(!validExecution({ ...p, execution: { consult: { employee: "chen", model: "test/small" } } }));
});
