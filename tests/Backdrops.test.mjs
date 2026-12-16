import test from "node:test";
import assert from "node:assert/strict";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";
const { DEFAULT_BACKDROP_VARIANTS, shuffledRotation } = loadTsCommonJs("app/ui/src/components/backdrops/policy.ts");

test("welcome backdrop rotation never starts with the checker dither variant", () => {
	assert.equal(DEFAULT_BACKDROP_VARIANTS.includes("dither"), false);
	assert.deepEqual(new Set(DEFAULT_BACKDROP_VARIANTS), new Set(["globe", "sky", "cosmic", "mood", "reflect", "petals"]));
	const order = shuffledRotation(DEFAULT_BACKDROP_VARIANTS, () => 0.5);
	assert.deepEqual(new Set(order), new Set(DEFAULT_BACKDROP_VARIANTS));
	assert.equal(order.length, DEFAULT_BACKDROP_VARIANTS.length);
});
