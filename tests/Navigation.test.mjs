import test from "node:test";
import assert from "node:assert/strict";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";
const { ownerProjectId, visibleSessions } = loadTsCommonJs("app/ui/src/components/navigationPolicy.ts");
const project = { id: "atlas", path: "D:/Atlas", archived: false };
const home = { id: "builtin-chat", path: "D:/Home", archived: false };
const session = { id: "one", cwd: "d:/ATLAS/client" };
test("company and legacy internal sessions never surface as user chats", () => {
	const rows = [{ id: "chat" }, { id: "company", legacy_internal: true }, { id: "legacy", legacy_internal: true }];
	assert.deepEqual(
		visibleSessions(rows).map((x) => x.id),
		["chat"],
	);
});
test("session ownership follows the project tree including nested, archived and default workspaces", () => {
	const nested = { id: "nested", path: "D:\\Atlas\\client", archived: true };
	assert.equal(ownerProjectId(session.cwd, [project, nested]), "nested");
	const sibling = { ...session, cwd: "D:/Atlas2" };
	assert.equal(ownerProjectId(sibling.cwd, [project]), null);
	assert.equal(ownerProjectId(sibling.cwd, [project, home]), null);
});
