// Markdown code decisions — shared by the timeline's code renderer.
//
// Three different things arrive as <code> and they must not look alike:
//   1. fenced blocks   → framed card, syntax colours, copy-all
//   2. long inline     → the model hands the operator a prompt to copy; inline
//      styling turns it into a wall of little boxes and there is no way to grab
//      it (operator report 2026-12: "直接套用了行内代码段的样式")
//   3. shell commands  → every line is independently runnable, so the block
//      gains per-line click-to-copy on top of copy-all

/** Language id out of react-markdown's class list (`language-bash`) — "" when absent. */
export function codeLanguageFromClass(className?: string): string {
	if (!className) return "";
	const match = /language-([\w+#.-]+)/.exec(className);
	return match ? match[1].toLowerCase() : "";
}

/**
 * Is this inline code actually a block of text the operator wants on the
 * clipboard? Multi-line inline code is always that (a fence was meant, or the
 * model pasted prose between backticks); so is a single very long run.
 */
export function isCopyableTextBlock(text: string): boolean {
	if (text.includes("\n")) return true;
	return text.trim().length >= 200;
}

// Shells and consoles: a line here is a command you can run on its own.
const COMMAND_LANGUAGES = new Set([
	"bash",
	"sh",
	"shell",
	"zsh",
	"fish",
	"ksh",
	"console",
	"shell-session",
	"shellscript",
	"powershell",
	"pwsh",
	"ps1",
	"cmd",
	"bat",
	"batch",
	"dos",
	"terminal",
]);

/** Does this fenced block hold runnable command lines? */
export function isCommandLanguage(language?: string): boolean {
	return COMMAND_LANGUAGES.has((language ?? "").trim().toLowerCase());
}

/** A line worth copying: blank padding is not a command. */
export function isCopyableCommandLine(line: string): boolean {
	return line.trim().length > 0;
}
