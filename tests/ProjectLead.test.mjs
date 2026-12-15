import test from "node:test";
import assert from "node:assert/strict";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";
const { roomAudience, canCoordinate, teamSnapshot, withAnswers } = loadTsCommonJs("app/ui/src/workbench/leaderPolicy.ts");
const room = { id: "team", kind: "group", employee_ids: ["a", "b"], archived: false };
const members = room.employee_ids.map((id) => ({ id, name: id, status: "idle", builtin: false, skills: [], role: "writer", model_chain: [] }));
test("a planning role is local to one group and never takes over HR or direct conversations", () => {
	assert.equal(JSON.stringify(roomAudience(room)), JSON.stringify([null, room.employee_ids]));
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
test("handover changes draft audience and proposal scope, title preferences do not", () => {
	const a = { ...room, team: { leader: "lead", generation: 1, address: "Boss" } };
	for (const patch of [{ generation: 2 }, { leader: "other" }]) {
		const next = { ...a, team: { ...a.team, ...patch } };
		assert.notDeepEqual(roomAudience(a), roomAudience(next));
		assert.notEqual(teamSnapshot(a, members), teamSnapshot(next, members));
	}
	const b = { ...a, team: { ...a.team, address: "Lin" } };
	assert.deepEqual(roomAudience(a), roomAudience(b));
	assert.equal(teamSnapshot(a, members), teamSnapshot(b, members));
	assert.equal(canCoordinate({ ...a, team: { ...a.team, pending: 1 } }, members), false);
});
test("clarifications require all answers and keep the original brief", () => {
	assert.equal(withAnswers("Report", ["Audience?", "Format?"], ["Team", " "]), "");
	assert.equal(withAnswers("Report", ["Audience?", "Format?"], ["Team", "PDF"]), "Report\n\nAudience?\nTeam\n\nFormat?\nPDF");
});
