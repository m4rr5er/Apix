import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (rel) => readFileSync(new URL("../" + rel, import.meta.url), "utf8");
const tokens = read("app/ui/src/tokens.css");
const company = read("app/ui/src/company.css");
const staff = read("app/ui/src/pages/staff.css");
const appCss = read("app/ui/src/app.css");
const avatarSheet = read("app/ui/src/pages/EmployeeAvatar.tsx");

test("all avatar surfaces use the desktop-icon rounded square silhouette", () => {
	assert.match(tokens, /--radius-avatar:\s*22%;/);
	assert.match(company, /\.co-av \{[\s\S]*?border-radius:\s*var\(--radius-avatar\);\s*overflow:\s*hidden;/);
	assert.match(company, /\.co-av-btn \{[^}]*border-radius:\s*var\(--radius-avatar\)/);
	assert.match(company, /\.co-cluster \{[^}]*border-radius:\s*var\(--radius-avatar\)/);
	assert.match(company, /\.co-cluster i \{[^}]*border-radius:\s*var\(--radius-avatar\)/);
	assert.match(staff, /\.staff \.av \{ border-radius:var\(--radius-avatar\)/);
	assert.match(staff, /\.staff \.photo \{[^}]*border-radius:var\(--radius-avatar\)/);
	assert.match(appCss, /\.cib-av \{[^}]*border-radius:\s*var\(--radius-avatar\)/);
	assert.match(appCss, /\.ident-av \{[^}]*border-radius:\s*var\(--radius-avatar\)/);
	assert.match(appCss, /\.apix-agent-mark\.is-employee \{[^}]*border-radius:\s*var\(--radius-avatar\)/);
	assert.match(appCss, /\.apix-agent-mark\.is-apix img \{[^}]*border-radius:\s*var\(--radius-avatar\)/);
	assert.match(avatarSheet, /style=\{\{ borderRadius: "var\(--radius-avatar\)" \}\}/);
});
