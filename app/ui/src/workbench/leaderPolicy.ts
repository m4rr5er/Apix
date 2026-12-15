import type { Employee, Room } from "../company";
import type { BoardPlan } from "./policy";

// The coordinator has no chat session or tools. This preference changes the
// composer route only; it must never change the backend's ordinary recipients.
export function canCoordinate(room: Room, members: Employee[]) {
	return (
		room.kind === "group" &&
		!room.archived &&
		room.employee_ids.length >= 2 &&
		!room.employee_ids.includes("builtin-hr") &&
		members.length === room.employee_ids.length &&
		members.some((m) => !m.builtin && m.status !== "paused")
	);
}
export function coordinationKey(room: string) {
	return `apix.room.lead.v1.${room}`;
}
export function leadRoute(enabled: boolean, picture: boolean, mentioned: boolean, plans: BoardPlan[], unavailable: boolean) {
	if (!enabled || picture || mentioned) return "chat";
	if (unavailable) return "blocked";
	return plans.some((p) => p.plan.kind === "main" && (p.state === "active" || p.state === "paused")) ? "review" : "brief";
}
export function teamSnapshot(room: Room, members: Employee[]) {
	return JSON.stringify([room.id, room.project_id, room.employee_ids, room.archived, members.map((e) => [e.id, e.name, e.role, e.status, e.skills, e.model_chain])]);
}
export function withAnswers(goal: string, questions: string[], answers: string[]) {
	if (!questions.length) return goal;
	if (!questions.every((_, i) => answers[i]?.trim())) return "";
	return [goal, ...questions.map((q, i) => `${q}\n${answers[i].trim()}`)].join("\n\n");
}
