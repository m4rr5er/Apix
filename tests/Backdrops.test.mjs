import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";
const { DEFAULT_BACKDROP_VARIANTS, shuffledRotation } = loadTsCommonJs("app/ui/src/components/backdrops/policy.ts");

test("welcome backdrop rotation never starts with the checker dither variant", () => {
	assert.equal(DEFAULT_BACKDROP_VARIANTS.includes("dither"), false);
	assert.deepEqual(new Set(DEFAULT_BACKDROP_VARIANTS), new Set(["globe", "sky", "cosmic", "mood", "reflect", "petals"]));
	const order = shuffledRotation(DEFAULT_BACKDROP_VARIANTS, () => 0.5);
	assert.deepEqual(new Set(order), new Set(DEFAULT_BACKDROP_VARIANTS));
	assert.equal(order.length, DEFAULT_BACKDROP_VARIANTS.length);
});

const petals = readFileSync(new URL("../app/ui/src/components/backdrops/MoonlitPetals.tsx", import.meta.url), "utf8");

test("petals backdrop bakes incrementally, stamps flowers and defers WebGL work", () => {
	assert.match(petals, /function makeBudget\(alive: \(\) => boolean\): Budget/);
	assert.match(petals, /performance\.now\(\) - start < 4\) return true/);
	assert.match(petals, /const maxWork = 360/);
	assert.match(petals, /await new Promise<void>\(\(resolve\) => requestAnimationFrame\(\(\) => resolve\(\)\)\)/);
	assert.match(petals, /const geoCache = new Map<string, Geo>\(\)/);
	assert.match(petals, /const sceneCache = new Map<string, any>\(\)/);
	assert.match(petals, /const flowerSprite = \(ci: number\) =>/);
	assert.match(petals, /g\.drawImage\(sprite, -size \/ 2, -size \/ 2, size, size\)/);
	assert.match(petals, /const ensureWarp = \(\) =>/);
	assert.match(petals, /if \(act\) ensureWarp\(\)/);
	assert.match(petals, /canvas\.style\.opacity = "1"/);
});
