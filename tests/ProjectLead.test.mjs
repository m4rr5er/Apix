import test from "node:test";
import assert from "node:assert/strict";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";
const { leadRoute, canCoordinate, coordinationKey, teamSnapshot, withAnswers } = loadTsCommonJs("app/ui/src/workbench/leaderPolicy.ts");
const room = { id: "team", kind: "group", employee_ids: ["a", "b"], archived: false };
const members = room.employee_ids.map((id) => ({ id, name: id, status: "idle", builtin: false, skills: [], role: "writer", model_chain: [] }));
test("a planning role is local to one group and never takes over HR or direct conversations", () => {
	assert.notEqual(coordinationKey("team"), coordinationKey("other"));
	assert.equal(canCoordinate(room, members), true);
	for (const change of [{ kind: "dm" }, { employee_ids: ["a", "builtin-hr"] }, { archived: true }, { employee_ids: [] }]) assert.equal(canCoordinate({ ...room, ...change }, members), false);
	assert.equal(
		canCoordinate(
			room,
			members.map((m) => ({ ...m, status: "paused" })),
		),
		false,
	);
	assert.notEqual(
		teamSnapshot(room, members),
		teamSnapshot(
			room,
			members.map((m) => ({ ...m, role: "tester" })),
		),
	);
});
test("opt-in planning does not silently start work, duplicate a live or paused plan or hijack explicit recipients", () => {
	assert.equal(leadRoute(false, false, false, [], false), "chat");
	assert.equal(leadRoute(true, false, false, [], false), "brief");
	assert.equal(leadRoute(true, false, false, [], true), "blocked");
	assert.equal(leadRoute(true, true, false, [], false), "chat");
	assert.equal(leadRoute(true, false, true, [], false), "chat");
	for (const state of ["active", "paused"]) assert.equal(leadRoute(true, false, false, [{ plan: { kind: "main" }, state }], false), "review");
	for (const state of ["accepted", "cancelled"]) assert.equal(leadRoute(true, false, false, [{ plan: { kind: "main" }, state }], false), "brief");
});
test("clarifications require all answers and keep the original brief", () => {
	assert.equal(withAnswers("Report", ["Audience?", "Format?"], ["Team", " "]), "");
	assert.equal(withAnswers("Report", ["Audience?", "Format?"], ["Team", "PDF"]), "Report\n\nAudience?\nTeam\n\nFormat?\nPDF");
});
