import test from "node:test";
import assert from "node:assert/strict";
import { companyMeter } from "../app/pi-host/company-usage.mjs";

import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";
const { summarizeUsage, usageLimit } = loadTsCommonJs("app/ui/src/workbench/usagePolicy.ts");

test("weighted cache share excludes warmers and summaries but counts their known costs once", () => {
	const base = { kind: "work", input: 1, read: 8, write: 1, output: 10, known: 1, reports: 1, failed: 0, usd: 0.01, priced: 1 };
	const report = { groups: [base, { ...base, kind: "retry", input: 80, write: 0, read: 10, failed: 1 }, { ...base, kind: "warm", read: 1000 }, { ...base, kind: "compact", input: 1000, usd: null, priced: 0 }], missing: 1, limit: 2000, miss: { tokens: 22000 } };
	const result = summarizeUsage(report);
	assert.equal(result.share, 0.18);
	assert.equal(result.usd, 0.03);
	assert.equal(result.unknown, 1);
	assert.equal(result.unpriced, 2);
	assert.equal(result.failed, 1);
	assert.equal(result.alert, true);
	const empty = summarizeUsage({ groups: [], missing: 0, limit: 0 });
	assert.equal(empty.share, null);
	assert.equal(empty.usd, null);
	assert.equal(empty.alert, false);
	assert.equal(usageLimit("0"), 0);
	assert.equal(usageLimit("1000000000"), 1e9);
	for (const s of ["", "-1", "1e3", "1.2", "1000000001"]) assert.equal(usageLimit(s), null);
});
function fixture() {
	const rows = [];
	const meter = companyMeter((r) => rows.push(r));
	meter.bind("first");
	function end(input, cacheRead = 0, cacheWrite = 0, timestamp = 1, model = "alpha") {
		const event = { type: "message_end", message: { role: "assistant", provider: "local", model, timestamp, content: "private", usage: { input, cacheRead, cacheWrite, output: 1 } } };
		meter.observe(event);
		return event;
	}
	return { rows, meter, end };
}
test("cache misses use disjoint SDK buckets and sticky evidence, not provider TTLs", () => {
	const { rows, meter, end } = fixture();
	end(0, 219000);
	end(220000, 0, 0, 60001);
	end(0, 125000, 0, 90001);
	end(3000, 0, 125000, 750001);
	end(4000, 124000);
	end(0, 125000);
	end(4000, 124000);
	end(128000, 0, 0, 1500000, "other");
	assert.equal(rows[1].miss, 219000);
	assert.equal(rows[1].gap, 60000);
	assert.equal(rows[3].miss, 125000);
	assert.equal(rows[3].gap, 660000);
	assert.equal(rows[4].miss, 4000);
	assert.equal(rows[6].miss, 0);
	assert.equal(rows[7].changed, true);
	meter.observe({ type: "compaction_end", result: { summary: "private" } });
	end(128000);
	end(128000);
	assert.equal(rows[8].kind, "compact");
	assert.equal(rows[8].tokens, null);
	assert.equal(rows[9].miss + rows[10].miss, 0);
});
test("only finalized attempts count; identical paid retries and warmer usage are distinct", () => {
	const { rows, meter, end } = fixture();
	const event = end(12000);
	meter.observe(event);
	meter.observe({ type: "agent_end", messages: [event.message] });
	meter.observe({ type: "message_update", message: event.message });
	meter.observe({ type: "auto_retry_start" });
	end(12000);
	const entry = { type: "usage", id: "warm-1", kind: "cache_warm", provider: "local", model: "alpha", usage: { input: 1, cacheRead: 12000, cacheWrite: 0, output: 1 } };
	meter.observe({ type: "entry_appended", entry });
	meter.observe({ type: "entry_appended", entry: { ...entry } });
	meter.bind("second");
	end(12000);
	assert.deepEqual(
		rows.map((r) => r.kind),
		["model", "retry", "warm", "model"],
	);
	assert.equal(rows[3].scope, "second");
	assert.equal(rows[3].miss, 12000);
	assert.equal(JSON.stringify(rows).includes("private"), false);
	assert.equal(JSON.stringify(rows).includes("alpha"), false);
});
test("unknown and zero prices never become free, missing counters are not zero-filled", () => {
	const { rows, meter } = fixture();
	const usage = { input: 5, output: 4, cacheRead: 0, cacheWrite: 0 };
	for (const u of [{ input: 2 }, { ...usage, cost: { total: 0 } }, { ...usage, cost: { input: 0.1, output: 0.2, total: 0.3 } }, { ...usage, input: -2 }, { ...usage, cost: { total: 1, input: 1, output: 0 } }]) meter.observe({ type: "message_end", message: { role: "assistant", usage: u } });
	assert.equal(rows[0].tokens, null);
	assert.equal(rows[1].usd, null);
	assert.equal(rows[2].usd, 0.3);
	assert.equal(rows[3].tokens, null);
	assert.equal(rows[4].usd, null);
});
