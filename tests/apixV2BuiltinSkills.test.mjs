// Apix v2 bundled skill distribution contract.
// These skills are product behavior, not user customization: context handoff is
// referenced by the compaction extension, and diagram-json is the renderer-native
// drawing discipline. A clean install must carry them inside pi-host resources.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";

const REQUIRED = ["apix-context-handoff", "diagram-json"];

function readRepo(path) {
	return readFileSync(new URL("../" + path, import.meta.url), "utf8");
}

test("required product skills ship inside pi-host resources", () => {
	for (const name of REQUIRED) {
		const path = "v2/pi-host/skills/" + name + "/SKILL.md";
		assert.ok(existsSync(new URL("../" + path, import.meta.url)), path + " must be packaged");
		const body = readRepo(path);
		assert.match(body, new RegExp("^name: " + name + "$", "m"));
		assert.match(body, /^description: .+/m);
	}
});

test("host injects bundled skills as fallback paths without mutating the user's pi home", () => {
	const host = readRepo("v2/pi-host/host.mjs");
	assert.match(host, /function bundledSkillsPath\(\)/);
	assert.match(host, /loaderOptions\.additionalSkillPaths\s*=\s*\[bundledSkills\]/);
	assert.match(host, /if \(noSkills\)[\s\S]{0,180}else[\s\S]{0,180}additionalSkillPaths/);
	assert.doesNotMatch(host, /copyFileSync[\s\S]{0,300}\.pi[\/]+agent[\/]+skills/);
});

test("installer resource mapping carries the whole pi-host tree, including skills", () => {
	const conf = JSON.parse(readRepo("v2/src-tauri/tauri.conf.json"));
	const resources = conf.bundle?.resources ?? {};
	assert.equal(resources["../pi-host"], "pi-host");
});
