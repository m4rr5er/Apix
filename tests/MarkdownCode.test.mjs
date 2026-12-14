// Regression: markdown code surfaces in the timeline.
//
// Reported symptom (2026-12): a long prompt the assistant emitted as copyable
// text rendered as inline-code boxes (no frame, no copy affordance), and shell
// blocks carried no block styling at all. Cause: the timeline overrides
// markdown's `code` component (file chips + mermaid/diagram interception) and
// its block branch returned a bare <code> — which bypassed streamdown's code
// block entirely (no frame, no header, no shiki colours, no copy button).
//
// The discrimination that everything hangs on is what streamdown puts on that
// element: fenced/indented blocks arrive cloned with `data-block`, inline code
// does not. This test renders real markdown through the installed streamdown and
// asserts that contract, so a library upgrade that renames the marker fails here
// instead of silently flattening every code block back to bare text.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const rules = loadTsCommonJs("app/ui/src/components/markdownCodeRule.ts");
const { codeLanguageFromClass, isCommandLanguage, isCopyableCommandLine, isCopyableTextBlock } = rules;

// react/react-dom/streamdown must come from the v2 UI's own dependency tree —
// the repo root carries the v1 Electron copies.
const uiRequire = createRequire(new URL("../app/ui/package.json", import.meta.url));
const React = uiRequire("react");
const { renderToStaticMarkup } = uiRequire("react-dom/server");
const streamdownUrl = new URL("../app/ui/node_modules/streamdown/dist/index.js", import.meta.url).href;

/** The page's block/inline rule, verbatim in spirit: marker or language class. */
const isBlock = (props) => "data-block" in props || Boolean(codeLanguageFromClass(props.className));

async function probe(markdown) {
	const seen = [];
	const components = {
		code: (props) => {
			seen.push({ block: isBlock(props), language: codeLanguageFromClass(props.className), text: String(props.children ?? "") });
			return React.createElement("span", { "data-probe": "code" }, props.children);
		},
	};
	const { Streamdown } = await import(streamdownUrl);
	renderToStaticMarkup(React.createElement(Streamdown, { components, plugins: {} }, markdown));
	return seen;
}

test("a fenced block is recognised as a block and keeps its language", async () => {
	const [first] = await probe("```bash\nnpm run build\n```");
	assert.equal(first.block, true);
	assert.equal(first.language, "bash");
	assert.equal(first.text, "npm run build\n");
});

test("a fence without a language is still a block", async () => {
	const [first] = await probe("```\nplain text to copy\n```");
	assert.equal(first.block, true, "language class cannot be the only signal");
	assert.equal(first.language, "");
});

test("inline code stays inline", async () => {
	const [first] = await probe("run `npm run dev` first");
	assert.equal(first.block, false);
});

test("markdown folds newlines inside an inline span to spaces — length is what promotes it", async () => {
	// worth pinning: the promotion rule cannot rely on seeing '\n' in inline code,
	// because the markdown parser normalises it away. the reported block was a
	// LANGUAGE-LESS FENCE (a block, no class), which the old renderer emitted as
	// a bare <code> and the inline-code rule then painted line by line.
	const [first] = await probe("`" + "line one\nline two" + "`");
	assert.equal(first.block, false);
	assert.equal(first.text, "line one line two");
	assert.equal(isCopyableTextBlock(first.text), false, "two short lines are not a prompt to copy");
	assert.equal(isCopyableTextBlock("x".repeat(200)), true);
});

test("language ids come off the class list, lowercased", () => {
	assert.equal(codeLanguageFromClass("language-bash"), "bash");
	assert.equal(codeLanguageFromClass("shiki language-PowerShell extra"), "powershell");
	assert.equal(codeLanguageFromClass(undefined), "");
	assert.equal(codeLanguageFromClass("hljs"), "");
});

test("shell and console languages earn per-line copy; other languages do not", () => {
	for (const lang of ["bash", "sh", "zsh", "console", "powershell", "pwsh", "cmd", "bat", "SHELL"]) {
		assert.equal(isCommandLanguage(lang), true, lang);
	}
	for (const lang of ["", "json", "typescript", "python", "markdown"]) {
		assert.equal(isCommandLanguage(lang), false, lang);
	}
});

test("blank padding lines are not copy targets", () => {
	assert.equal(isCopyableCommandLine("npm run build"), true);
	assert.equal(isCopyableCommandLine("   "), false);
	assert.equal(isCopyableCommandLine(""), false);
});

test("a prompt between backticks is promoted, a symbol is not", () => {
	// the reported case: a whole instruction paragraph wrapped in single backticks
	assert.equal(isCopyableTextBlock("请先读 C:\\xhs_server\\note\\handoff\\LATEST.md。这是第3次交接。\n读完先不要动手。"), true);
	assert.equal(isCopyableTextBlock("x".repeat(220)), true);
	assert.equal(isCopyableTextBlock("npm run dev"), false);
	assert.equal(isCopyableTextBlock("available_count()"), false);
	assert.equal(isCopyableTextBlock("--login-keys-min"), false);
});

test("the timeline wires blocks to the code card and long inline code to the text card", () => {
	const page = readFileSync(new URL("../app/ui/src/pages/SessionDetailPage.tsx", import.meta.url), "utf8");
	assert.match(page, /<MarkdownCodeBlock code=\{text\} language=\{language\} variant="code" \/>/);
	assert.match(page, /<MarkdownCodeBlock code=\{text\} language="" variant="text" \/>/);
	assert.match(page, /"data-block" in rest/);
	const card = readFileSync(new URL("../app/ui/src/components/MarkdownCodeBlock.tsx", import.meta.url), "utf8");
	assert.match(card, /className=\{`md-code-copy/, "copy-all must live in the header");
	assert.match(card, /is-copyable/, "command lines must be click targets");
	assert.match(card, /selectionInside/, "copying must not fire while the operator selects text");
});
