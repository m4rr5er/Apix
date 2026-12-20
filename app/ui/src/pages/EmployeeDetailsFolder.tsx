import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import type { Employee } from "../company";
import { ct } from "../companyCopy";
import { Avatar } from "../components/RoomPortrait";
import { MIcon } from "../components/MIcon";
import { isLeader } from "./staffPolicy";
import "./EmployeeDetailsFolder.css";

type TabId = "profile" | "prompt" | "skills" | "models";
const PAGE_GAP = 24;

function PageBar({ pages, page, onPage }: { pages: number; page: number; onPage: (page: number) => void }) {
	if (pages <= 1) return null;
	const nums: Array<number | null> = [];
	if (pages <= 7) {
		for (let i = 0; i < pages; i++) nums.push(i);
	} else {
		nums.push(0);
		if (page > 2) nums.push(null);
		for (let i = Math.max(1, page - 1); i <= Math.min(pages - 2, page + 1); i++) nums.push(i);
		if (page < pages - 3) nums.push(null);
		nums.push(pages - 1);
	}
	const status = ct("第 {n} 页，共 {m} 页").replace("{n}", String(page + 1)).replace("{m}", String(pages));
	return (
		<div className="file-pager-bar">
			<button type="button" className="file-page-arrow" disabled={page === 0} aria-label={ct("上一页")} title={ct("上一页")} onClick={() => onPage(page - 1)}>
				<MIcon name="arrow_back" size={14} />
			</button>
			<div className="file-page-nums" aria-label={ct("分页")}>
				{nums.map((n, i) =>
					n === null ? (
						<span key={"gap:" + i} className="file-page-gap" aria-hidden="true">…</span>
					) : (
						<button
							key={n}
							type="button"
							className={`file-page-num${page === n ? " is-on" : ""}`}
							aria-current={page === n ? "page" : undefined}
							aria-label={`${ct("页码")} ${n + 1}`}
							onClick={() => onPage(n)}
						>
							{n + 1}
						</button>
					),
				)}
			</div>
			<span className="file-page-status">{status}</span>
			<button type="button" className="file-page-arrow" disabled={page === pages - 1} aria-label={ct("下一页")} title={ct("下一页")} onClick={() => onPage(page + 1)}>
				<MIcon name="arrow_forward" size={14} />
			</button>
		</div>
	);
}

/** Flow long text into fixed-height columns so each page fits without vertical scrolling. */
function PagedText({ text }: { text: string }) {
	const clip = useRef<HTMLDivElement>(null);
	const flow = useRef<HTMLDivElement>(null);
	const [dims, setDims] = useState({ w: 0, h: 0 });
	const [pages, setPages] = useState(1);
	const [page, setPage] = useState(0);

	useLayoutEffect(() => {
		const el = clip.current;
		if (!el) return;
		const measure = () => {
			const w = Math.round(el.clientWidth);
			const h = Math.round(el.clientHeight);
			setDims((prev) => (prev.w === w && prev.h === h ? prev : { w, h }));
		};
		measure();
		const ro = new ResizeObserver(measure);
		ro.observe(el);
		return () => ro.disconnect();
	}, []);

	useLayoutEffect(() => {
		setPage(0);
	}, [text]);

	useLayoutEffect(() => {
		if (!dims.w || !dims.h) {
			setPages(1);
			return;
		}
		const el = flow.current;
		if (!el) {
			setPages(1);
			return;
		}
		const count = Math.max(1, Math.round((el.scrollWidth + PAGE_GAP) / (dims.w + PAGE_GAP)));
		setPages(count);
		setPage((p) => Math.min(p, count - 1));
	}, [text, dims]);

	const flowStyle: CSSProperties = dims.w
		? {
				width: dims.w,
				height: dims.h,
				columnWidth: dims.w,
				columnGap: PAGE_GAP,
				columnFill: "auto",
				transform: `translate3d(${-page * (dims.w + PAGE_GAP)}px, 0, 0)`,
			}
		: {};
	const pageCount = text.trim() ? pages : 1;
	return (
		<div className="file-paged">
			<div className="file-pager-clip" ref={clip}>
				{text.trim() ? (
					<div className="file-pager-flow" ref={flow} style={flowStyle}>
						<p className="file-prompt-text">{text}</p>
					</div>
				) : (
					<div className="file-empty-copy">—</div>
				)}
			</div>
			<PageBar pages={pageCount} page={Math.min(page, pageCount - 1)} onPage={setPage} />
		</div>
	);
}

function PagedSkills({ skills }: { skills: string[] }) {
	const per = 18;
	const [page, setPage] = useState(0);
	const pages = Math.max(1, Math.ceil(skills.length / per));
	const show = skills.slice(page * per, page * per + per);
	return (
		<div className="file-paged">
			<div className="file-pager-clip file-skills-wrap">
				{show.length ? (
					<div className="file-chips">
						{show.map((s) => (
							<span key={s}>{s}</span>
						))}
					</div>
				) : (
					<div className="file-empty-copy">{ct("暂无技能")}</div>
				)}
			</div>
			<PageBar pages={pages} page={Math.min(page, pages - 1)} onPage={setPage} />
		</div>
	);
}

function PagedModels({ models, leader }: { models: string[]; leader: boolean }) {
	const per = 6;
	const [page, setPage] = useState(0);
	const pages = Math.max(1, Math.ceil(models.length / per));
	const show = models.slice(page * per, page * per + per);
	if (!models.length) return <div className="file-empty-copy">{ct(leader ? "请选择规划模型" : "跟随默认模型")}</div>;
	return (
		<div className="file-paged">
			<div className="file-pager-clip file-models-wrap">
				<ol className="file-models" start={page * per + 1}>
					{show.map((key, i) => {
						const slash = key.indexOf("/");
						return (
							<li key={key}>
								<span className="file-model-index">{String(page * per + i + 1).padStart(2, "0")}</span>
								<span className="file-model-copy">
									<b>{slash >= 0 ? key.slice(slash + 1) : key}</b>
									{slash >= 0 && <small>{key.slice(0, slash)}</small>}
								</span>
							</li>
						);
					})}
				</ol>
			</div>
			<PageBar pages={pages} page={Math.min(page, pages - 1)} onPage={setPage} />
		</div>
	);
}

/**
 * Employee details as an opened confidential folder, faithful to Adi's folder find:
 * the blue folder starts closed, tips open around its left spine, then the paper dossier
 * slides out to the right. Content is split into subpages and long text is paged, so
 * the dossier never needs a vertical scrollbar.
 */
export function EmployeeDetailsFolder({ p, close }: { p: Employee; close: () => void }) {
	const ref = useRef<HTMLDialogElement>(null);
	const timer = useRef<number | null>(null);
	const [closing, setClosing] = useState(false);
	const [tab, setTab] = useState<TabId>("profile");

	useEffect(() => {
		const dialog = ref.current;
		if (!dialog) return;
		if (!dialog.open) dialog.showModal();
		return () => {
			if (timer.current !== null) window.clearTimeout(timer.current);
			if (dialog.open) dialog.close();
		};
	}, []);

	function dismiss() {
		if (closing) return;
		const reduced = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
		if (reduced) {
			close();
			return;
		}
		setClosing(true);
		timer.current = window.setTimeout(() => {
			timer.current = null;
			ref.current?.close();
			close();
		}, 305);
	}

	const tabs: Array<{ id: TabId; label: string; icon: string }> = [
		{ id: "profile", label: ct("基本信息"), icon: "person_outline" },
		{ id: "prompt", label: ct("人格提示词"), icon: "psychology" },
		{ id: "skills", label: "Skills", icon: "extension" },
		{ id: "models", label: ct("模型链"), icon: "model" },
	];
	const models = [...new Set(p.model_chain)];

	return createPortal(
		<dialog
			ref={ref}
			className="file-dialog"
			aria-label={ct("员工详情")}
			onCancel={(e) => {
				e.preventDefault();
				dismiss();
			}}
			onClick={(e) => {
				if (e.target === ref.current) dismiss();
			}}
		>
			<div className={`file-stage${closing ? " is-closing" : ""}`}>
				<div className="file-window">
					<article className="file-folder">
						<aside className="file-cover" aria-hidden="true">
							<span className="file-mark"><i /><i /><i /><i /></span>
							<span className="file-cover-foot">
								<b>CONFIDENTIAL FILES</b>
								<small>Internal use only</small>
							</span>
						</aside>
						<section className="file-paper">
							<header className="file-head">
								<div className="file-head-main">
									<span className="file-kicker">{ct("员工详情")} · CONFIDENTIAL</span>
									<div className="file-title-row">
										<Avatar avatar={p.avatar} name={ct(p.name)} size="s32" />
										<div className="file-title-copy">
											<h2>{ct(p.name)}</h2>
											<p>{p.staff_kind === "project-leader" ? `${ct("专用项目 Leader")} · ${ct(p.role)}` : ct(p.role)}</p>
										</div>
									</div>
								</div>
								<button type="button" className="file-close" aria-label={ct("关闭")} title={ct("关闭")} onClick={dismiss}>
									<MIcon name="close" size={18} />
								</button>
							</header>
							<nav className="file-tabs" aria-label={ct("员工详情")}>
								{tabs.map((t) => (
									<button
										key={t.id}
										type="button"
										className={`file-tab${tab === t.id ? " is-on" : ""}`}
										aria-selected={tab === t.id}
										onClick={() => setTab(t.id)}
									>
										<MIcon name={t.icon} size={15} />
										{t.label}
									</button>
								))}
							</nav>
							<div className="file-body">
								<div className="file-tab-panel" key={tab} role="tabpanel">
									{tab === "profile" ? (
										<>
											<div className="file-grid">
												<div className="file-field">
													<label>{ct("姓名")}</label>
													<p>{ct(p.name) || "—"}</p>
												</div>
												<div className="file-field">
													<label>{ct("岗位")}</label>
													<p>{ct(p.role) || "—"}</p>
												</div>
											</div>
											<section className="file-section file-grow">
												<h3>{ct("岗位职责")}</h3>
												<PagedText text={p.purpose || "—"} />
											</section>
										</>
									) : tab === "prompt" ? (
										<PagedText text={p.system_prompt} />
									) : tab === "skills" ? (
										<PagedSkills skills={p.skills} />
									) : (
										<PagedModels models={models} leader={isLeader(p)} />
									)}
								</div>
							</div>
							<span className="file-warning" aria-hidden="true">DO NOT OPEN</span>
							<footer className="file-foot">
								<span><MIcon name="shield" size={14} />{ct("仅保存在本机，仅你可见")}</span>
								<button type="button" className="file-done" onClick={dismiss}>{ct("关闭")}</button>
							</footer>
						</section>
					</article>
				</div>
			</div>
		</dialog>,
		document.body,
	);
}
