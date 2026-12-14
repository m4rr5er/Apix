import { useId, useRef } from "react";
import { MIcon } from "../MIcon";

/** A keyboard navigable picker. The top layer escapes scrolling sheets without a second React root. */
export function Choice({
	label,
	value,
	items,
	onChange,
}: {
	label: string;
	value: string;
	items: { value: string; label: string }[];
	onChange: (v: string) => void;
}) {
	const id = useId(),
		trigger = useRef<HTMLButtonElement>(null),
		menu = useRef<HTMLDivElement>(null);
	function show() {
		const rect = trigger.current?.getBoundingClientRect(),
			node = menu.current;
		if (!rect || !node) return;
		if (node.matches(":popover-open")) {
			node.hidePopover();
			return;
		}
		const above = innerHeight - rect.bottom < 200 && rect.top > innerHeight / 2;
		Object.assign(node.style, {
			width: rect.width + "px",
			left: rect.left + "px",
			top: above ? "auto" : rect.bottom + 4 + "px",
			bottom: above ? innerHeight - rect.top + 4 + "px" : "auto",
			maxHeight: Math.min(240, (above ? rect.top : innerHeight - rect.bottom) - 12) + "px",
		});
		node.showPopover();
		const target = node.querySelector<HTMLElement>("[aria-selected=true]") ?? node.firstElementChild;
		if (target instanceof HTMLElement) target.focus();
	}
	return (
		<>
			<button
				type="button"
				data-slot="choice"
				className="flex h-8 w-full items-center justify-between gap-2 rounded-md border border-solid border-edge bg-paper px-2 text-control text-ink hover:bg-muted"
				ref={trigger}
				aria-label={label}
				aria-haspopup="listbox"
				aria-controls={id}
				onClick={show}
				onKeyDown={(e) => {
					if (e.key === "ArrowDown") {
						e.preventDefault();
						show();
					}
				}}
			>
				<span className="truncate">{items.find((i) => i.value === value)?.label ?? items[0]?.label}</span>
				<MIcon name="expand_more" />
			</button>
			<div
				popover="auto"
				id={id}
				ref={menu}
				role="listbox"
				aria-label={label}
				className="fixed inset-auto m-0 overflow-auto rounded-lg border border-solid border-edge bg-pop p-1 text-ink shadow-lg"
				onToggle={(e) => trigger.current?.setAttribute("aria-expanded", String(e.currentTarget.matches(":popover-open")))}
				onKeyDown={(e) => {
					const opts = Array.from(e.currentTarget.querySelectorAll("button"));
					const i = opts.findIndex((x) => x === document.activeElement);
					if (e.key === "Tab") {
						menu.current?.hidePopover();
						return;
					}
					const idx = ({ ArrowDown: i + 1, ArrowUp: i - 1, Home: 0, End: opts.length - 1 } as Record<string, number>)[e.key];
					if (typeof idx === "number") {
						e.preventDefault();
						opts[(idx + opts.length) % opts.length]?.focus();
					}
				}}
			>
				{items.map((item) => (
					<button
						type="button"
						role="option"
						tabIndex={-1}
						aria-selected={item.value === value}
						className="flex w-full items-center justify-between rounded-md px-2 py-1 text-left text-control hover:bg-muted focus:bg-muted focus:outline-none aria-selected:text-mark"
						key={item.value}
						onClick={() => {
							menu.current?.hidePopover();
							trigger.current?.focus();
							onChange(item.value);
						}}
					>
						<span className="truncate">{item.label}</span>
						{item.value === value && <MIcon name="check" />}
					</button>
				))}
			</div>
		</>
	);
}
