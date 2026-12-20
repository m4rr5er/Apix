import { Fragment, useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { MIcon } from "../MIcon";
import "./controls.css";

export type SelectOption = {
	value: string;
	label: string;
	group?: string;
	disabled?: boolean;
	meta?: string;
	icon?: string;
};

type Placement = { left: number; width: number; maxHeight: number; top?: number; bottom?: number };

/** Restrained, accessible dropdown menu: crisp trigger, grouped list, keyboard support. */
export function SelectMenu({
	label,
	value,
	options,
	onChange,
	disabled = false,
	placeholder = "请选择",
	icon,
	compact = false,
	menuWidth,
	className = "",
}: {
	label: string;
	value: string;
	options: SelectOption[];
	onChange: (value: string) => void;
	disabled?: boolean;
	placeholder?: string;
	icon?: string;
	compact?: boolean;
	menuWidth?: number;
	className?: string;
}) {
	const id = useId();
	const trigger = useRef<HTMLButtonElement>(null);
	const menu = useRef<HTMLDivElement>(null);
	const [open, setOpen] = useState(false);
	const [active, setActive] = useState(0);
	const [place, setPlace] = useState<Placement>({ left: 0, width: 0, maxHeight: 260 });
	const selected = options.find((o) => o.value === value);
	const enabled = options.map((o, i) => (o.disabled ? -1 : i)).filter((i) => i >= 0);

	function openMenu() {
		const el = trigger.current;
		if (!el || disabled) return;
		const r = el.getBoundingClientRect();
		const minW = compact ? Math.max(196, menuWidth ?? 0) : (menuWidth ?? r.width);
		const width = Math.min(Math.max(r.width, minW), innerWidth - 16);
		const left = Math.min(Math.max(8, r.left), Math.max(8, innerWidth - width - 8));
		const below = innerHeight - r.bottom - 14;
		const above = r.top - 14;
		const upward = below < 220 && above > below;
		const maxHeight = Math.max(120, Math.min(320, upward ? above : below));
		setPlace(upward ? { left, width, maxHeight, bottom: innerHeight - r.top + 6 } : { left, width, maxHeight, top: r.bottom + 6 });
		const selectedIndex = options.findIndex((o) => o.value === value && !o.disabled);
		setActive(selectedIndex >= 0 ? selectedIndex : (enabled[0] ?? 0));
		setOpen(true);
	}

	function close() {
		const node = menu.current;
		if (node?.matches(":popover-open")) node.hidePopover();
		setOpen(false);
	}

	function choose(opt: SelectOption) {
		if (opt.disabled) return;
		const reset = opt.value !== value;
		close();
		if (reset) onChange(opt.value);
		trigger.current?.focus();
	}

	function move(delta: number) {
		if (!enabled.length) return;
		const pos = enabled.indexOf(active);
		const next = enabled[(pos + delta + enabled.length) % enabled.length];
		setActive(next);
	}

	useLayoutEffect(() => {
		if (!open) return;
		const node = menu.current;
		if (!node) return;
		if (!node.matches(":popover-open")) node.showPopover();
		return () => {
			if (node.matches(":popover-open")) node.hidePopover();
		};
	}, [open]);

	useEffect(() => {
		if (!open) return;
		const down = (e: PointerEvent) => {
			const target = e.target as Node | null;
			if (target && (trigger.current?.contains(target) || menu.current?.contains(target))) return;
			const backdrop = target instanceof Element && target.matches("dialog[open]");
			close();
			// First outside click dismisses the menu only, never the dialog behind it.
			if (backdrop) {
				const swallow = (ev: Event) => {
					ev.preventDefault();
					ev.stopPropagation();
				};
				document.addEventListener("click", swallow, true);
				window.setTimeout(() => document.removeEventListener("click", swallow, true), 400);
			}
		};
		const onScroll = (e: Event) => {
			const target = e.target;
			if (target instanceof Node && menu.current?.contains(target)) return;
			close();
		};
		const onResize = () => close();
		document.addEventListener("pointerdown", down, true);
		window.addEventListener("scroll", onScroll, true);
		window.addEventListener("resize", onResize);
		return () => {
			document.removeEventListener("pointerdown", down, true);
			window.removeEventListener("scroll", onScroll, true);
			window.removeEventListener("resize", onResize);
		};
		// Rebinding only while open is sufficient; close reads the current menu node.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [open]);

	function onKeyDown(e: React.KeyboardEvent<HTMLButtonElement>) {
		if (disabled) return;
		if (!open) {
			if (e.key === "ArrowDown" || e.key === "ArrowUp" || e.key === "Enter" || e.key === " ") {
				e.preventDefault();
				openMenu();
			}
			return;
		}
		if (e.key === "Escape") {
			e.preventDefault();
			close();
			return;
		}
		if (e.key === "Tab") {
			close();
			return;
		}
		if (e.key === "ArrowDown") {
			e.preventDefault();
			move(1);
		} else if (e.key === "ArrowUp") {
			e.preventDefault();
			move(-1);
		} else if (e.key === "Home") {
			e.preventDefault();
			if (enabled.length) setActive(enabled[0]);
		} else if (e.key === "End") {
			e.preventDefault();
			if (enabled.length) setActive(enabled[enabled.length - 1]);
		} else if (e.key === "Enter" || e.key === " ") {
			e.preventDefault();
			const opt = options[active];
			if (opt && !opt.disabled) choose(opt);
		}
	}

	const menuStyle: CSSProperties = {
		left: place.left,
		width: place.width,
		maxHeight: place.maxHeight,
		...(place.top !== undefined ? { top: place.top } : { bottom: place.bottom ?? 0 }),
	};

	return (
		<div className={`sm${compact ? " is-compact" : ""}${open ? " is-open" : ""}${className ? " " + className : ""}`}>
			<button
				ref={trigger}
				type="button"
				className="sm-trigger"
				aria-label={label}
				title={label}
				aria-haspopup="listbox"
				aria-expanded={open}
				aria-controls={open ? id : undefined}
				aria-activedescendant={open ? `${id}-opt-${active}` : undefined}
				disabled={disabled}
				onClick={() => (open ? close() : openMenu())}
				onKeyDown={onKeyDown}
			>
				{icon && (
					<span className="sm-icon" aria-hidden="true">
						<MIcon name={icon} size={16} />
					</span>
				)}
				<span className={`sm-value${selected ? "" : " is-placeholder"}`}>{selected ? selected.label : placeholder}</span>
				<span className="sm-chevron" aria-hidden="true">
					<MIcon name="expand_more" size={17} />
				</span>
			</button>
			{open && (
				<div ref={menu} popover="manual" id={id} role="listbox" aria-label={label} className="sm-menu" style={menuStyle}>
					{options.map((opt, i) => {
						const header = opt.group && opt.group !== options[i - 1]?.group;
						return (
							<Fragment key={opt.value + ":" + i}>
								{header && <div className="sm-group">{opt.group}</div>}
								<button
									type="button"
									role="option"
									id={`${id}-opt-${i}`}
									tabIndex={-1}
									aria-selected={opt.value === value}
									aria-disabled={opt.disabled || undefined}
									disabled={opt.disabled}
									className={`sm-option${i === active ? " is-active" : ""}${opt.value === value ? " is-selected" : ""}`}
									onPointerEnter={() => !opt.disabled && setActive(i)}
									onPointerDown={(e) => e.preventDefault()}
									onClick={() => choose(opt)}
								>
									{opt.icon && (
										<span className="sm-option-icon" aria-hidden="true">
											<MIcon name={opt.icon} size={15} />
										</span>
									)}
									<span className="sm-option-label">{opt.label}</span>
									{opt.meta && <span className="sm-option-meta">{opt.meta}</span>}
									{opt.value === value && (
										<span className="sm-check" aria-hidden="true">
											<MIcon name="check" size={14} />
										</span>
									)}
								</button>
							</Fragment>
						);
					})}
				</div>
			)}
		</div>
	);
}
