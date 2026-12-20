import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { coverSource, cropSquare, avatarKey } = loadTsCommonJs("app/ui/src/roomAppearance.ts");
const { roleCard, rollPortrait, samplePortrait, uploadedPortrait, chatLines, filterChat, visibleChat, typingTurns } = loadTsCommonJs("app/ui/src/roomAppearance.ts");
const hr = { id: "builtin-hr", avatar: { style: "personas", seed: "HR", options: { radius: 10 } } };
const next = { ...hr, avatar: { ...hr.avatar, options: { radius: 20 } } };

test("option-only edits update both direct portraits and group thumbnails", () => {
	assert.notEqual(avatarKey(hr.avatar), avatarKey(next.avatar));
	for (const kind of ["dm", "group"]) {
		const room = { kind };
		assert.equal(coverSource(room, [hr]).members[0], hr);
		assert.equal(coverSource(room, [next]).members[0], next);
	}
});

test("custom covers stay pinned until reset and never replace direct portraits", () => {
	const room = { kind: "group", cover_version: "v1" };
	assert.equal(coverSource(room, [next]).version, "v1");
	assert.equal(coverSource({ ...room, kind: "dm" }, [next]).version, null);
	assert.equal(coverSource({ ...room, cover_version: null }, [next]).members[0], next);
	assert.equal(coverSource({ kind: "group" }, [hr, next, hr, next, hr]).members.length, 4);
});

test("style samples stay fixed when the editor rolls a new portrait", () => {
	const styles = ["personas", "micah"];
	const sample = samplePortrait(styles[0]);
	const current = { ...hr.avatar, options: { hair: ["short"], radius: 15 } };
	const same = rollPortrait(current, styles, false);
	const other = rollPortrait(current, styles, true);
	assert.equal(same.style, current.style);
	assert.notEqual(same.seed, current.seed);
	assert.equal(other.style, "micah");
	assert.notEqual(other.seed, current.seed);
	assert.equal(other.options.hair, undefined);
	assert.equal(avatarKey(sample), avatarKey(samplePortrait(same.style)));
	assert.notEqual(avatarKey(sample), avatarKey(same));
});

test("photo avatars accept only bounded local thumbnails", () => {
	const avatar = { style: "upload", seed: "local", options: { image: "data:image/png;base64,iVBORw0KGgo=" } };
	assert.equal(uploadedPortrait(avatar), avatar.options.image);
	for (const image of ["https://example.org/image.png", "data:image/svg+xml;base64,abc", "data:image/png;base64," + "a".repeat(200000)]) assert.equal(uploadedPortrait({ ...avatar, options: { image } }), null);
	assert.equal(uploadedPortrait({ ...avatar, style: "micah" }), null);
});

test("chat renders separate conversational paragraphs and keeps fenced blocks together", () => {
	assert.deepEqual([...chatLines("我来修。\n\n等我一下。")], ["我来修。", "等我一下。"]);
	const code = "\x60\x60\x60ts\nlet x=2;\n\nx++;\n\x60\x60\x60";
	assert.deepEqual([...chatLines(code)], [code]);
	const rows = [
		{ author_id: "e", body: "Draft" },
		{ author_id: "d", body: "draft" },
	];
	assert.deepEqual([...filterChat(rows, "e", " draft ")], [rows[0]]);
});

test("dispatch anchors leave chat, while user-visible system notices remain", () => {
	const rows = [
		{ id: "plan", author_kind: "system", body: "1 · 陈屿 · 确认范围" },
		{ id: "reply", author_kind: "employee", body: "范围已确认", turn_id: "t1" },
		{ id: "stop", author_kind: "system", body: "已请求停止，已发出的操作需核对。" },
		{ id: "later", author_kind: "system", body: "已暂停，等待人工核对。" },
	];
	const turns = [{ id: "t1", trigger_message_id: "plan", status: "done" }];
	assert.deepEqual(
		visibleChat(rows, turns).map((m) => m.id),
		["reply", "stop", "later"],
	);
	assert.deepEqual(
		visibleChat([...rows, { id: "rev", author_kind: "system", body: "v2 · 离线报表" }], turns).map((m) => m.id),
		["reply", "stop", "later"],
	);
	assert.deepEqual(
		visibleChat(rows).map((m) => m.id),
		["plan", "reply", "stop", "later"],
	);
	assert.equal(rows.length, 4);
	assert.equal(visibleChat(rows, [{ id: "t", trigger_message_id: "plan", status: "queued" }]).length, 3);
});

test("chat scopes preserve authored, linked, and employee collaboration rows", () => {
	const rows = [
		{ id: "q", author_kind: "owner", body: "hi" },
		{ id: "a", author_kind: "employee", body: "hi", turn_id: "t" },
		{ id: "b", author_kind: "employee", body: "hi", mentions: [{ kind: "employee" }] },
		{ id: "c", author_kind: "owner", image_reader: "e", body: "hi" },
	];
	const ids = (scope) => filterChat(rows, scope, "", [{ id: "t", trigger_message_id: "q", status: "done" }]).map((x) => x.id);
	assert.deepEqual(ids(":mine"), ["q", "a", "c"]);
	assert.deepEqual(ids(":delivery"), ["a"]);
	assert.deepEqual(ids(":team"), ["b"]);
	assert.deepEqual(ids(":files"), ["c"]);
});

test("a labeled HR proposal preserves the intro and all fields without inventing a role", () => {
	const fields = "姓名：苏晴\n岗位：研究员\n职责：访谈\n技能：研究\n额外要求：仅限本项目";
	const card = roleCard("请核对岗位卡。\n\n" + fields);
	assert.equal(roleCard(fields.replace("技能：", "补充说明\n技能：")), null);
	assert.equal(card.name, "苏晴");
	assert.equal(card.role, "研究员");
	assert.equal(card.intro, "请核对岗位卡。");
	assert.equal(card.source, fields);
	assert.equal(roleCard("我还没写岗位卡。"), null);
	assert.equal(roleCard(fields + "\n姓名：其他人"), null);
});

test("uploaded covers crop a centered square without stretching", () => {
	assert.deepEqual([...cropSquare(900, 500)], [200, 0, 500, 500]);
	assert.deepEqual([...cropSquare(600, 800)], [0, 100, 600, 600]);
});

test("managed task and review turns do not render chat typing dots", () => {
	const turns = [
		{ id: "task", chain_id: "plan", trigger_message_id: "sys", status: "running" },
		{ id: "review", chain_id: "plan", trigger_message_id: "sys2", status: "queued" },
		{ id: "chat", chain_id: "owner-msg", trigger_message_id: "owner-msg", status: "running" },
	];
	const rows = [
		{ id: "sys", author_kind: "system" },
		{ id: "sys2", author_kind: "system" },
		{ id: "owner-msg", author_kind: "owner" },
	];
	assert.deepEqual(
		typingTurns(turns, rows, ["plan"]).map((t) => t.id),
		["chat"],
	);
	assert.deepEqual(
		typingTurns(turns, rows).map((t) => t.id),
		["chat"],
	);
});
