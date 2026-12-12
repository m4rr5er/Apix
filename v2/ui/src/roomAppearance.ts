import type { AgentAvatar, Employee, Room } from "./company";

/** Options-only edits must invalidate the same key in every portrait consumer. */
export function avatarKey(avatar: AgentAvatar | null) {
	return avatar ? JSON.stringify([avatar.style, avatar.seed, avatar.options ?? {}]) : "";
}

export type Portrait = Pick<Employee, "id" | "name" | "avatar">;

/** Keep current portraits available for fallback even if a custom thumbnail fails to load. */
export function coverSource(room: Pick<Room, "kind" | "cover_version">, people: Portrait[]) {
	return { version: room.kind === "group" ? room.cover_version ?? null : null, members: people.slice(0, room.kind === "dm" ? 1 : 4) };
}

/** Center the crop in the decoded image's orientation. */
export function cropSquare(width: number, height: number): [number, number, number, number] {
	const side = Math.min(width, height);
	return [(width - side) / 2, (height - side) / 2, side, side];
}
