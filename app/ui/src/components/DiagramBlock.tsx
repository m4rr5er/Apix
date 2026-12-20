// DiagramBlock — native diagram JSON renderer.
//
// The layout/edge-label engine is Graphviz compiled to WebAssembly
// (@hpcc-js/wasm-graphviz, GitHub: hpcc-systems/hpcc-js-wasm). Unlike the
// previous hand-positioned SVG labels, Graphviz includes edge labels in its
// layout pass, so long labels are reserved space and do not get stamped over
// nodes or neighbouring labels. The DOT styling is ours: app tokens, rounded
// cards, Google Sans / Noto Sans SC, and wrapped labels.
import { useEffect, useRef, useState, useContext } from "react";
import { MermaidStreamingContext } from "./MermaidBlock";
import { DiagramLightbox } from "./DiagramLightbox";
import { useT } from "../i18n";
import { DIAGRAM_LABEL_MAX_WIDTH, wrapDiagramLabel } from "./diagramLabels";
import { DiagramDesignBlock } from "./DiagramDesignBlock";
import { saveSvgImage } from "./diagramImage";
import { MIcon } from "./MIcon";

type DslNode = { id: string; label: string };
type DslEdge = { from: string; to: string; label?: string };
type DslGroup = { id: string; label: string; nodes: string[] };
type Dsl = { direction?: "TD" | "LR"; nodes: DslNode[]; edges?: DslEdge[]; groups?: DslGroup[] };

type GraphvizApi = {
	dot: (source: string) => string;
};
let graphvizPromise: Promise<GraphvizApi> | null = null;
function loadGraphviz(): Promise<GraphvizApi> {
	if (!graphvizPromise) {
		graphvizPromise = import("@hpcc-js/wasm-graphviz").then(async (mod) => {
			const graphviz = await mod.Graphviz.load();
			return { dot: (source: string) => graphviz.dot(source, "svg") };
		});
	}
	return graphvizPromise;
}

// Keep this string in the source: Typography.test pins the diagram font stack.
// Graphviz emits font-family="Google Sans, Noto Sans SC" into the SVG.
const FONT_STACK = '"Google Sans", "Noto Sans SC"';
const DOT_FONT = "Google Sans, Noto Sans SC";
const RENDER_VERSION = 4;
const cache = new Map<string, string>();
function cacheSet(key: string, value: string): void {
	cache.set(key, value);
	if (cache.size > 60) {
		const first = cache.keys().next().value;
		if (first !== undefined) cache.delete(first);
	}
}

function cssVar(name: string, fallback: string): string {
	const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
	return value || fallback;
}

function safeColor(name: string, fallback: string): string {
	const value = cssVar(name, fallback);
	return /color-mix|rgba?\(/i.test(value) ? fallback : value;
}

const EDGE_COLOR_TOKENS = [
	"--tool-web",
	"--tool-run",
	"--tool-search",
	"--tool-edit",
	"--tool-image",
	"--tool-write",
	"--tool-read",
	"--tool-agent",
] as const;
const EDGE_COLOR_DARK = ["#93c5fd", "#fb923c", "#5eead4", "#d8b4fe", "#f9a8d4", "#86efac", "#7dd3fc", "#c4b5fd"];
const EDGE_COLOR_LIGHT = ["#1d4ed8", "#c2410c", "#0f766e", "#7e22ce", "#be185d", "#15803d", "#0369a1", "#6d28d9"];

function edgeColors(light: boolean): string[] {
	return EDGE_COLOR_TOKENS.map((name, index) =>
		safeColor(name, light ? EDGE_COLOR_LIGHT[index] : EDGE_COLOR_DARK[index]),
	);
}

function dotQuote(value: string): string {
	return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\r?\n/g, "\\n")}"`;
}

const LABEL_FONT = `11.5px ${FONT_STACK}, sans-serif`;
let labelMeasureCtx: CanvasRenderingContext2D | null = null;
function measureLabelWidth(text: string): number {
	if (!labelMeasureCtx) labelMeasureCtx = document.createElement("canvas").getContext("2d");
	if (!labelMeasureCtx) return text.length * 7;
	labelMeasureCtx.font = LABEL_FONT;
	return labelMeasureCtx.measureText(text).width;
}

function wrappedDotLabel(text: string, maxWidth = DIAGRAM_LABEL_MAX_WIDTH): string {
	return wrapDiagramLabel(text, maxWidth, measureLabelWidth).join("\n");
}

function validate(raw: string, tr: (s: string) => string): { ok: true; dsl: Dsl } | { ok: false; err: string } {
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch (e) {
		return { ok: false, err: tr("JSON 解析失败：") + (e instanceof Error ? e.message : String(e)) };
	}
	const d = parsed as Dsl;
	if (!d || typeof d !== "object") return { ok: false, err: tr("顶层必须是 JSON 对象") };
	if (!Array.isArray(d.nodes) || d.nodes.length === 0) return { ok: false, err: tr("nodes 必须是非空数组") };
	const ids = new Set<string>();
	for (const n of d.nodes) {
		if (!n || typeof n.id !== "string" || typeof n.label !== "string") {
			return { ok: false, err: tr("每个 node 需要 id 与 label 字符串") };
		}
		if (ids.has(n.id)) return { ok: false, err: tr("节点 id 重复：") + n.id };
		ids.add(n.id);
	}
	for (const e of d.edges ?? []) {
		if (!ids.has(e.from) || !ids.has(e.to)) {
			return { ok: false, err: tr("边引用了不存在的节点：") + e.from + " → " + e.to };
		}
	}
	for (const g of d.groups ?? []) {
		if (!Array.isArray(g.nodes)) return { ok: false, err: tr("分组") + g.id + tr("缺 nodes 数组") };
		for (const ref of g.nodes) {
			if (!ids.has(ref)) return { ok: false, err: tr("分组") + g.label + tr("引用了不存在的节点：") + ref };
		}
	}
	return { ok: true, dsl: d };
}

type Channel = { from: string; to: string; labels: string[]; bidir: boolean };
function mergeChannels(edges: DslEdge[]): Channel[] {
	const byPair = new Map<string, Channel>();
	const out: Channel[] = [];
	for (const edge of edges) {
		const key = [edge.from, edge.to].sort().join("\u0000");
		const hit = byPair.get(key);
		if (hit) {
			hit.bidir = true;
			if (edge.label) hit.labels.push(edge.label);
			continue;
		}
		const channel: Channel = { from: edge.from, to: edge.to, labels: edge.label ? [edge.label] : [], bidir: false };
		byPair.set(key, channel);
		out.push(channel);
	}
	return out;
}

function buildDot(dsl: Dsl): string {
	const light = document.documentElement.dataset.theme === "light";
	const bg3 = safeColor("--bg-3", light ? "#eaeaea" : "#262628");
	const fg = safeColor("--fg-100", light ? "#202124" : "#ecece7");
	const fg2 = safeColor("--fg-70", light ? "#4a4a4a" : "#b8b8b2");
	const fg3 = safeColor("--fg-50", light ? "#666666" : "#9a9a94");
	const line = safeColor("--line-strong", light ? "#b8b8b8" : "#5b5b63");
	const clusterFill = light ? "#f7f7f7" : "#1f1f21";
	const direction = dsl.direction === "LR" ? "LR" : "TB";
	const colors = edgeColors(light);

	const lines: string[] = [
		"digraph G {",
		`graph [bgcolor="transparent", rankdir=${dotQuote(direction)}, nodesep=0.9, ranksep=1.2, pad=0.3, newrank=true, splines=ortho, fontname=${dotQuote(DOT_FONT)}, fontsize=14];`,
		`node [shape=box, style="rounded,filled", fillcolor=${dotQuote(bg3)}, color=${dotQuote(line)}, fontcolor=${dotQuote(fg)}, fontname=${dotQuote(DOT_FONT)}, fontsize=14, margin="0.48,0.26", penwidth=1.1];`,
		`edge [color=${dotQuote(fg3)}, fontcolor=${dotQuote(fg2)}, fontname=${dotQuote(DOT_FONT)}, fontsize=11.5, penwidth=1.15, arrowsize=0.65, labelfloat=false];`,
	];

	const groupOf = new Map<string, DslGroup>();
	for (const group of dsl.groups ?? []) for (const ref of group.nodes) groupOf.set(ref, group);
	const grouped = new Map<string, DslNode[]>();
	const loose: DslNode[] = [];
	for (const node of dsl.nodes) {
		const group = groupOf.get(node.id);
		if (group) {
			const members = grouped.get(group.id) ?? [];
			members.push(node);
			grouped.set(group.id, members);
		} else loose.push(node);
	}

	const nodeLine = (node: DslNode): string =>
		`${dotQuote(node.id)} [label=${dotQuote(wrappedDotLabel(node.label, 240))}];`;
	let clusterIndex = 0;
	for (const group of dsl.groups ?? []) {
		const members = grouped.get(group.id);
		if (!members || members.length === 0) continue;
		clusterIndex += 1;
		lines.push(`subgraph ${dotQuote(`cluster_${clusterIndex}`)} {`);
		lines.push(`label=${dotQuote(wrappedDotLabel(group.label, 220))};`);
		lines.push(`style="rounded,dashed,filled"; color=${dotQuote(line)}; fillcolor=${dotQuote(clusterFill)}; fontcolor=${dotQuote(fg3)}; fontname=${dotQuote(DOT_FONT)}; fontsize=11.5;`);
		for (const node of members) lines.push(`  ${nodeLine(node)}`);
		lines.push("}");
	}
	for (const node of loose) lines.push(nodeLine(node));

	const channels = mergeChannels(dsl.edges ?? []);
	channels.forEach((channel, index) => {
		// The line, arrowhead and label share one colour. Crossing edges are
		// then traceable at a glance instead of becoming one grey knot.
		const color = colors[index % colors.length];
		const attrs = [
			`dir=${dotQuote(channel.bidir ? "both" : "forward")}`,
			`color=${dotQuote(color)}`,
			`fontcolor=${dotQuote(color)}`,
			"penwidth=1.35",
		];
		if (channel.labels.length > 0) {
			const label = channel.labels.map((text) => wrappedDotLabel(text)).join("\n");
			attrs.push(`label=${dotQuote(label)}`);
		}
		lines.push(`${dotQuote(channel.from)} -> ${dotQuote(channel.to)} [${attrs.join(", ")}];`);
	});
	lines.push("}");
	return lines.join("\n");
}

function styleSvg(svg: string, light: boolean): string {
	const bg = light ? "#ffffff" : "#1a1a1c";
	// Graphviz emits XML/DOCTYPE and point-sized width/height. Strip the
	// preamble for innerHTML, and normalize pt → unitless so DiagramLightbox's
	// natural-size parser can fit the zoom viewport correctly.
	let clean = svg.replace(/^<\?xml[\s\S]*?\?>\s*/i, "").replace(/^<!DOCTYPE[\s\S]*?>\s*/i, "");
	clean = clean.replace(/(width|height)="([\d.]+)pt"/g, '$1="$2"');
	clean = clean.replace(/font-family="Google Sans,Noto Sans SC"/g, 'font-family="Google Sans, Noto Sans SC"');
	// A halo behind edge labels keeps curves from threading the glyphs, while
	// the layout pass already reserves the label's box.
	const halo = `<style>.apix-graphviz .edge text { paint-order: stroke; stroke: ${bg}; stroke-width: 3.5px; stroke-linejoin: round; }.apix-graphviz .edge path { stroke-linecap: round; }</style>`;
	return clean.replace(/<svg([^>]*)>/, `<svg$1 class="apix-graphviz">${halo}`);
}

async function renderDiagram(dsl: Dsl): Promise<string> {
	const graphviz = await loadGraphviz();
	const svg = graphviz.dot(buildDot(dsl));
	return styleSvg(svg, document.documentElement.dataset.theme === "light");
}

function JsonDiagramBlock({ source }: { source: string }) {
	const t = useT();
	const streaming = useContext(MermaidStreamingContext);
	const [svg, setSvg] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [copied, setCopied] = useState<"src" | "img" | "saved" | null>(null);
	const [lightbox, setLightbox] = useState(false);
	const seqRef = useRef(0);
	const epoch = useThemeEpochLite();

	useEffect(() => {
		if (streaming) return;
		const v = validate(source, t);
		if (!v.ok) {
			setError(v.err);
			setSvg(null);
			return;
		}
		const theme = document.documentElement.dataset.theme === "light" ? "l:" : "d:";
		const cacheKey = `${RENDER_VERSION}:${theme}${source}`;
		const hit = cache.get(cacheKey);
		if (hit) {
			setSvg(hit);
			setError(null);
			return;
		}
		let dead = false;
		const seq = ++seqRef.current;
		void (async () => {
			try {
				const rendered = await renderDiagram(v.dsl);
				if (dead || seq !== seqRef.current) return;
				cacheSet(cacheKey, rendered);
				setSvg(rendered);
				setError(null);
			} catch (e) {
				if (dead || seq !== seqRef.current) return;
				setError(t("布局失败：") + (e instanceof Error ? e.message : String(e)));
			}
		})();
		return () => {
			dead = true;
		};
	}, [source, streaming, epoch, RENDER_VERSION]);

	if (streaming) {
		return (
			<div className="mmd-block mmd-pending">
				<div className="mmd-pending-note">{t("框架图绘制中…")}</div>
				<pre className="mmd-raw"><code>{source}</code></pre>
			</div>
		);
	}
	if (error) {
		return (
			<div className="mmd-block mmd-error">
				<div className="mmd-error-note">{t("框架图有误：")}{error}{t(" — 显示源码")}</div>
				<pre className="mmd-raw"><code>{source}</code></pre>
			</div>
		);
	}
	if (!svg) {
		return (
			<div className="mmd-block mmd-loading">
				<div className="mmd-loading-bar" />
			</div>
		);
	}
	return (
		<div className="mmd-block">
			<div className="mmd-toolbar">
				<button type="button" className="mmd-tool" onClick={() => {
					void navigator.clipboard.writeText(source);
					setCopied("src");
					window.setTimeout(() => setCopied((c) => (c === "src" ? null : c)), 1200);
				}}><MIcon name={copied === "src" ? "check" : "content_copy"} size={13} /><span>{copied === "src" ? t("已复制") : t("复制源码")}</span></button>
				<button type="button" className="mmd-tool" onClick={() => void copyImageOf(svg, setCopied)}><MIcon name={copied === "img" ? "check" : "image"} size={13} /><span>{copied === "img" ? t("已复制") : t("复制图片")}</span></button>
				<button type="button" className="mmd-tool" onClick={() => void saveImageOf(svg, setCopied)}><MIcon name={copied === "saved" ? "check" : "download"} size={13} /><span>{copied === "saved" ? t("已保存") : t("保存图片")}</span></button>
			</div>
			<div
				className="mmd-canvas dg-clickable"
				title={t("点击放大")}
				onClick={(event) => {
					const selection = window.getSelection();
					if (selection && !selection.isCollapsed) {
						const inside = (node: Node | null) => Boolean(node && event.currentTarget.contains(node));
						if (inside(selection.anchorNode) || inside(selection.focusNode)) return;
					}
					setLightbox(true);
				}}
				dangerouslySetInnerHTML={{ __html: svg }}
			/>
			{lightbox && (
				<DiagramLightbox svg={svg} onClose={() => setLightbox(false)} onCopyImage={() => void copyImageOf(svg, setCopied)} onSaveImage={() => void saveImageOf(svg, setCopied)} />
			)}
		</div>
	);
}

async function saveImageOf(svg: string, setCopied: (v: "saved" | null) => void): Promise<void> {
	const light = document.documentElement.dataset.theme === "light";
	if (await saveSvgImage(svg, light ? "#ffffff" : "#1a1a1c")) {
		setCopied("saved");
		window.setTimeout(() => setCopied(null), 1200);
	}
}

async function copyImageOf(svg: string, setCopied: (v: "img" | null) => void): Promise<void> {
	try {
		const light = document.documentElement.dataset.theme === "light";
		const blob = new Blob([svg], { type: "image/svg+xml;charset=utf-8" });
		const url = URL.createObjectURL(blob);
		try {
			const img = new Image();
			await new Promise<void>((res, rej) => {
				img.onload = () => res();
				img.onerror = () => rej(new Error("decode"));
				img.src = url;
			});
			const scale = 2;
			const canvas = document.createElement("canvas");
			canvas.width = (img.naturalWidth || 800) * scale;
			canvas.height = (img.naturalHeight || 600) * scale;
			const ctx = canvas.getContext("2d");
			if (!ctx) return;
			ctx.fillStyle = light ? "#ffffff" : "#1a1a1c";
			ctx.fillRect(0, 0, canvas.width, canvas.height);
			ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
			const png = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
			if (!png) return;
			await navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
			setCopied("img");
			window.setTimeout(() => setCopied(null), 1200);
		} finally {
			URL.revokeObjectURL(url);
		}
	} catch {
		/* clipboard needs a focused window — quiet no-op in automation */
	}
}

const listeners = new Set<() => void>();
let armed = false;
function useThemeEpochLite(): number {
	const [epoch, setEpoch] = useState(0);
	useEffect(() => {
		if (!armed && typeof document !== "undefined") {
			armed = true;
			new MutationObserver(() => listeners.forEach((fn) => fn())).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
		}
		const bump = () => setEpoch((n) => n + 1);
		listeners.add(bump);
		return () => {
			listeners.delete(bump);
		};
	}, []);
	return epoch;
}

/** New diagram-design HTML (inline SVG) goes through the offline sandbox;
 * legacy JSON diagram fences still use the Graphviz fallback. */
export function DiagramBlock({ source }: { source: string }) {
	if (source.trimStart().startsWith("<")) return <DiagramDesignBlock source={source} />;
	return <JsonDiagramBlock source={source} />;
}
