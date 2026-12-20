export function validAddress(raw: string) {
	const value = raw.trim();
	return (
		!/[^\p{L}\p{N} \u3000·'’.\u0300-\u036f-]|[\u115f\u1160\u3164\uffa0]/u.test(raw) &&
		(!value || /[\p{L}\p{N}]/u.test(value)) &&
		new TextEncoder().encode(raw).length <= 256 &&
		new TextEncoder().encode(value).length <= 128 &&
		Array.from(new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(value)).length <= 24
	);
}
// Only the leading salutation may vary. Never search/replace in a report or quote.

function cjk(text: string) {
	return /[\u3400-\u9fff]/u.test(text);
}

function leadAt(body: string, name: string) {
	if (!name || !body.startsWith("@" + name)) return null;
	const rest = body.slice(name.length + 1);
	const first = rest[0];
	if (first && (/\s/u.test(first) || /[，,：:！!。.]/u.test(first))) return rest;
	return null;
}

function leadText(body: string, name: string) {
	if (!name || !body.startsWith(name)) return null;
	const rest = body.slice(name.length);
	const first = rest[0];
	if (first && /[，,：:]/u.test(first)) return rest;
	return null;
}

/**
 * Project a stored group bubble with the current room address. Only the leading
 * owner salutation/@mention is rewritten; names quoted later or employee
 * mentions are never touched.
 */
export function readdress(body: string, previous?: string | null, current?: string | null) {
	const old = previous?.trim() ?? "";
	const next = current?.trim() || (cjk(body) ? "老板" : "Boss");
	const candidates = [...new Set([old, "老板", "Boss"].filter(Boolean))];
	for (const name of candidates) {
		const rest = leadAt(body, name);
		if (rest !== null) return next === name ? body : `@${next}${rest}`;
	}
	for (const name of candidates) {
		const rest = leadText(body, name);
		if (rest !== null) return next === name ? body : `${next}${rest}`;
	}
	return body;
}

export function addressed(body: string, address?: string) {
	if (!address || !validAddress(address) || /^(?:`{3}|~~~)/m.test(body)) return body;
	return body.replace(/^(@?)(?:老板|Boss)(?=[，,！!。:：？?\s])/u, (_all, at: string) => (at ? "@" + address : address));
}
export function validGroupTitle(raw: string) {
	const name = raw.trim();
	return name.length > 0 && Array.from(name).length <= 80 && !/[\u0000-\u001f\u007f-\u009f]/.test(name);
}
export function validAuthor(name: string, email: string) {
	const user = name.trim(),
		address = email.trim();
	return user.length > 0 && Array.from(user).length <= 100 && new TextEncoder().encode(address).length <= 254 && ![user, address].some((x) => x.startsWith("-") || /[<>\u0000-\u001f\u007f-\u009f]/.test(x)) && /^[^\s@]+@[^\s@]+$/.test(address);
}
