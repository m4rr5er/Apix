import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useAtomValue, useSetAtom } from "jotai";
import { loadSettingsAtom, settingsAtom, settingsOpenAtom, settingsRiskAtom, themeAtom } from "../atoms";
import { bridge, type AppSettings, type ProvidersSnapshot } from "../bridge";
import { useT } from "../i18n";
import blue from "../assets/apix-blue.png";
import white from "../assets/apix-white.png";
import { MIcon } from "./MIcon";
import { groups, lastPage, pages, type Page } from "./settings/pages";
import { Confirm, Context, Head, Icon, Row, Section } from "./settings/kit";
import { localRead, localWrite, pageChanges } from "./settings/policy";
import { usePreferences } from "./settings/usePreferences";
import { search } from "./settings/search";
import { connection } from "./settings/connection";
import { ModelTab } from "./settings/ModelTab";
import { ArchiveTab } from "./settings/ArchiveTab";
import { Preferences } from "./settings/Preferences";
import { Runtime } from "./settings/Runtime";
import "./settings/surface.css";
import "./settings/center.css";

const last = "apix-settings-last-tab";
export function SettingsModal() {
	const settings = useAtomValue(settingsAtom),
		open = useAtomValue(settingsOpenAtom),
		load = useSetAtom(loadSettingsAtom),
		toggle = useSetAtom(settingsOpenAtom),
		t = useT();
	useEffect(() => {
		if (open && !settings) void load();
	}, [open, settings, load]);
	if (!open) return null;
	return createPortal(
		settings ? (
			<Panel settings={settings} />
		) : (
			<div className="pref-center">
				<div className="shade">
					<div className="box pref-book">
						{t("正在读取设置…")}
						<button className="btn" onClick={() => void load()}>
							{t("重试")}
						</button>
						<button className="btn" onClick={() => toggle(false)}>
							{t("关闭")}
						</button>
					</div>
				</div>
			</div>
		),
		document.body,
	);
}
function Panel({ settings }: { settings: AppSettings }) {
	const t = useT(),
		toggle = useSetAtom(settingsOpenAtom),
		risk = useSetAtom(settingsRiskAtom),
		currentTheme = useAtomValue(themeAtom);
	const [page, select] = useState<Page | "drafts">(() => lastPage(localRead(last))),
		[target, point] = useState(""),
		[full, expand] = useState(false),
		[mobile, menu] = useState(false);
	const [q, query] = useState(""),
		[index, pick] = useState(0),
		[notice, toast] = useState(""),
		[dialog, ask] = useState(""),
		[advanced, dirty] = useState(false),
		[epoch, remount] = useState(0),
		[view, show] = useState("");
	const [snapshot, providers] = useState<ProvidersSnapshot | null>(null),
		[rev, reload] = useState(0),
		[error, fail] = useState(false);
	const input = useRef<HTMLInputElement>(null),
		root = useRef<HTMLDivElement>(null),
		next = useRef<(() => void | Promise<boolean>) | undefined>(undefined);
	const pref = usePreferences(settings, toast),
		{ values, busy, form, changes } = pref;
	const dark =
		values.theme === "system"
			? settings.theme === "system"
				? currentTheme === "dark"
				: matchMedia("(prefers-color-scheme: dark)").matches
			: values.theme === "dark";
	const dirtyPages = pages.filter((p) => pageChanges(p.id, changes).length > 0),
		count = dirtyPages.length + Number(advanced) + Number(!!form);
	const results = q.trim() ? search(q, t) : [],
		searching = !!q.trim(),
		meta = pages.find((x) => x.id === page),
		sub = page === "access" && view;
	const label =
		view === "official"
			? t("官方订阅与服务")
			: view === "connect"
				? t("配置接入")
				: view === "edit"
					? t("高级配置")
					: view === "qoder"
						? "Qoder"
						: view.startsWith("detail:")
							? view.slice(7)
							: t("接入方式");
	const pageDirty = pageChanges(page, changes).length > 0;
	useEffect(() => {
		if (!notice) return;
		const tid = setTimeout(() => toast(""), 3000);
		return () => clearTimeout(tid);
	}, [notice]);
	useEffect(() => {
		let live = true;
		fail(false);
		void bridge
			.providersList()
			.then((r) => {
				if (live) providers(r);
			})
			.catch(() => {
				if (live) fail(true);
			});
		return () => {
			live = false;
		};
	}, [rev]);
	useLayoutEffect(() => {
		risk({ busy, dirty: count > 0, volatile: pref.volatile || advanced || !!form?.secret });
		return () => risk(null);
	}, [busy, count, advanced, form, pref.volatile, risk]);
	useLayoutEffect(() => {
		const el = root.current;
		const active = document.activeElement;
		el?.focus();
		return () => {
			if (active instanceof HTMLElement && active.isConnected) active.focus();
		};
	}, []);
	useLayoutEffect(() => {
		const el = root.current;
		el?.querySelector("nav .current")?.scrollIntoView({ block: "nearest" });
		el?.querySelector("main .scroll")?.scrollTo(0, 0);
		if (target) {
			const row = el?.querySelector('[data-setting="' + target + '"]');
			row?.scrollIntoView({ block: "center" });
			if (row && !row.classList.contains("hit")) {
				row.classList.add("hit");
				return () => row.classList.remove("hit");
			}
		}
	}, [page, target, view, searching]);
	useEffect(() => {
		root.current?.querySelector(".resultrow.cur")?.scrollIntoView({ block: "nearest" });
	}, [index]);
	function go(p: Page | "drafts", id = "") {
		if (busy) return;
		if (p !== "drafts") localWrite(last, p);
		if (p === "access" && id === "relay" && !form) pref.edit(connection());
		select(p);
		point(id);
		show(p === "access" ? (id === "relay" ? "connect" : id) : "");
		query("");
		pick(0);
		menu(false);
		toast("");
	}
	async function finish() {
		const fn = next.current;
		next.current = undefined;
		ask("");
		if (fn && (await fn()) === false) return;
		toggle(false);
	}
	function leave(after?: () => void | Promise<boolean>) {
		if (busy) return;
		next.current = after;
		if (count) ask("leave");
		else finish();
	}
	function discardEditor() {
		dirty(false);
		remount((v) => v + 1);
		show("");
	}
	function cancel() {
		ask("");
		next.current = undefined;
	}
	function onKey(e: KeyboardEvent) {
		if (e.isComposing || e.defaultPrevented || document.querySelector("dialog[open],:popover-open")) return;
		if ((e.ctrlKey || e.metaKey) && !e.altKey && ["s", "k"].includes(e.key.toLowerCase())) {
			e.preventDefault();
			e.stopImmediatePropagation();
			if (busy) return;
			if (e.key.toLowerCase() === "k") {
				if (matchMedia("(max-width:780px)").matches) menu(true);
				input.current?.focus();
				input.current?.select();
			} else if (page !== "drafts" && !searching) void pref.apply(page);
		} else if (e.key === "Escape") {
			e.preventDefault();
			e.stopImmediatePropagation();
			if (busy) return;
			if (searching) query("");
			else if (mobile) menu(false);
			else if (sub) go("access");
			else leave();
		} else if (e.key === "Tab") {
			const items = Array.from(root.current?.querySelectorAll<HTMLElement>("button:enabled,input:enabled,select:enabled,textarea:enabled") || []).filter(
				(x) => x.offsetParent !== null && !x.closest("[inert]"),
			);
			const i = items.findIndex((el) => el === document.activeElement);
			if (i < 0 || (!e.shiftKey && i === items.length - 1) || (e.shiftKey && i === 0)) {
				e.preventDefault();
				items[e.shiftKey ? items.length - 1 : 0]?.focus();
			}
		}
	}
	useEffect(() => {
		window.addEventListener("keydown", onKey, true);
		return () => window.removeEventListener("keydown", onKey, true);
	});
	useLayoutEffect(() => {
		if (mobile) input.current?.focus();
	}, [mobile]);
	return (
		<Context.Provider value={{ go, leave, toast, target, ...pref }}>
			<div
				ref={root}
				tabIndex={-1}
				className={"pref-center size-" + values.font_scale + (dark ? " dark" : "") + (values.motion ? " still" : "") + (values.compact ? " compact" : "")}
				onKeyDown={(e) => e.stopPropagation()}
			>
				<div
					className={"shade " + (full ? "full" : "")}
					onClick={(e) => {
						if (e.currentTarget === e.target) toast(t("设置仍然打开，请点右上角关闭。"));
					}}
				>
					<div className="shell" role="dialog" aria-modal="true" aria-label={t("设置")} inert={busy}>
						<aside className={mobile ? "mobile" : ""}>
							<div className="brand">
								<img alt="Apix" src={dark ? white : blue} />
								<span>{t("设置")}</span>
							</div>
							<div className="finder">
								<MIcon name="search" size={17} />
								<input
									ref={input}
									value={q}
									placeholder={t("搜索设置")}
									aria-label={t("搜索设置")}
									onChange={(e) => {
										query(e.target.value);
										pick(0);
									}}
									onKeyDown={(e) => {
										if (!searching || e.nativeEvent.isComposing) return;
										if (e.key === "Enter" && results[index]) go(results[index].page, results[index].id);
										else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
											e.preventDefault();
											pick((index + (e.key === "ArrowDown" ? 1 : -1) + results.length) % Math.max(1, results.length));
										}
									}}
								/>
								{q ? <Icon name="close" label={t("清空搜索")} click={() => query("")} /> : <kbd>Ctrl K</kbd>}
							</div>
							{mobile && searching && (
								<button className="mobileResults" onClick={() => menu(false)}>
									{t("查看结果")} · {results.length}
									<MIcon name="arrow_forward" />
								</button>
							)}
							<nav>
								{groups.map((g) => (
									<div key={g.section}>
										<div className="navtitle">{t(g.section)}</div>
										{g.rows.map((p) => (
											<button key={p.id} className={p.id === page && !searching ? "current" : ""} onClick={() => go(p.id)}>
												<MIcon name={p.icon} size={18} />
												<span>{t(p.title)}</span>
												{(dirtyPages.some((x) => x.id === p.id) || (p.id === "access" && (form || advanced))) && <i />}
											</button>
										))}
									</div>
								))}
							</nav>
							<button className={"draft " + (page === "drafts" ? "current" : "")} onClick={() => go("drafts")}>
								<MIcon name="edit_note" size={18} />
								<span>{t("草稿箱")}</span>
								<em>{count}</em>
							</button>
						</aside>
						{mobile && <button className="mobileback" aria-label={t("收起菜单")} onClick={() => menu(false)} />}
						<main>
							<header>
								<span className="hamb">
									<Icon name="menu" label={t("设置分类")} click={() => menu(true)} />
								</span>
								{searching ? (
									<>
										<Icon name="arrow_back" label={t("返回设置")} click={() => query("")} />
										{t("搜索设置")}
									</>
								) : sub ? (
									<>
										<Icon name="arrow_back" label={t("返回")} click={() => go("access")} />
										<button className="plain crumb" onClick={() => go("access")}>
											{t("模型接入")}
										</button>
										<MIcon name="chevron_right" />
										<b>{label}</b>
									</>
								) : meta ? (
									<>
										<span>{t(meta.section)}</span>
										<MIcon name="chevron_right" />
										<b>{t(meta.title)}</b>
									</>
								) : (
									<b>{t("草稿箱")}</b>
								)}
								<span className="grow" />
								<Icon
									name={dark ? "light_mode" : "dark_mode"}
									label={t(dark ? "切换浅色" : "切换深色")}
									click={() => {
										pref.change("theme", dark ? "light" : "dark");
										if (page !== "appearance") toast(t("主题预览，请在外观中保存。"));
									}}
								/>
								<span className="wideOnly">
									<Icon name={full ? "fullscreen_exit" : "fullscreen"} label={t(full ? "退出全屏" : "全屏")} click={() => expand(!full)} />
								</span>
								<i className="divider" />
								<Icon name="close" label={t("关闭设置")} click={() => leave()} />
							</header>
							<div className="scroll">
								<div className="content">
									{searching && (
										<>
											<Head title={t("搜索结果")} sub={results.length + " · " + t("选择结果直接定位到具体设置")} />
											<div className="box">
												{results.map((r, i) => (
													<button key={r.page + r.id} className={"resultrow " + (index === i ? "cur" : "")} onClick={() => go(r.page, r.id)}>
														<MIcon name={pages.find((p) => p.id === r.page)?.icon || "search"} />
														<div className="grow">
															<b>{t(r.title)}</b>
															<small>{t(pages.find((p) => p.id === r.page)?.title || "")}</small>
														</div>
														<MIcon name="chevron_right" />
													</button>
												))}
												{!results.length && <div className="empty">{t("未找到匹配的设置")}</div>}
											</div>
										</>
									)}
									<div hidden={page !== "access" || searching}>
										<ModelTab
											key={epoch}
											snapshot={snapshot}
											error={error}
											reload={() => reload((v) => v + 1)}
											draft={form}
											setDraft={pref.edit}
											view={view}
											show={show}
											dirty={advanced}
											mark={dirty}
										/>
									</div>
									{!searching &&
										(page === "archive" ? (
											<ArchiveTab key={target} />
										) : page === "updates" || page === "network" ? (
											<Runtime network={page === "network"} />
										) : page === "drafts" ? (
											<>
												<Head title={t("草稿箱")} sub={t("可跨页面继续编辑。密钥和授权状态不写入草稿。")} />
												{!count && <div className="empty">{t("没有未完成的修改")}</div>}
												{(form || advanced) && (
													<Section title={t("待完成的接入")}>
														{form && (
															<Row title={form.name || t("未命名中转")} desc={t("重新打开需补充凭据和自定义地址。")}>
																<Icon name="delete" label={t("删除草稿")} click={() => ask("form")} />
																<button className="btn" onClick={() => go("access", "connect")}>
																	{t("继续配置")}
																</button>
															</Row>
														)}
														{advanced && (
															<Row title={t("高级配置")} desc={t("仅保留在当前窗口，请先保存或放弃。")}>
																<Icon name="delete" label={t("放弃编辑")} click={() => ask("editor")} />
																<button className="btn" onClick={() => go("access", "edit")}>
																	{t("继续编辑")}
																</button>
															</Row>
														)}
													</Section>
												)}
												{dirtyPages.length > 0 && (
													<Section title={t("未应用的设置")}>
														{dirtyPages.map((p) => (
															<Row key={p.id} title={t(p.title)}>
																<button className="btn" onClick={() => go(p.id)}>
																	{t("继续编辑")}
																</button>
															</Row>
														))}
													</Section>
												)}
											</>
										) : page !== "access" ? (
											<Preferences page={page} snapshot={snapshot} />
										) : null)}
								</div>
							</div>
							{!searching && page !== "drafts" && pageDirty && (
								<footer>
									<span className="grow fine">
										<MIcon name="cloud_done" />
										{t(pref.volatile ? "临时草稿" : "未应用 · 草稿已保留")}
									</span>
									<button className="btn" onClick={() => pref.reset(page)}>
										{t("撤销本页")}
									</button>
									<button className="btn primary" onClick={() => pref.apply(page)}>
										{t("保存更改")}
									</button>
								</footer>
							)}
						</main>
					</div>
				</div>
				{notice && (
					<div className="toast" role="status">
						{notice}
					</div>
				)}
				{dialog === "leave" ? (
					<Confirm
						title={t("还有未完成的配置") + " · " + count}
						desc={t(advanced || pref.volatile ? "存在仅保留在当前窗口的修改，请先保存或放弃。" : "保留草稿不会应用修改。自定义地址、密钥和授权状态需要重新提供。")}
						cancel={cancel}
					>
						<button className="btn danger" onClick={() => ask("all")}>
							{t("放弃全部")}
						</button>
						<button className="btn" onClick={cancel}>
							{t("继续编辑")}
						</button>
						{!advanced && !pref.volatile && (
							<button className="btn primary" onClick={finish}>
								{t("保留草稿并关闭")}
							</button>
						)}
					</Confirm>
				) : (
					dialog && (
						<Confirm title={t(dialog === "all" ? "确定放弃全部修改？" : "删除草稿？")} desc={t("此操作不能撤销。")} cancel={cancel}>
							<button className="btn" onClick={cancel}>
								{t("取消")}
							</button>
							<button
								className="btn red"
								onClick={() => {
									ask("");
									if (dialog === "all") {
										pref.reset();
										discardEditor();
										finish();
									} else if (dialog === "form") pref.edit(null);
									else discardEditor();
								}}
							>
								{t("确认放弃")}
							</button>
						</Confirm>
					)
				)}
			</div>
		</Context.Provider>
	);
}
