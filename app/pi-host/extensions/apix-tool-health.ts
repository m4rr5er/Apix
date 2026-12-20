import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

/**
 * Session tool health: pi restores the active tool loadout from the transcript's
 * tool-loadout system messages on resume/branch navigation. A half-old history
 * (for example one written while a previous Apix build temporarily narrowed the
 * loadout to `todo`) can therefore leave the replay with only a subset of tools,
 * and the model gets `Tool bash not found` even though bash is registered.
 *
 * On every session load/tree switch and before each run we compare all
 * declarable tools registered in this session with the active loadout and
 * repair the active set. The available list is read from pi's own registry, so
 * toolless company sessions and `--tools` allowlists keep their exact scope.
 */

export interface ToolDescriptor {
	name?: string;
	exposure?: string;
}

export interface ToolHealthRepair {
	repaired: boolean;
	expected: string[];
	added: string[];
	removed: string[];
	next: string[] | null;
}

/** Tools that can be declared directly to the model (exclude script/API-only exposures). */
export function declarableToolNames(tools: readonly ToolDescriptor[]): string[] {
	const names: string[] = [];
	const seen = new Set<string>();
	for (const tool of tools) {
		if (!tool || typeof tool.name !== "string" || tool.name.length === 0) continue;
		const exposure = tool.exposure;
		if (exposure === "codemode" || exposure === "deferred" || exposure === "hidden") continue;
		if (seen.has(tool.name)) continue;
		seen.add(tool.name);
		names.push(tool.name);
	}
	return names;
}

/**
 * Merge the current active set with every available declarable tool.
 * Returns null when no repair is needed (no setActiveTools call). An empty
 * available list is a deliberately toolless session and is never modified.
 */
export function mergedToolLoadout(active: readonly string[], available: readonly string[]): string[] | null {
	if (available.length === 0) return null;
	const availableSet = new Set(available);
	const activeSet = new Set(active);
	const missing = available.filter((name) => !activeSet.has(name));
	const stale = active.filter((name) => !availableSet.has(name));
	if (missing.length === 0 && stale.length === 0) return null;
	const next = [...active.filter((name) => availableSet.has(name)), ...missing];
	return next.length > 0 ? next : null;
}

export function repairSessionToolLoadout(pi: Pick<ExtensionAPI, "getAllTools" | "getActiveTools" | "setActiveTools">): ToolHealthRepair {
	const expected = declarableToolNames(pi.getAllTools());
	const active = pi.getActiveTools();
	const next = mergedToolLoadout(active, expected);
	if (!next) {
		return { repaired: false, expected, added: [], removed: [], next: null };
	}
	const activeSet = new Set(active);
	const nextSet = new Set(next);
	const added = expected.filter((name) => !activeSet.has(name));
	const removed = active.filter((name) => !nextSet.has(name));
	pi.setActiveTools(next);
	return { repaired: true, expected, added, removed, next };
}

export default function apixToolHealth(pi: ExtensionAPI): void {
	// Plan Mode intentionally removes edit/write for a read-only run. It announces
	// that per-session restriction on pi.events; never undo an explicit mode.
	let planModeRestricted = false;
	try {
		pi.events?.on?.("apix:plan-mode-state", (state: unknown) => {
			const restricted = typeof state === "object" && state !== null && (state as { restricted?: unknown }).restricted === true;
			planModeRestricted = restricted;
		});
	} catch {
		// Older pi hosts may not expose the event bus; tool health still repairs normal sessions.
	}
	const repair = () => {
		if (planModeRestricted) return;
		try {
			repairSessionToolLoadout(pi);
		} catch {
			// Never let a transient tool-registry state break session loading or turn start.
		}
	};
	pi.on("session_start", async () => repair());
	pi.on("session_tree", async () => repair());
	pi.on("before_agent_start", async () => repair());
	pi.on("agent_settled", async () => repair());
}
