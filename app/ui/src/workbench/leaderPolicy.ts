import type { Employee, Room } from "../company";

export function roomAudience(r: Room): [string | null, string[], string?, number?] {
	return r.team ? [r.project_id, r.employee_ids, r.team.leader, r.team.generation] : [r.project_id, r.employee_ids];
}
export function canCoordinate(room: Room, members: Employee[]) {
	return room.kind === "group" && !room.team?.pending && !room.archived && room.employee_ids.length >= 2 && !room.employee_ids.includes("builtin-hr") && members.length === room.employee_ids.length && members.some((m) => !m.builtin && m.status !== "paused");
}
export function teamSnapshot(room: Room, members: Employee[]) {
	return JSON.stringify([room.id, room.team?.leader, room.team?.generation, room.project_id, room.employee_ids, room.archived, members.map((e) => [e.id, e.name, e.role, e.status, e.skills, e.model_chain])]);
}
export function withAnswers(goal: string, questions: string[], answers: string[]) {
	if (!questions.length) return goal;
	if (!questions.every((_, i) => answers[i]?.trim())) return "";
	return [goal, ...questions.map((q, i) => `${q}\n${answers[i].trim()}`)].join("\n\n");
}
