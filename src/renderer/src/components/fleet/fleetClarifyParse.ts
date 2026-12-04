/**
 * 指挥官澄清问题的结构化解析（纯函数，渲染层专用）。
 *
 * 指挥官输出契约是自由文本编号问题（`1. … 2. …`），选项内联 `A) … B) …`。
 * 渲染层解析成 问题块+选项行 的结构；解析不出编号结构时返回 null，调用方回退纯文本渲染——
 * 零契约风险，且对全部历史 clarifyLog 生效。
 */

export type ClarifyOption = { key: string; text: string };
export type ClarifyQuestion = { index: number; body: string; options: ClarifyOption[] };

/** 编号块切分：`1.`/`2、` 起始，兼容中文顿号与空白差异。 */
const BLOCK_RE = /(?:^|\n)\s*(\d{1,2})[.、]\s+/g;
/** 选项标记：A) 或 (a) 形态，字母 A-E——前缀只需非字母数字（中文冒号/问号/分号/空白都算边界），
 * 避免「怎么算？A)」「选哪种：A)」这类紧贴中文标点的首选项漏检；字母数字前缀才排除（防 figA) 式误吞）。 */
const OPTION_RE = /(?:^|[^\p{L}\p{N}])\(?([A-Ea-e])\)\s*/gu;

export function parseLeaderQuestions(text: string): ClarifyQuestion[] | null {
	const matches: { index: number; num: number; end: number }[] = [];
	for (const m of text.matchAll(BLOCK_RE)) {
		matches.push({ index: m.index, num: Number(m[1]), end: m.index + m[0].length });
	}
	if (matches.length === 0) return null;
	// 首个编号前的导言非空则结构不纯，回退纯文本（ preamble 极少见，不值得为它设计排版）
	if (text.slice(0, matches[0].index).trim().length > 0) return null;

	const questions: ClarifyQuestion[] = [];
	for (let i = 0; i < matches.length; i++) {
		const start = matches[i].end;
		const end = i + 1 < matches.length ? matches[i + 1].index : text.length;
		let block = text.slice(start, end).trim();
		// 剥双重编号：service 曾统一补序号而模型也自带编号，历史数据形如「1. 落盘…」套在「1. 」里
		block = block.replace(/^\d{1,2}[.、]\s+/, "");
		if (!block) continue;

		const optMatches: { key: string; at: number; end: number }[] = [];
		for (const m of block.matchAll(OPTION_RE)) {
			optMatches.push({ key: m[1].toUpperCase(), at: m.index, end: m.index + m[0].length });
		}
		// 同字母重复出现视为正文误命中（如引用前文选项），只在首次出现的不同字母序列才认
		const seen = new Set<string>();
		const opts = optMatches.filter((o) => {
			if (seen.has(o.key)) return false;
			seen.add(o.key);
			return true;
		});

		if (opts.length >= 2) {
			const body = block.slice(0, opts[0].at).trim();
			const options: ClarifyOption[] = opts.map((o, j) => {
				const segEnd = j + 1 < opts.length ? opts[j + 1].at : block.length;
				// 段尾分隔分号不影响阅读但影响视觉干净度，剥掉
				const seg = block
					.slice(o.end, segEnd)
					.trim()
					.replace(/[；;]\s*$/, "");
				return { key: o.key, text: seg };
			});
			// 选项文本全空是误解析（正文括号撞车），降级为无选项问题
			if (options.every((o) => o.text.length === 0)) {
				questions.push({ index: matches[i].num, body: block, options: [] });
			} else {
				questions.push({ index: matches[i].num, body, options });
			}
		} else {
			questions.push({ index: matches[i].num, body: block, options: [] });
		}
	}
	return questions.length > 0 ? questions : null;
}
