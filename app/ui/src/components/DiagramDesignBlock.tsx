import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { MermaidStreamingContext } from "./MermaidBlock";
import { useT } from "../i18n";
import { prepareDiagramHtml } from "./diagramHtml";
import { copySvgImage, saveSvgImage } from "./diagramImage";
import { MIcon } from "./MIcon";
import { DiagramDesignLightbox } from "./DiagramDesignLightbox";

/**
 * Render an AI-authored diagram-design HTML + inline SVG document offline.
 * The iframe is sandboxed without allow-scripts; the prepared document also
 * enforces a no-network CSP and strips active/external elements. allow-same-
 * origin lets the parent measure the naturally sized document and copy its SVG.
 */
export function DiagramDesignBlock({ source }: { source: string }) {
	const t = useT();
	const streaming = useContext(MermaidStreamingContext);
	const [height, setHeight] = useState(320);
	const [copied, setCopied] = useState<"src" | "img" | "saved" | null>(null);
	const [lightbox, setLightbox] = useState(false);
	const frameRef = useRef<HTMLIFrameElement>(null);
	const valid = /<svg[\s>]/i.test(source);
	const html = useMemo(() => (valid ? prepareDiagramHtml(source, "inline") : ""), [source, valid]);
	const lightboxHtml = useMemo(() => (valid ? prepareDiagramHtml(source, "lightbox") : ""), [source, valid]);

	const measure = useCallback(() => {
		try {
			const doc = frameRef.current?.contentDocument;
			if (!doc) return;
			const body = doc.body;
			const next = Math.max(
				120,
				Math.min(2400, Math.ceil(Math.max(doc.documentElement.scrollHeight, body?.scrollHeight ?? 0))),
			);
			setHeight(next);
		} catch {
			/* sandboxed document unavailable — keep the fallback height */
		}
	}, []);

	useEffect(() => {
		const frame = frameRef.current;
		if (!frame || !html) return;
		let observer: ResizeObserver | undefined;
		let timer: number | undefined;
		let cleanupDoc: (() => void) | undefined;
		const attach = () => {
			measure();
			try {
				const doc = frame.contentDocument;
				observer?.disconnect();
				cleanupDoc?.();
				cleanupDoc = undefined;
				if (doc?.body && typeof ResizeObserver !== "undefined") {
					observer = new ResizeObserver(() => measure());
					observer.observe(doc.body);
				}
				void doc?.fonts?.ready.then(() => measure());
				if (doc) {
					let downX = 0;
					let downY = 0;
					const onPointerDown = (event: PointerEvent) => {
						downX = event.clientX;
						downY = event.clientY;
					};
					const onClick = (event: MouseEvent) => {
						if (Math.hypot(event.clientX - downX, event.clientY - downY) > 5) return;
						const selection = doc.getSelection?.();
						if (selection && !selection.isCollapsed) return;
						setLightbox(true);
					};
					doc.addEventListener("pointerdown", onPointerDown, true);
					doc.addEventListener("click", onClick, true);
					cleanupDoc = () => {
						doc.removeEventListener("pointerdown", onPointerDown, true);
						doc.removeEventListener("click", onClick, true);
					};
				}
			} catch {
				/* remain on measured fallback */
			}
			timer = window.setTimeout(measure, 350);
		};
		frame.addEventListener("load", attach);
		// srcDoc may already be parsed before React attaches the load handler
		attach();
		return () => {
			frame.removeEventListener("load", attach);
			observer?.disconnect();
			cleanupDoc?.();
			if (timer !== undefined) window.clearTimeout(timer);
		};
	}, [html, measure]);

	const copySource = () => {
		void navigator.clipboard.writeText(source).then(() => {
			setCopied("src");
			window.setTimeout(() => setCopied((value) => (value === "src" ? null : value)), 1200);
		});
	};

	const frameSvg = () => {
		try {
			const doc = frameRef.current?.contentDocument;
			const svg = doc?.querySelector(".diagram-container svg, svg");
			if (!svg) return null;
			const clone = svg.cloneNode(true) as SVGSVGElement;
			clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
			const background = (doc?.body && getComputedStyle(doc.body).backgroundColor) || "#f5f5f5";
			return { svg: new XMLSerializer().serializeToString(clone), background };
		} catch {
			return null;
		}
	};

	const copyImage = async () => {
		const frame = frameSvg();
		if (!frame) return;
		if (await copySvgImage(frame.svg, frame.background)) {
			setCopied("img");
			window.setTimeout(() => setCopied((value) => (value === "img" ? null : value)), 1200);
		}
	};

	const saveImage = async () => {
		const frame = frameSvg();
		if (!frame) return;
		if (await saveSvgImage(frame.svg, frame.background)) {
			setCopied("saved");
			window.setTimeout(() => setCopied((value) => (value === "saved" ? null : value)), 1200);
		}
	};

	if (streaming) {
		return (
			<div className="mmd-block mmd-pending">
				<div className="mmd-pending-note">{t("框架图绘制中…")}</div>
				<pre className="mmd-raw"><code>{source}</code></pre>
			</div>
		);
	}
	if (!valid) {
		return (
			<div className="mmd-block mmd-error">
				<div className="mmd-error-note">{t("框架图渲染失败（源语法有误）— 显示源码")}</div>
				<pre className="mmd-raw"><code>{source}</code></pre>
			</div>
		);
	}
	return (
		<div className="mmd-block mmd-design-block">
			<div className="mmd-toolbar">
				<button type="button" className="mmd-tool" onClick={copySource}>
					<MIcon name={copied === "src" ? "check" : "content_copy"} size={13} /><span>{copied === "src" ? t("已复制") : t("复制源码")}</span>
				</button>
				<button type="button" className="mmd-tool" onClick={() => void copyImage()}>
					<MIcon name={copied === "img" ? "check" : "image"} size={13} /><span>{copied === "img" ? t("已复制") : t("复制图片")}</span>
				</button>
				<button type="button" className="mmd-tool" onClick={() => void saveImage()}>
					<MIcon name={copied === "saved" ? "check" : "download"} size={13} /><span>{copied === "saved" ? t("已保存") : t("保存图片")}</span>
				</button>
			</div>
			<div className="mmd-design-frame" style={{ height }}>
				<iframe
					ref={frameRef}
					title={t("图表")}
					sandbox="allow-same-origin"
					scrolling="no"
					srcDoc={html}
				/>
			</div>
			{lightbox && (
				<DiagramDesignLightbox
					html={lightboxHtml}
					onClose={() => setLightbox(false)}
					onCopyImage={() => void copyImage()}
					onSaveImage={() => void saveImage()}
				/>
			)}
		</div>
	);
}