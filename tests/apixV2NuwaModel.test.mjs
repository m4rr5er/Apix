// Nuwa forge model-routing regression contract.
// Incident shape: the composer displayed the stored qoder/... preference, but
// spawn passed undefined, so pi silently used its global deepseek default and
// the user saw an official-API-style 402. The lane's spawn must carry the same
// persisted preference contract as SessionDetailPage.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const source = readFileSync(new URL("../v2/ui/src/pages/NuwaForge.tsx", import.meta.url), "utf8");

test("forge spawn passes persisted model and thinking preference instead of undefined", () => {
	assert.match(source, /localStorage\.getItem\("apix\.model"\)/);
	assert.match(source, /localStorage\.getItem\("apix\.thinking"\)/);
	assert.match(
		source,
		/piSpawnSession\(lane\.session\.id, lane\.session\.cwd, undefined, model \|\| undefined, prompt, level \|\| undefined\)/,
	);
	assert.doesNotMatch(
		source,
		/piSpawnSession\(lane\.session\.id, lane\.session\.cwd, undefined, undefined, prompt\)/,
	);
});

test("runtime model truth drives the composer label and hot-switch failures surface", () => {
	assert.match(source, /lane\.modelKey = state\.model \? state\.model\.provider \+ "\/" \+ state\.model\.id/);
	assert.match(source, /const shownModel = lane\.modelKey \|\| displayModel/);
	assert.match(source, /prettyModelKey\(shownModel\)/);
	assert.match(source, /模型切换失败：/);
});
