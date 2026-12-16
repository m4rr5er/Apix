import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const state = loadTsCommonJs("app/ui/src/uiState.ts");
function memory(seed = {}) {
	const map = new Map(Object.entries(seed));
	return {
		getItem: (k) => map.get(k) ?? null,
		setItem: (k, v) => map.set(k, String(v)),
		removeItem: (k) => map.delete(k),
		value: (k) => map.get(k),
	};
}

test("sidebar segment restores the last location and normalizes legacy values", () => {
	assert.equal(state.normalizeSidebarTab("projects"), "projects");
	assert.equal(state.normalizeSidebarTab("active"), "active");
	assert.equal(state.normalizeSidebarTab("chats"), "messages");
	assert.equal(state.normalizeSidebarTab(null), "messages");
	const storage = memory({ [state.SIDEBAR_TAB_KEY]: "projects" });
	assert.equal(state.readSidebarTab(storage), "projects");
	assert.equal(state.writeSidebarTab(storage, "active"), "active");
	assert.equal(state.readSidebarTab(storage), "active");
	assert.equal(state.writeSidebarTab(memory(), "bogus"), "messages");
	assert.equal(
		state.readSidebarTab({
			getItem() {
				throw Error("blocked");
			},
		}),
		"messages",
	);
});

test("current company room persists across restart and clears invalid values", () => {
	const storage = memory();
	assert.equal(state.readCurrentRoomId(storage), null);
	assert.equal(state.writeCurrentRoomId(storage, "room-42"), "room-42");
	assert.equal(storage.value(state.CURRENT_ROOM_KEY), "room-42");
	assert.equal(state.readCurrentRoomId(storage), "room-42");
	assert.equal(state.writeCurrentRoomId(storage, null), null);
	assert.equal(storage.value(state.CURRENT_ROOM_KEY), undefined);
	assert.equal(state.normalizeRoomId("bad\nroom"), null);
	assert.equal(state.normalizeRoomId("x".repeat(161)), null);
});

test("shell atoms hydrate page, tabs, sidebar segment and room before first paint", () => {
	const atoms = readFileSync(new URL("../app/ui/src/atoms.ts", import.meta.url), "utf8");
	assert.match(atoms, /pageAtom = atomWithStorage<PageId>\("apix\.ui\.page", "sessions", undefined, \{ getOnInit: true \}\)/);
	assert.match(atoms, /openSessionAtom = atomWithStorage<ScannedSession \| null>\("apix\.ui\.active", null, undefined, \{ getOnInit: true \}\)/);
	assert.match(atoms, /sidebarTabAtom = atom\(/);
	assert.match(atoms, /writeSidebarTab\(localStore\(\), next\)/);
	assert.match(atoms, /currentRoomIdAtom = atom\(/);
	assert.match(atoms, /writeCurrentRoomId\(localStore\(\), next\)/);
	assert.match(atoms, /openRoomIdsAtom = atomWithStorage<string\[]>/);
	assert.match(atoms, /notebookOpenAtom = atomWithStorage<boolean>/);
});

test("main-menu collapse is removed while sidebar hide lives in the top-right slot", () => {
	const sidebar = readFileSync(new URL("../app/ui/src/components/Sidebar.tsx", import.meta.url), "utf8");
	const titlebar = readFileSync(new URL("../app/ui/src/components/TitleBar.tsx", import.meta.url), "utf8");
	const atoms = readFileSync(new URL("../app/ui/src/atoms.ts", import.meta.url), "utf8");
	assert.doesNotMatch(sidebar, /coreNavCollapsedAtom|收起主菜单|展开主菜单/);
	assert.doesNotMatch(atoms, /coreNavCollapsedAtom/);
	assert.match(sidebar, /sidebar-collapse-btn[^>]*>\s*<MIcon name="left_panel_close"/);
	assert.ok(sidebar.indexOf("sidebar-collapse-btn") < sidebar.indexOf("sidebar-bottom"));
	assert.ok(titlebar.indexOf("{children}") < titlebar.indexOf("titlebar-sidebar-toggle"));
	const css = readFileSync(new URL("../app/ui/src/app.css", import.meta.url), "utf8");
	assert.match(css, /\.titlebar-drag-lead \{ width: 0;/);
	assert.match(css, /\.session-tabs \{[^}]*padding: 0 12px 0 0;/s);
	assert.match(css, /\.sidebar-resizer::after \{[^}]*top: 0;[^}]*bottom: 0;[^}]*width: 2px;/s);
	assert.doesNotMatch(css, /\.sidebar-resizer:hover \{[^}]*box-shadow/s);
});
