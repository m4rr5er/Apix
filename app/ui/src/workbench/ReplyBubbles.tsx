import { useEffect, useMemo, useState } from "react";
import { ct } from "../companyCopy";
import { BubbleContent, type SourcePicture } from "./BubbleContent";
import { projectReply, revealDelay, riskExcerpts } from "./bubblePolicy";
import "./reply.css";

// Mount-time decision. History, paging and re-opening a room never replay a reply.
export function ReplyBubbles({ body, id, live, enter = false, address, input, read, latest }: { body: string; id: string; live: boolean; enter?: boolean; address?: string; input?: SourcePicture; read: () => void; latest: boolean }) {
	const { priority, blocks, fallback } = useMemo(() => projectReply(body, address), [body, address]);
	const folded = fallback || blocks.some((b) => b.report) || blocks.length > 7;
	const [all, setAll] = useState(false);
	const [started] = useState(live);
	const play = started && latest && !priority && !folded;
	const [count, show] = useState(() => (play && !matchMedia("(prefers-reduced-motion: reduce)").matches ? 1 : Infinity));
	const [entering, setEntering] = useState(enter);
	useEffect(() => {
		if (!entering) return;
		// Keep per-bubble entrance active while the reveal timer mounts each
		// block, then clear so later expand/collapse never replays it.
		if (play && count < blocks.length) return;
		const timer = window.setTimeout(() => setEntering(false), 420);
		return () => window.clearTimeout(timer);
	}, [entering, play, count, blocks.length]);
	useEffect(() => {
		if (!play || count >= blocks.length) return;
		const media = matchMedia("(prefers-reduced-motion: reduce)");
		const flush = () => show(Infinity);
		if (media.matches || document.hidden) {
			flush();
			return;
		}
		const previous = blocks[count - 1].node;
		const length = previous.type === "paragraph" && previous.children[0]?.type === "text" ? previous.children[0].value.length : 24;
		const timer = window.setTimeout(() => show((n) => n + 1), revealDelay(length));
		media.addEventListener("change", flush);
		document.addEventListener("visibilitychange", flush);
		return () => {
			window.clearTimeout(timer);
			media.removeEventListener("change", flush);
			document.removeEventListener("visibilitychange", flush);
		};
	}, [count, play, blocks]);
	const detail = folded && !all;
	const riskLines = detail && priority ? riskExcerpts(body) : [];
	return (
		<>
			{blocks.map(({ node, wide, report }, i) => {
				if ((play && i >= count) || (detail && (report || (i >= 4 && !wide) || i >= 10))) return null;
				const key = `${id}:${i}`;
				return (
					<div
						key={key}
						data-bubble={key}
						className={`co-bubble-them reply-bubble max-w-full rounded-[4px_15px_15px_15px] bg-muted px-[14px] py-2 text-body leading-[1.65]${wide ? " is-wide" : ""}${entering ? " is-entering" : ""}`}
						style={entering ? { animationDelay: `${Math.min(i, 4) * 32}ms` } : undefined}
					>
						<BubbleContent node={node} input={input} />
					</div>
				);
			})}
			{folded && (
				<div className="reply-more">
					{priority && detail && (
						<div role="status" className="reply-alert">
							{ct("请核对完整回复中的风险或待确认事项")}
							{riskLines.map((s, i) => (
								<div key={i}>{s}</div>
							))}
						</div>
					)}
					<button className="co-btn is-sm" onClick={read}>
						{ct("工作台查看原文")}
					</button>
					<button className="co-btn is-sm is-ghost" aria-expanded={all} onClick={() => setAll(!all)}>
						{ct(all ? "收起全文" : "展开全文")}
					</button>
				</div>
			)}
		</>
	);
}
