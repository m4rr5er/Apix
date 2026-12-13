import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { atom, getDefaultStore, useAtomValue } from "jotai";
import { invoke } from "@tauri-apps/api/core";
import { ordinaryDraftsAtom, toastAtom, type QueuedMessage } from "../atoms";
import { bridge } from "../bridge";
import { useT } from "../i18n";
import { draftItem, draftJournal, type DraftAction, type DraftAddress, type DraftPolicy, type SavedDraft } from "./draftJournal";
import { recover } from "./queueJournal";

export const draftPolicyAtom = atom<DraftPolicy | null>(null);
const writer = crypto.randomUUID();
const retired = new Set<string>();
const writers = new Map<string, { address: DraftAddress; journal: ReturnType<typeof draftJournal>; timer?: number }>();
let generation = 0,
	changing = false;
export const draftGeneration = () => generation;

/** Policy epoch fences stale saves, including those in flight while turning storage off. */
export async function configureDrafts(enabled?: boolean) {
	if (changing) return;
	changing = true;
	try {
		const next = await invoke<DraftPolicy>("draft_policy", { enabled: enabled ?? null });
		if (typeof next?.enabled !== "boolean" || !Number.isSafeInteger(next.epoch)) throw Error("Draft storage unavailable");
		if (!next.enabled) {
			for (const entry of writers.values()) {
				window.clearTimeout(entry.timer);
				entry.journal.retire();
			}
			writers.clear();
		}
		if (enabled !== undefined) generation++;
		getDefaultStore().set(draftPolicyAtom, next);
	} finally {
		changing = false;
	}
}
export function forgetDraft(id: string) {
	retired.add(id);
	for (const [key, entry] of writers) {
		if (entry.address.scope === "chat" && entry.address.session === id) {
			window.clearTimeout(entry.timer);
			entry.journal.retire();
			writers.delete(key);
		}
	}
	getDefaultStore().set(ordinaryDraftsAtom, (prev) => {
		const next = { ...prev };
		delete next[id];
		return next;
	});
	generation++;
}
export async function flushDrafts() {
	if (changing) return false;
	const results = await Promise.all(
		[...writers.values()].map(({ journal, timer }) => {
			window.clearTimeout(timer);
			return journal.flush();
		}),
	);
	return results.every(Boolean);
}
function record<T>(address: DraftAddress, epoch: number, request: DraftAction) {
	return invoke<T>("draft_record", { address, epoch, writer, request });
}
function stage(address: DraftAddress, epoch: number, item: QueuedMessage | null, error: string) {
	if (address.scope === "chat" && retired.has(address.session)) return;
	const key = JSON.stringify([epoch, address]);
	let entry = writers.get(key);
	if (!entry) {
		if (!item) return;
		entry = {
			address,
			journal: draftJournal(
				(rev, data) => record<number>(address, epoch, { action: "save", rev, item: data }),
				() => getDefaultStore().set(toastAtom, error),
			),
		};
		writers.set(key, entry);
	}
	generation++;
	window.clearTimeout(entry.timer);
	entry.journal.update(item);
	const { journal } = entry;
	entry.timer = window.setTimeout(() => void journal.flush(), item ? 300 : 0);
	return journal;
}
const emptyImages: QueuedMessage["images"] = [];
const emptyPastes: NonNullable<QueuedMessage["pastes"]> = [];
type Props = {
	address: DraftAddress;
	text: string;
	images?: QueuedMessage["images"];
	pastes?: QueuedMessage["pastes"];
	blocked?: boolean;
	apply: (item: QueuedMessage) => boolean;
};
/** Only present an older writer's draft in its original composer. Never send it on mount. */
export function DraftRecovery(props: Props) {
	const policy = useAtomValue(draftPolicyAtom);
	if (!policy?.enabled) return null;
	return <BoundDraft {...props} key={JSON.stringify([policy.epoch, props.address])} epoch={policy.epoch} />;
}
function BoundDraft({ address, epoch, text, images = emptyImages, pastes = emptyPastes, blocked, apply }: Props & { epoch: number }) {
	const t = useT();
	const [saved, set] = useState<SavedDraft | null>(null),
		[error, fail] = useState(false),
		[busy, lock] = useState(false);
	const mounted = useRef(false),
		action = useRef(false),
		live = useRef({ text, images, pastes, blocked, apply });
	const saveError = t("草稿保存失败，请检查本地存储。");
	useLayoutEffect(() => {
		mounted.current = true;
		return () => {
			mounted.current = false;
		};
	}, []);
	useLayoutEffect(() => {
		live.current = { text, images, pastes, blocked, apply };
	});
	// The parent replaces this component when any part of the binding changes.
	useLayoutEffect(() => {
		if (!blocked) stage(address, epoch, draftItem(text, images, pastes), saveError);
	}, [text, images, pastes, blocked, epoch, saveError]);
	useEffect(() => {
		let active = true;
		void record<SavedDraft | null>(address, epoch, { action: "load" }).then(
			(value) => {
				if (active) set(value);
			},
			() => {
				if (active) fail(true);
			},
		);
		return () => {
			active = false;
		};
	}, [epoch]);
	const empty = () =>
		mounted.current && !live.current.blocked && !live.current.text && !live.current.images.length && !live.current.pastes.length;
	async function handle(restore: boolean) {
		if (!saved || action.current) return;
		action.current = true;
		lock(true);
		fail(false);
		try {
			if (restore) {
				if (!empty()) return;
				const item = recover([saved.item])[0];
				if (item.pastes?.length)
					item.pastes = await Promise.all(item.pastes.map(async (p) => ({ ...p, ...(await bridge.pasteFileWrite(p.content)) })));
				if (!empty() || !live.current.apply(item)) return;
				// Persist the replacement before removing the original. Failed writes retain the backup.
				const journal = stage(address, epoch, draftItem(item.text, item.images, item.pastes), saveError);
				if (!journal || !(await journal.flush())) throw Error("Draft write failed");
			}
			await record(address, epoch, { action: "discard", source: saved.source, rev: saved.rev });
			if (mounted.current) set(null);
		} catch {
			if (mounted.current) fail(true);
		} finally {
			action.current = false;
			if (mounted.current) lock(false);
		}
	}
	if (!saved && !error) return null;
	return (
		<div className="workbench-scope flex flex-wrap items-center gap-2 py-2 text-caption text-secondary">
			{saved && (
				<>
					<span>
						{t("上次未发出的草稿")} · {new Date(saved.updated).toLocaleString()}
					</span>
					<button
						className="co-btn is-sm"
						type="button"
						disabled={busy || !!text || !!images.length || !!pastes.length || blocked}
						onClick={() => void handle(true)}
					>
						{t("恢复草稿")}
					</button>
					<button className="co-btn is-sm is-ghost" type="button" disabled={busy} onClick={() => void handle(false)}>
						{t("丢弃旧草稿")}
					</button>
				</>
			)}
			{error && (
				<span role="alert" className="text-danger">
					{t("草稿操作失败，请重新打开会话核对。")}
				</span>
			)}
		</div>
	);
}
