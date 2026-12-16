import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { normalizeSearchQuery, searchReady, readableSnippet } = loadTsCommonJs("app/ui/src/components/conversationSearchPolicy.ts");

test("global conversation search requires two meaningful characters", () => {
	assert.equal(normalizeSearchQuery("  hello  "), "hello");
	assert.equal(searchReady(" a "), null);
	assert.equal(searchReady("  "), null);
	assert.equal(searchReady("ab"), "ab");
	assert.equal(searchReady("发布"), "发布");
});

test("session JSONL snippets are reduced to readable text", () => {
	const raw = '{"type":"message","message":{"role":"user","content":[{"type":"text","text":"check Offline Report findings"}]}}';
	assert.equal(readableSnippet(raw), "check Offline Report findings");
	assert.match(readableSnippet("prefix " + "x".repeat(200), 30), /^prefix .*…$/);
	assert.ok(Array.from(readableSnippet("x".repeat(300), 30)).length <= 30);
});

test("conversation search wires both session content and company rooms and opens results", () => {
	const component = readFileSync(new URL("../app/ui/src/components/ConversationSearch.tsx", import.meta.url), "utf8");
	const company = readFileSync(new URL("../app/ui/src/company.ts", import.meta.url), "utf8");
	const rustIpc = readFileSync(new URL("../app/src-tauri/src/ipc.rs", import.meta.url), "utf8");
	const rustLib = readFileSync(new URL("../app/src-tauri/src/lib.rs", import.meta.url), "utf8");
	assert.match(component, /bridge\.sessionsSearch\(null, q\)/);
	assert.match(component, /companyApi\.searchMessages\(q\)/);
	assert.match(component, /setActive\(session\)/);
	assert.match(component, /setRoomId\(hit\.room_id\)/);
	assert.match(company, /company_search_messages/);
	assert.match(rustIpc, /pub async fn company_search_messages/);
	assert.match(rustLib, /ipc::company_search_messages/);
});
