import { getDefaultStore } from "jotai";
import { messageQueueFamily, toastAtom } from "../atoms";
import { invoke } from "@tauri-apps/api/core";
import { journal, type QueueSnapshot } from "./queueJournal";

// Keep the subscription across page navigation: background settlement can change
// the queue while another chat is visible. Deletion retires that session's writer.
const journals = new Map<string, { writer: ReturnType<typeof journal>; unsubscribe: () => void }>();
const tombstones = new Set<string>();
let generation = 0;
export const queueVersion = () => generation;
export function openOutbox(sessionId: string, errorMessage: string) {
	if (tombstones.has(sessionId)) return Promise.resolve(false);
	const existing = journals.get(sessionId);
	if (existing) return existing.writer.open();
	const queue = messageQueueFamily(sessionId),
		store = getDefaultStore();
	const writer = journal(
		() => invoke<QueueSnapshot>("chat_outbox_load", { sessionId }),
		(rev, items) => invoke<number>("chat_outbox_save", { sessionId, rev, items }),
		() => store.get(queue),
		(items) => store.set(queue, items),
		() => store.set(toastAtom, errorMessage),
	);
	let previous = store.get(queue);
	const unsubscribe = store.sub(queue, () => {
		const next = store.get(queue);
		// The transport latch and manual-review flag are intentionally not on disk.
		// Items are immutable; content changes always receive new message identities.
		if (next.length !== previous.length || next.some((item, i) => item.id !== previous[i].id)) {
			generation++;
			writer.changed();
		}
		previous = next;
	});
	journals.set(sessionId, { writer, unsubscribe });
	if (previous.length) writer.changed();
	return writer.open();
}
export function retireOutbox(sessionId: string) {
	tombstones.add(sessionId);
	const current = journals.get(sessionId);
	current?.unsubscribe();
	current?.writer.retire();
	journals.delete(sessionId);
	getDefaultStore().set(messageQueueFamily(sessionId), []);
	generation++;
}
export function canEditQueued(sessionId: string, id: string) {
	return getDefaultStore()
		.get(messageQueueFamily(sessionId))
		.some((row) => row.id === id && !row.sending);
}
export async function flushOutboxes() {
	const dirty = [...journals.values()].filter((x) => x.writer.dirty());
	return (await Promise.all(dirty.map((e) => e.writer.flush()))).every(Boolean);
}
// Lock by identity before the first await. A delivery with missing acknowledgement
// stays held, even if pi emits a clean settlement for a different message later.
export async function releaseQueued(sessionId: string, id: string, send: () => Promise<boolean>, pop: () => void) {
	const current = journals.get(sessionId),
		store = getDefaultStore(),
		queue = messageQueueFamily(sessionId);
	const item = store.get(queue).find((m) => m.id === id);
	if (!current || !item || item.held || store.get(queue).some((m) => m.sending)) return false;
	store.set(queue, (rows) => rows.map((m) => (m.id === id ? { ...m, sending: true } : m)));
	let ack = false;
	try {
		if (!(await current.writer.flush()) || current !== journals.get(sessionId) || !store.get(queue).some((m) => m.id === id && m.sending))
			return false;
		ack = await send();
		if (ack) pop();
		return ack;
	} catch {
		return false;
	} finally {
		if (!ack) store.set(queue, (rows) => rows.map((m) => (m.id === id ? { ...m, sending: false, held: true } : m)));
	}
}
