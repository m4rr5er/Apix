/** A tool loop or provider retry can start after turn_end and agent_end. */
export function sessionActivity(active: boolean, type: string) {
	if (type === "agent_settled") return false;
	return active || type === "turn_start" || type === "agent_start" || type === "auto_retry_start";
}

/** Only carry identifiers into the quit decision. An attachment and a caption share one draft. */
export function draftRisks(rooms: Record<string, string>, pictures: string[], ordinary: string[]) {
	const roomIds = new Set([...pictures, ...Object.keys(rooms).filter((id) => rooms[id].trim())]);
	return [...Array.from(roomIds, (id) => "room:" + id), ...ordinary.map((id) => "chat:" + id)].sort();
}
interface LocalRiskSet {
	version: number;
	drafts: string[];
	requests: string[];
	active: string[];
	pending: number;
}
/** Finished work and lazily allocated empty queues are not new risks. A new
 * approval or new runtime still needs consent even if counts stayed the same. */
export function coversLocal(approved: LocalRiskSet, now: LocalRiskSet) {
	return (
		now.version === approved.version &&
		now.pending <= approved.pending &&
		now.drafts.every((id) => approved.drafts.includes(id)) &&
		now.requests.every((id) => approved.requests.includes(id)) &&
		now.active.every((id) => approved.active.includes(id))
	);
}
/** An unresponsive host cannot be treated as an idle host. */
export interface ExitRisk {
	normal: number;
	rooms: number;
	pending: number;
	unknown: boolean;
}
export function needsConfirmation(risk: ExitRisk) {
	return risk.unknown || risk.normal > 0 || risk.rooms > 0 || risk.pending > 0;
}
export function localRisks(queueSizes: number[], drafts: Record<string, string>) {
	return queueSizes.reduce((a, b) => a + b, 0) + Object.values(drafts).filter((text) => text.trim()).length;
}
