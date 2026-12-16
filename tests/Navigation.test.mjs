import test from "node:test";
import assert from "node:assert/strict";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";
const { showProjectTabs, ownerProjectId, visibleSessions } = loadTsCommonJs("app/ui/src/components/navigationPolicy.ts");
const project = { id: "atlas", path: "D:/Atlas", archived: false };
const home = { id: "builtin-chat", path: "D:/Home", archived: false };
const session = { id: "one", cwd: "d:/ATLAS/client" };
test("project tabs follow the active conversation, never the previous route or an open overlay", () => {
	for (const page of ["company", "recruit", "approvals", "room", "extensions", "docs", "settings", "usage", "terminal", "git"]) assert.equal(showProjectTabs(page, session, [project], null), false, page);
	assert.equal(showProjectTabs("sessions", null, [project], null), false);
	assert.equal(showProjectTabs("sessions", session, [project], null), true);
	assert.equal(showProjectTabs("sessions", session, [project], null, true), false);
});
test("company and legacy internal sessions never surface as user chats", () => {
	const rows = [{ id: "chat" }, { id: "company", legacy_internal: true }, { id: "legacy", legacy_internal: true }];
	assert.deepEqual(
		visibleSessions(rows).map((x) => x.id),
		["chat"],
	);
});
test("tab ownership follows the project tree including nested, archived and default workspaces", () => {
	const nested = { id: "nested", path: "D:\\Atlas\\client", archived: true };
	assert.equal(ownerProjectId(session.cwd, [project, nested]), "nested");
	assert.equal(showProjectTabs("sessions", session, [project, nested, home], null), false);
	const sibling = { ...session, cwd: "D:/Atlas2" };
	assert.equal(showProjectTabs("sessions", sibling, [project], null), false);
	assert.equal(showProjectTabs("sessions", sibling, [project, home], null), true);
	assert.equal(showProjectTabs("sessions", sibling, [project, home], "other"), false);
});
