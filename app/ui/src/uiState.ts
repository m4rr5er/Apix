// Pure, testable persistence helpers for shell view state. Missing or corrupt
// storage must never break startup or invent an invalid sidebar segment.

export type SidebarTabId = "active" | "messages" | "projects";

export interface StorageLike {
	getItem(key: string): string | null;
	setItem(key: string, value: string): void;
	removeItem(key: string): void;
}

export const SIDEBAR_TAB_KEY = "apix.ui.sidebarTab";
export const CURRENT_ROOM_KEY = "apix.ui.currentRoomId";

/** Only the three visible segments are valid; legacy/unknown values fall back to messages. */
export function normalizeSidebarTab(raw: string | null | undefined): SidebarTabId {
	return raw === "active" || raw === "projects" ? raw : "messages";
}

export function readSidebarTab(storage: StorageLike | null | undefined): SidebarTabId {
	try {
		return normalizeSidebarTab(storage?.getItem(SIDEBAR_TAB_KEY) ?? null);
	} catch {
		return "messages";
	}
}

export function writeSidebarTab(storage: StorageLike | null | undefined, tab: SidebarTabId): SidebarTabId {
	const value = normalizeSidebarTab(tab);
	try {
		storage?.setItem(SIDEBAR_TAB_KEY, value);
	} catch {
		/* private mode — the in-memory value still updates */
	}
	return value;
}

export function normalizeRoomId(raw: string | null | undefined): string | null {
	if (!raw || raw.length > 160 || /[\u0000-\u001f]/.test(raw)) return null;
	return raw;
}

export function readCurrentRoomId(storage: StorageLike | null | undefined): string | null {
	try {
		return normalizeRoomId(storage?.getItem(CURRENT_ROOM_KEY) ?? null);
	} catch {
		return null;
	}
}

export function writeCurrentRoomId(storage: StorageLike | null | undefined, roomId: string | null): string | null {
	const value = normalizeRoomId(roomId);
	try {
		if (value) storage?.setItem(CURRENT_ROOM_KEY, value);
		else storage?.removeItem(CURRENT_ROOM_KEY);
	} catch {
		/* same */
	}
	return value;
}
