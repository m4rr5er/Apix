const BLOCK_RE = /(?:^|\n)\s*(\d{1,2})[.、]\s+/g;
const OPTION_RE = /(?:^|[\s；;])\(?([A-Ea-e])\)[\s]*/g;
function parseLeaderQuestions(text) {
  const matches = [];
  for (const m of text.matchAll(BLOCK_RE)) {
    matches.push({ index: m.index, num: Number(m[1]), end: m.index + m[0].length });
  }
  if (matches.length === 0) return null;
  if (text.slice(0, matches[0].index).trim().length > 0) return null;
  const questions = [];
  for (let i = 0; i < matches.length; i++) {
    const start = matches[i].end;
    const end = i + 1 < matches.length ? matches[i + 1].index : text.length;
    let block = text.slice(start, end).trim();
    block = block.replace(/^\d{1,2}[.、]\s+/, "");
    if (!block) continue;
    const optMatches = [];
    for (const m of block.matchAll(OPTION_RE)) {
      optMatches.push({ key: m[1].toUpperCase(), at: m.index, end: m.index + m[0].length });
    }
    const seen = /* @__PURE__ */ new Set();
    const opts = optMatches.filter((o) => {
      if (seen.has(o.key)) return false;
      seen.add(o.key);
      return true;
    });
    if (opts.length >= 2) {
      const body = block.slice(0, opts[0].at).trim();
      const options = opts.map((o, j) => {
        const segEnd = j + 1 < opts.length ? opts[j + 1].at : block.length;
        const seg = block.slice(o.end, segEnd).trim().replace(/[；;]\s*$/, "");
        return { key: o.key, text: seg };
      });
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
export {
  parseLeaderQuestions
};
