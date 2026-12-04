import { useCallback, useEffect, useRef, useState } from "react";
import { useAtom, useAtomValue } from "jotai";
import type { Editor } from "@tiptap/core";
import { ArrowLeft, FileText, Plus, Trash2 } from "lucide-react";
import { activeDocIdAtom, createDoc, type DocItem, docTitle, docsAtom, docsMigratedAtom, docsOpenAtom, migrateLegacyMemo } from "../../atoms/docs-atoms";
import { t } from "../../i18n";
import { cn } from "../../lib/utils";
import { DocsEditor } from "./DocsEditor";

interface TocEntry {
	level: number;
	text: string;
	pos: number;
}

function extractToc(editor: Editor | null): TocEntry[] {
	if (!editor) return [];
	const entries: TocEntry[] = [];
	editor.state.doc.descendants((node, pos) => {
		if (node.type.name === "heading") {
			const text = node.textContent.trim();
			if (text) entries.push({ level: node.attrs.level as number, text, pos });
		}
		return true;
	});
	return entries;
}

function formatTime(ts: number): string {
	const d = new Date(ts);
	const now = new Date();
	const sameDay = d.toDateString() === now.toDateString();
	if (sameDay) return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
	return `${d.getMonth() + 1}/${d.getDate()}`;
}

const FLIP_STYLE = `
@keyframes docs-page-flip-in {
	0% { opacity: 0; transform: perspective(1600px) rotateY(-7deg) translateX(-2.5%); }
	60% { opacity: 1; }
	100% { opacity: 1; transform: perspective(1600px) rotateY(0deg) translateX(0); }
}
@keyframes docs-page-flip-out {
	0% { opacity: 1; transform: perspective(1600px) rotateY(0deg) translateX(0); }
	100% { opacity: 0; transform: perspective(1600px) rotateY(5deg) translateX(2%); }
}
.docs-flip-enter { animation: docs-page-flip-in 280ms cubic-bezier(0.22, 0.9, 0.3, 1) both; transform-origin: left center; }
.docs-flip-exit { animation: docs-page-flip-out 200ms cubic-bezier(0.5, 0, 0.75, 0.4) both; transform-origin: left center; }
`;

export function DocsOverlay() {
	const [open, setOpen] = useAtom(docsOpenAtom);
	const [rendered, setRendered] = useState(false);
	const [exiting, setExiting] = useState(false);
	const [docs, setDocs] = useAtom(docsAtom);
	const [activeId, setActiveId] = useAtom(activeDocIdAtom);
	const [migrated, setMigrated] = useAtom(docsMigratedAtom);
	const [editor, setEditor] = useState<Editor | null>(null);
	const [toc, setToc] = useState<TocEntry[]>([]);
	const dirtyHtmlRef = useRef<string | null>(null);

	// page-flip lifecycle: mount instantly on open, play exit flip before unmount
	useEffect(() => {
		if (open) {
			setRendered(true);
			setExiting(false);
			return;
		}
		if (!rendered) return;
		setExiting(true);
		const timer = window.setTimeout(() => {
			setRendered(false);
			setExiting(false);
		}, 200);
		return () => window.clearTimeout(timer);
	}, [open, rendered]);

	// one-time migration from legacy memo storage
	useEffect(() => {
		if (!open || migrated) return;
		setMigrated(true);
		const legacy = migrateLegacyMemo();
		if (legacy) {
			setDocs((prev) => (prev.length === 0 ? [legacy] : prev));
			setActiveId((prev) => prev ?? legacy.id);
		}
	}, [open, migrated, setMigrated, setDocs, setActiveId]);

	// escape key closes
	useEffect(() => {
		if (!open) return;
		const onKey = (event: KeyboardEvent) => {
			if (event.key === "Escape") setOpen(false);
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [open, setOpen]);

	// ensure an active doc exists when opening with docs present
	useEffect(() => {
		if (!open) return;
		if (docs.length > 0 && (!activeId || !docs.some((d) => d.id === activeId))) {
			setActiveId(docs[0].id);
		}
	}, [open, docs, activeId, setActiveId]);

	// refresh TOC on editor transactions
	useEffect(() => {
		if (!editor) {
			setToc([]);
			return;
		}
		const update = () => setToc(extractToc(editor));
		update();
		editor.on("update", update);
		return () => {
			editor.off("update", update);
		};
	}, [editor]);

	const flushSave = useCallback(
		(html: string) => {
			setDocs((prev) => prev.map((d) => (d.id === activeId ? { ...d, html, updatedAt: Date.now() } : d)));
		},
		[activeId, setDocs],
	);

	const activeDoc = docs.find((d) => d.id === activeId) ?? null;

	const handleNewDoc = () => {
		const doc = createDoc();
		setDocs((prev) => [doc, ...prev]);
		setActiveId(doc.id);
	};

	const handleDeleteDoc = (id: string) => {
		setDocs((prev) => prev.filter((d) => d.id !== id));
		if (activeId === id) {
			const remaining = docs.filter((d) => d.id !== id);
			setActiveId(remaining[0]?.id ?? null);
		}
	};

	const handleSelectDoc = (id: string) => {
		// pending debounced content is already tracked via onDirtyChange; flush on switch
		if (dirtyHtmlRef.current !== null && activeId) {
			flushSave(dirtyHtmlRef.current);
			dirtyHtmlRef.current = null;
		}
		setActiveId(id);
	};

	const handleClose = () => {
		if (dirtyHtmlRef.current !== null && activeId) {
			flushSave(dirtyHtmlRef.current);
			dirtyHtmlRef.current = null;
		}
		setOpen(false);
	};

	if (!rendered) return null;

	const sortedDocs = [...docs].sort((a, b) => b.updatedAt - a.updatedAt);

	return (
		<div className={cn("fixed inset-x-0 bottom-0 top-8 z-50 flex bg-background", exiting ? "docs-flip-exit" : "docs-flip-enter")} role="dialog" aria-label={t("docs.title")}>
			<style>{FLIP_STYLE}</style>
			{/* left: document list — takes over the sidebar role */}
			<aside className="flex w-60 shrink-0 flex-col border-r border-border/60 bg-bg-panel">
				<div className="border-b border-border/60 px-2 pt-2 pb-2">
					<button type="button" aria-label={t("docs.back")} onClick={handleClose} className="flex w-full items-center gap-2 rounded-lg border border-border/70 bg-bg-sunken px-3 py-2 text-body font-medium text-foreground/90 transition-colors duration-150 hover:border-foreground/25 hover:bg-bg-hover">
						<ArrowLeft className="size-4" />
						{t("docs.back")}
					</button>
					<div className="mt-2 flex items-center gap-1 px-1">
						<span className="flex-1 text-body font-medium text-foreground/90">{t("docs.title")}</span>
						<button type="button" aria-label={t("docs.new")} onClick={handleNewDoc} className="flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors duration-150 hover:bg-bg-hover hover:text-foreground">
							<Plus className="size-4" />
						</button>
					</div>
				</div>
				<div className="min-h-0 flex-1 overflow-y-auto p-2">
					{sortedDocs.length === 0 && (
						<div className="flex flex-col items-center gap-3 px-4 py-16 text-center">
							<div className="flex size-12 items-center justify-center rounded-xl border border-border/60 bg-bg-sunken" aria-hidden="true">
								<FileText className="size-5 text-muted-foreground/60" />
							</div>
							<p className="text-micro leading-relaxed text-muted-foreground">{t("docs.empty")}</p>
						</div>
					)}
					<ul className="space-y-0.5">
						{sortedDocs.map((doc) => (
							<li key={doc.id}>
								<div
									role="button"
									tabIndex={0}
									onClick={() => handleSelectDoc(doc.id)}
									onKeyDown={(e) => e.key === "Enter" && handleSelectDoc(doc.id)}
									className={cn("group flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-2 text-left transition-colors duration-150", doc.id === activeId ? "bg-bg-active" : "hover:bg-bg-hover")}
								>
									<div className="min-w-0 flex-1">
										<p className="truncate text-body text-foreground/90">{docTitle(doc.html, t("docs.untitled"))}</p>
										<p className="mt-0.5 text-micro tabular-nums text-muted-foreground/70">{formatTime(doc.updatedAt)}</p>
									</div>
									<button
										type="button"
										aria-label={t("docs.delete")}
										onClick={(e) => {
											e.stopPropagation();
											handleDeleteDoc(doc.id);
										}}
										className="hidden size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground/70 transition-colors hover:bg-bg-sunken hover:text-red-500 group-hover:flex"
									>
										<Trash2 className="size-3.5" />
									</button>
								</div>
							</li>
						))}
					</ul>
				</div>
			</aside>

			{/* center: editor */}
			<main className="flex min-w-0 flex-1 flex-col">
				{activeDoc ? (
					<DocsEditor
						key={activeDoc.id}
						docId={activeDoc.id}
						initialHtml={activeDoc.html}
						onDirtyChange={(html) => {
							dirtyHtmlRef.current = html;
						}}
						onEditorReady={setEditor}
						onSave={flushSave}
					/>
				) : (
					<div className="flex flex-1 flex-col items-center justify-center gap-4 text-center">
						<div className="flex size-14 items-center justify-center rounded-xl border border-border/60 bg-bg-panel" aria-hidden="true">
							<FileText className="size-6 text-muted-foreground/60" />
						</div>
						<div className="space-y-1.5">
							<p className="text-body font-medium text-foreground/85">{t("docs.emptyTitle")}</p>
							<p className="max-w-[280px] text-micro leading-relaxed text-muted-foreground">{t("docs.empty")}</p>
						</div>
						<button type="button" onClick={handleNewDoc} className="mt-1 flex items-center gap-1.5 rounded-lg border border-border/70 bg-bg-panel px-3 py-1.5 text-body text-foreground/90 transition-colors duration-150 hover:border-foreground/25 hover:bg-bg-hover">
							<Plus className="size-3.5" />
							{t("docs.new")}
						</button>
					</div>
				)}
			</main>

			{/* right: TOC — only when headings exist */}
			{activeDoc && toc.length > 0 && (
				<aside className="w-52 shrink-0 overflow-y-auto border-l border-border/60 px-4 py-6">
					<p className="mb-3 text-micro font-medium uppercase tracking-wider text-muted-foreground/70">{t("docs.toc")}</p>
					<ul className="space-y-1">
						{toc.map((entry, i) => (
							<li key={`${entry.pos}-${i}`}>
								<button
									type="button"
									onClick={() =>
										editor
											?.chain()
											.focus()
											.setTextSelection(entry.pos + 1)
											.scrollIntoView()
											.run()
									}
									className={cn("block w-full truncate text-left text-micro text-muted-foreground transition-colors duration-150 hover:text-foreground", entry.level === 2 && "pl-3", entry.level === 3 && "pl-6")}
								>
									{entry.text}
								</button>
							</li>
						))}
					</ul>
				</aside>
			)}
		</div>
	);
}
