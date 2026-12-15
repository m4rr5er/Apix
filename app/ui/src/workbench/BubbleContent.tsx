import { Fragment, useEffect, useState, type ReactNode } from "react";
import type { Nodes, Table } from "mdast";
import { companyApi } from "../company";
import { ct } from "../companyCopy";
import { Sheet } from "../pages/StaffControls";
import { DiagramBlock } from "../components/DiagramBlock";
import { MermaidBlock } from "../components/MermaidBlock";
import { MarkdownCodeBlock } from "../components/MarkdownCodeBlock";
import { safeDiagram, safeInlinePicture } from "./bubblePolicy";

export type SourcePicture = { room: string; message: string };

// Only the explicitly assigned input, never a room ID, path or URL supplied by the model.
function Picture({ url, alt, input }: { url: string; alt: string; input?: SourcePicture }) {
	const [open, show] = useState(false),
		[failed, fail] = useState(false);
	const [src, set] = useState(() => (safeInlinePicture(url) ? url : ""));
	const room = input?.room,
		id = input?.message;
	const original = url === "attachment:input" && room && id;
	useEffect(() => {
		if (!original || !room || !id) return;
		let stale = false;
		void companyApi
			.picture(room, id)
			.then((data) => {
				if (!stale) {
					if (data) set(`data:image/png;base64,${data}`);
					else fail(true);
				}
			})
			.catch(() => {
				if (!stale) fail(true);
			});
		return () => {
			stale = true;
		};
	}, [original, room, id]);
	if (failed || (!src && !original))
		return (
			<span className="reply-note">
				{ct("图片不可用或未授权")}
				{alt && ` · ${alt}`}
			</span>
		);
	if (!src) return <span className="reply-note">{ct("正在读取图片")}</span>;
	return (
		<>
			<button type="button" aria-label={ct("图片预览")} className="reply-photo" onClick={() => show(true)}>
				<img loading="lazy" src={src} alt={alt} onError={() => fail(true)} />
			</button>
			{open && (
				<span className="staff">
					<Sheet name={alt || ct("图片预览")} wide close={() => show(false)}>
						<img src={src} alt={alt} style={{ display: "block", maxWidth: "100%", maxHeight: "75vh", margin: "auto" }} />
					</Sheet>
				</span>
			)}
		</>
	);
}

function Code({ language, source }: { language: string; source: string }) {
	const rich = language === "diagram" || language === "mermaid";
	if (rich && safeDiagram(language, source)) return language === "diagram" ? <DiagramBlock source={source} /> : <MermaidBlock source={source} compact />;
	const code = source.length > 16000 ? <pre>{source}</pre> : <MarkdownCodeBlock code={source} variant="code" language={language} />;
	if (rich || source.length > 1600 || source.split("\n").length > 16)
		return (
			<details className="reply-code">
				<summary>{ct(rich ? "图表无法预览，查看源文" : "展开代码")}</summary>
				{code}
			</details>
		);
	return code;
}

function Grid({ node, input }: { node: Table; input?: SourcePicture }) {
	function row(i: number) {
		const Cell = i === 0 ? "th" : "td";
		return (
			<tr key={i}>
				{node.children[i].children.map((c, j) => (
					<Cell key={j} scope={i === 0 ? "col" : undefined} style={{ textAlign: node.align?.[j] ?? undefined }}>
						{childrenOf(c, input)}
					</Cell>
				))}
			</tr>
		);
	}
	return (
		<div className="reply-grid" role="region" tabIndex={0} aria-label={ct("数据表")}>
			<table>
				<thead>{row(0)}</thead>
				<tbody>{node.children.slice(1).map((_, i) => row(i + 1))}</tbody>
			</table>
		</div>
	);
}

function childrenOf(node: Nodes, input?: SourcePicture): ReactNode {
	if (!("children" in node)) return null;
	return node.children.map((child, i) => <Fragment key={i}>{render(child, input)}</Fragment>);
}

// Explicit syntax allowlist rather than exposing the regular session's file-link policy.
function render(node: Nodes, input?: SourcePicture): ReactNode {
	const kids = () => childrenOf(node, input);
	switch (node.type) {
		case "text":
			return node.value.split(/(@[^\s@，。！？、]+)/gu).map((s, i) =>
				s.startsWith("@") ? (
					<span className="mention" key={i}>
						{s}
					</span>
				) : (
					s
				),
			);
		case "inlineCode":
			return <code className="reply-inline">{node.value}</code>;
		case "break":
			return <br />;
		case "paragraph":
			return <div className="reply-p">{kids()}</div>;
		case "heading":
			return <strong className="reply-heading">{kids()}</strong>;
		case "emphasis":
			return <em>{kids()}</em>;
		case "strong":
			return <strong>{kids()}</strong>;
		case "delete":
			return <del>{kids()}</del>;
		case "blockquote":
			return <blockquote>{kids()}</blockquote>;
		case "thematicBreak":
			return <hr />;
		case "list":
			return node.ordered ? <ol start={node.start ?? 1}>{kids()}</ol> : <ul>{kids()}</ul>;
		case "listItem":
			return (
				<li>
					{node.checked != null && <input type="checkbox" checked={node.checked} disabled />}
					{kids()}
				</li>
			);
		case "link":
			return (
				<span className="reply-link" title={node.url}>
					{kids()}
					{node.children.some((c) => c.type === "text" && c.value === node.url) ? null : <small> ({node.url})</small>}
				</span>
			);
		case "image":
			return <Picture url={node.url} alt={node.alt || ""} input={input} />;
		case "imageReference":
			return node.alt || ct("图片不可用或未授权");
		case "code":
			return <Code language={node.lang?.toLowerCase() ?? ""} source={node.value} />;
		case "table":
			return <Grid node={node} input={input} />;
		case "html":
			return node.value;
		case "definition":
			return node.url;
		case "footnoteReference":
			return `[${node.identifier}]`;
		default:
			return kids();
	}
}
export function BubbleContent({ node, input }: { node: Nodes; input?: SourcePicture }) {
	return <>{render(node, input)}</>;
}
