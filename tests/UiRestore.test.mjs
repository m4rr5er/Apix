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

test("session tabs are fully removed and titlebar actions own collapse and search", () => {
	const sidebar = readFileSync(new URL("../app/ui/src/components/Sidebar.tsx", import.meta.url), "utf8");
	const titlebar = readFileSync(new URL("../app/ui/src/components/TitleBar.tsx", import.meta.url), "utf8");
	const actions = readFileSync(new URL("../app/ui/src/components/TitleBarActions.tsx", import.meta.url), "utf8");
	const app = readFileSync(new URL("../app/ui/src/App.tsx", import.meta.url), "utf8");
	const atoms = readFileSync(new URL("../app/ui/src/atoms.ts", import.meta.url), "utf8");
	const css = readFileSync(new URL("../app/ui/src/app.css", import.meta.url), "utf8");
	assert.doesNotMatch(sidebar, /coreNavCollapsedAtom|sidebar-collapse-btn|收起主菜单|展开主菜单/);
	assert.doesNotMatch(atoms, /openTabsAtom|openSessionInTabsAtom|closeSessionTabAtom|tabColors|coreNavCollapsedAtom/);
	assert.doesNotMatch(app, /SessionTabs/);
	assert.doesNotMatch(css, /\.session-tabs|\.session-tab|\.tabs-drag-tail|\.tab-color-swatch/);
	assert.match(titlebar, /<TitleBarActions \/>/);
	assert.match(actions, /aria-label=\{label\}/);
	assert.match(actions, /<ConversationSearch open=\{searchOpen\}/);
	assert.match(css, /\.titlebar-actions \{/);
	assert.match(css, /\.sidebar-rail-layer \{[^}]*width: 56px;/s);
	assert.match(css, /\.sidebar-rail-layer \.nav-label \{ display: none; \}/);
	assert.match(css, /\.sidebar-bottom\.is-collapsed \{[^}]*flex-direction: column;/s);
	assert.match(css, /\.sidebar-resizer::before \{[^}]*top: 40px;[^}]*mask-image: url\("data:image\/svg\+xml,/s);
	assert.match(css, /\.sidebar-resizer::after \{[^}]*top: 50px;[^}]*bottom: 0;[^}]*width: 2px;[^}]*background: color-mix\(in srgb, var\(--fg-100\) 42%, transparent\);/s);
	assert.doesNotMatch(css, /\.sidebar-resizer:hover \{[^}]*box-shadow/s);
});

test("collapsed sidebar keeps the five navigation icons plus usage and settings", () => {
	const sidebar = readFileSync(new URL("../app/ui/src/components/Sidebar.tsx", import.meta.url), "utf8");
	const css = readFileSync(new URL("../app/ui/src/app.css", import.meta.url), "utf8");
	assert.match(sidebar, /const railWidth = 56;/);
	assert.match(sidebar, /width: collapsed \? railWidth : width/);
	assert.match(sidebar, /sidebar-expanded-layer/);
	assert.match(sidebar, /sidebar-rail-layer/);
	assert.match(sidebar, /aria-label=\{t\(item\.label\)\}/);
	assert.match(sidebar, /nav-label/);
	assert.match(sidebar, /<WorkspaceSection query=/);
	assert.match(sidebar, /sidebar-workspace-shell/);
	assert.match(sidebar, /<BottomBar collapsed=\{false\} \/>/);
	assert.match(sidebar, /<BottomBar collapsed=\{true\} \/>/);
	assert.match(sidebar, /<LiquidThemeToggle/);
	const liqToggle = readFileSync(new URL("../app/ui/src/components/LiquidThemeToggle.tsx", import.meta.url), "utf8");
	assert.match(liqToggle, /className="theme-switch liq-sw"/);
	assert.match(sidebar, /sidebar-usage-btn/);
	assert.match(sidebar, /sidebar-settings-btn/);
	assert.match(css, /\.sidebar-rail-layer \.sidebar-brand \{[^}]*justify-content: center;/s);
	assert.match(css, /\.sidebar\.is-collapsed \.sidebar-expanded-layer \{[^}]*opacity: 0;[^}]*transition: none;/s);
	assert.match(css, /\.sidebar:not\(\.is-collapsed\) \.sidebar-expanded-layer \{[^}]*transition: opacity 160ms var\(--ease\);/s);
	assert.match(css, /\.sidebar-bottom\.is-collapsed \{[^}]*margin-top: auto;/s);
	assert.match(css, /\.sidebar-bottom\.is-collapsed \.theme-switch \{[^}]*order: 3;/s);
	assert.match(css, /\.sidebar-bottom\.is-collapsed \.sidebar-usage-btn \{ order: 2; \}/);
	assert.match(css, /\.sidebar-bottom\.is-collapsed \.sidebar-settings-btn \{ order: 1; \}/);
});

test("recent session history dedupes, caps persistence and tolerates corrupt storage", () => {
	const storage = memory();
	assert.equal(state.rememberRecentSession([], "a").join(","), "a");
	assert.equal(state.rememberRecentSession(["a", "b", "c"], "c", 3).join(","), "c,a,b");
	assert.equal(state.rememberRecentSession(["a", "b"], "x", 2).join(","), "x,a");
	assert.equal(state.rememberRecentSession(["a"], "  ", 5).join(","), "a");
	storage.setItem(state.RECENT_SESSIONS_KEY, JSON.stringify(["p1", "p2", "p1", 42, "", "p3"]));
	assert.equal(state.readRecentSessions(storage).join(","), "p1,p2,p3");
	assert.equal(state.writeRecentSessions(storage, ["x", "x", "y"]).join(","), "x,y");
	assert.equal(state.readRecentSessions(storage).join(","), "x,y");
	storage.setItem(state.RECENT_SESSIONS_KEY, "{broken");
	assert.equal(state.readRecentSessions(storage).length, 0);
	assert.equal(state.normalizeRecentSessions("not-array").length, 0);
});

test("composer auto-grow measures after the restored session draft commits", () => {
	const detail = readFileSync(new URL("../app/ui/src/pages/SessionDetailPage.tsx", import.meta.url), "utf8");
	assert.match(detail, /useLayoutEffect\(\(\) => \{\s*if \(!sessionId \|\| composerOwner !== sessionId\) return;[\s\S]*?el\.style\.height = "0px";[\s\S]*?el\.style\.height = `\$\{el\.scrollHeight\}px`;[\s\S]*?\}, \[sessionId, composerOwner, draft\]\);/);
	assert.doesNotMatch(detail, /requestAnimationFrame\(\(\) => \{[\s\S]{0,160}?el\.style\.height = "0px";/);
});

test("sidebar recent list shows ten clicked records and workspace grouping has no default fallback", () => {
	const sidebar = readFileSync(new URL("../app/ui/src/components/Sidebar.tsx", import.meta.url), "utf8");
	assert.match(sidebar, /label: "最近"/);
	assert.match(sidebar, /recentSessionsAtom/);
	assert.match(sidebar, /if \(out\.length === 10\) break;/);
	assert.match(sidebar, /recordRecent\(openSession\.path\)/);
	assert.match(sidebar, /groupSessionsByProject\(userSessions, projects\)/);
	assert.doesNotMatch(sidebar, /defaultExists \? defaultId/);
});
