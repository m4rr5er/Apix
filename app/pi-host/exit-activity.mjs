import { randomUUID } from "node:crypto";

// Distinguish consecutive runs on a reused session. Streaming text never changes consent.
export function runActivity(receipt = () => {}) {
	const accepted = new Set(),
		tools = new Set();
	let uncertain = false;
	let operation = randomUUID(),
		running = false;
	return {
		begin() {
			operation = randomUUID();
		},
		accept(id, status) {
			if (!id) return;
			if (status === "handled") {
				receipt(id, "settled");
				return;
			}
			accepted.add(id);
		},
		interrupt() {
			for (const id of accepted) receipt(id, "unknown");
			accepted.clear();
		},
		observe(event) {
			// A known tool error/denial and a model error/retry frame are recorded
			// outcomes, not an unknown delivery. A terminal abort is also known:
			// the operator stopped the turn, or pi's own compaction called abort
			// before summarizing. Only a malformed settlement, missing/duplicate
			// tool boundaries, an unfinished tool or host loss leave the accepted
			// prompt unverified.
			if (event.type === "tool_execution_start") {
				if (!event.toolCallId || tools.has(event.toolCallId)) uncertain = true;
				else tools.add(event.toolCallId);
			}
			if (event.type === "tool_execution_end" && !tools.delete(event.toolCallId)) uncertain = true;
			if (["agent_start", "turn_start", "tool_execution_start", "compaction_start", "auto_retry_start"].includes(event.type)) operation = randomUUID();
			if (["agent_start", "turn_start", "auto_retry_start"].includes(event.type)) running = true;
			if (event.type === "agent_settled") {
				running = false;
				const clean = typeof event.aborted === "boolean" && !uncertain && !tools.size;
				for (const id of accepted) receipt(id, clean ? "settled" : "unknown");
				accepted.clear();
				tools.clear();
				uncertain = false;
			}
		},
		snapshot(session) {
			return accepted.size || running || session.isIdle !== true || session.isStreaming || session.isCompacting || session.isRetrying || session.pendingMessageCount > 0 ? operation : null;
		},
	};
}
export function exitActivity(sessions, completions, asks) {
	const busy = new Set(),
		operations = [];
	for (const [key, entry] of sessions) {
		const id = entry.activity.snapshot(entry.session);
		if (id) {
			busy.add(key);
			operations.push(id);
		}
	}
	for (const { sessionId } of asks.values()) busy.add(sessionId);
	for (const key of completions) busy.add("completion:" + key);
	return { busySessionIds: [...busy], operations, approvals: [...asks.keys()] };
}
