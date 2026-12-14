// Regression: the long-prompt bubble lost its expand affordance.
//
// Reported symptom (2026-12): after sending a long prompt, the bubble's 展开 pill
// was missing and the bottom fade with it — the text was simply guillotined at
// the clamp, so the rest of the instruction was unreachable. It looked random
// because the trigger was wrapping, not length.
//
// Cause: the clamp counts RENDERED lines (8 via -webkit-line-clamp) while the
// affordance was gated on the SOURCE text (`\n` count > 8 or length > 400). The
// message in the report is a 361-character, 7-newline prompt that wraps to 9+
// lines inside a 64ch bubble — long on screen, "short" by the old ruler.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { needsExpand } = loadTsCommonJs("app/ui/src/components/userBubbleClamp.ts");
const bubbleSource = readFileSync(new URL("../app/ui/src/components/UserBubble.tsx", import.meta.url), "utf8");

test("a bubble whose content exceeds the clamp offers the expand pill", () => {
	// 9 rendered lines vs the 8-line clamp: 20px per line
	assert.equal(needsExpand({ fullHeight: 180, clampedHeight: 160, expanded: false }), true);
});

test("a bubble that fits the clamp offers nothing", () => {
	assert.equal(needsExpand({ fullHeight: 140, clampedHeight: 160, expanded: false }), false);
});

test("subpixel line-height rounding is not overflow", () => {
	assert.equal(needsExpand({ fullHeight: 160.5, clampedHeight: 160, expanded: false }), false);
});

test("an unmeasured bubble claims nothing — no phantom 展开 on short messages", () => {
	assert.equal(needsExpand({ fullHeight: 0, clampedHeight: 0, expanded: false }), false);
	assert.equal(needsExpand({ fullHeight: Number.NaN, clampedHeight: 160, expanded: false }), false);
});

test("an expanded bubble keeps its 收起 handle", () => {
	// expanded is unclamped, so fullHeight === clampedHeight — the pill must
	// still exist or the operator can never collapse what they opened
	assert.equal(needsExpand({ fullHeight: 400, clampedHeight: 400, expanded: true }), true);
});

test("the affordance is decided by layout, not by counting the source string", () => {
	assert.ok(!/text\.length\s*>/.test(bubbleSource), "source-length gating is what hid the pill on wrapped prompts");
	assert.ok(!/text\.split\("\\n"\)\.length/.test(bubbleSource), "newline counting disagrees with rendered lines");
	assert.match(bubbleSource, /needsExpand\(\{\s*fullHeight,\s*clampedHeight/);
	assert.match(bubbleSource, /setProperty\("-webkit-line-clamp",\s*"unset"\)/, "the full height is read with the clamp released");
	assert.match(bubbleSource, /new ResizeObserver/, "a narrower window changes wrapping and must re-decide");
});
