// Pure helpers for the global conversation search palette; kept free of
// React/Tauri so query validation and snippet cleanup can be unit tested.

export function normalizeSearchQuery(input: string): string {
	return input.trim();
}

export function searchReady(input: string): string | null {
	const query = normalizeSearchQuery(input);
	return Array.from(query).length >= 2 ? query : null;
}

function decodeFragment(value: string): string {
	return value.replace(/\\n/g, " ").replace(/\\r/g, " ").replace(/\\t/g, " ").replace(/\\"/g, '"').replace(/\\\\/g, "\\");
}

/** Raw session-search snippets are JSONL fragments; pull readable text out. */
export function readableSnippet(raw: string, limit = 150): string {
	let value = raw || "";
	const texts: string[] = [];
	for (const match of value.matchAll(/"text"\s*:\s*"((?:[^"\\]|\\.)*)"/g)) {
		texts.push(decodeFragment(match[1]));
	}
	if (texts.length) value = texts.join(" · ");
	else {
		value = decodeFragment(value).replace(/[{}[\]"]/g, " ");
		value = value.replace(/\b(?:type|message|role|content|toolName|toolCallId|timestamp|id|parentId)\s*:\s*/g, " ");
	}
	value = value.replace(/\s+/g, " ").trim();
	const chars = Array.from(value);
	return chars.length > limit ? chars.slice(0, limit - 1).join("") + "…" : value;
}
