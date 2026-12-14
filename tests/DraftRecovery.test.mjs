import test from "node:test";
import assert from "node:assert/strict";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";
const { draftItem, draftJournal, bindAudience } = loadTsCommonJs("app/ui/src/components/draftJournal.ts");

test("an in-memory draft remains pinned to its original recipients until reviewed", () => {
	const original = '["project",["a","b"]]',
		newGroup = '["project",["a","b","c"]]';
	assert.equal(bindAudience(undefined, original, true), original);
	assert.equal(bindAudience(original, newGroup, true), original);
	assert.equal(bindAudience(original, newGroup, false), undefined);
});
test("draft recovery never retains attachment paths or browser previews", () => {
	const item = draftItem("", [{ id: "i", data: "a", mimeType: "image/png", preview: "bad" }], [{ id: "p", content: "body", path: "bad" }]);
	assert.equal(item.images[0].preview, "");
	assert.equal(item.pastes[0].path, "");
	assert.equal(draftItem("", []), null);
});
test("exit flush waits for edits arriving during a save and serializes concurrent flushes", async () => {
	const rows = [];
	let resolve;
	const writer = draftJournal(
		async (rev, item) => {
			rows.push([rev, item?.text]);
			if (rev === 1)
				await new Promise((r) => {
					resolve = r;
				});
			return rev;
		},
		() => assert.fail(),
	);
	writer.update(draftItem("draft", []));
	const first = writer.flush();
	writer.update(draftItem("latest", []));
	const second = writer.flush();
	resolve();
	assert.ok(await first);
	assert.ok(await second);
	assert.deepEqual(rows, [
		[1, "draft"],
		[2, "latest"],
	]);
	assert.ok(!writer.dirty());
});
test("lost acknowledgement keeps draft dirty and deletion retires the writer", async () => {
	const writes = [];
	let errors = 0;
	const writer = draftJournal(
		async (rev) => {
			writes.push(rev);
			return rev === 1 ? 0 : rev;
		},
		() => errors++,
	);
	writer.update(draftItem("draft", []));
	assert.equal(await writer.flush(), false);
	assert.ok(writer.dirty());
	assert.ok(await writer.flush());
	writer.retire();
	writer.update(draftItem("late", []));
	assert.ok(await writer.flush());
	assert.deepEqual(writes, [1, 2]);
	assert.equal(errors, 1);
});
