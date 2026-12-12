import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { coverSource, cropSquare, avatarKey } = loadTsCommonJs("v2/ui/src/roomAppearance.ts");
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

test("uploaded covers crop a centered square without stretching", () => {
	assert.deepEqual([...cropSquare(900, 500)], [200, 0, 500, 500]);
	assert.deepEqual([...cropSquare(600, 800)], [0, 100, 600, 600]);
});
