import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useT } from "../i18n";
import { Input } from "../components/ui-shadcn/input";
import { symbols } from "./icons";

export const btn =
	"inline-flex items-center justify-center gap-2 rounded-md h-8 px-2.5 text-control whitespace-nowrap hover:bg-muted disabled:opacity-40 disabled:cursor-default focus-visible:outline-mark";
export const square = btn + " w-8 shrink-0 !px-0";
export const primary = btn + " !bg-[var(--note-action)] !text-[var(--note-action-ink)] !px-4 !h-9 hover:opacity-90";
export const row = btn + " w-full !justify-start !h-9 !gap-3 text-body";
export const field = "w-full min-w-0 rounded-md border border-solid border-edge bg-paper px-3 py-2 text-body outline-none focus:border-mark";
export function Icon({ name, size = 17 }: { name: string; size?: number }) {
	const Glyph = symbols[name];
	return Glyph ? <Glyph aria-hidden size={size} strokeWidth={1.8} className="shrink-0" /> : null;
}
export function Btn({
	icon,
	label,
	click,
	children,
	active = false,
	disabled = false,
}: {
	icon?: string;
	label: string;
	click: (el: HTMLButtonElement) => void;
	children?: ReactNode;
	active?: boolean;
	disabled?: boolean;
}) {
	return (
		<button
			type="button"
			className={`${children ? btn : square} ${active ? "bg-selected text-[var(--note-link)]" : ""}`}
			disabled={disabled}
			aria-label={label}
			data-tip={label}
			onClick={(e) => click(e.currentTarget)}
		>
			{icon && <Icon name={icon} />}
			{children}
		</button>
	);
}

export function Modal({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
	const ref = useRef<HTMLDialogElement>(null),
		t = useT();
	useEffect(() => {
		const d = ref.current!;
		d.showModal();
		d.querySelector("input")?.select();
		return () => d.close();
	}, []);
	return (
		<dialog
			className="m-auto max-h-[85vh] w-[500px] max-w-[92vw] overflow-y-auto rounded-xl border border-solid border-edge bg-pop p-6 text-ink shadow-xl backdrop:bg-black/30"
			aria-label={title}
			ref={ref}
			onCancel={(e) => {
				e.preventDefault();
				close();
			}}
			onClick={(e) => {
				if (e.target === ref.current) {
					const r = e.currentTarget.getBoundingClientRect();
					if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) close();
				}
			}}
		>
			<div className="mb-4 flex items-center justify-between gap-2">
				<h2 className="truncate text-lg font-semibold">{title}</h2>
				<Btn label={t("关闭")} icon="close" click={close} />
			</div>
			{children}
		</dialog>
	);
}
export function Prompt({
	title,
	value = "",
	info,
	accept,
	close,
	remove,
}: {
	title: string;
	value?: string;
	info?: string;
	accept: (s: string) => void;
	close: () => void;
	remove?: () => void;
}) {
	const [text, set] = useState(value);
	const t = useT();
	return (
		<Modal title={title} close={close}>
			<form
				onSubmit={(e) => {
					e.preventDefault();
					if (text.trim() || info) accept(text.trim());
				}}
			>
				{info ? (
					<p className="text-secondary break-words">{info}</p>
				) : (
					<Input className={field} aria-label={title} value={text} onChange={(e) => set(e.target.value)} maxLength={remove ? 2048 : 140} required />
				)}
				<div className="mt-5 flex justify-end gap-2">
					{remove && (
						<button type="button" className={btn} onClick={remove}>
							{t("移除链接")}
						</button>
					)}
					<button className={btn} type="button" onClick={close}>
						{t("取消")}
					</button>
					<button className={info ? btn + " !bg-danger text-paper" : primary}>{t("确定")}</button>
				</div>
			</form>
		</Modal>
	);
}
export type Anchor = Pick<DOMRect, "left" | "top" | "bottom" | "right">;
export type Option = { icon: string; label: string; run: () => void; hint?: string; color?: string };
export type MenuSpec = { anchor: Anchor; options: Option[]; index?: number };
/** Preserve editor selection while formatting with the mouse. */
export function Menu({ spec, close }: { spec: MenuSpec; close: () => void }) {
	const ref = useRef<HTMLDivElement>(null);
	const { anchor: r, options, index } = spec;
	useLayoutEffect(() => {
		const m = ref.current!;
		const w = m.offsetWidth,
			h = m.offsetHeight;
		m.style.left = Math.max(8, Math.min(innerWidth - w - 8, r.left)) + "px";
		m.style.top = Math.max(8, Math.min(innerHeight - h - 8, r.bottom + h + 8 < innerHeight ? r.bottom + 5 : r.top - h - 5)) + "px";
	}, [r]);
	useEffect(() => {
		ref.current?.querySelector("[aria-current=true]")?.scrollIntoView({ block: "nearest" });
	}, [index]);
	useEffect(() => {
		const outside = (e: Event) => {
			if (!ref.current?.contains(e.target as Node)) close();
		};
		const key = (e: KeyboardEvent) => {
			if (e.key === "Escape") close();
		};
		window.addEventListener("pointerdown", outside, true);
		window.addEventListener("resize", outside);
		window.addEventListener("keydown", key);
		return () => {
			window.removeEventListener("pointerdown", outside, true);
			window.removeEventListener("resize", outside);
			window.removeEventListener("keydown", key);
		};
	}, [close]);
	return (
		<div
			role="menu"
			className="fixed z-[70] max-h-[70vh] min-w-[208px] overflow-auto rounded-lg border border-solid border-edge bg-pop p-1.5 shadow-lg"
			ref={ref}
			onMouseDown={(e) => e.preventDefault()}
		>
			{options.map((o, i) => (
				<button
					key={o.label}
					role="menuitem"
					aria-current={i === index}
					className={row + (i === index ? " bg-selected text-[var(--note-link)]" : "")}
					onClick={() => {
						close();
						o.run();
					}}
				>
					{o.color ? <span style={{ background: o.color }} className="size-4 rounded" /> : <Icon name={o.icon} />}
					{o.label}
					{o.hint && <kbd className="ml-auto text-caption text-dim">{o.hint}</kbd>}
				</button>
			))}
		</div>
	);
}
