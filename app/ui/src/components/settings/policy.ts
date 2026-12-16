import type { AppSettings } from "../../bridge";
import type { Page } from "./pages";

// Only these scalar controls can enter the settings journal. No snapshots of
// provider objects, headers, endpoints, project paths or connection responses.
export const fields = {
	general: ["autostart", "close_behavior", "language"],
	appearance: ["theme", "font_scale", "compact", "motion", "menu"],
	chat: ["send_shortcut", "timestamps"],
	notes: ["wide", "outline"],
	staff: ["boundary_constraint"],
	workspace: ["default_workspace_id", "workWidth"],
	models: ["model", "thinking"],
	updates: ["agent_idle_timeout_secs", "autoPi"],
	network: ["route"],
} as const;
export type EditablePage = keyof typeof fields;
export type Field = (typeof fields)[EditablePage][number];
export type Values = Record<Field, string | boolean | number>;
export type Draft = Partial<Values>;
export const keys = Object.values(fields).flat();
export const editable = (p: string): p is EditablePage => Object.hasOwn(fields, p);
export const journal = "apix.settings.pending.v1";
export const connectionKey = "apix.settings.connection.v1";
export const allowed: Partial<Record<Field, string[]>> = {
	theme: ["dark", "light", "system"],
	workWidth: ["auto", "340", "396", "460"],
	font_scale: ["small", "medium", "large"],
	close_behavior: ["quit", "tray"],
	language: ["zh", "en"],
	send_shortcut: ["enter-send", "shift-enter-send"],
	thinking: ["", "off", "minimal", "low", "medium", "high", "xhigh"],
	route: ["auto", "direct", "proxy", "mirror"],
};
export const safeId = (v: unknown): v is string =>
	typeof v === "string" && v.length <= 160 && /^[\p{L}\p{N} _./:@+-]+$/u.test(v) && !v.includes("://") && !/(?:sk-|ghp_|bearer |token=)/i.test(v);
export function decodeJournal(raw: string | null): Draft {
	if (!raw || raw.length > 8192) return {};
	try {
		const src: unknown = JSON.parse(raw);
		if (!src || typeof src !== "object") return {};
		const result: Draft = {};
		for (const key of keys) {
			const value: unknown = Reflect.get(src, key),
				options = allowed[key];
			if (typeof value !== "boolean" && typeof value !== "string" && typeof value !== "number") continue;
			if (
				options
					? typeof value === "string" && options.includes(value)
					: key === "agent_idle_timeout_secs"
						? typeof value === "number" && Number.isInteger(value) && value >= 60 && value <= 3600
						: key === "model" || key === "default_workspace_id"
							? (key === "model" && value === "") || safeId(value)
							: typeof value === "boolean"
			)
				result[key] = value;
		}
		return result;
	} catch {
		return {};
	}
}
export function changed(draft: Draft, saved: Values) {
	return keys.filter((k) => draft[k] !== undefined && draft[k] !== saved[k]);
}
export function pageChanges(page: string, list: Field[]) {
	return editable(page) ? list.filter((k) => fields[page].some((x) => x === k)) : [];
}
export function without(draft: Draft, list: Field[]) {
	const next = { ...draft };
	for (const k of list) delete next[k];
	return next;
}
export function localRead(key: string) {
	try {
		return localStorage.getItem(key);
	} catch {
		return null;
	}
}
export function localWrite(key: string, value: string | null) {
	try {
		if (value === null) localStorage.removeItem(key);
		else localStorage.setItem(key, value);
		return true;
	} catch {
		return false;
	}
}
export function nativePatch(page: Page, values: Values): Partial<AppSettings> {
	if (!editable(page)) return {};
	return Object.fromEntries(
		fields[page].filter((k) => !["menu", "model", "thinking", "timestamps", "wide", "outline", "workWidth"].includes(k)).map((k) => [k, values[k]]),
	);
}
export function endpoint(raw: string) {
	try {
		const u = new URL(raw.trim());
		return !u.username &&
			!u.password &&
			!u.search &&
			!u.hash &&
			(u.protocol === "https:" || (u.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname)))
			? u
			: null;
	} catch {
		return null;
	}
}
export function protocol(url: string) {
	const host = endpoint(url)?.hostname;
	return host === "api.anthropic.com" ? "anthropic-messages" : host === "generativelanguage.googleapis.com" ? "google-generative-ai" : "openai-completions";
}
export function usageCostLabel(cost: number) {
	if (!Number.isFinite(cost) || cost <= 0) return "$ 0.00";
	return cost < 0.01 ? "$ " + cost.toFixed(4) : "$ " + cost.toFixed(2);
}

export function recentUsageDays(rows: ReadonlyArray<{ day: string; cost: number }>, count = 14, now = new Date()) {
	const byDay = new Map(rows.map((r) => [r.day, r.cost]));
	const end = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
	const days: { day: string; cost: number }[] = [];
	for (let i = count - 1; i >= 0; i--) {
		const day = new Date(end - i * 86_400_000).toISOString().slice(0, 10);
		days.push({ day, cost: byDay.get(day) ?? 0 });
	}
	return days;
}

export function matches(q: string, ...values: string[]) {
	const normalize = (v: string) => v.toLowerCase().replace(/[\s._\-/]/g, "");
	const all = normalize(values.join(" "));
	return q
		.trim()
		.split(/\s+/)
		.every((w) => all.includes(normalize(w)));
}
export function pinnedFirst<T extends { id: string }>(rows: T[], pins: string[]) {
	const rank = (r: T) => (pins.includes(r.id) ? pins.indexOf(r.id) : pins.length);
	return [...rows].sort((a, b) => rank(a) - rank(b));
}
export function togglePin(pins: string[], id: string) {
	return pins.includes(id) ? pins.filter((x) => x !== id) : [id, ...pins];
}
