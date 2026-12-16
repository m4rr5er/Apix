import test from "node:test";
import assert from "node:assert/strict";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";
const { relativeTime } = loadTsCommonJs("app/ui/src/companyTime.ts");
const en = { 刚刚: "just now", 分钟前: "min ago", 小时前: "h ago", 天前: "d ago" };
const t = (key) => en[key] ?? key;
test("relative time uses the active language and falls back to Chinese", () => {
	const now = Date.now();
	assert.equal(relativeTime(now - 1_000, t), "just now");
	assert.equal(relativeTime(now - 2 * 60_000, t), "2 min ago");
	assert.equal(relativeTime(now - 3 * 3_600_000, t), "3 h ago");
	assert.equal(relativeTime(now - 4 * 86_400_000, t), "4 d ago");
	assert.equal(relativeTime(now - 2 * 60_000), "2 分钟前");
	assert.equal(relativeTime(null, t), "");
});
