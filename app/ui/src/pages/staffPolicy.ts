import type { ProvidersSnapshot, ArsenalSkill } from "../bridge";

export function isLeader(p: Pick<import("../company").Employee, "staff_kind" | "id">) {
 return p.staff_kind === "general-leader" || p.staff_kind === "project-leader" || p.id === "builtin-project-leader";
}

/** Memory files store prompt-ready "- fact" lines; the UI shows the fact without the markdown marker. */
export function memoryFactText(fact: string) {
	const text = fact.replace(/^-\s+/, "");
	return text.trim() ? text : fact;
}

/** Keep provider identity even when two channels offer the same model id. */
export function configuredModels(snap: ProvidersSnapshot, hidden: string[]) {
	const excluded = new Set(hidden);
	const groups = new Map<string, string[]>();
	for (const p of [...(snap.qoder.configured ? [{ name: "qoder", models: snap.qoder.models }] : []), ...snap.providers]) {
		const ids = groups.get(p.name) ?? [];
		for (const m of p.models) {
			const key = `${p.name}/${m.id}`;
			if (!excluded.has(key) && !ids.includes(key)) ids.push(key);
		}
		if (ids.length) groups.set(p.name, ids);
	}
	return Array.from(groups, ([provider, keys]) => ({ provider, keys }));
}
export function reorder(chain: string[], from: number, to: number) {
	if (from === to || from < 0 || to < 0 || from >= chain.length || to >= chain.length) return chain;
	const next = [...chain];
	next.splice(to, 0, ...next.splice(from, 1));
	return next;
}
/** Preserve historical IDs, including disabled or missing skills, until explicitly removed. */
export function skillOptions(assigned: string[], catalog: ArsenalSkill[]) {
	const out = [...new Set(assigned)].map((id) => ({ id, skill: catalog.find((s) => s.dirName === id) ?? catalog.find((s) => s.name === id) }));
	for (const skill of catalog) if (skill.enabled && !out.some((row) => row.skill === skill || row.id === skill.dirName)) out.push({ id: skill.dirName, skill });
	return out;
}
