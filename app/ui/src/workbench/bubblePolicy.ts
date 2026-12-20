import type { RootContent, Paragraph } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { gfm } from "micromark-extension-gfm";
import { addressed } from "../pages/groupPolicy";

// Presentation only: never write a projected sentence back to the ledger.
export type Bubble = { node: RootContent; wide: boolean; report: boolean };
const syntax = { extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()] };
const paragraph = (value: string): Paragraph => ({ type: "paragraph", children: [{ type: "text", value }] });
const urgent = /失败|未通过|未知|待核对|错误|审批|授权|风险|费用|计费|预算|阻塞|中断|暂停|取消|未完成|无法|未验证|未确认|待确认|超时|拒绝|fail|error|unknown|unverified|approval|blocked|cost|risk|budget|interrupt|denied|timed? out|cancel/i;

export function riskExcerpts(body: string) {
	const lines: string[] = [];
	for (const sentence of body.split(/(?<=[。！？!?]|\.\s)|[\r\n]+/u)) {
		const start = sentence.search(urgent);
		if (start < 0) continue;
		const left = Math.max(0, start - 48);
		lines.push((left ? "…" : "") + sentence.slice(left, left + 160) + (sentence.length > left + 160 ? "…" : ""));
		if (lines.length === 3) break;
	}
	return lines;
}
function sentences(text: string) {
	// Never split decimal points, paths or abbreviations inside a token.
	return text
		.replace(/([。！？!?]+[”’」』】）)]*|\.(?=\s+[A-Z]))/gu, "$1\n")
		.split(/\n+/)
		.map((s) => s.trim())
		.filter(Boolean);
}

// Evidence is not chat: do not split sentences or substitute the room salutation.
export function evidenceBlocks(body: string): RootContent[] {
	if (body.length > 65536) return [paragraph(body)];
	try {
		const blocks = fromMarkdown(body, syntax).children;
		if (blocks.length && blocks.length <= 128) return blocks;
	} catch {
		// Truncated or unsupported excerpts still need a readable fallback.
	}
	return [paragraph(body)];
}

export function projectReply(body: string, address?: string) {
	const priority = urgent.test(body);
	const blocks: Bubble[] = [];
	const raw = () => ({ priority, blocks: [{ node: paragraph(body), wide: false, report: true }], fallback: true });
	if (body.length > 65536) return raw();
	try {
		const tree = fromMarkdown(body, syntax);
		if (tree.children.length > 128) return raw();
		let prose = 0;
		for (const [i, node] of tree.children.entries()) {
			if (node.type === "paragraph") {
				const first = node.children[0];
				if (!i && first?.type === "text") first.value = addressed(first.value, address);
				if (first?.type === "text" && node.children.length === 1 && first.value.length <= 640 && !body.includes("\u0000")) {
					const lines = sentences(first.value);
					if (lines.length > 5) {
						blocks.push({ node, wide: false, report: true });
						continue;
					}
					if (lines.every((s) => s.length <= 240)) {
						for (const s of lines) blocks.push({ node: paragraph(s), wide: false, report: ++prose > 5 });
						continue;
					}
				}
			}
			const visual = node.type === "code" || node.type === "table" || (node.type === "paragraph" && node.children.some((c) => c.type === "image"));
			const length = (node.position?.end.offset ?? 0) - (node.position?.start.offset ?? 0);
			blocks.push({ node, wide: visual, report: !visual && (length > 420 || ++prose > 5) });
		}
		if (!blocks.length && body.trim()) return raw();
		return { priority, blocks, fallback: false };
	} catch {
		return raw();
	}
}

// No raw HTML, SVG, remote requests, path resolution or Mermaid configuration.
export function safeDiagram(lang: string, source: string) {
	if (!source || source.length > 12000 || source.split("\n").length > 160) return false;
	if (lang === "mermaid") {
		const plain = source.replace(/--?>>?|==>|<--|<==|[-.]+>/g, "");
		return /^\s*(?:flowchart|graph|sequenceDiagram|xychart(?:-beta)?|pie|stateDiagram(?:-v2)?)\b/.test(source) && !/(?:%%|[<>]|\b(?:click|href|link|links|style|classDef|linkStyle|callback|image|url|javascript|data|file|https?)\s*[:( ]|@\{|\\|&#)/i.test(plain);
	}
	if (lang !== "diagram") return false;
	const trimmed = source.trimStart();
	if (trimmed.startsWith("<")) {
		// diagram-design self-contained HTML + inline SVG. Preparation strips
		// active content and the iframe renders it sandboxed offline.
		return source.length <= 400000 && /<svg[\s>]/i.test(source) && /<!doctype html|<html[\s>]/i.test(source);
	}
	try {
		const d = JSON.parse(source);
		return (
			Array.isArray(d?.nodes) &&
			d.nodes.length <= 48 &&
			(d.edges === undefined || (Array.isArray(d.edges) && d.edges.length <= 96 && d.edges.every((edge: unknown) => edge !== null && typeof edge === "object"))) &&
			(d.groups === undefined || (Array.isArray(d.groups) && d.groups.length <= 16 && d.groups.every((group: unknown) => group !== null && typeof group === "object")))
		);
	} catch {
		return false;
	}
}
export function safeInlinePicture(src: string) {
	if (src.length > 65536 || !/^data:image\/png;base64,iVBORw0KGgo[A-Za-z0-9+/]{21,}={0,2}$/.test(src)) return false;
	const header = atob(src.slice(22, 54));
	const size = (n: number) => header.charCodeAt(n) * 256 + header.charCodeAt(n + 1);
	return header.slice(12, 16) === "IHDR" && !size(16) && !size(20) && size(18) > 0 && size(18) <= 2048 && size(22) > 0 && size(22) <= 2048;
}
export function revealDelay(length: number) {
	return Math.min(780, 260 + length * 16);
}
