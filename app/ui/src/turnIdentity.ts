// Per-turn respondent identity for ordinary project-workspace chats.
// A session can switch employee identity between messages, so the reply header
// must follow the identity used for THAT user turn, not the current binding.

export interface TurnIdentitySnapshot {
	employeeId?: string;
	name: string;
}

export interface TurnIdentityRecord {
	hash: string;
	identity: TurnIdentitySnapshot | null;
}

const STORAGE_KEY = "apix.turnIdentities.v1";
const MAX_RECORDS_PER_SESSION = 200;
const MAX_SESSIONS = 80;

type Store = Record<string, TurnIdentityRecord[]>;

function storage(): Storage | null {
	try {
		return typeof localStorage === "undefined" ? null : localStorage;
	} catch {
		return null;
	}
}

function readStore(): Store {
	const s = storage();
	if (!s) return {};
	try {
		const raw = s.getItem(STORAGE_KEY);
		if (!raw) return {};
		const parsed: unknown = JSON.parse(raw);
		return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Store) : {};
	} catch {
		return {};
	}
}

function writeStore(store: Store) {
	const s = storage();
	if (!s) return;
	try {
		const keys = Object.keys(store);
		while (keys.length > MAX_SESSIONS) {
			const oldest = keys.shift();
			if (oldest !== undefined) delete store[oldest];
		}
		s.setItem(STORAGE_KEY, JSON.stringify(store));
	} catch {
		/* quota / private mode — display still works for the live session */
	}
}

/** Content fingerprint (FNV-1a, two lanes) so history reload aligns by user text. */
export function turnFingerprint(text: string): string {
	let a = 0x811c9dc5;
	let b = 0x9e3779b1;
	for (let i = 0; i < text.length; i++) {
		const c = text.charCodeAt(i);
		a = Math.imul(a ^ c, 0x01000193);
		b = Math.imul(b ^ c, 0x85ebca6b) ^ (b >>> 13);
	}
	return `${text.length}:${(a >>> 0).toString(16)}:${(b >>> 0).toString(16)}`;
}

export function readTurnIdentities(key: string): TurnIdentityRecord[] {
	if (!key) return [];
	const list = readStore()[key];
	return Array.isArray(list) ? list.filter((r) => r && typeof r.hash === "string" && (r.identity === null || (r.identity && typeof r.identity.name === "string"))) : [];
}

export function appendTurnIdentity(key: string, text: string, identity: TurnIdentitySnapshot | null) {
	if (!key) return;
	const store = readStore();
	const list = Array.isArray(store[key]) ? store[key] : [];
	list.push({ hash: turnFingerprint(text), identity });
	if (list.length > MAX_RECORDS_PER_SESSION) list.splice(0, list.length - MAX_RECORDS_PER_SESSION);
	// touch key order so trimming keeps recent sessions
	delete store[key];
	store[key] = list;
	writeStore(store);
}

export function rekeyTurnIdentities(oldKey: string, newKey: string) {
	if (!oldKey || !newKey || oldKey === newKey) return;
	const store = readStore();
	const list = store[oldKey];
	if (!list) return;
	delete store[oldKey];
	store[newKey] = list;
	writeStore(store);
}

/**
 * Align persisted turn records with the user messages rendered from history.
 * Returns one slot per user message: a snapshot (employee), explicit null
 * (Apix/default), or undefined (no stored turn — caller may apply legacy fallback).
 */
export function alignTurnIdentities<T extends { role: string; text: string }>(
	entries: readonly T[],
	records: readonly TurnIdentityRecord[],
): (TurnIdentitySnapshot | null | undefined)[] {
	const used = new Set<number>();
	let cursor = 0;
	return entries
		.filter((e) => e.role === "user")
		.map((entry) => {
			const hash = turnFingerprint(entry.text);
			for (let i = cursor; i < records.length; i++) {
				if (!used.has(i) && records[i].hash === hash) {
					used.add(i);
					cursor = i + 1;
					return records[i].identity;
				}
			}
			for (let i = 0; i < cursor; i++) {
				if (!used.has(i) && records[i].hash === hash) {
					used.add(i);
					return records[i].identity;
				}
			}
			return undefined;
		});
}


const TURN_IDENTITY_OPEN = "<apix_turn_identity>";
const TURN_IDENTITY_CLOSE = "</apix_turn_identity>";

/** Prepend a hidden identity block to the wire prompt so the model sees who it is
 * immediately above the current user message, regardless of provider system-prompt quirks. */
export function wrapTurnMessage(identityPrompt: string, text: string): string {
	const note = identityPrompt.trim();
	if (!note) return text;
	return `${TURN_IDENTITY_OPEN}\n${note}\n${TURN_IDENTITY_CLOSE}\n\n${text}`;
}

/** Remove the hidden identity block before rendering user history / titles. */
export function stripTurnMessageIdentity(text: string): string {
	if (!text.startsWith(TURN_IDENTITY_OPEN)) return text;
	const close = text.indexOf(TURN_IDENTITY_CLOSE, TURN_IDENTITY_OPEN.length);
	if (close < 0) return text;
	const rest = text.slice(close + TURN_IDENTITY_CLOSE.length);
	return rest.replace(/^(\r?\n)+/, "");
}
