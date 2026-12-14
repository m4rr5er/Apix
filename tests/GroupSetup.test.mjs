import test from "node:test";
import assert from "node:assert/strict";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";
const { validGroupTitle, validAuthor } = loadTsCommonJs("app/ui/src/pages/groupPolicy.ts");
test("group titles trim surrounding whitespace and reject empty, control or overlong values", () => {
	for (const value of ["", "  ", "a\nb", "c".repeat(81)]) assert.equal(validGroupTitle(value), false);
	assert.equal(validGroupTitle("  项目 A  "), true);
	assert.equal(validGroupTitle("组".repeat(80)), true);
});
test("repository author validation accepts unicode and noreply addresses but not malformed pairs", () => {
	assert.equal(validAuthor("工程师 Chen", "dev+work@users.noreply.github.com"), true);
	for (const [user, email] of [
		["", "a@example.invalid"],
		["--local", "a@example.invalid"],
		["A", "a"],
		["A", "a@b@c"],
		["A", "x y@host"],
		["A", "a@"],
		["A<>", "a@b"],
	])
		assert.equal(validAuthor(user, email), false);
});
