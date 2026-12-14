import type { QueuedMessage } from "../atoms";

export interface QueueSnapshot {
	rev: number;
	items: QueuedMessage[];
}
/** A persisted intent is not an instruction to replay it. Discard cached paths and
 * previews: both can become stale and only local attachment content is authoritative. */
export function recover(rows: QueuedMessage[]): QueuedMessage[] {
	return rows.map((item) => ({
		id: item.id,
		text: item.text,
		createdAt: item.createdAt,
		held: true,
		images: item.images.map(({ id, data, mimeType }) => ({ id, data, mimeType, preview: "data:" + mimeType + ";base64," + data })),
		pastes: item.pastes?.map((p) => ({ ...p, path: "" })),
	}));
}

/** One writer per stable session. Coalesce edits made during I/O, but never advance
 * the saved watermark before the SQLite transaction has actually succeeded. */
export function journal(
	load: () => Promise<QueueSnapshot>,
	save: (rev: number, items: QueuedMessage[]) => Promise<number>,
	get: () => QueuedMessage[],
	set: (items: QueuedMessage[]) => void,
	onError: () => void = () => {},
) {
	let rev = 0,
		dirty = 0,
		saved = 0,
		ready = false,
		restoring = false,
		retired = false;
	let reading: Promise<boolean> | undefined, writing: Promise<boolean> | undefined;
	function open(): Promise<boolean> {
		if (retired) return Promise.resolve(false);
		if (ready) return Promise.resolve(true);
		if (!reading)
			reading = load()
				.then(({ rev: version, items }) => {
					if (retired) return false;
					if (!Number.isSafeInteger(version) || version < 0 || !Array.isArray(items)) throw Error("Invalid queue snapshot");
					const restored = recover(items),
						ids = new Set(restored.map((x) => x.id));
					rev = version;
					if (restored.length) {
						restoring = true;
						try {
							set([...restored, ...get().filter((x) => !ids.has(x.id))]);
						} finally {
							restoring = false;
						}
					}
					ready = true;
					return true;
				})
				.catch(() => {
					onError();
					return false;
				})
				.finally(() => {
					reading = undefined;
				});
		return reading;
	}
	async function flush(): Promise<boolean> {
		if (retired) return true;
		if (!(await open())) return retired;
		while (!retired && saved !== dirty) {
			if (!writing) {
				const at = dirty,
					rows = get().map(({ id, text, createdAt, images, pastes }) => ({
						id,
						text,
						createdAt,
						images: images.map((i) => ({ ...i, preview: "" })),
						pastes: pastes?.map((p) => ({ ...p, path: "" })),
					}));
				writing = save(rev, rows)
					.then((next) => {
						if (next !== rev + 1) throw Error("Outbox version mismatch");
						rev = next;
						saved = at;
						return true;
					})
					.catch(() => {
						onError();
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
	function changed() {
		if (!restoring && !retired) {
			dirty++;
			void flush();
		}
	}
	return {
		open,
		flush,
		changed,
		dirty: () => !retired && dirty !== saved,
		retire: () => {
			retired = true;
		},
	};
}
