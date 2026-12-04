import { atom } from "jotai";
import { atomWithStorage } from "jotai/utils";

export interface DocItem {
	id: string;
	html: string;
	createdAt: number;
	updatedAt: number;
}

export const docsAtom = atomWithStorage<DocItem[]>("apix:docs:v1", [], undefined, { getOnInit: true });
export const activeDocIdAtom = atomWithStorage<string | null>("apix:docs-active:v1", null, undefined, { getOnInit: true });
export const docsOpenAtom = atom(false);
export const docsMigratedAtom = atomWithStorage<boolean>("apix:docs-migrated:v1", false, undefined, { getOnInit: true });

export function stripHtmlText(html: string): string {
	const div = document.createElement("div");
	div.innerHTML = html;
	return div.textContent ?? "";
}

export function docTitle(html: string, fallback: string): string {
	const firstLine =
		stripHtmlText(html)
			.split("\n")
			.map((l) => l.trim())
			.find((l) => l.length > 0) ?? "";
	return firstLine.slice(0, 24) || fallback;
}

export function createDoc(): DocItem {
	const now = Date.now();
	return { id: `doc-${now}-${Math.random().toString(36).slice(2, 8)}`, html: "", createdAt: now, updatedAt: now };
}

function escapeHtml(raw: string): string {
	return raw.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export function migrateLegacyMemo(): DocItem | null {
	try {
		const legacyDoc = window.localStorage.getItem("apix:memo-doc:v2");
		const legacyText = window.localStorage.getItem("apix:memo-text:v1");
		let html = "";
		if (legacyDoc) {
			const parsed = JSON.parse(legacyDoc) as string;
			if (parsed && parsed.trim()) html = parsed;
		}
		if (!html && legacyText) {
			const parsed = JSON.parse(legacyText) as string;
			if (parsed && parsed.trim()) {
				html = parsed
					.split(/\n{2,}/)
					.filter((b) => b.trim().length > 0)
					.map((b) => `<p>${b.split("\n").map(escapeHtml).join("<br>")}</p>`)
					.join("");
			}
		}
		if (!html) return null;
		window.localStorage.removeItem("apix:memo-doc:v2");
		window.localStorage.removeItem("apix:memo-text:v1");
		const now = Date.now();
		return { id: `doc-${now}-legacy`, html, createdAt: now, updatedAt: now };
	} catch {
		return null;
	}
}
