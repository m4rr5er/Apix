import test from "node:test";
import assert from "node:assert/strict";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";
test("one dispatch awaits durable storage, failed acknowledgement stays held and cannot be replayed", async () => {
	const listeners = new Map(),
		data = new Map();
	const db = {
		get: (key) => data.get(key) ?? [],
		set(key, value) {
			data.set(key, typeof value === "function" ? value(this.get(key)) : value);
			listeners.get(key)?.();
		},
		sub(key, fn) {
			listeners.set(key, fn);
			return () => listeners.delete(key);
		},
	};
	const calls = [];
	const { openOutbox, releaseQueued, flushOutboxes } = loadTsCommonJs("app/ui/src/components/queuePersistence.ts", {
		stubs: {
			jotai: { getDefaultStore: () => db },
			"../atoms": { messageQueueFamily: (id) => id, toastAtom: "toast" },
			"@tauri-apps/api/core": {
				invoke: async (cmd, args) => {
					if (cmd === "chat_outbox_load") return { rev: 0, items: [] };
					calls.push("save");
					return args.rev + 1;
				},
			},
		},
	});
	await openOutbox("chat", "err");
	db.set("chat", [{ id: "one", text: "example", images: [], createdAt: 42 }]);
	const send = () =>
		releaseQueued(
			"chat",
			"one",
			async () => {
				calls.push("wire");
				return false;
			},
			() => calls.push("pop"),
		);
	await Promise.all([send(), send()]);
	await send();
	await flushOutboxes();
	assert.equal(db.get("chat")[0].held, true);
	assert.deepEqual(calls, ["save", "wire"]);
});
const { journal } = loadTsCommonJs("app/ui/src/components/queueJournal.ts");
const item = (id) => ({ id, text: id, createdAt: 1, images: [] });
test("restore never replays old text or attachment paths", async () => {
	const original = { ...item("old"), images: [{ id: "i", mimeType: "image/png", data: "AA==", preview: "file://bad" }], pastes: [{ id: "p", path: "outside", content: "body" }] };
	let rows = [item("new")];
	const j = journal(
		async () => ({ rev: 2, items: [original] }),
		async () => 3,
		() => rows,
		(v) => {
			rows = v;
		},
	);
	await j.open();
	assert.equal(rows.length, 2);
	assert.equal(rows[0].held, true);
	assert.equal(rows[0].pastes[0].path, "");
	assert.equal(rows[0].images[0].preview, "data:image/png;base64,AA==");
	assert.equal(rows[1].id, "new");
});
test("serialize new edits and never forget a failed write", async () => {
	let rows = [],
		bad = true;
	const writes = [];
	const j = journal(
		async () => ({ rev: 3, items: [] }),
		async (rev, items) => {
			if (bad) throw Error("disk");
			writes.push([rev, items.length]);
			return rev + 1;
		},
		() => rows,
		(v) => {
			rows = v;
		},
	);
	await j.open();
	rows = [item("x")];
	j.changed();
	assert.equal(await j.flush(), false);
	bad = false;
	assert.equal(await j.flush(), true);
	rows = [...rows, item("y")];
	j.changed();
	rows = [];
	j.changed();
	assert.equal(await j.flush(), true);
	assert.deepEqual(writes.at(-1), [writes.length + 2, 0]);
});
test("unavailable storage cannot overwrite a hidden queue with an empty snapshot", async () => {
	let writes = 0;
	const j = journal(
		async () => {
			throw Error("read");
		},
		async () => ++writes,
		() => [item("x")],
		() => {},
	);
	assert.equal(await j.open(), false);
	j.changed();
	assert.equal(await j.flush(), false);
	assert.equal(writes, 0);
});
