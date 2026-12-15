import test from "node:test";
import assert from "node:assert/strict";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";
const { validGroupTitle, validAuthor, validAddress, addressed } = loadTsCommonJs("app/ui/src/pages/groupPolicy.ts");
test("room address validates graphemes without creating mentions or rewriting quotes", () => {
	for (const val of ["", "   ", "林总", "e\u0301".repeat(24)]) assert.equal(validAddress(val), true);
	for (const val of ["@x", "A\n", "A\u202e", "\u3164", "林".repeat(25)]) assert.equal(validAddress(val), false);
	assert.equal(addressed("老板，收到。", "林总"), "林总，收到。");
	assert.equal(addressed("Boss, yes.", "Alex"), "Alex, yes.");
	assert.equal(addressed("老板，收到。"), "老板，收到。");
	for (const s of ["文中写着老板，收到。", "> 老板，收到。", "老板，收到。\n~~~\ncode"]) assert.equal(addressed(s, "阿林"), s);
});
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
