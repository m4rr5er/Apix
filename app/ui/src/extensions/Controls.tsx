import { useEffect, useRef, useState, type ReactNode, type ButtonHTMLAttributes } from "react";
import { Check, ChevronDown, Grid2X2, List, Search, X, Filter, ArrowDownUp, Info, RefreshCw, type LucideIcon } from "lucide-react";
import { useT } from "../i18n";
import { Input } from "../components/ui-shadcn/input";
import { brands } from "./brands";
export const row = "flex min-w-0 items-center gap-2";
export const field = "w-full min-w-0 rounded-md border border-solid border-edge bg-paper px-3 py-2 text-control text-ink outline-none focus:border-mark";
export const title = "text-body font-semibold text-ink";
export const small = "text-caption text-dim";
export const desc = "text-control leading-6 text-secondary break-words";
export const box = "rounded-xl border border-solid border-edge bg-[var(--ex-paper)]";
export const grid = "grid grid-cols-[repeat(auto-fit,minmax(min(100%,302px),1fr))] gap-4";
export const item = "flex min-w-0 items-center gap-3 border-0 border-b border-solid border-edge px-1 py-3";
export const code = "whitespace-pre-wrap break-all rounded-lg border border-solid border-edge bg-rail p-4 font-mono text-caption leading-5 text-secondary";
export const textButton = "inline-flex min-w-0 cursor-pointer items-center gap-2 rounded-md text-control text-secondary hover:text-ink";
export function B({
	icon: Glyph,
	kind = "ghost",
	children,
	label,
	className = "",
	...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { icon?: LucideIcon; label?: string; kind?: "ghost" | "outline" | "primary" | "red" | "active" }) {
	const look = {
		primary: "bg-accent text-inverse hover:opacity-85",
		outline: "bg-[var(--ex-paper)] border border-solid border-edge hover:bg-[var(--ex-hover)]",
		ghost: "hover:bg-[var(--ex-hover)]",
		active: "bg-muted font-semibold",
		red: "bg-danger text-paper",
	};
	return (
		<button
			type="button"
			data-tip={label}
			aria-label={label}
			className={`inline-flex shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-md text-control transition-colors disabled:cursor-default disabled:opacity-45 ${look[kind]} ${children ? "px-3" : "w-8"} ${kind === "ghost" || kind === "active" ? "h-8" : "h-9"} ${className}`}
			{...props}
		>
			{Glyph && <Glyph size={16} />}
			{children}
		</button>
	);
}
export function Logo({ glyph: Glyph, tone, brand }: { glyph: LucideIcon; tone: string; brand?: string }) {
	const d = brand && brands[brand];
	return (
		<span
			className="grid size-11 shrink-0 place-items-center rounded-xl"
			style={{ color: `var(--ex-${tone})`, background: `color-mix(in srgb,var(--ex-${tone}) 13%,var(--ex-paper))` }}
		>
			{d ? (
				<svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor">
					<path d={d} />
				</svg>
			) : (
				<Glyph size={23} />
			)}
		</span>
	);
}
export function Toggle({ value, label, change, disabled }: { value: boolean; label: string; change: () => void; disabled?: boolean }) {
	return (
		<button
			className={
				"relative h-5 w-[34px] shrink-0 rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-50 " +
				(value ? "bg-accent" : "bg-[var(--line-strong)]")
			}
			role="switch"
			aria-label={label}
			aria-checked={value}
			disabled={disabled}
			data-tip={label}
			onClick={(e) => {
				e.stopPropagation();
				change();
			}}
		>
			<span
				className="absolute left-[3px] top-[3px] size-3.5 rounded-full bg-paper transition-transform"
				style={{ transform: value ? "translateX(14px)" : "none" }}
			/>
		</button>
	);
}
export function Status({ text, bad, ok }: { text: string; bad?: boolean; ok?: boolean }) {
	return (
		<span className={row + " whitespace-nowrap text-caption " + (ok ? "text-[var(--ok)]" : bad ? "text-danger" : "text-dim")}>
			<i className="size-1.5 rounded-full bg-current" />
			{text}
		</span>
	);
}
export function Note({ children, bad = false }: { children: ReactNode; bad?: boolean }) {
	return (
		<div className={`flex items-start gap-2 rounded-md bg-rail p-3 text-caption leading-5 [overflow-wrap:anywhere] ${bad ? "text-danger" : "text-secondary"}`}>
			<Info size={16} className="mt-0.5 shrink-0" />
			<div>{children}</div>
		</div>
	);
}
export function Field({
	name,
	value,
	set,
	multi,
	placeholder,
	disabled,
}: {
	name: string;
	value: string;
	set: (s: string) => void;
	multi?: boolean;
	placeholder?: string;
	disabled?: boolean;
}) {
	const props = { value, placeholder, disabled, onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => set(e.target.value) };
	return (
		<label className="grid min-w-0 gap-1.5 text-control font-medium">
			{name}
			{multi ? <textarea {...props} rows={7} className={field + " resize-y font-mono leading-6"} /> : <Input {...props} className={field} />}
		</label>
	);
}
export function Tabs({ items, index, on }: { items: string[]; index: number; on: (i: number) => void }) {
	return (
		<div className={row + " border-0 border-b border-solid border-edge"}>
			{items.map((s, i) => (
				<button
					key={i}
					className={"mr-3 h-11 border-0 border-b-2 border-solid text-control " + (index === i ? "border-ink font-semibold" : "border-transparent text-dim")}
					onClick={() => on(i)}
				>
					{s}
				</button>
			))}
		</div>
	);
}
export function CheckRow({
	on,
	label,
	change,
	disabled,
	children,
}: {
	on: boolean;
	label: string;
	change: () => void;
	disabled?: boolean;
	children?: ReactNode;
}) {
	return (
		<button
			type="button"
			role="checkbox"
			aria-checked={on}
			disabled={disabled}
			onClick={change}
			className={row + " w-full rounded-md px-2 py-2.5 text-left hover:bg-[var(--ex-hover)] disabled:opacity-50"}
		>
			<span className={"grid size-4 shrink-0 place-items-center rounded border border-solid border-edge " + (on ? "bg-accent text-inverse" : "")}>
				{on && <Check size={13} />}
			</span>
			<span className="flex-1 break-all text-control">{label}</span>
			{children}
		</button>
	);
}
export type ModalProps = {
	heading: string;
	close: () => void;
	children: ReactNode;
	save?: () => Promise<void>;
	yes?: string;
	red?: boolean;
	off?: boolean;
	drawer?: boolean;
	lead?: ReactNode;
	back?: () => void;
};
/** Close only on successful writes. Native dialogs isolate nested forms and keyboard focus. */
export function Dialog({ heading, close, children, save, yes, red, off, drawer, lead, back }: ModalProps) {
	const t = useT(),
		d = useRef<HTMLDialogElement>(null),
		[error, fail] = useState(""),
		[busy, set] = useState(false);
	useEffect(() => {
		const el = d.current!;
		el.showModal();
		return () => el.close();
	}, []);
	async function run() {
		if (!save || busy || off) return;
		set(true);
		fail("");
		try {
			await save();
			close();
		} catch (e) {
			fail(String(e));
			set(false);
		}
	}
	return (
		<dialog
			aria-label={heading}
			ref={d}
			className={
				"fixed max-h-none max-w-[95vw] border-0 bg-paper p-0 text-ink shadow-xl backdrop:bg-black/25 " +
				(drawer ? "inset-y-0 left-auto right-0 m-0 h-dvh w-[446px] motion-safe:animate-[ex-enter_180ms_ease-out]" : "m-auto w-[512px] rounded-2xl")
			}
			onCancel={(e) => {
				e.preventDefault();
				if (!busy) close();
			}}
			onClick={(e) => {
				if (e.target === d.current && !busy) {
					const r = e.currentTarget.getBoundingClientRect();
					if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) close();
				}
			}}
		>
			<div className={"flex flex-col " + (drawer ? "h-full" : "max-h-[90dvh]")}>
				<header className={row + " shrink-0 px-6 py-5"}>
					<h2 className="min-w-0 flex-1 break-words text-lg font-semibold">{heading}</h2>
					<B icon={X} label={t("关闭")} disabled={busy} onClick={close} />
				</header>
				<div className="flex min-h-0 flex-col gap-4 overflow-auto px-6 pb-6 [&>*]:shrink-0">
					{lead}
					{children}
				</div>
				{error && (
					<div role="alert" className="mx-6 mb-3 shrink-0">
						<Note bad>{error}</Note>
					</div>
				)}
				{save && (
					<footer className={row + " mt-auto shrink-0 justify-end border-0 border-t border-solid border-edge px-6 py-4"}>
						<B kind="outline" disabled={busy} onClick={back ?? close}>
							{t(back ? "上一步" : "取消")}
						</B>
						<B kind={red ? "red" : "primary"} onClick={() => void run()} disabled={busy || off}>
							{busy ? t("保存中…") : yes || t("保存")}
						</B>
					</footer>
				)}
			</div>
		</dialog>
	);
}
export function SelectButton({
	items,
	value,
	set,
	label,
	icon: Icon = ChevronDown,
}: {
	items: string[];
	value: string;
	set: (v: string) => void;
	label?: string;
	icon?: LucideIcon;
}) {
	const t = useT(),
		[open, toggle] = useState(false),
		ref = useRef<HTMLDivElement>(null);
	useEffect(() => {
		if (!open) return;
		const cancel = (e: PointerEvent) => {
			if (!ref.current?.contains(e.target as Node)) toggle(false);
		};
		function key(e: KeyboardEvent) {
			if (e.key === "Escape") {
				e.preventDefault();
				toggle(false);
			}
		}
		window.addEventListener("pointerdown", cancel, true);
		window.addEventListener("keydown", key, true);
		return () => {
			window.removeEventListener("pointerdown", cancel, true);
			window.removeEventListener("keydown", key, true);
		};
	}, [open]);
	return (
		<div className="relative" ref={ref}>
			<B icon={Icon} kind="outline" label={label || t(value)} onClick={() => toggle(!open)}>
				{label ? null : t(value)}
			</B>
			{open && (
				<div className="absolute right-0 top-full z-30 mt-1 grid min-w-40 rounded-lg border border-solid border-edge bg-pop p-1 shadow-lg">
					{items.map((v) => (
						<B
							key={v}
							kind={v === value ? "active" : "ghost"}
							onClick={() => {
								toggle(false);
								set(v);
							}}
						>
							{t(v)}
						</B>
					))}
				</div>
			)}
		</div>
	);
}
export function useFilter() {
	const [query, search] = useState(""),
		[filter, select] = useState(0),
		[cat, category] = useState("全部分类"),
		[sort, order] = useState("默认排序"),
		[list, view] = useState(() => localStorage.getItem("apix.ext.view") === "list");
	return {
		query,
		search,
		filter,
		select,
		cat,
		category,
		sort,
		order,
		list,
		view: (v: boolean) => {
			localStorage.setItem("apix.ext.view", v ? "list" : "grid");
			view(v);
		},
		clear: () => {
			search("");
			select(0);
			category("全部分类");
		},
	};
}
export function FilterBar({
	f,
	filters,
	categories,
	placeholder,
	sorts,
}: {
	f: ReturnType<typeof useFilter>;
	filters: [string, number][];
	categories?: string[];
	placeholder: string;
	sorts: string[];
}) {
	const t = useT(),
		ref = useRef<HTMLInputElement>(null);
	useEffect(() => {
		const key = (e: KeyboardEvent) => {
			if (e.key === "/" && !document.querySelector("dialog[open]") && !(e.target instanceof HTMLInputElement) && !(e.target instanceof HTMLTextAreaElement)) {
				e.preventDefault();
				ref.current?.focus();
			}
		};
		window.addEventListener("keydown", key);
		return () => window.removeEventListener("keydown", key);
	}, []);
	return (
		<div className={row + " flex-wrap justify-between py-4"}>
			<div className="flex flex-wrap items-center gap-0.5">
				{filters.map(([s, n], i) => (
					<button
						key={s}
						className={
							"flex h-8 items-center gap-1.5 rounded-md px-2.5 text-control hover:bg-[var(--ex-hover)] " +
							(i === f.filter ? "bg-[var(--ex-input)] font-semibold" : "text-secondary")
						}
						onClick={() => f.select(i)}
					>
						{t(s)}
						<small className="text-[11px] font-normal text-dim">{n}</small>
					</button>
				))}
			</div>
			<div className={row}>
				<label className={row + " h-9 w-[clamp(184px,17vw,254px)] rounded-md bg-[var(--ex-input)] px-2.5 text-dim focus-within:outline focus-within:outline-1"}>
					<Search size={16} />
					<Input
						type="search"
						ref={ref}
						placeholder={t(placeholder)}
						className="min-w-0 flex-1 border-0 bg-transparent p-0 text-control text-ink"
						value={f.query}
						onChange={(e) => f.search(e.target.value)}
					/>
					{!f.query && <kbd className="rounded bg-paper px-1.5 text-caption">/</kbd>}
				</label>
				{categories && (
					<SelectButton
						items={["全部分类", ...categories]}
						value={f.cat}
						set={f.category}
						label={f.cat === "全部分类" ? t("筛选分类") : undefined}
						icon={Filter}
					/>
				)}
				<SelectButton items={["默认排序", "名称 A–Z", ...sorts]} value={f.sort} set={f.order} icon={ArrowDownUp} label={t(f.sort)} />
				{categories && (
					<div className="flex rounded-md bg-[var(--ex-input)] p-0.5">
						{[Grid2X2, List].map((i, k) => (
							<B
								key={k}
								icon={i}
								label={t(k ? "列表视图" : "网格视图")}
								className={Number(f.list) === k ? "bg-paper shadow-sm" : "text-dim"}
								onClick={() => f.view(Boolean(k))}
							/>
						))}
					</div>
				)}
			</div>
		</div>
	);
}
export function Empty({ clear }: { clear: () => void }) {
	const t = useT();
	return (
		<div className="grid justify-items-center gap-4 py-20 text-dim">
			<Search size={28} />
			{t("没有匹配的结果")}
			<B icon={RefreshCw} kind="outline" onClick={clear}>
				{t("清空筛选")}
			</B>
		</div>
	);
}
