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
export function addressed(body: string, address?: string) {
	if (!address || !validAddress(address) || /^(?:`{3}|~~~)/m.test(body)) return body;
	return body.replace(/^(?:老板|Boss)(?=[，,！!。:：？?])/u, () => address);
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
