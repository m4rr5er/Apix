// MarkdownCodeBlock — the timeline's one code surface.
//
// fenced block      → framed card, shiki colours, copy-all, per-line copy when
//                     the language is a shell/console
// long inline text  → same card without colours (prose the model wants copied)
//
// Why not streamdown's built-in CodeBlock: this app overrides the markdown `code`
// component (file chips, mermaid/diagram interception), which bypasses it — and
// its Tailwind classes are not scanned by this project's Tailwind config, so its
// chrome never renders anyway. A purpose-built card keeps one visual language
// with the rest of the timeline and needs no utility classes.
import { memo, useEffect, useMemo, useRef, useState } from "react";
import { useAtomValue } from "jotai";
import { code as codeHighlighter } from "@streamdown/code";
import { themeAtom } from "../atoms";
import { useT } from "../i18n";
import { MIcon } from "./MIcon";
import { isCommandLanguage, isCopyableCommandLine } from "./markdownCodeRule";

type HighlightedToken = { content: string; color?: string; htmlStyle?: Record<string, string> };
type HighlightResult = { tokens: HighlightedToken[][] };

/// The highlighter's public types take shiki's `BundledLanguage` union, but the
/// language here is a runtime string from the markdown fence. Declaring the
/// adapter once keeps that gap in a single annotated place.
type Highlighter = {
	supportsLanguage: (language: string) => boolean;
	getThemes: () => [unknown, unknown];
	highlight: (
		options: { code: string; language: string; themes: [unknown, unknown] },
		callback?: (result: HighlightResult | null) => void,
	) => HighlightResult | null;
};
const highlighter = codeHighlighter as unknown as Highlighter;

/// Streaming rewrites the block on every frame; tokenising each one would burn
/// the main thread for no visible gain. 140ms after the last change is still
/// "instant" to the eye and collapses a burst of deltas into one pass.
const HIGHLIGHT_DEBOUNCE_MS = 140;

function useHighlightedTokens(text: string, language: string, theme: "light" | "dark"): HighlightResult["tokens"] | null {
	const [tokens, setTokens] = useState<HighlightResult["tokens"] | null>(null);
	useEffect(() => {
		setTokens(null);
		if (!language || !highlighter.supportsLanguage(language)) return;
		const [lightTheme, darkTheme] = highlighter.getThemes();
		const chosen = theme === "light" ? lightTheme : darkTheme;
		let alive = true;
		const apply = (result: HighlightResult | null) => {
			if (alive && result?.tokens) setTokens(result.tokens);
		};
		const timer = window.setTimeout(() => {
			// same theme twice: we render one surface at a time and re-highlight on
			// a theme flip, so the light/dark CSS-variable dance is unnecessary.
			// a throwing tokenizer must cost colours, never the timeline — this runs
			// inside a timer, where an exception would surface as an unhandled error
			try {
				const immediate = highlighter.highlight({ code: text, language, themes: [chosen, chosen] }, apply);
				if (immediate) apply(immediate);
			} catch {
				/* plain text is a complete fallback */
			}
		}, HIGHLIGHT_DEBOUNCE_MS);
		return () => {
			alive = false;
			window.clearTimeout(timer);
		};
	}, [text, language, theme]);
	return tokens;
}

/// click-to-copy must not fire while the operator is selecting text inside the
/// block — copying a line they were halfway through highlighting is hostile
function selectionInside(target: Node | null): boolean {
	const selection = window.getSelection();
	if (!selection || selection.isCollapsed || !target) return false;
	return selection.containsNode(target, true);
}

async function copyText(text: string): Promise<boolean> {
	try {
		await navigator.clipboard.writeText(text);
		return true;
	} catch {
		return false;
	}
}

export const MarkdownCodeBlock = memo(function MarkdownCodeBlock({
	code,
	language,
	variant,
}: {
	code: string;
	language: string;
	/// "code": fenced block. "text": promoted long inline code — the model is
	/// handing the operator something to copy, so it wraps and gets no colours.
	variant: "code" | "text";
}) {
	const t = useT();
	const theme = useAtomValue(themeAtom);
	const body = useMemo(() => code.replace(/\n+$/, ""), [code]);
	const lines = useMemo(() => body.split("\n"), [body]);
	const commandBlock = variant === "code" && isCommandLanguage(language);
	const tokens = useHighlightedTokens(body, variant === "code" ? language : "", theme);
	const [copied, setCopied] = useState<"all" | number | null>(null);
	const copyTimer = useRef<number | undefined>(undefined);
	useEffect(() => () => window.clearTimeout(copyTimer.current), []);

	const flash = (what: "all" | number) => {
		setCopied(what);
		window.clearTimeout(copyTimer.current);
		copyTimer.current = window.setTimeout(() => setCopied(null), 1400);
	};
	const copyAll = async () => {
		if (await copyText(body)) flash("all");
	};
	const copyLine = async (index: number) => {
		if (await copyText(lines[index])) flash(index);
	};

	const label = variant === "text" ? t("文本") : language || t("代码");
	return (
		<div className={`md-code${variant === "text" ? " is-text" : ""}${commandBlock ? " is-command" : ""}`} data-lang={language || undefined}>
			<div className="md-code-head">
				<span className="md-code-lang">{label}</span>
				<button type="button" className={`md-code-copy${copied === "all" ? " is-copied" : ""}`} onClick={() => void copyAll()} data-tip={t("复制全文")} aria-label={t("复制全文")}>
					<MIcon name={copied === "all" ? "check" : "content_copy"} size={13} />
					<span>{copied === "all" ? t("已复制") : t("复制")}</span>
				</button>
			</div>
			<div className={`md-code-body${commandBlock ? " is-command" : ""}`}>
				{lines.map((line, index) => {
					const copyable = commandBlock && isCopyableCommandLine(line);
					const tokenLine = tokens?.[index];
					const content = tokenLine && tokenLine.length > 0
						? tokenLine.map((token, tokenIndex) => (
							<span key={tokenIndex} style={token.color || token.htmlStyle?.color ? { color: token.color ?? token.htmlStyle?.color } : undefined}>
								{token.content === "" ? " " : token.content}
							</span>
						))
						: line === "" ? "\u00a0" : line;
					if (!copyable) {
						return (
							<div key={index} className="md-code-line">
								{content}
							</div>
						);
					}
					return (
						<div
							key={index}
							role="button"
							tabIndex={0}
							className={`md-code-line is-copyable${copied === index ? " is-copied" : ""}`}
							data-tip={t("点击复制这一行")}
							onClick={(event) => {
								if (selectionInside(event.currentTarget)) return;
								void copyLine(index);
							}}
							onKeyDown={(event) => {
								if (event.key !== "Enter" && event.key !== " ") return;
								event.preventDefault();
								void copyLine(index);
							}}
						>
							<span className="md-code-line-text">{content}</span>
							<span className="md-code-line-copy" aria-hidden="true">
								<MIcon name={copied === index ? "check" : "content_copy"} size={12} />
							</span>
						</div>
					);
				})}
			</div>
		</div>
	);
});
