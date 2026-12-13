import type { QueuedMessage } from "../atoms";

/** Pin a draft to the audience present at its first edit, including across tab changes. */
export function bindAudience(previous: string | undefined, current: string, hasContent: boolean) {
	return hasContent ? (previous ?? current) : undefined;
}
export type DraftAddress = { scope: "room" | "chat"; session: string; binding: string };
export type SavedDraft = { source: string; rev: number; updated: number; item: QueuedMessage };
export type DraftPolicy = { enabled: boolean; epoch: number };
export type DraftAction =
	| { action: "load" }
	| { action: "save"; rev: number; item: QueuedMessage | null }
	| { action: "discard"; source: string; rev: number };

/** Serialize attachment content, never an old file pointer or a browser preview. */
export function draftItem(text: string, images: QueuedMessage["images"], pastes?: QueuedMessage["pastes"]): QueuedMessage | null {
	if (!text && images.length === 0 && !pastes?.length) return null;
	return {
		id: "draft",
		text,
		createdAt: Date.now(),
		images: images.map(({ id, mimeType, data }) => ({ id, mimeType, data, preview: "" })),
		pastes: pastes?.map((p) => ({ ...p, path: "" })),
	};
}

/** One writer per address. Changes during a save require a second acknowledgement.
 * A failed save may have reached disk, so the next attempt uses a new revision. */
export function draftJournal(write: (rev: number, item: QueuedMessage | null) => Promise<number>, onError: () => void) {
	let serial = 0,
		changed = 0,
		saved = 0,
		retired = false;
	let pending: QueuedMessage | null = null,
		writing: Promise<boolean> | undefined;
	const dirty = () => !retired && changed !== saved;
	async function flush(): Promise<boolean> {
		while (dirty()) {
			if (!writing) {
				const generation = changed,
					rev = ++serial;
				writing = write(rev, pending)
					.then((ack) => {
						if (ack !== rev) throw Error("Invalid draft receipt");
						saved = generation;
						if (saved === changed) pending = null;
						return true;
					})
					.catch(() => {
						if (!retired) onError();
						return false;
					})
					.finally(() => {
						writing = undefined;
					});
			}
			if (!(await writing)) return retired;
		}
		return true;
	}
	return {
		dirty,
		flush,
		update(item: QueuedMessage | null) {
			if (retired) return;
			changed++;
			pending = item;
		},
		retire() {
			retired = true;
			pending = null;
		},
	};
}
