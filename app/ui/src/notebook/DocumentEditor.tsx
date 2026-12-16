import { Editor } from "@tiptap/core";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useAtomValue } from "jotai";
import { settingsAtom } from "../atoms";
import { Input } from "../components/ui-shadcn/input";
import { useT } from "../i18n";
import { Btn, Icon, Menu, Prompt, btn, square, type Anchor, type MenuSpec } from "./Controls";
import { extensions, insertPicture, exportDocument } from "./extensions";
import type { Entry } from "./model";
import { notebookIO, notebookError } from "./native";

const labels: Record<string, string> = {
	undo: "撤销",
	redo: "重做",
	bold: "加粗",
	italic: "斜体",
	underline: "下划线",
	strike: "删除线",
	ink: "文字颜色",
	tint: "高亮",
	align: "对齐方式",
	bulletList: "无序列表",
	orderedList: "有序列表",
	taskList: "待办清单",
	blockquote: "引用",
	codeBlock: "代码块",
	link: "链接",
	picture: "图片",
	table: "表格",
	line: "分割线",
	clear: "清除格式",
	insert: "插入",
	paragraph: "正文",
	h1: "一级标题",
	h2: "二级标题",
	h3: "三级标题",
	left: "左对齐",
	center: "居中",
	alignRight: "右对齐",
};
const insert = ["h1", "h2", "h3", "bulletList", "orderedList", "taskList", "blockquote", "codeBlock", "table", "picture", "line"];
const tools = [
	"undo",
	"redo",
	"|",
	"type",
	"|",
	"bold",
	"italic",
	"underline",
	"strike",
	"ink",
	"tint",
	"|",
	"align",
	"bulletList",
	"orderedList",
	"taskList",
	"|",
	"blockquote",
	"codeBlock",
	"link",
	"picture",
	"table",
	"|",
	"clear",
	"insert",
];
const selectionTools = ["bold", "italic", "underline", "strike", "|", "ink", "tint", "link"];
const colors = ["#858b94", "#df3535", "#d57411", "#17965b", "#2766dc", "#7d44c5", "#b13271", "#22738e", "#94734d", "#566ace"];
const highlights = ["#dfe3eb", "#ffd7d5", "#ffebbd", "#ccf3db", "#cde3ff", "#e9dbff", "#ffd7ee", "#c5edf6", "#eedbc6", "#e3ebff"];
// Scope document typography to the editor. Preflight is intentionally disabled for the rest of Apix.
const prose = `[&_.tiptap]:outline-none [&_.tiptap]:min-h-[40vh] [&_.tiptap]:text-[length:var(--note-size)] [&_.tiptap]:leading-[1.85] [&_.tiptap]:break-words [&_.tiptap]:caret-[var(--note-link)]
[&_p]:my-2 [&_h1]:text-[26px] [&_h2]:text-[22px] [&_h3]:text-lg [&_:is(h1,h2,h3)]:leading-normal [&_:is(h1,h2,h3)]:mt-6 [&_:is(h1,h2,h3)]:mb-2 [&_:is(h1,h2,h3)]:scroll-mt-10
[&_a]:underline [&_a]:text-[var(--note-link)] [&_a]:cursor-pointer [&_blockquote]:my-4 [&_blockquote]:bg-[var(--note-tint)] [&_blockquote]:border-0 [&_blockquote]:border-l-[3px] [&_blockquote]:border-solid [&_blockquote]:border-[var(--note-link)] [&_blockquote]:rounded-r-md [&_blockquote]:px-4 [&_blockquote]:py-0.5 [&_blockquote]:text-secondary
[&_code]:rounded [&_code]:bg-muted [&_code]:px-1 [&_code]:font-mono [&_code]:text-[0.9em] [&_pre]:bg-muted [&_pre]:overflow-auto [&_pre]:p-4 [&_pre]:rounded-md [&_pre]:my-4
[&_ul]:list-disc [&_ol]:list-decimal [&_:is(ul,ol)]:pl-6 [&_:is(ul,ol)]:my-2 [&_li]:my-1 [&_li_p]:my-0 [&_li::marker]:text-[var(--note-link)]
[&_ul[data-type=taskList]]:list-none [&_ul[data-type=taskList]]:pl-0 [&_li[data-type=taskItem]]:flex [&_li[data-type=taskItem]]:gap-2 [&_li[data-checked=true]>div]:line-through [&_li[data-checked=true]>div]:text-dim [&_li_input]:appearance-auto [&_li_input]:size-4 [&_li_input]:cursor-pointer [&_li_input]:align-middle [&_li_input]:accent-[var(--note-link)]
[&_hr]:border-0 [&_hr]:border-t [&_hr]:border-solid [&_hr]:border-edge [&_hr]:my-6 [&_img]:block [&_img]:max-w-full [&_img]:rounded-lg [&_img]:my-5 [&_img.cover]:w-full [&_img.cover]:h-[clamp(164px,16vw,248px)] [&_img.cover]:object-cover [&_img.cover]:object-[center_72%] [&_img.ProseMirror-selectednode]:outline
[&_table]:table-fixed [&_table]:border-collapse [&_table]:w-full [&_table]:my-4 [&_:is(th,td)]:border [&_:is(th,td)]:border-solid [&_:is(th,td)]:border-edge [&_:is(th,td)]:align-top [&_:is(th,td)]:text-left [&_:is(th,td)]:px-3 [&_th]:bg-muted [&_.selectedCell]:bg-selected [&_p.is-empty]:before:content-[attr(data-placeholder)] [&_p.is-empty]:before:text-dim [&_p.is-empty]:before:float-left [&_p.is-empty]:before:h-0 [&_p.is-empty]:before:pointer-events-none`;

type Props = {
	entry: Entry;
	read: boolean;
	outline: boolean;
	hideOutline: () => void;
	change: (fields: Partial<Entry>) => void;
	notify: (text: string) => void;
	stats: (count: number) => void;
	exporter: React.RefObject<((ext: "txt" | "html") => Promise<void>) | null>;
};
/** Mounted once per document id. Saves and theme updates must not recreate editor history or selection. */
export function DocumentEditor(props: Props) {
	const { entry, read, outline } = props,
		t = useT(),
		lang = useAtomValue(settingsAtom)?.language;
	const mount = useRef<HTMLDivElement>(null),
		pane = useRef<HTMLDivElement>(null),
		image = useRef<HTMLInputElement>(null),
		editor = useRef<Editor | null>(null);
	const latest = useRef(props);
	latest.current = props;
	const [menu, pop] = useState<MenuSpec | null>(null),
		[link, setLink] = useState<string | null>(null),
		[heads, setHeads] = useState<HTMLElement[]>([]),
		[current, highlight] = useState(0);
	const [floating, setFloat] = useState<{ x: number; y: number; plus: boolean } | null>(null),
		[, refresh] = useState(0);
	const menuRef = useRef(menu);
	menuRef.current = menu;
	function picture(file: File) {
		const e = editor.current;
		if (e) void insertPicture(e, file, t).catch((err) => latest.current.notify(String(err)));
	}
	function updateOutline(e: Editor) {
		setHeads(Array.from(e.view.dom.querySelectorAll("h1,h2,h3")));
		latest.current.stats(e.getText().replace(/\s/g, "").length);
	}
	function selection(e: Editor) {
		if (e.isDestroyed) return;
		refresh((n) => n + 1);
		setFloat(null);
		if (!e.isFocused || !e.isEditable || !pane.current) return;
		const { from, to, $from } = e.state.selection,
			bounds = pane.current.getBoundingClientRect();
		if (from === to) {
			if ($from.depth !== 1 || $from.parent.content.size || e.isActive("codeBlock")) return;
			const r = e.view.coordsAtPos(from);
			if (r.top < bounds.top || r.bottom > bounds.bottom) return;
			setFloat({ x: e.view.dom.getBoundingClientRect().left - 30, y: r.top, plus: true });
		} else {
			const sel = window.getSelection();
			if (!sel?.rangeCount || !sel.toString().trim()) return;
			const r = sel.getRangeAt(0).getBoundingClientRect();
			if (r.bottom < bounds.top || r.top > bounds.bottom) return;
			setFloat({
				x: Math.max(8, Math.min(innerWidth - 270, (r.left + r.right) / 2 - 124)),
				y: r.top - 48 < bounds.top ? r.bottom + 4 : r.top - 48,
				plus: false,
			});
		}
	}
	function options(keys: string[], anchor: Anchor, slash = false) {
		pop({ anchor, index: slash ? 0 : undefined, options: keys.map((k) => ({ icon: k, label: t(labels[k]), run: () => run(k, anchor) })) });
	}
	function run(k: string, r: Anchor) {
		const e = editor.current;
		if (!e?.isEditable) return;
		if (k === "type") return options(["paragraph", "h1", "h2", "h3", "blockquote", "codeBlock"], r);
		if (k === "insert") return options(insert, r);
		if (k === "align") return options(["left", "center", "alignRight"], r);
		if (k === "picture") return image.current?.click();
		if (k === "link") return setLink(e.getAttributes("link").href || "");
		if (k === "table" && e.isActive("table"))
			return pop({
				anchor: r,
				options: [
					{ label: t("在下方插入行"), icon: "add", run: () => e.chain().focus().addRowAfter().run() },
					{ label: t("在右侧插入列"), icon: "add", run: () => e.chain().focus().addColumnAfter().run() },
					{ label: t("删除当前行"), icon: "trash", run: () => e.chain().focus().deleteRow().run() },
					{ label: t("删除当前列"), icon: "trash", run: () => e.chain().focus().deleteColumn().run() },
					{ label: t("删除表格"), icon: "trash", run: () => e.chain().focus().deleteTable().run() },
				],
			});
		if (k === "ink" || k === "tint")
			return pop({
				anchor: r,
				options: [
					...(k === "ink" ? colors : highlights).map((color) => ({
						color,
						label: color,
						icon: "ink",
						run: () => e.chain().focus().setMark(k, { value: color }).run(),
					})),
					{ icon: "clear", label: t("恢复默认"), run: () => e.chain().focus().unsetMark(k).run() },
				],
			});
		const c = e.chain().focus();
		const commands: Record<string, () => typeof c> = {
			undo: () => c.undo(),
			redo: () => c.redo(),
			paragraph: () => c.setParagraph(),
			bold: () => c.toggleBold(),
			italic: () => c.toggleItalic(),
			underline: () => c.toggleUnderline(),
			strike: () => c.toggleStrike(),
			bulletList: () => c.toggleBulletList(),
			orderedList: () => c.toggleOrderedList(),
			taskList: () => c.toggleTaskList(),
			blockquote: () => c.toggleBlockquote(),
			codeBlock: () => c.toggleCodeBlock(),
			table: () => c.insertTable({ rows: 3, cols: 3, withHeaderRow: true }),
			line: () => c.setHorizontalRule(),
			clear: () => c.unsetAllMarks().clearNodes(),
			h1: () => c.setHeading({ level: 1 }),
			h2: () => c.setHeading({ level: 2 }),
			h3: () => c.setHeading({ level: 3 }),
		};
		if (["left", "center", "alignRight"].includes(k))
			c.updateAttributes(e.isActive("heading") ? "heading" : "paragraph", { textAlign: k === "alignRight" ? "right" : k }).run();
		else commands[k]?.().run();
		refresh((n) => n + 1);
	}
	useLayoutEffect(() => {
		if (!mount.current) return;
		let frame = 0;
		function schedule(e: Editor) {
			cancelAnimationFrame(frame);
			frame = requestAnimationFrame(() => selection(e));
		}
		const e = new Editor({
			element: mount.current,
			content: entry.html || "<p></p>",
			editable: !read,
			extensions: extensions(t("输入正文，或按 / 插入内容")),
			editorProps: {
				attributes: { "aria-label": t("文档正文"), spellcheck: "false" },
				handleKeyDown: (view, event) => {
					if (event.isComposing || !view.editable) return false;
					const m = menuRef.current;
					if (m?.index !== undefined) {
						if (event.key === "ArrowDown" || event.key === "ArrowUp") {
							pop({ ...m, index: (m.index + (event.key === "ArrowDown" ? 1 : -1) + m.options.length) % m.options.length });
							return true;
						}
						pop(null);
						if (event.key === "Enter") {
							m.options[m.index].run();
							return true;
						}
						if (event.key === "Escape") return true;
					}
					if (event.key === "/" && view.state.selection.$from.parentOffset === 0 && !editor.current?.isActive("codeBlock")) {
						options(insert, view.coordsAtPos(view.state.selection.from), true);
						return true;
					}
					return false;
				},
				handlePaste: (_, event) => {
					const file = event.clipboardData?.files[0];
					if (file?.type.startsWith("image/")) {
						picture(file);
						return true;
					}
					return false;
				},
				handleClick: (view, _, event) => {
					const a = event.target instanceof Element ? event.target.closest("a") : null;
					if (!a) return false;
					event.preventDefault();
					if ((event.ctrlKey || event.metaKey || !view.editable) && /^https?:/i.test(a.href)) window.open(a.href, "_blank", "noopener,noreferrer");
					return false;
				},
			},
			onUpdate: ({ editor: e }) => {
				latest.current.change({ html: e.getHTML(), modified: Date.now() });
				updateOutline(e);
				schedule(e);
			},
			onSelectionUpdate: ({ editor: e }) => schedule(e),
			onFocus: ({ editor: e }) => schedule(e),
			onBlur: () => setFloat(null),
		});
		editor.current = e;
		updateOutline(e);
		refresh((n) => n + 1);
		props.exporter.current = async (ext) => {
			const title = latest.current.entry.name || t("无标题文档");
			try {
				if (await notebookIO.export(title, ext, exportDocument(e, title, ext))) latest.current.notify(t("已导出"));
			} catch (err) {
				latest.current.notify(notebookError(err, t));
			}
		};
		const resize = () => setFloat(null);
		window.addEventListener("resize", resize);
		return () => {
			window.removeEventListener("resize", resize);
			cancelAnimationFrame(frame);
			editor.current = null;
			props.exporter.current = null;
			e.destroy();
		};
	}, [entry.id]);
	useEffect(() => {
		editor.current?.setEditable(!read, false);
		setFloat(null);
		pop(null);
	}, [read]);
	function control(k: string, i: number) {
		const e = editor.current;
		if (k === "|") return <span key={i} className="mx-1.5 h-4 w-px shrink-0 bg-edge" />;
		if (k === "type") {
			const level = [1, 2, 3].find((j) => e?.isActive("heading", { level: j }));
			return (
				<Btn key={k} label={t("段落样式")} click={(b) => run(k, b.getBoundingClientRect())}>
					{t(labels[level ? "h" + level : "paragraph"])}
					<Icon name="down" size={14} />
				</Btn>
			);
		}
		return (
			<Btn
				key={k}
				icon={k}
				label={t(labels[k])}
				active={e?.isActive(k)}
				disabled={k === "undo" ? !e?.can().undo() : k === "redo" ? !e?.can().redo() : false}
				click={(b) => run(k, b.getBoundingClientRect())}
			/>
		);
	}
	const modified = new Date(entry.modified);
	return (
		<>
			{!read && (
				<div
					role="toolbar"
					className="flex shrink-0 items-center overflow-x-auto border-0 border-b border-solid border-edge px-3 py-1.5 print:hidden [scrollbar-width:none]"
					onMouseDown={(e) => e.preventDefault()}
				>
					<div className="mx-auto flex items-center max-[1080px]:[&_button]:w-7 max-[1080px]:[&_button:not(.square)]:w-auto max-[1080px]:[&>span]:mx-1">
						{tools.map(control)}
					</div>
				</div>
			)}
			<div className="relative flex min-h-0 flex-1 print:block">
				<div
					ref={pane}
					className="min-w-0 flex-1 overflow-y-auto [scrollbar-gutter:stable_both-edges] print:overflow-visible"
					onScroll={() => {
						setFloat(null);
						pop(null);
						const top = pane.current?.getBoundingClientRect().top ?? 0;
						let active = 0;
						heads.forEach((h, i) => {
							if (h.getBoundingClientRect().top <= top + 80) active = i;
						});
						highlight(active);
					}}
				>
					<article className="mx-auto w-[calc(100%-104px)] max-w-[var(--note-width)] pb-[28vh] pt-12 print:w-full print:py-0">
						<Input
							id="note-title"
							className="w-full truncate rounded-none border-0 bg-transparent p-0 text-[34px] font-bold leading-snug tracking-tight outline-none placeholder:text-dim"
							autoFocus={!entry.name && !entry.html && !read}
							aria-label={t("文档标题")}
							placeholder={t("无标题文档")}
							value={entry.name}
							readOnly={read}
							maxLength={140}
							onChange={(e) => props.change({ name: e.target.value, modified: Date.now() })}
							onKeyDown={(e) => {
								if (e.key === "Enter" && !e.nativeEvent.isComposing) {
									e.preventDefault();
									editor.current?.commands.setTextSelection(1);
									editor.current?.view.focus();
								}
							}}
						/>
						<div className="mb-7 mt-3 flex items-center gap-2.5 text-control text-dim">
							<span className="grid size-6 place-items-center rounded-full bg-selected text-caption text-[var(--note-link)]">{t("我")}</span>
							<span>
								{t("编辑于")} {modified.toLocaleString(lang === "en" ? "en-US" : "zh-CN", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}
							</span>
							<span>·</span>
							<Icon name="local" size={15} />
							{t("本地文档")}
						</div>
						<div className={prose} ref={mount} />
					</article>
				</div>
				{outline && (
					<section className="w-[clamp(180px,16vw,264px)] shrink-0 overflow-auto px-4 pb-6 pt-12 print:hidden max-[1120px]:absolute max-[1120px]:right-3 max-[1120px]:top-3 max-[1120px]:max-h-[75%] max-[1120px]:rounded-lg max-[1120px]:bg-pop max-[1120px]:pt-2 max-[1120px]:shadow-lg">
						<div className="mb-2 flex items-center justify-between text-control font-medium text-secondary">
							{t("文档大纲")}
							<Btn icon="close" label={t("关闭大纲")} click={props.hideOutline} />
						</div>
						{heads.length ? (
							heads.map((h, i) => (
								<button
									className={
										"block w-full break-words border-0 border-l-2 border-solid py-1.5 pr-2 text-left text-control hover:bg-muted " +
										(i === current ? "border-[var(--note-link)] text-[var(--note-link)]" : "border-edge text-secondary")
									}
									style={{ paddingLeft: 12 * Number(h.tagName[1]) }}
									key={i}
									onClick={() => {
										h.scrollIntoView({ behavior: "smooth", block: "start" });
										highlight(i);
										if (innerWidth <= 1120) props.hideOutline();
									}}
								>
									{h.textContent || t("未命名标题")}
								</button>
							))
						) : (
							<small className="text-dim">{t("添加标题后自动生成")}</small>
						)}
					</section>
				)}
			</div>
			<Input
				type="file"
				ref={image}
				hidden
				accept="image/png,image/jpeg,image/webp"
				onChange={(e) => {
					const f = e.target.files?.[0];
					e.target.value = "";
					if (f) picture(f);
				}}
			/>
			{floating && !read && !menu && !link && (
				<div
					className="fixed z-50 flex rounded-md border border-solid border-edge bg-pop shadow-md print:hidden"
					onMouseDown={(e) => e.preventDefault()}
					style={{ left: floating.x, top: floating.y }}
				>
					{floating.plus ? (
						<button
							className="grid size-6 place-items-center text-dim"
							aria-label={t("插入")}
							onClick={(e) => options(insert, e.currentTarget.getBoundingClientRect())}
						>
							<Icon name="add" />
						</button>
					) : (
						selectionTools.map(control)
					)}
				</div>
			)}
			{menu && <Menu spec={menu} close={() => pop(null)} />}
			{link !== null && (
				<Prompt
					title={t("插入链接")}
					value={link}
					close={() => setLink(null)}
					remove={
						link
							? () => {
									editor.current?.chain().focus().extendMarkRange("link").unsetLink().run();
									setLink(null);
								}
							: undefined
					}
					accept={(url) => {
						const e = editor.current;
						if (!e) return;
						const href = /^https?:\/\//i.test(url) ? url : "https://" + url;
						try {
							new URL(href);
						} catch {
							props.notify(t("网址无效"));
							return;
						}
						if (e.state.selection.empty && !link)
							e.chain()
								.focus()
								.insertContent({ type: "text", text: href, marks: [{ type: "link", attrs: { href } }] })
								.run();
						else e.chain().focus().extendMarkRange("link").setLink({ href }).run();
						setLink(null);
					}}
				/>
			)}
		</>
	);
}
