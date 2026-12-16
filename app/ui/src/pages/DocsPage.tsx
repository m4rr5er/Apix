import { useEffect, useRef, useState } from "react";
import { useAtom } from "jotai";
import { themeAtom } from "../atoms";
import { TitleBar } from "../components/TitleBar";
import white from "../assets/apix-white.png";
import blue from "../assets/apix-blue.png";
import { useT } from "../i18n";
import { Btn, Icon, Menu, Modal, Prompt, btn, primary, type MenuSpec } from "../notebook/Controls";
import { DocumentEditor } from "../notebook/DocumentEditor";
import { Library } from "../notebook/Library";
import { active, makeEntry, parents, type Entry } from "../notebook/model";
import { displayFolder } from "../notebook/native";
import { useNotebook } from "../notebook/useNotebook";
import folder from "../notebook/folder.svg";
import "../notebook/notebook.css";

/** Keep desktop chrome outside the document so even an empty or focused notebook has an exit. */
export function DocsPage() {
	const t = useT(),
		[theme, setTheme] = useAtom(themeAtom);
	const { book, update, leave, flush, retry, dir, loading, loadError, saveError, saving, locked, message, notify } = useNotebook();
	const [hidden, collapse] = useState(false),
		[outline, toc] = useState(() => {const saved=localStorage.getItem("apix.note.outline");return saved===null ? innerWidth>1120 : saved==='1'}),
		[read, reading] = useState(false),
		[focus, setFocus] = useState(false);
	const [wide, width] = useState(() => localStorage.getItem("apix.note.width") === "wide"),
		[size, font] = useState(() => localStorage.getItem("apix.note.size") || "中");
	const [settings, prefs] = useState(false),
		[menu, pop] = useState<MenuSpec | null>(null),
		[confirm, setConfirm] = useState<"discard" | "trash" | null>(null);
	const [count, stats] = useState(0),
		exporter = useRef<((ext: "txt" | "html") => Promise<void>) | null>(null);
	const current = book?.nodes.find((n) => n.id === book.current && !n.folder);
	const path = dir ? displayFolder(dir) : "",
		name = path.split(/[\\/]/).filter(Boolean).at(-1) || t("笔记本");
	const title = current?.name || t("无标题文档");
	const breadcrumb = book
		? parents(book, current)
				.map((f) => f.name)
				.join(" / ") || name
		: name;
	const hideOutline = () => toc(false);
	useEffect(() => {
		const mq = window.matchMedia("(max-width: 1120px)");
		const onResize = () => {
			if (mq.matches) toc(false);
		};
		mq.addEventListener("change", onResize);
		return () => mq.removeEventListener("change", onResize);
	}, []);
	function change(fields: Partial<Entry>) {
		if (book && current) update({ ...book, nodes: book.nodes.map((n) => (n === current ? { ...n, ...fields } : n)) });
	}
	function add(copy = false) {
		if (!book) return;
		const n = copy && current ? makeEntry(current.parent, title + " " + t("副本"), current.html) : makeEntry();
		reading(false);
		update({ ...book, nodes: [...book.nodes, n], current: n.id });
	}
	function trash() {
		if (!book || !current) return;
		const next = { ...book, nodes: book.nodes.map((n) => (n === current ? { ...n, bin: true } : n)) };
		next.current = active(next).find((n) => !n.folder)?.id ?? null;
		update(next);
	}
	function setWide() {
		localStorage.setItem("apix.note.width", wide ? "standard" : "wide");
		width(!wide);
	}
	function openSettings() {
		pop(null);
		prefs(true);
	}
	function more(el: HTMLButtonElement) {
		pop({
			anchor: el.getBoundingClientRect(),
			options: [
				{ icon: focus ? "restore" : "focus", label: t(focus ? "退出专注模式" : "专注模式"), run: () => setFocus(!focus) },
				{ icon: "paragraph", label: t(wide ? "标准页面" : "加宽页面"), run: setWide },
				{ icon: "copy", label: t("创建副本"), run: () => add(true) },
				{ icon: "download", label: t("导出为 HTML"), run: () => void exporter.current?.("html") },
				{ icon: "download", label: t("导出为纯文本"), run: () => void exporter.current?.("txt") },
				{ icon: "print", label: t("打印 / 另存为 PDF"), run: () => window.print() },
				{ icon: "settings", label: t("笔记本设置"), run: openSettings },
				{ icon: "trash", label: t("移到回收站"), run: () => setConfirm("trash") },
			],
		});
	}
	useEffect(() => {
		function key(e: KeyboardEvent) {
			if (e.key === "Escape" && !e.isComposing && !document.querySelector("#notebook dialog[open],#notebook [role=menu]")) {
				if (focus) setFocus(false);
				else if (read) reading(false);
			}
		}
		window.addEventListener("keydown", key);
		return () => window.removeEventListener("keydown", key);
	}, [focus, read]);
	const chooser = (
		<button
			className={primary}
			disabled={locked || loading}
			onClick={() => {
				prefs(false);
				void leave(true);
			}}
		>
			<Icon name="folderOpen" />
			{t(dir ? "更改位置" : "选择本地文件夹")}
		</button>
	);
	const showSidebar = !hidden && !focus;
	return (
		<div
			id="notebook"
			className="flex min-h-0 flex-1 flex-col overflow-hidden bg-paper text-ink print:block print:overflow-visible"
			data-width={wide ? "wide" : "standard"}
			data-size={size}
		>
			<TitleBar
				notebook
				trailing={
					<div className="flex items-center gap-3 px-2 print:hidden">
						<button
							className="theme-switch"
							role="switch"
							aria-label={t("切换主题")}
							aria-checked={theme === "light"}
							data-tip={t("切换主题")}
							onClick={() => setTheme(theme === "light" ? "dark" : "light")}
						>
							<span className="theme-switch-track" aria-hidden />
							<span className="theme-switch-thumb" aria-hidden />
						</button>
						<Btn label={t("笔记本设置")} icon="settings" click={openSettings} />
					</div>
				}
			>
				<div className="flex shrink-0 items-center gap-3 print:hidden">
					<Btn icon="back" label={t("返回 Apix")} disabled={locked} click={() => void leave()} />
					<span className="sidebar-brand-stack w-[60px]" data-tauri-drag-region>
						<img className="sidebar-brand-logo brand-for-dark" src={white} alt="Apix" />
						<img className="sidebar-brand-logo brand-for-light" src={blue} alt="" />
					</span>
					<span className="h-4 w-px bg-edge" />
					<span className="text-control text-secondary" data-tauri-drag-region>
						{t("笔记本")}
					</span>
				</div>
			</TitleBar>
			<div className="flex min-h-0 flex-1 bg-paper text-ink print:block" inert={locked}>
				{!book ? (
					<div className="relative flex flex-1 flex-col items-center justify-center gap-4 pb-[8vh] text-center">
						<img className="notebook-empty-folder mb-2 w-52" alt="" src={folder} />
						<h1 className="text-2xl font-semibold">{t(loading ? "正在打开笔记本…" : loadError ? "无法打开笔记本" : "选择笔记本的存储位置")}</h1>
						{!loading && (
							<>
								<p className="max-w-[380px] break-words leading-7 text-secondary">
									{loadError || t("选择一个本地文件夹，开始记录。文档会自动保存到这里，之后可以在设置中更改。")}
								</p>
								<div className="mt-2 flex gap-2">
									{loadError && (
										<Btn icon="retry" label={t("重试")} click={retry}>
											{t("重试")}
										</Btn>
									)}
									{chooser}
								</div>
							</>
						)}
					</div>
				) : (
					<>
						<Library
							key={dir}
							hidden={!showSidebar}
							name={name}
							book={book}
							update={(next) => {
								if (next.current !== book.current) reading(false);
								update(next);
							}}
							settings={openSettings}
							collapse={() => collapse(true)}
							notify={notify}
						/>
						<main className="relative flex min-w-0 flex-1 flex-col print:block">
							<header className="flex h-[54px] shrink-0 items-center gap-2 border-0 border-b border-solid border-edge px-5 text-control text-secondary print:hidden">
								{!showSidebar && (
									<Btn
										icon="panel"
										label={t("展开侧栏")}
										click={() => {
											setFocus(false);
											collapse(false);
										}}
									/>
								)}
								<span className="max-w-[20%] truncate" data-tip={breadcrumb}>
									{breadcrumb}
								</span>
								{current && (
									<>
										<Icon name="right" size={14} />
										<span className="truncate font-medium text-ink">{title}</span>
										<span className={current.star ? "text-gold [&_svg]:fill-current" : ""}>
											<Btn icon="star" label={t(current.star ? "取消收藏" : "收藏")} click={() => change({ star: !current.star })} />
										</span>
									</>
								)}
								<div className="flex-1" />
								<button className={btn + (saveError ? " text-danger" : " text-dim")} onClick={() => void flush()} data-tip={t("立即保存")}>
									<Icon name={saveError ? "info" : saving === "waiting" ? "clock" : "saved"} size={16} />
									{t(saveError ? "保存失败，点击重试" : saving === "waiting" ? "保存中…" : "已保存到本地")}
								</button>
								{current && (
									<>
										<span className="mx-1 h-4 w-px bg-edge" />
										<Btn label={t(read ? "返回编辑" : "阅读模式")} icon={read ? "edit" : "read"} active={read} click={() => reading(!read)} />
										<Btn
											icon="toc"
											label={t("文档大纲")}
											active={outline && !focus}
											click={() => {
												toc(focus || !outline);
												setFocus(false);
											}}
										/>
										<Btn label={t("更多操作")} icon="more" click={more} />
									</>
								)}
							</header>
							{saveError && (
								<div role="alert" className="flex shrink-0 items-center justify-between gap-2 bg-muted px-4 py-2 text-control text-danger">
									{saveError}
									<button className={btn} onClick={() => setConfirm("discard")}>
										{t("放弃更改并退出")}
									</button>
								</div>
							)}
							{current ? (
								<DocumentEditor
									key={dir + ":" + current.id}
									entry={current}
									read={read}
									outline={outline && !focus}
									hideOutline={hideOutline}
									change={change}
									notify={notify}
									stats={stats}
									exporter={exporter}
								/>
							) : (
								<div className="flex flex-1 flex-col items-center justify-center gap-5">
									<Icon name="document" size={40} />
									<h2>{t("写下第一篇文档")}</h2>
									<button className={primary} onClick={() => add()}>
										{t("新建文档")}
									</button>
								</div>
							)}
							<footer className="flex h-9 shrink-0 items-center gap-3 border-0 border-t border-solid border-edge px-5 text-caption text-dim print:hidden">
								<Icon name="folderOpen" size={15} />
								<button className="min-w-0 flex-1 truncate text-left" onClick={openSettings} data-tip={path}>
									{path}
								</button>
								{current && (
									<>
										<span>
											{count.toLocaleString()} {t("字")} · {Math.max(1, Math.ceil(count / 420))} {t("分钟读完")}
										</span>
										<Btn icon={focus ? "restore" : "focus"} label={t(focus ? "退出专注模式" : "专注模式")} click={() => setFocus(!focus)} />
									</>
								)}
							</footer>
						</main>
					</>
				)}
			</div>
			{menu && <Menu spec={menu} close={() => pop(null)} />}
			{settings && (
				<Modal title={t("笔记本设置")} close={() => prefs(false)}>
					<div className="flex items-center justify-between gap-4">
						<div className="min-w-0">
							<b>{t("笔记本文件夹")}</b>
							<p className="mt-1 break-all text-control text-secondary">{path || t("尚未选择")}</p>
						</div>
						{chooser}
					</div>
					<p className="my-3 text-control text-dim">{t("文档自动保存至所选文件夹内的 Apix.notebook.json。更改位置会打开另一个笔记本，原文件会保留。")}</p>
					<div className="mt-5 flex items-center justify-between">
						<b>{t("页面宽度")}</b>
						<Btn label={t(wide ? "标准页面" : "加宽页面")} click={setWide}>
							{t(wide ? "标准页面" : "加宽页面")}
						</Btn>
					</div>
					<div className="mt-4 flex items-center justify-between">
						<b>{t("正文字号")}</b>
						<div>
							{["小", "中", "大"].map((v) => (
								<Btn
									label={t(v)}
									key={v}
									active={v === size}
									click={() => {
										font(v);
										localStorage.setItem("apix.note.size", v);
									}}
								>
									{t(v)}
								</Btn>
							))}
						</div>
					</div>
				</Modal>
			)}
			{confirm && (
				<Prompt
					title={t(confirm === "trash" ? "移到回收站" : "放弃更改并退出")}
					info={confirm === "trash" ? title + t("及其内容可在回收站恢复。") : t("尚未保存的内容会丢失。")}
					close={() => setConfirm(null)}
					accept={() => {
						if (confirm === "trash") trash();
						else void leave(false, true);
						setConfirm(null);
					}}
				/>
			)}
			{message && (
				<div role="status" className="fixed bottom-12 left-1/2 z-50 max-w-lg -translate-x-1/2 rounded-lg bg-accent px-4 py-2 text-control text-inverse">
					{message}
				</div>
			)}
		</div>
	);
}
