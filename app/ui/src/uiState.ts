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
export const RECENT_SESSIONS_KEY = "apix.ui.recentSessions";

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

/** Dedupe, bound, and validate persisted recent-session keys (paths). */
export function normalizeRecentSessions(value: unknown, limit = 30): string[] {
	if (!Array.isArray(value)) return [];
	const out: string[] = [];
	for (const item of value) {
		if (typeof item !== "string") continue;
		const key = item.trim();
		if (!key || key.length > 1024 || out.includes(key)) continue;
		out.push(key);
		if (out.length >= limit) break;
	}
	return out;
}

export function readRecentSessions(storage: StorageLike | null | undefined): string[] {
	try {
		const raw = storage?.getItem(RECENT_SESSIONS_KEY);
		return raw ? normalizeRecentSessions(JSON.parse(raw)) : [];
	} catch {
		return [];
	}
}

export function rememberRecentSession(prev: readonly string[], key: string | null | undefined, storedLimit = 30): string[] {
	const value = typeof key === "string" ? key.trim() : "";
	if (!value || value.length > 1024) return [...prev];
	const next = [value, ...prev.filter((x) => x !== value)].slice(0, storedLimit);
	return next.length === prev.length && next.every((x, i) => x === prev[i]) ? [...prev] : next;
}

export function writeRecentSessions(storage: StorageLike | null | undefined, keys: readonly string[]): string[] {
	const value = normalizeRecentSessions(keys);
	try {
		if (value.length) storage?.setItem(RECENT_SESSIONS_KEY, JSON.stringify(value));
		else storage?.removeItem(RECENT_SESSIONS_KEY);
	} catch {
		/* private mode — in-memory history still works */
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

// ---- theme preference cache -------------------------------------------------
// The backend settings file is loaded asynchronously; the splash must already
// know dark/light at first paint, so every confirmed setting is mirrored here.
export type ThemePref = "dark" | "light" | "system";
export type EffectiveTheme = "dark" | "light";
export const THEME_PREF_KEY = "apix.ui.theme";

export function normalizeThemePref(raw: string | null | undefined): ThemePref {
	return raw === "light" || raw === "system" ? raw : "dark";
}

export function readThemePref(storage: StorageLike | null | undefined): ThemePref {
	try {
		return normalizeThemePref(storage?.getItem(THEME_PREF_KEY));
	} catch {
		return "dark";
	}
}

export function writeThemePref(pref: ThemePref, storage: StorageLike | null | undefined): ThemePref {
	const value = normalizeThemePref(pref);
	try {
		storage?.setItem(THEME_PREF_KEY, value);
	} catch {
		/* private mode — in-memory state still applies */
	}
	return value;
}

export function resolveThemePref(pref: ThemePref, prefersLight: boolean): EffectiveTheme {
	return pref === "light" || (pref === "system" && prefersLight) ? "light" : "dark";
}
