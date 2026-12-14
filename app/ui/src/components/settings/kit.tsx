import { createContext, useContext, useEffect, useRef, type ReactNode } from "react";
import { useT } from "../../i18n";
import { MIcon } from "../MIcon";
import { Choice } from "../ui-shadcn/choice";
import { brands } from "./brands";
import type { Page } from "./pages";
import type { Values, Field } from "./policy";

export interface Center {
	go: (page: Page | "drafts", target?: string) => void;
	leave: (after?: () => void | Promise<boolean>) => void;
	toast: (s: string) => void;
	busy: boolean;
	lock: (v: boolean) => void;
	values: Values;
	change: (key: Field, value: string | number | boolean) => void;
	target: string;
}
export const Context = createContext<Center | null>(null);
export function useCenter() {
	const c = useContext(Context);
	if (!c) throw Error("Missing settings root");
	return c;
}
export function Logo({ name }: { name: string }) {
	return <span className={"logo " + (brands[name] ? "" : "custom")}>{brands[name] ? <img src={brands[name]} alt="" /> : <MIcon name={name} size={20} />}</span>;
}
export function Icon({ name, label, click }: { name: string; label: string; click: () => void }) {
	return (
		<button className="icon" title={label} aria-label={label} onClick={click}>
			<MIcon name={name} size={18} />
		</button>
	);
}
export function Head({ title, sub, children }: { title: string; sub: string; children?: ReactNode }) {
	return (
		<div className="head">
			<div className="grow">
				<h1>{title}</h1>
				<p>{sub}</p>
			</div>
			{children}
		</div>
	);
}
export function Section({ title, children, right, plain }: { title: ReactNode; children: ReactNode; right?: ReactNode; plain?: boolean }) {
	return (
		<section>
			<div className="sectionhead">
				<h3>{title}</h3>
				{right}
			</div>
			<div className={plain ? "" : "box"}>{children}</div>
		</section>
	);
}
export function Notice({ children, warn = false }: { children: ReactNode; warn?: boolean }) {
	return (
		<div className={"notice " + (warn ? "warn" : "")} role={warn ? "alert" : "note"}>
			<MIcon name={warn ? "warning" : "info"} size={18} />
			<div className="grow">{children}</div>
		</div>
	);
}
export function Row({ id, title, desc, children }: { id?: string; title: string; desc?: string; children?: ReactNode }) {
	const { target } = useCenter();
	return (
		<div data-setting={id} className={"row " + (target === id ? "hit" : "")}>
			<div className="grow">
				<b>{title}</b>
				{desc && <small>{desc}</small>}
			</div>
			{children}
		</div>
	);
}
export function Switch({ value, label, on, disabled }: { value: boolean; label: string; on: (v: boolean) => void; disabled?: boolean }) {
	return (
		<button role="switch" className="toggle" aria-label={label} aria-checked={value} disabled={disabled} onClick={() => on(!value)}>
			<i />
		</button>
	);
}
export function Seg({ items, value, on }: { items: string[]; value: string; on: (v: string) => void }) {
	const t = useT();
	return (
		<div className="seg">
			{items.map((s) => (
				<button key={s} aria-pressed={value === s} onClick={() => on(s)}>
					{t(s)}
				</button>
			))}
		</div>
	);
}
export function Pick({ label, items, value, on }: { label: string; items: { value: string; label: string }[]; value: string; on: (v: string) => void }) {
	return (
		<div className="pick workbench-scope">
			<Choice label={label} items={items} value={value} onChange={on} />
		</div>
	);
}
export function Dialog({ children, cancel, label }: { children: ReactNode; cancel: () => void; label: string }) {
	const ref = useRef<HTMLDialogElement>(null);
	useEffect(() => {
		const el = ref.current;
		if (el) {
			el.showModal();
			return () => el.close();
		}
	}, []);
	return (
		<dialog
			ref={ref}
			aria-label={label}
			onKeyDown={(e) => e.stopPropagation()}
			onCancel={(e) => {
				e.preventDefault();
				cancel();
			}}
		>
			{children}
		</dialog>
	);
}
export function Confirm({ title, desc, cancel, children }: { title: string; desc: string; cancel: () => void; children: ReactNode }) {
	return (
		<Dialog label={title} cancel={cancel}>
			<div className="modalbody">
				<h2>{title}</h2>
				<p>{desc}</p>
			</div>
			<div className="modalfoot">{children}</div>
		</Dialog>
	);
}
