import { useState, useRef, useEffect, type ReactNode } from "react";
import { useT } from "../i18n";
import { Input } from "../components/ui-shadcn/input";
import { active, canMove, makeEntry, parents, type Entry, type Book } from "./model";
import { Btn, Icon, Menu, Modal, Prompt, btn, row, field, type MenuSpec, type Anchor } from "./Controls";

export type LibraryProps = {
	book: Book;
	update: (b: Book) => void;
	name: string;
	settings: () => void;
	collapse: () => void;
	notify: (s: string) => void;
	hidden: boolean;
};
type Page = "search" | "stars" | "recent" | "trash" | "move";
const labels = { search: "搜索文档", stars: "我的收藏", recent: "最近访问", trash: "回收站", move: "移动到" };

/** Navigation mutates a fresh snapshot. Read the latest tree for delayed actions like import and pointer drops. */
export function Library({ book, update, name, settings, collapse, notify, hidden }: LibraryProps) {
	const t = useT(),
		[menu, pop] = useState<MenuSpec | null>(null),
		[modal, show] = useState<ReactNode>(),
		[list, setList] = useState<{ page: Page; source?: Entry }>(),
		[query, search] = useState("");
	const [dragging, drag] = useState(""),
		[drop, over] = useState(""),
		dragFrom = useRef<{ x: number; y: number; id: string } | null>(null),
		suppress = useRef(false);
	const input = useRef<HTMLInputElement>(null),
		latest = useRef(book);
	latest.current = book;
	const all = active(book),
		current = all.find((n) => n.id === book.current),
		title = (n: Entry) => n.name || t("无标题文档");
	function close() {
		pop(null);
		show(null);
		setList(undefined);
	}
	function browse(page: Page, source?: Entry) {
		close();
		search("");
		setList({ page, source });
	}
	function commit(nodes: Entry[], id = latest.current.current) {
		const next = { ...latest.current, nodes, current: id };
		const docs = active(next).filter((n) => !n.folder);
		if (!docs.some((n) => n.id === id)) next.current = docs[0]?.id ?? null;
		latest.current = next;
		update(next);
		close();
	}
	function patch(n: Entry, delta: Partial<Entry>) {
		commit(latest.current.nodes.map((x) => (x.id === n.id ? { ...x, ...delta } : x)));
	}
	function reveal(n: Entry, add = false) {
		const a = latest.current,
			open = parents(a, n);
		const nodes = (add ? [...a.nodes, n] : a.nodes).map((x) =>
			x.id === n.id ? { ...x, visited: Date.now(), bin: false, fold: false } : open.includes(x) ? { ...x, fold: false } : x,
		);
		commit(nodes, n.folder ? a.current : n.id);
	}
	function create(parent = "", name = "", html = "", folder = false) {
		const p = latest.current.nodes.find((n) => n.id === parent);
		if (parent && !p) return notify(t("无法移动到此位置"));
		if (p && parents(latest.current, p).length >= 79) return notify(t("目录层级过深"));
		reveal(makeEntry(parent, name, html, folder), true);
	}
	function folder(parent = "") {
		show(<Prompt title={t("新建文件夹")} close={close} accept={(s) => create(parent, s, "", true)} />);
	}
	function move(n: Entry, to: string) {
		const a = latest.current;
		if (!canMove(a, n, to)) return notify(t("无法移动到此位置"));
		commit(a.nodes.map((x) => (x.id === n.id ? { ...x, parent: to } : x.id === to ? { ...x, fold: false } : x)));
	}
	function remove(n: Entry, permanent = false) {
		setList(undefined);
		show(
			<Prompt
				title={t(permanent ? "永久删除" : "移到回收站")}
				info={"「" + title(n) + "」" + t(permanent ? "及其内容将永久删除，无法恢复。" : "及其内容可在回收站恢复。")}
				close={close}
				accept={() => {
					const a = latest.current;
					if (permanent) commit(a.nodes.filter((x) => x.id !== n.id && !parents(a, x).some((y) => y.id === n.id)));
					else patch(n, { bin: true });
				}}
			/>,
		);
	}
	function item(n: Entry, anchor: Anchor) {
		pop({
			anchor,
			options: [
				...(n.folder
					? [
							{ icon: "add", label: t("新建文档"), run: () => create(n.id) },
							{ icon: "folderPlus", label: t("新建子文件夹"), run: () => folder(n.id) },
						]
					: [
							{ icon: "star", label: t(n.star ? "取消收藏" : "收藏"), run: () => patch(n, { star: !n.star }) },
							{ icon: "copy", label: t("创建副本"), run: () => create(n.parent, title(n) + " " + t("副本"), n.html) },
						]),
				{
					icon: "edit",
					label: t("重命名"),
					run: () => show(<Prompt title={t("重命名")} value={n.name} close={close} accept={(v) => patch(n, { name: v, modified: Date.now() })} />),
				},
				{ icon: "move", label: t(labels.move), run: () => browse("move", n) },
				{ icon: "trash", label: t("移到回收站"), run: () => remove(n) },
			],
		});
	}
	const createDropdown = (el: HTMLButtonElement) =>
		pop({
			anchor: el.getBoundingClientRect(),
			options: [
				{ icon: "document", label: t("空白文档"), run: () => create() },
				{ icon: "folderPlus", label: t("新建文件夹"), run: () => folder() },
				{
					icon: "template",
					label: t("会议纪要模板"),
					run: () =>
						create(
							current?.parent,
							t("会议纪要"),
							`<h2>${t("参会人员")}</h2><p></p><h2>${t("讨论内容")}</h2><p></p><h2>${t("行动项")}</h2><ul data-type="taskList"><li data-type="taskItem" data-checked="false"><p></p></li></ul>`,
						),
				},
				{ icon: "edit", label: t("导入文本文件"), run: () => input.current?.click() },
			],
		});
	useEffect(() => {
		function key(e: KeyboardEvent) {
			if (e.isComposing || document.querySelector("#notebook dialog[open]") || !(e.ctrlKey || e.metaKey)) return;
			if (e.key.toLowerCase() === "k") {
				e.preventDefault();
				browse("search");
			}
			if (e.key.toLowerCase() === "n" && e.altKey) {
				e.preventDefault();
				create(current?.parent);
			}
		}
		window.addEventListener("keydown", key);
		return () => window.removeEventListener("keydown", key);
	}, [current?.parent]);
	// WebView2 reserves native file drops. Pointer capture keeps internal reordering independent of it.
	function destination(e: React.PointerEvent) {
		return document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>("[data-destination]")?.dataset.destination ?? "";
	}
	function finish() {
		dragFrom.current = null;
		drag("");
		over("");
	}
	function tree(parent = "", depth = 0): ReactNode {
		return all
			.filter((n) => n.parent === parent)
			.sort((a, b) => Number(b.folder) - Number(a.folder))
			.map((n) => {
				const select = () => {
					if (suppress.current) {
						suppress.current = false;
						return;
					}
					if (n.folder) patch(n, { fold: !n.fold });
					else reveal(n);
				};
				return (
					<div key={n.id}>
						<div
							role="button"
							data-entry={n.id}
							data-destination={n.folder ? n.id : undefined}
							tabIndex={0}
							className={
								"group flex h-9 min-w-0 cursor-pointer select-none items-center gap-1 rounded-md pr-1 text-body hover:bg-muted " +
								(current === n || drop === n.id ? "bg-selected text-[var(--note-link)] font-medium" : "")
							}
							style={{ paddingLeft: Math.min(72, depth * 16) + (n.folder ? 4 : 12) }}
							onClick={select}
							onKeyDown={(e) => {
								if (e.key === "Enter" && e.target === e.currentTarget) select();
							}}
							onContextMenu={(e) => {
								e.preventDefault();
								item(n, { top: e.clientY, bottom: e.clientY, left: e.clientX, right: e.clientX });
							}}
							onPointerDown={(e) => {
								suppress.current = false;
								if (e.button === 0 && !(e.target as Element).closest("button")) dragFrom.current = { x: e.clientX, y: e.clientY, id: n.id };
							}}
							onPointerMove={(e) => {
								const from = dragFrom.current;
								if (!from || from.id !== n.id || !e.buttons) return;
								if (dragging || Math.hypot(e.clientX - from.x, e.clientY - from.y) > 6) {
									e.currentTarget.setPointerCapture(e.pointerId);
									suppress.current = true;
									drag(n.id);
									over(destination(e));
								}
							}}
							onPointerUp={(e) => {
								const dest = destination(e);
								if (dragging === n.id && dest) move(n, dest === "root" ? "" : dest);
								finish();
							}}
							onPointerCancel={finish}
						>
							{n.folder && <Icon name={n.fold ? "right" : "down"} size={14} />}
							<span className={n.folder ? "text-[var(--note-folder)]" : n === current ? "" : "text-dim"}>
								<Icon name={n.folder ? (n.fold ? "folder" : "folderOpen") : "document"} />
							</span>
							<span className="ml-1 flex-1 truncate" data-tip={title(n)}>
								{title(n)}
							</span>
							{n.star && (
								<span className="text-gold [&_svg]:fill-current">
									<Icon name="star" size={13} />
								</span>
							)}
							<div className="hidden group-hover:flex group-focus-within:flex [&_button]:w-6" onClick={(e) => e.stopPropagation()}>
								{n.folder && <Btn icon="add" label={t("在此新建文档")} click={() => create(n.id)} />}
								<Btn icon="more" label={t("文档操作")} click={(b) => item(n, b.getBoundingClientRect())} />
							</div>
						</div>
						{n.folder && !n.fold && tree(n.id, depth + 1)}
					</div>
				);
			});
	}
	function results() {
		if (!list) return null;
		const { page, source } = list;
		const q = query.trim().toLowerCase();
		const items =
			page === "trash"
				? book.nodes.filter((n) => n.bin && !parents(book, n).some((f) => f.bin))
				: page === "move"
					? all.filter((n) => n.folder && source && canMove(book, source, n.id))
					: all
							.filter((n) => !n.folder && (page !== "stars" || n.star) && (!q || (n.name + " " + n.html.replace(/<[^>]*>/g, " ")).toLowerCase().includes(q)))
							.sort((a, b) => (b.visited ?? b.modified) - (a.visited ?? a.modified));
		const choose = (n: Entry) => (source ? move(source, n.id) : reveal(n));
		return (
			<Modal title={t(labels[page])} close={close}>
				{page === "search" && (
					<Input
						className={field + " mb-3"}
						placeholder={t("搜索标题或正文")}
						value={query}
						onChange={(e) => search(e.target.value)}
						onKeyDown={(e) => {
							if (e.key === "Enter" && !e.nativeEvent.isComposing && items[0]) choose(items[0]);
						}}
					/>
				)}
				{source && (
					<button className={row} onClick={() => move(source, "")}>
						<Icon name="folder" />
						{t("根目录")}
					</button>
				)}
				{!items.length && !source && <p className="py-6 text-center text-dim">{t(page === "trash" ? "回收站为空" : "暂无文档")}</p>}
				{items.map((n) => (
					<div className="flex items-center" key={n.id}>
						<button className={row + " min-w-0"} onClick={() => choose(n)}>
							<Icon name={n.folder ? "folder" : "document"} />
							<span className="flex-1 truncate text-left">{title(n)}</span>
							<span className="max-w-[35%] truncate text-caption text-dim">{page === "trash" ? t("恢复") : parents(book, n).at(-1)?.name || name}</span>
						</button>
						{page === "trash" && <Btn icon="trash" label={t("永久删除")} click={() => remove(n, true)} />}
					</div>
				))}
			</Modal>
		);
	}
	return (
		<>
			<aside
				hidden={hidden}
				className={
					(hidden ? "hidden" : "flex") +
					" w-[clamp(238px,19vw,300px)] shrink-0 flex-col border-0 border-r border-solid border-edge bg-[var(--note-side)] print:hidden"
				}
			>
				<div className="flex h-[54px] shrink-0 items-center justify-between gap-1 px-3">
					<button className={btn + " min-w-0 !text-body font-semibold"} onClick={settings}>
						<Icon name="book" />
						<span className="truncate">{name}</span>
						<Icon name="down" size={14} />
					</button>
					<Btn icon="panel" label={t("收起侧栏")} click={collapse} />
				</div>
				<div className="min-h-0 flex-1 overflow-auto px-3 pb-4">
					<button className={row + " border border-solid border-edge bg-paper text-dim"} onClick={() => browse("search")}>
						<Icon name="search" />
						{t("搜索文档")}
						<kbd className="ml-auto font-sans text-caption">Ctrl K</kbd>
					</button>
					<div className="mb-4 mt-3 flex items-center rounded-md border border-solid border-edge bg-paper text-[var(--note-link)]">
						<button className={btn + " flex-1 !text-body font-medium"} onClick={() => create(current?.parent)}>
							<Icon name="add" />
							{t("新建文档")}
						</button>
						<Btn icon="down" label={t("更多新建方式")} click={createDropdown} />
					</div>
					<button className={row} onClick={() => browse("recent")}>
						<Icon name="history" />
						{t("最近访问")}
					</button>
					<button className={row} onClick={() => browse("stars")}>
						<Icon name="star" />
						{t("我的收藏")}
					</button>
					<div className="mb-1 mt-3 flex items-center border-0 border-t border-solid border-edge pl-2 pt-2 text-caption text-secondary">
						<span className="flex-1">{t("文档目录")}</span>
						<Btn label={t("新建文件夹")} icon="folderPlus" click={() => folder()} />
						<Btn label={t("新建文档")} icon="add" click={() => create()} />
					</div>
					{tree()}
					{dragging && (
						<div
							data-destination="root"
							className={"mt-2 rounded-md border border-dashed border-edge p-3 text-center text-caption " + (drop === "root" ? "bg-selected" : "")}
						>
							{t("移动至根目录")}
						</div>
					)}
				</div>
				<div className="flex shrink-0 items-center justify-between border-0 border-t border-solid border-edge px-3 py-2 text-secondary">
					<Btn icon="trash" label={t("回收站")} click={() => browse("trash")}>
						{t("回收站")}
					</Btn>
					<Btn label={t("笔记本设置")} icon="settings" click={settings} />
				</div>
				<Input
					type="file"
					hidden
					ref={input}
					accept=".txt,.md"
					onChange={async (e) => {
						const f = e.target.files?.[0];
						e.target.value = "";
						if (!f) return;
						if (f.size > 1024 * 1024) return notify(t("请选择 1 MB 以内的文本文件"));
						try {
							const p = document.createElement("p");
							const html = (await f.text())
								.split(/\r?\n/)
								.map((line) => {
									p.textContent = line;
									return p.outerHTML;
								})
								.join("");
							if (input.current) create(current?.parent, f.name.replace(/\.(txt|md)$/i, ""), html);
						} catch (err) {
							notify(String(err));
						}
					}}
				/>
			</aside>
			{menu && <Menu spec={menu} close={() => pop(null)} />}
			{results()}
			{modal}
		</>
	);
}
