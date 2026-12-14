/** Compatible with notebooks written by the standalone preview. */
export interface Entry {
	id: string;
	parent: string;
	name: string;
	folder: boolean;
	html: string;
	modified: number;
	star?: boolean;
	fold?: boolean;
	visited?: number;
	bin?: boolean;
}
export interface Book {
	format: "apix-notebook-preview-1";
	current: string | null;
	nodes: Entry[];
}
export type Snapshot = { body: string | null; revision: string | null };
export function makeEntry(parent = "", name = "", html = "", folder = false): Entry {
	return { id: crypto.randomUUID(), parent, name, html, folder, modified: Date.now() };
}
export function parents(book: Book, n?: Entry) {
	const result: Entry[] = [];
	while (n?.parent) {
		const id: string = n.parent;
		n = book.nodes.find((x) => x.id === id);
		if (!n?.folder || result.includes(n) || result.length >= 80) throw Error("notebook_invalid");
		result.unshift(n);
	}
	return result;
}
export function active(book: Book) {
	return book.nodes.filter((n) => !n.bin && !parents(book, n).some((p) => p.bin));
}
export function canMove(book: Book, node: Entry, to: string) {
	if (!to) return true;
	const folder = book.nodes.find((n) => n.id === to);
	if (!folder?.folder || node.id === to || parents(book, folder).includes(node)) return false;
	const depth = parents(book, folder).length + 1;
	return (
		depth <= 80 &&
		(!node.folder ||
			book.nodes.every((n) => {
				const path = parents(book, n);
				const i = path.indexOf(node);
				return i < 0 || depth + path.length - i <= 80;
			}))
	);
}
export function parseBook(body: string | null): Book {
	if (body === null) return { format: "apix-notebook-preview-1", current: null, nodes: [] };
	const book: Book = JSON.parse(body);
	if (book?.format !== "apix-notebook-preview-1" || !Array.isArray(book.nodes)) throw Error("notebook_invalid");
	const ids = new Set<string>();
	for (const n of book.nodes) {
		if (
			!n ||
			typeof n.id !== "string" ||
			!/^[a-z0-9-]{1,64}$/i.test(n.id) ||
			ids.has(n.id) ||
			typeof n.folder !== "boolean" ||
			typeof n.parent !== "string" ||
			typeof n.name !== "string" ||
			typeof n.html !== "string" ||
			!Number.isFinite(n.modified)
		)
			throw Error("notebook_invalid");
		ids.add(n.id);
	}
	for (const n of book.nodes) parents(book, n);
	const docs = active(book).filter((x) => !x.folder);
	book.current = docs.find((n) => n.id === book.current)?.id ?? docs[0]?.id ?? null;
	return book;
}

/** Only the most recent pending snapshot is needed. A slow write must not mark later edits saved. */
export class NotebookWriter {
	private pending: Book | null = null;
	private inFlight: Promise<void> | null = null;
	constructor(
		private revision: string | null,
		private write: (body: string, revision: string | null) => Promise<string>,
	) {}
	get dirty() {
		return !!this.pending || !!this.inFlight;
	}
	stage(book: Book) {
		this.pending = book;
	}
	flush(): Promise<void> {
		if (this.inFlight) return this.inFlight;
		if (!this.pending) return Promise.resolve();
		this.inFlight = this.drain().finally(() => {
			this.inFlight = null;
		});
		return this.inFlight;
	}
	private async drain() {
		while (this.pending) {
			const current: Book = this.pending;
			this.pending = null;
			try {
				this.revision = await this.write(JSON.stringify(current), this.revision);
			} catch (e) {
				this.pending ??= current;
				throw e;
			}
		}
	}
}
