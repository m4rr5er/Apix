import { useCallback, useEffect, useRef, useState } from "react";
import { useT } from "../i18n";
import { MIcon } from "./MIcon";

interface Props {
	html: string;
	onClose: () => void;
	onCopyImage: () => void;
	onSaveImage: () => void;
}

interface View {
	scale: number;
	tx: number;
	ty: number;
}

const MIN_SCALE = 0.4;
const MAX_SCALE = 5;

function hasOwnText(element: Element): boolean {
	const nodes = element.childNodes;
	if (!nodes || typeof nodes.length !== "number") return false;
	for (let index = 0; index < nodes.length; index += 1) {
		const child = nodes[index];
		if (child && child.nodeType === 3 && (child.textContent?.trim().length ?? 0) > 0) return true;
	}
	return false;
}

function isTextTarget(target: EventTarget | null): boolean {
	if (!target || typeof target !== "object") return false;
	// The event target lives in the iframe's realm, so an `instanceof` check
	// against the parent window's constructor is always false. Duck-type the
	// DOM node instead.
	const element = target as Element;
	if (typeof element.closest !== "function") return false;
	if (
		element.closest(
			"text, tspan, p, h1, h2, h3, h4, h5, h6, li, td, th, span, strong, em, a, code, pre, blockquote, figcaption",
		)
	) {
		return true;
	}
	// HTML diagram labels are often a bare div with a direct text node; only
	// glyph-hit areas should start a text selection. Decorative containers stay
	// available as pan handles.
	return hasOwnText(element);
}

/**
 * Full-viewport diagram-design viewer. The HTML lives in a same-origin,
 * scriptless iframe; this component attaches native wheel/pointer handlers to
 * that document so zooming and panning work anywhere over the figure while
 * text stays selectable. Selection is isolated inside the iframe so
 * overshooting never spills into the chat around it.
 */
export function DiagramDesignLightbox({ html, onClose, onCopyImage, onSaveImage }: Props) {
	const t = useT();
	const viewportRef = useRef<HTMLDivElement>(null);
	const frameRef = useRef<HTMLIFrameElement>(null);
	const [view, setView] = useState<View>({ scale: 1, tx: 0, ty: 0 });
	const [dragging, setDragging] = useState(false);
	const detachRef = useRef<(() => void) | null>(null);

	useEffect(() => {
		const onKey = (event: KeyboardEvent) => {
			if (event.key === "Escape") onClose();
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [onClose]);

	const attach = useCallback(() => {
		detachRef.current?.();
		detachRef.current = null;
		const frame = frameRef.current;
		const viewport = viewportRef.current;
		const win = frame?.contentWindow;
		const doc = frame?.contentDocument;
		if (!frame || !viewport || !win || !doc) return;

		const toViewport = (clientX: number, clientY: number) => {
			const vp = viewport.getBoundingClientRect();
			const fr = frame.getBoundingClientRect();
			const ratioX = fr.width / Math.max(1, frame.clientWidth);
			const ratioY = fr.height / Math.max(1, frame.clientHeight);
			return { x: fr.left + clientX * ratioX - vp.left, y: fr.top + clientY * ratioY - vp.top };
		};

		const onWheel = (event: WheelEvent) => {
			event.preventDefault();
			const { x, y } = toViewport(event.clientX, event.clientY);
			const factor = event.deltaY < 0 ? 1.14 : 1 / 1.14;
			setView((prev) => {
				const next = Math.max(MIN_SCALE, Math.min(MAX_SCALE, prev.scale * factor));
				const ratio = next / prev.scale;
				return { scale: next, tx: x - (x - prev.tx) * ratio, ty: y - (y - prev.ty) * ratio };
			});
		};

		let drag: { x: number; y: number } | null = null;
		const onPointerDown = (event: PointerEvent) => {
			if (event.button !== 0) return;
			// Text targets keep native selection; drags on canvas/shapes pan.
			if (isTextTarget(event.target)) return;
			event.preventDefault();
			// Pointer events inside a transformed iframe report iframe-local
			// clientX/clientY. As the stage moves under the cursor, using those
			// local deltas creates a feedback loop (move → stage moves → local
			// delta becomes zero → stall/jitter). screenX/screenY stay in parent
			// screen coordinates, so each step is a stable one-to-one pan.
			drag = { x: event.screenX, y: event.screenY };
			setDragging(true);
			doc.body.classList.add("apix-grabbing");
			try {
				const current = doc.getSelection?.();
				current?.removeAllRanges();
			} catch {
				/* selection is best-effort */
			}
			try {
				(event.target as Element).setPointerCapture?.(event.pointerId);
			} catch {
				/* pointer capture unavailable */
			}
		};
		const onPointerMove = (event: PointerEvent) => {
			if (!drag) return;
			event.preventDefault();
			const dx = event.screenX - drag.x;
			const dy = event.screenY - drag.y;
			drag = { x: event.screenX, y: event.screenY };
			setView((prev) => ({ ...prev, tx: prev.tx + dx, ty: prev.ty + dy }));
		};
		const onSelectStart = (event: Event) => {
			if (drag) event.preventDefault();
		};
		const onDragStart = (event: Event) => event.preventDefault();
		const stopDrag = (event?: Event) => {
			if (!drag) return;
			drag = null;
			setDragging(false);
			doc.body.classList.remove("apix-grabbing");
			const pointer = event as PointerEvent | undefined;
			if (pointer && typeof pointer.pointerId === "number" && pointer.target) {
				try {
					(pointer.target as Element).releasePointerCapture?.(pointer.pointerId);
				} catch {
					/* already released */
				}
			}
		};

		win.addEventListener("wheel", onWheel, { passive: false });
		doc.addEventListener("pointerdown", onPointerDown, true);
		win.addEventListener("pointermove", onPointerMove, true);
		win.addEventListener("pointerup", stopDrag, true);
		win.addEventListener("pointercancel", stopDrag, true);
		doc.addEventListener("selectstart", onSelectStart, true);
		doc.addEventListener("dragstart", onDragStart, true);
		// Some WebView2 drags leave the iframe before delivering pointerup.
		win.addEventListener("blur", stopDrag);
		detachRef.current = () => {
			win.removeEventListener("wheel", onWheel);
			doc.removeEventListener("pointerdown", onPointerDown, true);
			win.removeEventListener("pointermove", onPointerMove, true);
			win.removeEventListener("pointerup", stopDrag, true);
			win.removeEventListener("pointercancel", stopDrag, true);
			doc.removeEventListener("selectstart", onSelectStart, true);
			doc.removeEventListener("dragstart", onDragStart, true);
			win.removeEventListener("blur", stopDrag);
			doc.body.classList.remove("apix-grabbing");
		};
	}, []);

	useEffect(() => {
		const frame = frameRef.current;
		if (!frame) return;
		frame.addEventListener("load", attach);
		attach();
		return () => {
			frame.removeEventListener("load", attach);
			detachRef.current?.();
			detachRef.current = null;
		};
	}, [html, attach]);

	return (
		<div className="dgx-backdrop" onClick={onClose}>
			<div className="dgx-panel dgx-design-panel" onClick={(event) => event.stopPropagation()}>
				<div className="dgx-toolbar">
					<button type="button" className="mmd-tool" onClick={onCopyImage}>
						<MIcon name="image" size={13} />
						<span>{t("复制图片")}</span>
					</button>
					<button type="button" className="mmd-tool" onClick={onSaveImage}>
						<MIcon name="download" size={13} />
						<span>{t("保存图片")}</span>
					</button>
					<button type="button" className="mmd-tool dgx-close" onClick={onClose} title={t("关闭 (Esc)")} aria-label={t("关闭 (Esc)")}>
						<MIcon name="close" size={14} />
					</button>
				</div>
				<div ref={viewportRef} className={`dgx-design-viewport${dragging ? " dragging" : ""}`}>
					<div
						className="dgx-design-stage"
						style={{ transform: `translate(${view.tx}px, ${view.ty}px) scale(${view.scale})` }}
					>
						<iframe ref={frameRef} title={t("图表")} sandbox="allow-same-origin" srcDoc={html} />
					</div>
				</div>
			</div>
		</div>
	);
}