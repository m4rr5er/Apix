import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createSecurityAsks } from "../app/pi-host/security-asks.mjs";
import { makeSecurityGateFactory } from "../app/pi-host/security-gate.mjs";

test("stopping an attempt expires only its asks, including parallel writes", async (t) => {
	const events = [];
	const broker = createSecurityAsks((event) => events.push(event));
	const old = broker.bind({ key: "company-r-chen:work:old" });
	const other = broker.bind({ key: "chat" });
	t.after(() => {
		old.stop();
		other.stop();
	});
	const write = { tool: "write", detail: "sample.txt", level: "strict" };
	const pending = [old.ask(write), other.ask(write), old.ask(write)];
	const [first, second, third] = [...broker.pending.keys()];
	old.stop();
	old.stop();
	assert.deepEqual(
		events.filter((e) => e.event === "security_ask_expired").map((e) => e.askId),
		[first, third],
	);
	assert.equal(broker.answer(first, true).answered, false);
	assert.equal(await old.ask(write), false);
	assert.throws(() => old.begin());
	assert.equal(broker.answer(second, true).answered, true);
	assert.equal(broker.answer(second, true).answered, false);
	assert.deepEqual(await Promise.all(pending), [false, true, false]);
	assert.equal(broker.pending.size, 0);
});

test("rekey, expired authority and a new host cannot inherit an approval", async (t) => {
	const broker = createSecurityAsks(() => {});
	const owner = { key: "temporary" };
	const scope = broker.bind(owner);
	t.after(scope.stop);
	const old = scope.ask({ tool: "edit" });
	const [id] = broker.pending.keys();
	scope.expire();
	owner.key = "saved";
	assert.equal(await old, false);
	const next = scope.ask({ tool: "write" });
	const [fresh] = broker.pending.keys();
	assert.notEqual(id, fresh);
	assert.equal(broker.pending.get(fresh).sessionId, "saved");
	assert.equal(createSecurityAsks(() => {}).answer(fresh, true).answered, false);
	assert.equal(broker.answer(fresh, true, true).answered, false);
	assert.equal(await next, false);
});

test("a pending decision cannot survive a policy change or session replacement", async (t) => {
	const cwd = mkdtempSync(join(tmpdir(), "apix-gate-"));
	t.after(() => rmSync(cwd, { recursive: true, force: true }));
	const snapshotPath = join(cwd, "policy.json");
	const level = { id: "strict", name: "strict", denyDirs: [], customAllowDirs: [], denyBashPatterns: [], pathPolicy: "workspace", protectSensitivePaths: true, toolActions: { write: "ask" }, defaultAction: "deny" };
	const save = (action) => writeFileSync(snapshotPath, JSON.stringify({ schemaVersion: 1, enabled: true, defaultLevelId: "strict", levels: [{ ...level, toolActions: { write: action } }] }));
	let session = "before";
	let decide, call;
	makeSecurityGateFactory({
		snapshotPath,
		sessionId: session,
		sessionKey: () => session,
		askUser: () =>
			new Promise((resolve) => {
				decide = resolve;
			}),
	})({
		on: (_, handler) => {
			call = handler;
		},
	});
	const write = () => call({ toolName: "write", input: { path: "fixture.txt" } }, { cwd });
	save("ask");
	const old = write();
	save("deny");
	decide(true);
	assert.equal((await old)?.block, true);
	save("ask");
	const stale = write();
	session = "after";
	decide(true);
	assert.equal((await stale)?.block, true);
	const current = write();
	decide(true);
	assert.equal(await current, undefined);
});

test("unreadable or incomplete policy cannot silently authorize a managed write", async (t) => {
	const cwd = mkdtempSync(join(tmpdir(), "apix-policy-"));
	t.after(() => rmSync(cwd, { recursive: true, force: true }));
	const snapshotPath = join(cwd, "policy.json");
	const policy = { schemaVersion: 1, enabled: true, defaultLevelId: "strict", levels: [] };
	let call;
	makeSecurityGateFactory({ snapshotPath, sessionId: "test", askUser: async () => true })({
		on: (_, handler) => {
			call = handler;
		},
	});
	const write = () => call({ toolName: "write", input: { path: "fixture.txt" } }, { cwd });
	assert.equal((await write())?.block, true);
	for (const invalid of ["{", JSON.stringify(policy), JSON.stringify({ ...policy, levels: [{ id: "off" }] })]) {
		writeFileSync(snapshotPath, invalid);
		assert.equal((await write())?.block, true);
	}
	writeFileSync(snapshotPath, JSON.stringify({ ...policy, enabled: false }));
	assert.equal(await write(), undefined);
});
