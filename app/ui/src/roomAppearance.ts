import type { AgentAvatar, Employee, Message, Room, Turn } from "./company";

/** Catalog samples must not follow the editing seed or the current employee. */
export function samplePortrait(style: string): AgentAvatar {
	return { style, seed: "Apix", options: {} };
}

/** Discard pinned facial traits when rolling so even a fully customized face can change. */
export function rollPortrait(current: AgentAvatar, styles: readonly string[], all: boolean): AgentAvatar {
	const alternatives = styles.filter((item) => item !== current.style);
	const style = all && alternatives.length ? alternatives[Math.floor(Math.random() * alternatives.length)] : current.style;
	const seed = Math.random().toString(36).slice(2, 10) || "x";
	const options = all
		? {}
		: Object.fromEntries(Object.entries(current.options ?? {}).filter(([key]) => ["backgroundColor", "radius", "scale"].includes(key)));
	return { style, seed: seed === current.seed ? seed + "x" : seed, options };
}

/** Only local, bounded PNG thumbnails are valid upload sources. */
export function uploadedPortrait(avatar: AgentAvatar): string | null {
	const image = avatar.options?.image;
	return avatar.style === "upload" &&
		typeof image === "string" &&
		image.length <= 100000 &&
		/^data:image\/png;base64,iVBORw0KGgo[A-Za-z0-9+/]*={0,2}$/.test(image)
		? image
		: null;
}

/** Preserve literal blocks, and keep each bubble tied to its original message and receipts. */
export function chatLines(body: string) {
	if (/^\s*(?:`{3}|~{3})/m.test(body)) return [body];
	const parts = body.split(/\r?\n(?:[ \t]*\r?\n)+/).filter(Boolean);
	return parts.length && parts.length <= 8 ? parts : [body];
}

/** Managed dispatch anchors stay durable for routing and idempotency, not as chat noise. */
export function visibleChat(rows: Message[], turns: Turn[] = []) {
	const anchors = new Set(turns.map((t) => t.trigger_message_id).filter(Boolean));
	return rows.filter(
		(m) =>
			!(
				m.author_kind === "system" &&
				(anchors.has(m.id) || /^v\d+ · /.test(m.body))
			),
	);
}

/** Managed task/review turns run in the workbench, never as chat typing dots. */
export function isManagedWorkTurn(turn: Turn, rows: Message[], planIds: Iterable<string> = []) {
	const plans = new Set(planIds);
	if (plans.has(turn.chain_id)) return true;
	return rows.some((m) => m.id === turn.trigger_message_id && m.author_kind === "system");
}

export function typingTurns(turns: Turn[], rows: Message[], planIds: Iterable<string> = []) {
	return turns.filter((turn) => !isManagedWorkTurn(turn, rows, planIds));
}

/** Filter already loaded chat rows without mutating pagination or approvals. */
export function filterChat(rows: Message[], sender: string, query: string, turns: Turn[] = []) {
	const needle = query.trim().toLowerCase();
	if (!sender && !needle) return rows;
	const linked = new Map(turns.map((t) => [t.id, t]));
	const mine = new Set(rows.filter((m) => m.author_kind === "owner").map((m) => m.id));
	return rows.filter((m) => {
		if (needle && !m.body.toLowerCase().includes(needle)) return false;
		const t = m.turn_id ? linked.get(m.turn_id) : undefined;
		switch (sender) {
			case ":mine":
				return m.author_kind === "owner" || (!!t && mine.has(t.trigger_message_id));
			case ":delivery":
				return m.author_kind === "employee" && t?.status === "done";
			case ":team":
				return m.author_kind === "employee" && (!!m.mentions?.length || t?.reason === "handoff");
			case ":files":
				return !!m.image_reader || /(?:^|[\s/])[^\s/]+\.(?:md|txt|csv|json|pdf|png|jpg|webp|tsx?|rs|html|css)\b/i.test(m.body);
			default:
				return !sender || m.author_id === sender;
		}
	});
}

/** A role card is a presentation of labeled text, never a hiring receipt. */
export function roleCard(body: string) {
	if (body.length > 8192 || body.includes("~~~") || body.includes("```")) return null;
	const fields = Array.from(body.matchAll(/^[ \t]*(姓名|岗位|职责|技能)[：:][ \t]*(.+)$/gm));
	if (fields.length !== 4 || fields.map((f) => f[1]).join() !== "姓名,岗位,职责,技能") return null;
	const [name, role, description, skills] = fields.map((f) => f[2].trim());
	if (!name || !role || !description || !skills || name.length > 80 || role.length > 160) return null;
	const start = fields[0].index ?? 0;
	const source = body.slice(start);
	const intro = body.slice(0, start).trim();
	// Fall back to the original message if a field spans lines. Never drop intervening instructions.
	const lines = source.split(/\r?\n/).filter((l) => l.trim());
	if (fields.some((field, index) => field[0] !== lines[index])) return null;
	const extra = lines.slice(4).join("\n");
	return { name, role, description, skills, source, intro, extra };
}

/** Options-only edits must invalidate the same key in every portrait consumer. */
export function avatarKey(avatar: AgentAvatar | null) {
	return avatar ? JSON.stringify([avatar.style, avatar.seed, avatar.options ?? {}]) : "";
}

export type Portrait = Pick<Employee, "id" | "name" | "avatar">;

/** Keep current portraits available for fallback even if a custom thumbnail fails to load. */
export function coverSource(room: Pick<Room, "kind" | "cover_version">, people: Portrait[]) {
	return { version: room.kind === "group" ? (room.cover_version ?? null) : null, members: people.slice(0, room.kind === "dm" ? 1 : 4) };
}

/** Center the crop in the decoded image's orientation. */
export function cropSquare(width: number, height: number): [number, number, number, number] {
	const side = Math.min(width, height);
	return [(width - side) / 2, (height - side) / 2, side, side];
}
