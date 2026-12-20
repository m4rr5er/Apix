import test from "node:test";
import assert from "node:assert/strict";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";
import { readFileSync } from "node:fs";

const mem = new Map();
const mockStorage = {
	getItem: (k) => (mem.has(k) ? mem.get(k) : null),
	setItem: (k, v) => mem.set(k, String(v)),
	removeItem: (k) => mem.delete(k),
};
const { turnFingerprint, alignTurnIdentities, appendTurnIdentity, readTurnIdentities, rekeyTurnIdentities, wrapTurnMessage, stripTurnMessageIdentity } = loadTsCommonJs("app/ui/src/turnIdentity.ts", { globals: { localStorage: mockStorage } });
const session = readFileSync(new URL("../app/ui/src/pages/SessionDetailPage.tsx", import.meta.url), "utf8");
const employeeContext = readFileSync(new URL("../app/ui/src/employeeContext.ts", import.meta.url), "utf8");
const appCss = readFileSync(new URL("../app/ui/src/app.css", import.meta.url), "utf8");

test("per-turn fingerprints stay stable and distinguish user prompts", () => {
	assert.equal(turnFingerprint("第一问"), turnFingerprint("第一问"));
	assert.notEqual(turnFingerprint("第一问"), turnFingerprint("第二问"));
});

test("turn identities align to each user message independently", () => {
	const entries = [
		{ role: "user", text: "第一次无身份" },
		{ role: "assistant", text: "Apix 回复" },
		{ role: "user", text: "第二次逆向工程师" },
		{ role: "assistant", text: "逆向回复" },
		{ role: "user", text: "第三次指纹分析师" },
		{ role: "assistant", text: "指纹回复" },
	];
	const records = [
		{ hash: turnFingerprint("第一次无身份"), identity: null },
		{ hash: turnFingerprint("第二次逆向工程师"), identity: { employeeId: "e1", name: "逆向工程师" } },
		{ hash: turnFingerprint("第三次指纹分析师"), identity: { employeeId: "e2", name: "指纹分析师" } },
	];
	const aligned = alignTurnIdentities(entries, records);
	assert.deepEqual(aligned, [null, { employeeId: "e1", name: "逆向工程师" }, { employeeId: "e2", name: "指纹分析师" }]);
});

test("unstored turns stay undefined so legacy session fallback can apply", () => {
	const entries = [
		{ role: "user", text: "旧消息" },
		{ role: "assistant", text: "旧回复" },
	];
	assert.deepEqual(alignTurnIdentities(entries, []), [undefined]);
});

test("reply identity is captured per send and the avatar/name share one center line", () => {
	assert.match(session, /appendTurnIdentity\(session\.path \|\| session\.id, text, turnIdentity\)/);
	assert.match(session, /replyIdentity: turnIdentity/);
	assert.match(session, /turnIdentity = turnIdentityView\(item\.entry\.replyIdentity\)/);
	assert.match(appCss, /\.apix-agent-head \{[^}]*align-items:\s*center;[^}]*line-height:\s*1;/s);
	assert.match(appCss, /\.apix-agent-name \{[^}]*line-height:\s*1;\s*display:\s*inline-flex;\s*align-items:\s*center;/s);
	assert.match(employeeContext, /companyApi\.memory\(binding\.employeeId\)/);
	assert.match(session, /await syncRuntimePrompt\(session\.id, desiredPrompt, desiredHrTool\)/);
	assert.match(session, /const retryPrompt = await freshEmployeeSpawnPrompt/);
	assert.match(session, /const wireText = wrapTurnMessage\(desiredPrompt, text\)/);
	assert.match(session, /bridge\.piPrompt\(session\.id, wireText, imgs\)/);
	assert.match(session, /stripTurnMessageIdentity\(h\.text\)/);
});

test("turn identity snapshots persist per session and follow draft rekey", () => {
	mem.clear();
	appendTurnIdentity("draft-id", "第一次", null);
	appendTurnIdentity("draft-id", "第二次", { employeeId: "e1", name: "逆向工程师" });
	assert.equal(readTurnIdentities("draft-id").length, 2);
	rekeyTurnIdentities("draft-id", "session-path");
	assert.equal(readTurnIdentities("draft-id").length, 0);
	assert.equal(readTurnIdentities("session-path")[1].identity.name, "逆向工程师");
});

test("host get_state exposes piSessionId for draft binding rekey", () => {
	const host = readFileSync(new URL("../app/pi-host/host.mjs", import.meta.url), "utf8");
	assert.match(host, /piSessionId: entry\.session\.sessionId/);
});

test("hidden turn identity envelope rides the wire prompt but strips from display/history", () => {
	const note = "【当前身份 · 必须遵守】\n你现在是「注册链分析师」。";
	const wire = wrapTurnMessage(note, "你是谁");
	assert.match(wire, /^<apix_turn_identity>\n/);
	assert.match(wire, /<\/apix_turn_identity>\n\n你是谁$/);
	assert.equal(stripTurnMessageIdentity(wire), "你是谁");
	assert.equal(wrapTurnMessage("", "你是谁"), "你是谁");
});
