// Queue ordering — the strip is the operator's send order, so reordering it is
// a real edit, not cosmetic drag-and-drop decoration.
export function moveQueueItem<T>(items: T[], from: number, to: number): T[] {
	if (from === to) return items;
	if (from < 0 || to < 0 || from >= items.length || to >= items.length) return items;
	const next = items.slice();
	const [moved] = next.splice(from, 1);
	next.splice(to, 0, moved);
	return next;
}
