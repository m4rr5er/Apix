/**
 * Prepare a diagram-design self-contained HTML document for Apix's sandboxed
 * iframe. The bundled skill works offline; we still strip active content and
 * external references, enforce a no-network CSP, alias the skill's fonts to
 * bundled/system families, and make the SVG fit the chat reading column.
 */
const FONT_STYLE = `
@font-face { font-family: "Geist"; src: url("/fonts/google-sans/GoogleSans-400.woff2") format("woff2"); font-weight: 400; font-style: normal; font-display: swap; }
@font-face { font-family: "Geist"; src: url("/fonts/google-sans/GoogleSans-500.woff2") format("woff2"); font-weight: 500; font-style: normal; font-display: swap; }
@font-face { font-family: "Geist"; src: url("/fonts/google-sans/GoogleSans-700.woff2") format("woff2"); font-weight: 600 700; font-style: normal; font-display: swap; }
@font-face { font-family: "Geist Mono"; src: local("Cascadia Mono"), local("Consolas"), local("Courier New"); font-style: normal; font-weight: 400 700; }
@font-face { font-family: "Instrument Serif"; src: local("Georgia"), local("Noto Serif SC"), local("Times New Roman"); font-style: normal; font-weight: 400; }
@font-face { font-family: "Noto Serif"; src: local("Noto Serif SC"), local("Songti SC"), local("SimSun"); font-style: normal; font-weight: 400 700; }
@media (prefers-reduced-motion: reduce) { *, *::before, *::after { animation: none !important; transition: none !important; } }
`;
const INLINE_STYLE = `
html, body { width: 100% !important; height: auto !important; min-height: 0 !important; margin: 0 !important; overflow: hidden !important; cursor: zoom-in; }
body { display: block !important; padding: 18px 20px !important; background: var(--color-paper, #f5f5f5) !important; }
svg, svg *, div, section, article, main, header, footer { user-select: none; -webkit-user-select: none; }
svg text, svg tspan, p, h1, h2, h3, h4, h5, h6, li, td, th, span, strong, em, a, code, pre, blockquote, figcaption { cursor: text; user-select: text; -webkit-user-select: text; }
.frame { max-width: none !important; width: 100% !important; min-width: 0 !important; }
.diagram-container { width: 100% !important; overflow-x: visible !important; }
svg { width: 100% !important; max-width: 100% !important; min-width: 0 !important; height: auto !important; display: block !important; }
`;
const LIGHTBOX_STYLE = `
html, body { width: 100% !important; height: 100% !important; min-height: 0 !important; margin: 0 !important; overflow: hidden !important; cursor: grab; }
body { display: flex !important; flex-direction: column !important; padding: 20px 24px !important; background: var(--color-paper, #f5f5f5) !important; }
body.apix-grabbing, body.apix-grabbing * { cursor: grabbing !important; }
body.apix-grabbing, body.apix-grabbing * { user-select: none !important; -webkit-user-select: none !important; }
svg, svg *, div, section, article, main, header, footer { user-select: none; -webkit-user-select: none; }
svg text, svg tspan, p, h1, h2, h3, h4, h5, h6, li, td, th, span, strong, em, a, code, pre, blockquote, figcaption { cursor: text; user-select: text; -webkit-user-select: text; }
.frame { max-width: none !important; width: 100% !important; min-width: 0 !important; height: 100% !important; min-height: 0 !important; display: flex !important; flex-direction: column !important; }
.eyebrow, h1 { flex: none !important; }
h1 { font-size: clamp(1.25rem, 1.4vw + 0.6rem, 1.75rem) !important; margin-bottom: 12px !important; }
.diagram-container { flex: 1 !important; min-height: 0 !important; width: 100% !important; height: auto !important; overflow: hidden !important; display: flex !important; align-items: center !important; justify-content: center !important; }
svg { width: 100% !important; height: 100% !important; max-width: 100% !important; max-height: 100% !important; min-width: 0 !important; display: block !important; }
`;

export function prepareDiagramHtml(source: string, mode: "inline" | "lightbox" = "inline"): string {
	if (typeof DOMParser === "undefined") return source;
	const doc = new DOMParser().parseFromString(source, "text/html");
	// Active content and external resources never belong in an offline chat
	// figure. The CSP below is the second line of defence.
	doc.querySelectorAll("script, iframe, frame, object, embed, applet, link, base, audio, video, source, track, portal").forEach((node) => node.remove());
	doc.querySelectorAll("meta[http-equiv], meta[charset]").forEach((node) => {
		if ((node.getAttribute("http-equiv") ?? "").toLowerCase() !== "content-security-policy") node.remove();
	});
	for (const el of Array.from(doc.querySelectorAll("*"))) {
		for (const attr of Array.from(el.attributes)) {
			const name = attr.name.toLowerCase();
			const value = attr.value.trim();
			if (name.startsWith("on") || name === "srcdoc" || name === "formaction") {
				el.removeAttribute(attr.name);
				continue;
			}
			if ((name === "href" || name === "xlink:href" || name === "src") && /^(?:javascript:|https?:|\/\/)/i.test(value)) {
				el.removeAttribute(attr.name);
			}
		}
	}
	for (const anchor of Array.from(doc.querySelectorAll("a"))) {
		anchor.removeAttribute("href");
		anchor.removeAttribute("target");
	}
	const head = doc.head ?? doc.createElement("head");
	if (!doc.head) doc.documentElement.prepend(head);
	const csp = doc.createElement("meta");
	csp.setAttribute("http-equiv", "Content-Security-Policy");
	csp.setAttribute(
		"content",
		"default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src 'self' data:; script-src 'none'; connect-src 'none'; frame-src 'none'; media-src 'none';",
	);
	head.prepend(csp);
	const style = doc.createElement("style");
	style.textContent = FONT_STYLE + (mode === "lightbox" ? LIGHTBOX_STYLE : INLINE_STYLE);
	head.appendChild(style);
	return `<!DOCTYPE html>\n${doc.documentElement.outerHTML}`;
}