// Model / thinking preferences — the composer's last pick, persisted so a
// runtime spawned outside the composer (background queue drain, recovery
// respawn) inherits the same model instead of letting pi resolve its own
// default. Shared: the page and the queue pump must not disagree here.

export const MODEL_STORAGE_KEY = "apix.model";
export const THINKING_STORAGE_KEY = "apix.thinking";

export function readModelPref(): string {
	try {
		return localStorage.getItem(MODEL_STORAGE_KEY) ?? "";
	} catch {
		return "";
	}
}

export function readThinkingPref(): string {
	try {
		return localStorage.getItem(THINKING_STORAGE_KEY) ?? "";
	} catch {
		return "";
	}
}
