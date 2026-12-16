import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const companyEn = loadTsCommonJs("app/ui/src/companyCopy.ts").companyEn;
const i18n = loadTsCommonJs("app/ui/src/i18n.ts", {
	stubs: { jotai: { useAtomValue: () => null }, "./atoms": { settingsAtom: {} } },
});
const hasHan = (s) => /[\u3400-\u9fff]/.test(s);

function stripComments(source) {
	return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
}

test("every literal t() and ct() key in the formal UI has an English entry", () => {
	const missing = [];
	let total = 0;
	const scan = (file) => {
		const src = stripComments(fs.readFileSync(file, "utf8"));
		const re = /\b(t|ct)\(\s*("([^"\n]*)"|'([^'\n]*)')/g;
		let m;
		while ((m = re.exec(src))) {
			const key = m[3] ?? m[4];
			if (!hasHan(key)) continue;
			total++;
			const ok = m[1] === "ct" ? companyEn[key] !== undefined : i18n.translate(key, "en") !== key;
			if (!ok) missing.push(path.relative(root, file) + ": " + m[1] + "(" + key + ")");
		}
	};
	const walk = (dir) => {
		for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
			const full = path.join(dir, entry.name);
			if (entry.isDirectory()) walk(full);
			else if (/\.(ts|tsx)$/.test(entry.name) && !/copy\.ts$|i18n\.ts$/.test(entry.name)) scan(full);
		}
	};
	walk(path.join(root, "app/ui/src"));
	assert(total > 1000, "expected the formal UI scan to cover its translation calls");
	assert.deepEqual(missing, []);
});

test("every avatar style field label has an English entry", () => {
	const src = fs.readFileSync(path.join(root, "app/ui/src/company.ts"), "utf8");
	const start = src.indexOf("const PROP_LABEL");
	const end = src.indexOf("export const propLabel", start);
	assert(start >= 0 && end > start);
	const missing = [];
	for (const m of src.slice(start, end).matchAll(/^\s*\w+:\s*"([^"]+)",/gm)) {
		if (hasHan(m[1]) && companyEn[m[1]] === undefined) missing.push(m[1]);
	}
	assert.deepEqual(missing, []);
});

test("ordinary session tool rows translate through the active translator", () => {
	const { getToolPhrase } = loadTsCommonJs("app/ui/src/pages/toolPhrase.ts");
	const tr = (s) => ({ 读取: "Read", 行起: "from line", 工具: "Tools", 执行: "Run" })[s] ?? s;
	const enRead = getToolPhrase("read", { path: "report.html", offset: "12" }, tr);
	assert.equal(enRead.verb, "Read");
	assert.equal(enRead.object, "report.html (from line 12)");
	const zhRead = getToolPhrase("read", { path: "report.html", offset: "12" });
	assert.equal(zhRead.verb, "读取");
	assert.equal(zhRead.object, "report.html（12 行起）");
	assert.equal(getToolPhrase("bash", { command: "git status" }, tr).verb, "Run");
});
