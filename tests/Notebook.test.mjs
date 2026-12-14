import test from "node:test";
import assert from "node:assert/strict";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { active, canMove, parseBook, NotebookWriter } = loadTsCommonJs("app/ui/src/notebook/model.ts");
const entry = (id, parent, folder = false) => ({ id, name: id, parent, folder, modified: 100, html: "" });
const fixture = () => ({ format: "apix-notebook-preview-1", nodes: [entry("parent", "", true), entry("child", "parent", true), entry("doc", "child"), entry("other", "")], current: "doc" });

test("opening the demo format keeps nested notes and hides descendants of trashed folders", () => {
	const book = fixture();
	assert.equal(parseBook(JSON.stringify(book)).current, "doc");
	book.nodes[0].bin = true;
	const parsed = parseBook(JSON.stringify(book));
	assert.equal(parsed.current, "other");
	assert.equal(active(parsed).length, 1);
	assert.equal(parsed.nodes.length, 4);
});

test("invalid notebooks and cyclic or orphaned folders are rejected before editing", () => {
	const book = fixture();
	assert.throws(() => parseBook("{}"));
	for (const parent of ["child", "unknown", "doc"]) {
		book.nodes[0].parent = parent;
		assert.throws(() => parseBook(JSON.stringify(book)));
	}
});

test("move refuses a descendant, self and non-folder destination", () => {
	const book = fixture();
	assert.equal(canMove(book, book.nodes[0], "parent"), false);
	assert.equal(canMove(book, book.nodes[0], "child"), false);
	assert.equal(canMove(book, book.nodes[0], "doc"), false);
	assert.equal(canMove(book, book.nodes[2], ""), true);
});

test("exit while saving drains newer edits in order and uses the latest disk revision", async () => {
	const calls = [];
	let release;
	const wait = new Promise((ok) => {
		release = ok;
	});
	const writer = new NotebookWriter(null, async (body, version) => {
		calls.push([JSON.parse(body).current, version]);
		await wait;
		return "v" + calls.length;
	});
	writer.stage(fixture());
	const first = writer.flush();
	writer.stage({ ...fixture(), current: "other" });
	const last = writer.flush();
	assert.equal(calls.length, 1);
	release();
	await Promise.all([first, last]);
	assert.deepEqual(calls, [
		["doc", null],
		["other", "v1"],
	]);
	assert.equal(writer.dirty, false);
});

test("write failure preserves the latest draft for an explicit retry", async () => {
	let failed = true;
	const writer = new NotebookWriter("original", async (body, revision) => {
		assert.equal(revision, "original");
		if (failed) throw new Error("full");
		assert.deepEqual(JSON.parse(body), fixture());
		return "saved";
	});
	writer.stage(fixture());
	await assert.rejects(writer.flush(), /full/);
	assert.ok(writer.dirty);
	failed = false;
	await writer.flush();
	assert.equal(writer.dirty, false);
});
