// Apix bundled skill distribution contract.
// These skills are product behavior, not user customization: context handoff is
// referenced by the compaction extension, and diagram-design is the full
// editorial diagram authoring system. A clean install carries both inside pi-host resources.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";

const REQUIRED = ["apix-context-handoff", "diagram-design"];

function readRepo(path) {
	return readFileSync(new URL("../" + path, import.meta.url), "utf8");
}

test("required product skills ship inside pi-host resources", () => {
	for (const name of REQUIRED) {
		const path = "app/pi-host/skills/" + name + "/SKILL.md";
		assert.ok(existsSync(new URL("../" + path, import.meta.url)), path + " must be packaged");
		const body = readRepo(path);
		assert.match(body, new RegExp("^name: " + name + "$", "m"));
		assert.match(body, /^description: .+/m);
	}
});

test("diagram-design ships its type references, templates, scripts and license", () => {
	for (const path of ["app/pi-host/skills/diagram-design/references/type-flowchart.md", "app/pi-host/skills/diagram-design/references/style-guide.md", "app/pi-host/skills/diagram-design/assets/template.html", "app/pi-host/skills/diagram-design/scripts/export_svg.py", "app/pi-host/skills/diagram-design/LICENSE"])
		assert.ok(existsSync(new URL("../" + path, import.meta.url)), path + " must be packaged");
});

test("host injects bundled skills as fallback paths without mutating the user's pi home", () => {
	const host = readRepo("app/pi-host/host.mjs");
	assert.match(host, /function bundledSkillsPath\(\)/);
	assert.match(host, /loaderOptions\.additionalSkillPaths\s*=\s*\[bundledSkills\]/);
	assert.match(host, /if \(noSkills\)[\s\S]{0,180}else[\s\S]{0,180}additionalSkillPaths/);
	assert.doesNotMatch(host, /copyFileSync[\s\S]{0,300}\.pi[\/]+agent[\/]+skills/);
});

test("installer resource mapping carries the whole pi-host tree, including skills", () => {
	const conf = JSON.parse(readRepo("app/src-tauri/tauri.conf.json"));
	const resources = conf.bundle?.resources ?? {};
	assert.equal(resources["../pi-host"], "pi-host");
});
