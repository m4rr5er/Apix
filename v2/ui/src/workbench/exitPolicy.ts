/** Only carry identifiers into the quit decision. An attachment and a caption share one draft. */
export function draftRisks(rooms: Record<string, string>, pictures: string[], ordinary: string[]) {
	const roomIds = new Set([...pictures, ...Object.keys(rooms).filter((id) => rooms[id].trim())]);
	return [...Array.from(roomIds, (id) => "room:" + id), ...ordinary.map((id) => "chat:" + id)].sort();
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
