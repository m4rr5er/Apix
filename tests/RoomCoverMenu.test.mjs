import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (rel) => readFileSync(new URL("../" + rel, import.meta.url), "utf8");
const sidebar = read("app/ui/src/components/Sidebar.tsx");
const cover = read("app/ui/src/pages/RoomCoverSheet.tsx");
const copy = read("app/ui/src/companyCopy.ts");

test("group room context menu can edit the room cover", () => {
	assert.match(sidebar, /修改群聊封面/);
	assert.match(sidebar, /icon:\s*'image'/);
	assert.match(sidebar, /editingCover&&<RoomCoverSheet room=\{room\} members=\{members\}/);
	assert.match(cover, /members: Portrait\[\]/);
	assert.match(copy, /"修改群聊封面": "Change group cover"/);
});
