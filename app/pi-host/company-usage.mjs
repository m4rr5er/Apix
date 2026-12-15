// One observer per live company session (or isolated completion). Never copy
// message bodies, raw model identifiers or tool data into the receipt stream.
const fields = ["input", "cacheRead", "cacheWrite", "output"];
function counters(usage) {
	const values = fields.map((k) => usage?.[k]);
	if (!values.every((v) => Number.isSafeInteger(v) && v >= 0 && v <= 1e9) || !values.some(Boolean)) return null;
	return values;
}
function estimate(tokens, cost) {
	// A zero-filled price table is common for custom endpoints and subscriptions.
	if (!tokens || !Number.isFinite(cost?.total) || cost.total <= 0 || cost.total > 1e6) return null;
	let sum = 0;
	for (const [i, k] of fields.entries()) {
		const v = cost[k] ?? 0;
		if (!Number.isFinite(v) || (tokens[i] ? v <= 0 : v !== 0)) return null;
		sum += v;
	}
	return Math.abs(sum - cost.total) <= 1e-8 * cost.total ? cost.total : null;
}

export function companyMeter(send) {
	let scope,
		previous,
		retry = false,
		seq = 0;
	const seen = new WeakSet();
	const warmed = new Set();
	function record(kind, message, failed) {
		const tokens = counters(message?.usage);
		const usd = estimate(tokens, message?.usage?.cost);
		const row = { scope, seq: ++seq, kind, failed, tokens, usd, miss: 0, gap: 0, changed: false };
		if (tokens && kind !== "compact") {
			const [input, read, write] = tokens;
			const size = input + read + write;
			const at = kind === "warm" ? Date.parse(message.timestamp) : message.timestamp;
			const model = `${message.provider}/${message.model}`;
			const cached = read + write > 0 || previous?.cached === true;
			if (size && previous && cached && kind !== "warm") {
				const miss = Math.min(size, previous.size) - read;
				if (miss > 1024) {
					row.miss = miss;
					row.changed = previous.model !== model;
					if (Number.isSafeInteger(at) && Number.isSafeInteger(previous.at)) row.gap = Math.max(0, at - previous.at);
				}
			}
			if (size) previous = { size, at, model, cached };
		}
		send(row);
	}
	return {
		bind(id) {
			scope = id;
			retry = false;
		},
		observe(event) {
			if (!scope || !event || seen.has(event)) return;
			seen.add(event);
			const { message, entry, type } = event;
			if (type === "auto_retry_start") retry = true;
			if (type === "entry_appended" && entry?.type === "branch_summary") previous = undefined;
			if (type === "compaction_end") {
				if (event.result && !event.aborted) previous = undefined;
				if (event.willRetry) retry = true;
				record("compact", event.result, !event.result || !!event.aborted);
			} else if (type === "entry_appended" && entry?.type === "usage" && entry.kind === "cache_warm") {
				if (warmed.has(entry.id)) return;
				if (entry.id) warmed.add(entry.id);
				if (warmed.size > 256) warmed.delete(warmed.values().next().value);
				record("warm", entry, false);
			} else if (type === "message_end" && message?.role === "assistant") {
				if (seen.has(message)) return;
				seen.add(message);
				record(retry ? "retry" : "model", message, ["aborted", "error"].includes(message.stopReason));
				retry = false;
			}
		},
		complete(message, failed) {
			if (scope) record("model", message, failed);
		},
	};
}
