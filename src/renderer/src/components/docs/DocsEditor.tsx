import { useEffect, useRef, useState } from "react";
import type { Editor } from "@tiptap/core";
import { EditorContent, useEditor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { Placeholder } from "@tiptap/extensions";
import { Bold, Code, Heading1, Heading2, Heading3, Italic, List, ListOrdered, Minus, Quote, Redo2, Strikethrough, Undo2 } from "lucide-react";
import { Tooltip, TooltipContent, TooltipTrigger } from "../ui-shadcn/tooltip";
import { t } from "../../i18n";

function ToolbarButton({ active, disabled, label, onClick, children }: { active?: boolean; disabled?: boolean; label: string; onClick: () => void; children: React.ReactNode }) {
	return (
		<Tooltip delayDuration={400}>
			<TooltipTrigger asChild>
				<button
					type="button"
					aria-label={label}
					disabled={disabled}
					onMouseDown={(event) => event.preventDefault()}
					onClick={onClick}
					className={`flex size-7 items-center justify-center rounded-md transition-colors duration-150 disabled:opacity-35 ${active ? "bg-bg-active text-foreground" : "text-muted-foreground hover:bg-bg-hover hover:text-foreground"}`}
				>
					{children}
				</button>
			</TooltipTrigger>
			<TooltipContent side="bottom" sideOffset={4}>
				{label}
			</TooltipContent>
		</Tooltip>
	);
}

const ICON = "size-3.5";
const DIVIDER = <div className="mx-1 h-4 w-px bg-border/60" />;

export function DocsEditor({ docId, initialHtml, onDirtyChange, onEditorReady, onSave }: { docId: string; initialHtml: string; onDirtyChange: (html: string) => void; onEditorReady: (editor: Editor | null) => void; onSave: (html: string) => void }) {
	const [saveState, setSaveState] = useState<"saved" | "saving">("saved");
	const timerRef = useRef<number | null>(null);

	const flush = (instance: Editor) => {
		if (timerRef.current) window.clearTimeout(timerRef.current);
		onSave(instance.getHTML());
		setSaveState("saved");
	};

	const editor = useEditor({
		extensions: [StarterKit.configure({ heading: { levels: [1, 2, 3] } }), Placeholder.configure({ placeholder: t("memo.placeholder") })],
		content: initialHtml,
		autofocus: "end",
		shouldRerenderOnTransaction: true,
		onUpdate: ({ editor: instance }) => {
			setSaveState("saving");
			onDirtyChange(instance.getHTML());
			if (timerRef.current) window.clearTimeout(timerRef.current);
			timerRef.current = window.setTimeout(() => flush(instance), 600);
		},
	});

	useEffect(() => {
		onEditorReady(editor);
		return () => onEditorReady(null);
	}, [editor, onEditorReady]);

	// switching documents: flush pending save of the old doc, load new content
	const loadedDocRef = useRef(docId);
	useEffect(() => {
		if (!editor) return;
		if (loadedDocRef.current !== docId) {
			loadedDocRef.current = docId;
			editor.commands.setContent(initialHtml, { emitUpdate: false });
			setSaveState("saved");
			window.setTimeout(() => editor.chain().focus("end").run(), 60);
		}
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [docId, editor]);

	useEffect(() => {
		return () => {
			if (timerRef.current) window.clearTimeout(timerRef.current);
		};
	}, []);

	const charCount = editor?.getText().length ?? 0;

	return (
		<div className="flex min-h-0 flex-1 flex-col">
			<div className="flex items-center border-b border-border/60 px-4 py-1.5">
				<ToolbarButton label="H1" active={editor?.isActive("heading", { level: 1 })} onClick={() => editor?.chain().focus().toggleHeading({ level: 1 }).run()}>
					<Heading1 className={ICON} />
				</ToolbarButton>
				<ToolbarButton label="H2" active={editor?.isActive("heading", { level: 2 })} onClick={() => editor?.chain().focus().toggleHeading({ level: 2 }).run()}>
					<Heading2 className={ICON} />
				</ToolbarButton>
				<ToolbarButton label="H3" active={editor?.isActive("heading", { level: 3 })} onClick={() => editor?.chain().focus().toggleHeading({ level: 3 }).run()}>
					<Heading3 className={ICON} />
				</ToolbarButton>
				{DIVIDER}
				<ToolbarButton label={t("memo.bold")} active={editor?.isActive("bold")} onClick={() => editor?.chain().focus().toggleBold().run()}>
					<Bold className={ICON} />
				</ToolbarButton>
				<ToolbarButton label={t("memo.italic")} active={editor?.isActive("italic")} onClick={() => editor?.chain().focus().toggleItalic().run()}>
					<Italic className={ICON} />
				</ToolbarButton>
				<ToolbarButton label={t("memo.strike")} active={editor?.isActive("strike")} onClick={() => editor?.chain().focus().toggleStrike().run()}>
					<Strikethrough className={ICON} />
				</ToolbarButton>
				<ToolbarButton label={t("memo.code")} active={editor?.isActive("code")} onClick={() => editor?.chain().focus().toggleCode().run()}>
					<Code className={ICON} />
				</ToolbarButton>
				{DIVIDER}
				<ToolbarButton label={t("memo.bulletList")} active={editor?.isActive("bulletList")} onClick={() => editor?.chain().focus().toggleBulletList().run()}>
					<List className={ICON} />
				</ToolbarButton>
				<ToolbarButton label={t("memo.orderedList")} active={editor?.isActive("orderedList")} onClick={() => editor?.chain().focus().toggleOrderedList().run()}>
					<ListOrdered className={ICON} />
				</ToolbarButton>
				<ToolbarButton label={t("memo.quote")} active={editor?.isActive("blockquote")} onClick={() => editor?.chain().focus().toggleBlockquote().run()}>
					<Quote className={ICON} />
				</ToolbarButton>
				<ToolbarButton label={t("memo.divider")} onClick={() => editor?.chain().focus().setHorizontalRule().run()}>
					<Minus className={ICON} />
				</ToolbarButton>
				{DIVIDER}
				<ToolbarButton label={t("memo.undo")} disabled={!editor?.can().undo()} onClick={() => editor?.chain().focus().undo().run()}>
					<Undo2 className={ICON} />
				</ToolbarButton>
				<ToolbarButton label={t("memo.redo")} disabled={!editor?.can().redo()} onClick={() => editor?.chain().focus().redo().run()}>
					<Redo2 className={ICON} />
				</ToolbarButton>
			</div>
			<div className="min-h-0 flex-1 overflow-y-auto">
				<div className="mx-auto max-w-[720px] px-8 py-8">
					<EditorContent
						editor={editor}
						className="docs-doc text-[15px] leading-[1.8] text-foreground [&_.ProseMirror]:min-h-[480px] [&_.ProseMirror]:outline-none [&_.ProseMirror_h1]:mb-4 [&_.ProseMirror_h1]:mt-8 [&_.ProseMirror_h1]:text-[26px] [&_.ProseMirror_h1]:font-semibold [&_.ProseMirror_h1]:leading-[1.4] [&_.ProseMirror_h2]:mb-3 [&_.ProseMirror_h2]:mt-6 [&_.ProseMirror_h2]:text-[20px] [&_.ProseMirror_h2]:font-semibold [&_.ProseMirror_h2]:leading-[1.4] [&_.ProseMirror_h3]:mb-2 [&_.ProseMirror_h3]:mt-5 [&_.ProseMirror_h3]:text-[16px] [&_.ProseMirror_h3]:font-semibold [&_.ProseMirror_p]:mb-3 [&_.ProseMirror_ul]:mb-3 [&_.ProseMirror_ul]:list-disc [&_.ProseMirror_ul]:pl-6 [&_.ProseMirror_ol]:mb-3 [&_.ProseMirror_ol]:list-decimal [&_.ProseMirror_ol]:pl-6 [&_.ProseMirror_li]:mb-1 [&_.ProseMirror_blockquote]:mb-3 [&_.ProseMirror_blockquote]:border-l-2 [&_.ProseMirror_blockquote]:border-border [&_.ProseMirror_blockquote]:pl-4 [&_.ProseMirror_blockquote]:text-muted-foreground [&_.ProseMirror_code]:rounded [&_.ProseMirror_code]:bg-bg-hover [&_.ProseMirror_code]:px-1.5 [&_.ProseMirror_code]:py-0.5 [&_.ProseMirror_code]:font-mono [&_.ProseMirror_code]:text-[13px] [&_.ProseMirror_pre]:mb-3 [&_.ProseMirror_pre]:rounded-lg [&_.ProseMirror_pre]:border [&_.ProseMirror_pre]:border-border/60 [&_.ProseMirror_pre]:bg-bg-sunken [&_.ProseMirror_pre]:p-4 [&_.ProseMirror_pre_code]:bg-transparent [&_.ProseMirror_pre_code]:p-0 [&_.ProseMirror_hr]:my-6 [&_.ProseMirror_hr]:border-border [&_.ProseMirror_p.is-editor-empty:first-child::before]:pointer-events-none [&_.ProseMirror_p.is-editor-empty:first-child::before]:float-left [&_.ProseMirror_p.is-editor-empty:first-child::before]:h-0 [&_.ProseMirror_p.is-editor-empty:first-child::before]:text-muted-foreground/50 [&_.ProseMirror_p.is-editor-empty:first-child::before]:content-[attr(data-placeholder)]"
					/>
				</div>
			</div>
			<div className="flex items-center justify-between border-t border-border/60 px-5 py-2 text-caption text-muted-foreground">
				<span>{saveState === "saving" ? t("memo.saving") : t("memo.saved")}</span>
				<span className="tabular-nums">{t("memo.characterCount", { count: String(charCount) })}</span>
			</div>
		</div>
	);
}
