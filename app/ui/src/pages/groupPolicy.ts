export function validGroupTitle(raw: string) {
	const name = raw.trim();
	return name.length > 0 && Array.from(name).length <= 80 && !/[\u0000-\u001f\u007f-\u009f]/.test(name);
}
export function validAuthor(name: string, email: string) {
	const user = name.trim(),
		address = email.trim();
	return (
		user.length > 0 &&
		Array.from(user).length <= 100 &&
		new TextEncoder().encode(address).length <= 254 &&
		![user, address].some((x) => x.startsWith("-") || /[<>\u0000-\u001f\u007f-\u009f]/.test(x)) &&
		/^[^\s@]+@[^\s@]+$/.test(address)
	);
}
