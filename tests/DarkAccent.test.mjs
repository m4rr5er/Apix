import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const settings = readFileSync(new URL("../app/ui/src/components/settings/surface.css", import.meta.url), "utf8");
const notebook = readFileSync(new URL("../app/ui/src/notebook/notebook.css", import.meta.url), "utf8");
const sidebar = readFileSync(new URL("../app/ui/src/components/Sidebar.tsx", import.meta.url), "utf8");
const appCss = readFileSync(new URL("../app/ui/src/app.css", import.meta.url), "utf8");

test("dark settings keep accents neutral gray/white and avoid hardcoded blue controls", () => {
	assert.match(settings, /\.pref-center\.dark\{[^}]*--blue:#e5e7eb;[^}]*--sel:#2f3136;[^}]*--info:#e5e7eb;/s);
	assert.doesNotMatch(settings, /#2465dc|#2469ec|#195edb/);
	assert.match(settings, /\.pref-center \.toggle\[aria-checked=true\]\{background:var\(--blue\)\}/);
});

test("dark notebook keeps white-gray links/actions while light theme retains blue", () => {
	assert.match(notebook, /#notebook \{[^}]*--note-action: #e5e7eb;[^}]*--note-action-ink: #18181b;[^}]*--note-link: #e5e7eb;/s);
	assert.match(notebook, /html\[data-theme="light"\] #notebook \{[^}]*--note-action: #3269e8;[^}]*--note-link: var\(--note-action\);/s);
	assert.match(notebook, /html\[data-theme="dark"\] #notebook \.notebook-empty-folder \{ filter: grayscale\(1\);/);
});

test("sidebar transition keeps workspace mounted and crossfades fixed-width layers", () => {
	assert.match(sidebar, /sidebar-expanded-layer/);
	assert.match(sidebar, /sidebar-rail-layer/);
	assert.doesNotMatch(sidebar, /is-animating/);
	assert.match(sidebar, /style=\{\{ width \}\}/);
	assert.match(sidebar, /<WorkspaceSection query=\{inRoom \? query : ""\} \/>/);
	assert.match(appCss, /\.sidebar:not\(\.is-collapsed\) \.sidebar-expanded-layer \{[^}]*transition: opacity 160ms var\(--ease\);/s);
	assert.match(appCss, /\.sidebar:not\(\.is-collapsed\) \.sidebar-rail-layer \{[^}]*transition: opacity 160ms var\(--ease\);/s);
	assert.match(appCss, /\.sidebar \{[^}]*transition: width 180ms var\(--ease\);/s);
	assert.match(appCss, /\.sidebar-workspace-shell \{[^}]*contain: layout paint style;/s);
	assert.doesNotMatch(appCss, /\.sidebar\.is-animating/);
	assert.match(appCss, /\.sidebar-expanded-layer\.is-hidden \.theme-switch-thumb,\s*\.sidebar-rail-layer\.is-hidden \.theme-switch-thumb \{[^}]*view-transition-name: none;/s);
	assert.match(appCss, /\.sidebar-expanded-layer\.is-hidden \.sidebar-brand-stack,\s*\.sidebar-rail-layer\.is-hidden \.sidebar-brand-stack/s);
});
