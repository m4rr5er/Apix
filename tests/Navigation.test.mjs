import test from "node:test";
import assert from "node:assert/strict";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";
const { groupSessionsByProject, ownerProjectId, visibleSessions } = loadTsCommonJs("app/ui/src/components/navigationPolicy.ts");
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

test("workspace grouping matches only the project folder and never backfills the default workspace", () => {
	const defaultProject = { id: "default", path: "C:/projects/Apix_projects/default", archived: false };
	const chat = { id: "chat", path: "C:/Users/x/chat-workspace", archived: false };
	const archived = { id: "old", path: "C:/old", archived: true };
	const rows = [
		{ id: "default-real", cwd: "C:/projects/Apix_projects/default/sub", modified_ms: 2 },
		{ id: "chat-real", cwd: "C:/Users/x/chat-workspace/nested", modified_ms: 3 },
		{ id: "empty-cwd", cwd: "", modified_ms: 9 },
		{ id: "stray", cwd: "C:/projects/Apix_projects/other", modified_ms: 5 },
		{ id: "archived-row", cwd: "C:/old/child", modified_ms: 1 },
	];
	const tree = groupSessionsByProject(rows, [defaultProject, chat, archived]);
	assert.equal(
		tree.byProject
			.get("default")
			?.map((s) => s.id)
			.join(","),
		"default-real",
	);
	assert.equal(
		tree.byProject
			.get("chat")
			?.map((s) => s.id)
			.join(","),
		"chat-real",
	);
	assert.equal(tree.orphans.map((s) => s.id).join(","), "empty-cwd,stray");
	assert.equal(Number(tree.hiddenCount.get("old")), 1);
});
