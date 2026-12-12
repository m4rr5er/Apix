import { useEffect, useRef, useState } from "react";
import { useAtomValue, useSetAtom } from "jotai";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { notebookOpenAtom, settingsAtom } from "../atoms";
import { useNotebookLocation } from "../components/settings/NotebookLocation";
import { useT } from "../i18n";
import { NotebookWriter, makeEntry, parseBook, type Book } from "./model";
import { notebookIO, notebookError } from "./native";

/** A writer remains bound to one directory for its entire lifetime. Only replace it after a successful flush. */
export function useNotebook() {
	const t = useT(),
		settings = useAtomValue(settingsAtom),
		setOpen = useSetAtom(notebookOpenAtom);
	const { dir, choose, choosing, error: pickerError } = useNotebookLocation();
	const [book, setBook] = useState<Book | null>(null),
		[retry, reload] = useState(0),
		[loadError, fail] = useState("");
	const [saving, status] = useState<"clean" | "waiting" | "error">("clean"),
		[saveError, report] = useState("");
	const [locking, lock] = useState(false),
		[message, setMessage] = useState("");
	const writer = useRef<NotebookWriter | null>(null),
		timer = useRef<number | undefined>(undefined);
	const latest = useRef(t);
	latest.current = t;
	const busy = useRef(false);
	useEffect(() => {
		if (!message) return;
		const id = window.setTimeout(() => setMessage(""), 3200);
		return () => window.clearTimeout(id);
	}, [message]);
	async function flush() {
		window.clearTimeout(timer.current);
		const active = writer.current;
		if (!active) return true;
		try {
			do {
				await active.flush();
			} while (active.dirty);
			if (writer.current === active) {
				status("clean");
				report("");
			}
			return true;
		} catch (e) {
			report(notebookError(e, latest.current));
			status("error");
			return false;
		}
	}
	const flushRef = useRef(flush);
	flushRef.current = flush;
	useEffect(() => {
		let live = true;
		writer.current = null;
		setBook(null);
		fail("");
		status("clean");
		report("");
		if (!dir) return;
		void notebookIO
			.load(dir)
			.then(({ body, revision }) => {
				if (!live) return;
				const data = parseBook(body);
				if (!body) {
					const first = makeEntry();
					data.nodes.push(first);
					data.current = first.id;
				}
				writer.current = new NotebookWriter(revision, (text, previous) => notebookIO.save(dir, text, previous));
				setBook(data);
				if (!body) {
					writer.current.stage(data);
					void flushRef.current();
				}
			})
			.catch((e) => {
				if (live) fail(notebookError(e, latest.current));
			});
		return () => {
			live = false;
			window.clearTimeout(timer.current);
		};
	}, [dir, retry]);
	useEffect(() => {
		const blur = () => {
			if (writer.current?.dirty) void flushRef.current();
		};
		const shortcut = (e: KeyboardEvent) => {
			if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
				e.preventDefault();
				void flushRef.current();
			}
		};
		window.addEventListener("blur", blur);
		window.addEventListener("keydown", shortcut);
		return () => {
			window.removeEventListener("blur", blur);
			window.removeEventListener("keydown", shortcut);
		};
	}, []);
	// The native close event waits for the renderer. In tray mode the Rust window handler hides the window.
	useEffect(() => {
		let live = true;
		const subscription = getCurrentWindow().onCloseRequested(async (event) => {
			if (!live || settings?.close_behavior === "tray" || busy.current) event.preventDefault();
			if (live && !(await flushRef.current())) event.preventDefault();
		});
		void subscription.catch((e) => setMessage(String(e)));
		return () => {
			live = false;
			void subscription.then((stop) => stop()).catch(() => {});
		};
	}, [settings?.close_behavior]);
	function update(next: Book) {
		if (!writer.current) return;
		setBook(next);
		writer.current.stage(next);
		status("waiting");
		window.clearTimeout(timer.current);
		timer.current = window.setTimeout(() => void flushRef.current(), 600);
	}
	async function leave(changeFolder = false, discard = false) {
		if (busy.current) return;
		busy.current = true;
		lock(true);
		try {
			if (discard) {
				window.clearTimeout(timer.current);
				setOpen(false);
				return;
			}
			if (!(await flush())) return;
			if (changeFolder) {
				const next = await choose();
				if (next === dir && next) reload((x) => x + 1);
			} else setOpen(false);
		} finally {
			busy.current = false;
			lock(false);
		}
	}
	return {
		book,
		update,
		flush,
		leave,
		dir,
		loading: !settings || (!!dir && !book && !loadError),
		loadError,
		retry: () => reload((x) => x + 1),
		saveError,
		saving,
		locked: choosing || locking,
		message: message || pickerError,
		notify: setMessage,
	};
}
