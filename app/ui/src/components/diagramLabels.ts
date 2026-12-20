/**
 * Edge labels in the native diagram are often data lists such as
 * "可能的爱 8.6 / 黑球 8.7 / 欢迎来龙餐馆 8.7". Rendering that as one 350px
 * line in a dense layered graph guarantees collisions. Wrap it at semantic
 * separators first, then at word/character boundaries if a single fragment is
 * still too wide.
 */
export const DIAGRAM_LABEL_MAX_WIDTH = 168;

export type MeasureText = (text: string) => number;

function pushLine(lines: string[], line: string): string {
	const trimmed = line.trim();
	if (trimmed) lines.push(trimmed);
	return "";
}

/** Wrap one label into lines no wider than maxWidth. */
export function wrapDiagramLabel(text: string, maxWidth: number, measure: MeasureText): string[] {
	const source = text.trim();
	if (!source) return [""];
	if (measure(source) <= maxWidth) return [source];

	const lines: string[] = [];
	// Slashes/semicolons describe independent alternatives; keeping each one
	// on its own line is both shorter and easier to scan than a wall of text.
	const fragments = source.split(/\s*[\/／;；|]\s*/).filter((part) => part.length > 0);
	for (const fragment of fragments) {
		let line = "";
		const tokens = fragment.match(/\S+|\s+/g) ?? [fragment];
		for (const token of tokens) {
			if (/^\s+$/.test(token)) {
				if (line && !line.endsWith(" ")) line += " ";
				continue;
			}
			if (measure(token) > maxWidth) {
				line = pushLine(lines, line);
				for (const char of Array.from(token)) {
					if (line && measure(line + char) > maxWidth) line = pushLine(lines, line);
					line += char;
				}
				continue;
			}
			if (line && measure((line + token).trim()) > maxWidth) line = pushLine(lines, line);
			line += token;
		}
		pushLine(lines, line);
	}
	return lines.length > 0 ? lines : [source];
}