export type BackdropVariant = "globe" | "sky" | "cosmic" | "dither" | "petals" | "mood" | "reflect";

// "dither" is a high-contrast binary checker; on the welcome surface it reads as a
// broken transparency grid in light mode. Keep it available for explicit pins, but
// never roll it as the default first impression of a new chat.
export const DEFAULT_BACKDROP_VARIANTS: readonly BackdropVariant[] = ["globe", "sky", "cosmic", "mood", "reflect", "petals"];

export function shuffledRotation(variants: readonly BackdropVariant[] = DEFAULT_BACKDROP_VARIANTS, random: () => number = Math.random) {
	const order = [...variants];
	for (let i = order.length - 1; i > 0; i--) {
		const j = Math.floor(random() * (i + 1));
		const tmp = order[i];
		order[i] = order[j];
		order[j] = tmp;
	}
	return order;
}
