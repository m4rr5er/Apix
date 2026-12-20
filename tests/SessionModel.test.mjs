// The model shown in a session must match the selection passed to the runtime.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
const source = readFileSync(new URL("../app/ui/src/pages/SessionDetailPage.tsx", import.meta.url), "utf8");
const preference = readFileSync(new URL("../app/ui/src/components/modelPref.ts", import.meta.url), "utf8");
test("session spawn uses persisted model and thinking preferences", () => {
	assert.match(preference, /MODEL_STORAGE_KEY\s*=\s*"apix\.model"/);
	assert.match(preference, /THINKING_STORAGE_KEY\s*=\s*"apix\.thinking"/);
	assert.match(source, /const\s+model\s*=\s*readModelPref\(\)/);
	assert.match(source, /const\s+level\s*=\s*readThinkingPref\(\)/);
	assert.match(source, /piSpawnSession\(sessionId,\s*sessionCwd,\s*sessionPath\s*\|\|\s*undefined,\s*model\s*\|\|\s*undefined,\s*spawnPrompt\s*\|\|\s*undefined,\s*level\s*\|\|\s*undefined,\s*spawnHrTool\)/);
	assert.doesNotMatch(source, /piSpawnSession\(sessionId,\s*sessionCwd,\s*[^,]+,\s*undefined,/);
});
test("runtime selection drives the displayed model and switching failures surface", () => {
	assert.match(source, /runtime\.model\.provider/);
	assert.match(source, /runtime\.model\.id/);
	assert.match(source, /displayModel\s*=\s*switchingTo\s*\|\|\s*liveModel\s*\|\|\s*modelPref/);
	assert.match(source, /piSetModel\(sessionId,\s*model,\s*level\)[\s\S]{0,300}notify\(String\(err\)\)/);
});
