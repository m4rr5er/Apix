import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync } from "node:fs";
import test from "node:test";

const tokens = readFileSync(new URL("../app/ui/src/tokens.css", import.meta.url), "utf8");
const diagram = readFileSync(new URL("../app/ui/src/components/DiagramBlock.tsx", import.meta.url), "utf8");
const mermaid = readFileSync(new URL("../app/ui/src/components/MermaidBlock.tsx", import.meta.url), "utf8");
const indexHtml = readFileSync(new URL("../app/ui/index.html", import.meta.url), "utf8");

function stack(name) {
	const match = tokens.match(new RegExp(`--font-${name}:([^;]+);`, "s"));
	assert.ok(match, `missing --${name} font stack`);
	return match[1].replace(/\s+/g, " ").trim();
}

test("all Apix UI roles prefer Google Sans for Latin and Noto Sans SC for Chinese", () => {
	for (const role of ["ui", "brand", "mono", "pixel", "code"]) {
		const value = stack(role);
		assert.match(value, /^"Google Sans",\s*"Noto Sans SC"/, `--font-${role} must lead with Google Sans then Noto Sans SC`);
		assert.doesNotMatch(value, /MiSans|JetBrains|ApixPlantin|ApixDepartureMono/, `--font-${role} still references a retired face`);
	}
});

test("Google Sans is bundled offline and declared for every used weight", () => {
	for (const weight of [400, 500, 600, 700]) {
		assert.match(tokens, new RegExp(`font-family: "Google Sans";[^}]*font-weight: ${weight};`, "s"));
	}
	for (const weight of [400, 500, 700]) {
		const file = new URL(`../app/ui/public/fonts/google-sans/GoogleSans-${weight}.woff2`, import.meta.url);
		assert.ok(existsSync(file), `missing Google Sans ${weight} font file`);
		assert.ok(statSync(file).size > 10000, `Google Sans ${weight} font file is unexpectedly small`);
	}
	assert.match(tokens, /url\("\/fonts\/google-sans\/GoogleSans-400\.woff2"\)/);
});

test("shell stops loading the retired MiSans runtime stylesheet", () => {
	assert.doesNotMatch(indexHtml, /MiSans/);
});

test("diagram renderers use the same Google Sans + Noto Sans SC stack", () => {
	assert.match(diagram, /"Google Sans", "Noto Sans SC"/);
	assert.match(diagram, /font-family="Google Sans, Noto Sans SC/);
	assert.match(mermaid, /fontFamily: "Google Sans, Noto Sans SC/);
	assert.doesNotMatch(diagram, /MiSans/);
	assert.doesNotMatch(mermaid, /MiSans/);
});
