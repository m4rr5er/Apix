// Queue wire composition — what actually goes to pi for a queued message.
//
// Extracted from the session page so the background queue pump can send a
// queued message for a session that is not on screen: both paths must produce
// byte-identical prompts, or the same message would behave differently
// depending on which tab happened to be open.
import type { QueuedMessage } from "../atoms";

/// Pasted text up to this size rides inline; beyond it pi gets a file pointer
/// instead (a 200KB paste inside a prompt is a token bomb, not a prompt).
const INLINE_CAP = 100 * 1024;

export function composeQueueWire(text: string, pastes: QueuedMessage["pastes"]): string {
	if (!pastes || pastes.length === 0) return text;
	const parts = [text];
	for (const p of pastes) {
		if (p.bytes <= INLINE_CAP) parts.push(p.content);
		else parts.push(`[用户粘贴的长文本已存为文件：${p.path} — 请先用 read 工具读取完整内容再回应]`);
	}
	return parts.filter(Boolean).join("\n");
}
