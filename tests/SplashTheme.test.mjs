// Splash theme cache + liquid-glass wiring: cold launch must pick the persisted
// theme/wordmark before the shell appears, without any network assets.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

test("theme preference cache normalizes, persists and resolves system mode", () => {
	const ui = loadTsCommonJs("app/ui/src/uiState.ts");
	const store = new Map();
	const storage = {
		getItem: (k) => (store.has(k) ? store.get(k) : null),
		setItem: (k, v) => store.set(k, v),
		removeItem: (k) => store.delete(k),
	};
	assert.equal(ui.normalizeThemePref("light"), "light");
	assert.equal(ui.normalizeThemePref("system"), "system");
	assert.equal(ui.normalizeThemePref("bogus"), "dark");
	assert.equal(ui.readThemePref(storage), "dark");
	ui.writeThemePref("light", storage);
	assert.equal(store.get("apix.ui.theme"), "light");
	assert.equal(ui.readThemePref(storage), "light");
	assert.equal(ui.resolveThemePref("system", true), "light");
	assert.equal(ui.resolveThemePref("system", false), "dark");
	assert.equal(ui.resolveThemePref("dark", true), "dark");
});

test("splash renders the theme-matched Apix wordmark after settings settle", () => {
	const splash = readFileSync(new URL("../app/ui/src/components/Splash.tsx", import.meta.url), "utf8");
	assert.match(splash, /settingsReady/);
	assert.match(splash, /theme === "light" \? blueSvg : whiteSvg/);
	assert.match(splash, /LiquidGlassLogoReveal/);
	const main = readFileSync(new URL("../app/ui/src/main.tsx", import.meta.url), "utf8");
	assert.match(main, /document\.documentElement\.dataset\.theme = resolveThemePref/);
	const atoms = readFileSync(new URL("../app/ui/src/atoms.ts", import.meta.url), "utf8");
	assert.match(atoms, /writeThemePref\(normalizeThemePref\(result\.theme\)/);
	assert.match(atoms, /writeThemePref\(normalizeThemePref\(patch\.theme\)/);
	const engine = readFileSync(new URL("../app/ui/src/components/LiquidGlassLogoReveal.tsx", import.meta.url), "utf8");
	assert.match(engine, /createLiquidGlassRenderer/);
	assert.doesNotMatch(engine, /fetch\(|https?:\/\//);
});

test("startup prefetches the active session history and switches reuse the cache", () => {
	const splash = readFileSync(new URL("../app/ui/src/components/Splash.tsx", import.meta.url), "utf8");
	assert.match(splash, /prefetchSessionHistory\(path\)/);
	const page = readFileSync(new URL("../app/ui/src/pages/SessionDetailPage.tsx", import.meta.url), "utf8");
	assert.match(page, /peekSessionHistory\(sessionPath\)/);
	assert.match(page, /loadSessionHistory\(sessionPath\)/);
	assert.match(page, /invalidateSessionHistory\(session\.path/);
	const cache = readFileSync(new URL("../app/ui/src/pages/sessionHistoryCache.ts", import.meta.url), "utf8");
	assert.match(cache, /const cache = new Map/);
	assert.match(cache, /const inflight = new Map/);
});
