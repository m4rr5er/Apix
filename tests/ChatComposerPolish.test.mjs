import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const root = new URL("../", import.meta.url);
const read = (rel) => readFileSync(new URL(rel, root), "utf8");
const session = read("app/ui/src/pages/SessionDetailPage.tsx");
const contextMeter = read("app/ui/src/components/ContextMeter.tsx");
const deck = read("app/ui/src/components/ComposerImageDeck.tsx");
const promote = read("app/ui/src/components/PromptEnhanceStage.tsx");
const promptHelper = read("app/ui/src/components/promptEnhance.ts");
const liqToggle = read("app/ui/src/components/LiquidThemeToggle.tsx");
const sidebar = read("app/ui/src/components/Sidebar.tsx");
const appCss = read("app/ui/src/app.css");
const i18n = read("app/ui/src/i18n.ts");
const atoms = read("app/ui/src/atoms.ts");
const backdrops = read("app/ui/src/components/backdrops/index.tsx");
const userBubble = read("app/ui/src/components/UserBubble.tsx");

const meterModel = loadTsCommonJs("app/ui/src/components/contextMeterModel.ts");
const promptModel = loadTsCommonJs("app/ui/src/components/promptEnhance.ts");

test("context kinds preserve the real total while giving every meter category a share", () => {
	const kinds = meterModel.buildContextKinds([{ text: "这是一个用于测试上下文估算的较长提示词" }], 175600);
	assert.equal(
		kinds.reduce((n, k) => n + k.tokens, 0),
		175600,
	);
	assert.equal(kinds.length, 5);
	assert.deepEqual(kinds.map((k) => k.name).join(","), "System,Tools,Files,Chat,Memory");
	assert.ok(kinds.find((k) => k.id === "chat").tokens > 0);
	assert.ok(kinds.find((k) => k.id === "mem").tokens > 0);
	const huge = meterModel.buildContextKinds([{ text: "x".repeat(2_000_000) }], 524600);
	assert.equal(
		huge.reduce((n, k) => n + k.tokens, 0),
		524600,
	);
	for (const kind of huge) assert.ok(kind.tokens > 0, kind.id);
	assert.ok(huge.find((k) => k.id === "chat").tokens < 524600);
	assert.ok(meterModel.buildContextKinds([], 0).every((k) => k.tokens === 0));
	assert.equal(meterModel.contextPercentText(0.878), "88%");
	assert.equal(meterModel.contextPercentText(null), "—");
});

test("streaming tokenizer preserves every character for CJK and Latin text", () => {
	const text = "请围绕以下需求：\nhello world\n5. 验收标准。";
	const tokens = promptModel.tokenizeStreamText(text);
	assert.equal(tokens.join(""), text);
	assert.ok(tokens.length > 5);
});

test("composer context meter, percentage trigger and extras replace the old popup", () => {
	assert.match(session, /import \{ ContextMeter \} from "\.\.\/components\/ContextMeter"/);
	assert.match(session, /buildContextKinds\(entries, ctxTokens \?\? 0\)/);
	assert.match(session, /<ContextMeter/);
	assert.match(contextMeter, /className="ctx-grid"/);
	assert.match(contextMeter, /ctx-stat/);
	assert.match(contextMeter, /ctx-trigger-pct/);
	assert.match(contextMeter, /useT\(\)/);
	assert.match(contextMeter, /t\("上下文"\)/);
	assert.match(contextMeter, /t\("压缩"\)/);
	assert.match(contextMeter, /KIND_LABELS/);
	assert.match(contextMeter, /chat: "聊天"/);
	assert.match(contextMeter, /files: "文件"/);
	assert.doesNotMatch(contextMeter, />\s*Context\s*</);
	assert.doesNotMatch(contextMeter, />\s*Compact\s*</);
	assert.doesNotMatch(contextMeter, /csp-compact-btn/);
});

test("composer stats stays centered under the card and vertically balanced", () => {
	const composerRule = appCss.match(/\.session-detail:not\(\.is-draft\) \.composer \{([^}]*)\}/)?.[1] ?? "";
	const statsRule = appCss.match(/\.session-detail:not\(\.is-draft\) \.composer-stats \{([^}]*)\}/)?.[1] ?? "";
	assert.match(composerRule, /padding-bottom:\s*9px/);
	assert.match(statsRule, /grid-column:\s*2/);
	assert.match(statsRule, /justify-self:\s*center/);
	assert.match(statsRule, /margin-top:\s*9px/);
});

test("image deck stays outside the composer card with multi-image tray and drag snap-back", () => {
	assert.match(deck, /export const MAX_DECK_IMAGES = 12/);
	assert.match(deck, /className="composer-image-stack"/);
	assert.match(deck, /if \(activeIds\.length < 2\) return;/);
	assert.match(deck, /csw-tray/);
	assert.match(deck, /is-leaving/);
	assert.match(deck, /is-entering/);
	assert.doesNotMatch(deck, /csw-tag|粘贴图片/);
	assert.match(session, /<ComposerImageDeck images=\{images\}/);
	assert.match(session, /onDrop=/);
	assert.match(session, /MAX_DECK_IMAGES/);
	assert.match(appCss, /\.composer-image-stack \.csw-card\.is-leaving/);
	assert.match(appCss, /\.composer-image-stack \.csw-tray\.is-open/);
});

test("liquid theme toggle replaces the old switch with spring/stretch behavior", () => {
	assert.match(sidebar, /<LiquidThemeToggle/);
	assert.match(sidebar, /onChange=\{\(light\) => setTheme\(light \? "light" : "dark"\)\}/);
	assert.match(liqToggle, /className="theme-switch liq-sw"/);
	assert.match(liqToggle, /requestAnimationFrame\(step\)/);
	assert.match(liqToggle, /setPointerCapture/);
	assert.match(appCss, /\.theme-switch\.liq-sw/);
	assert.match(appCss, /\.theme-switch \.liq-thumb/);
});

test("prompt enhancement uses local auto_awesome icon, particles, loading dots, streaming and BorderBeam", () => {
	assert.match(session, /<EnhanceIcon \/>/);
	assert.match(session, /burstEnhanceParticles\(enhanceBtnRef\.current, theme === "light"\)/);
	assert.match(session, /<PromptEnhanceStage/);
	assert.match(session, /className="composer-beam"/);
	assert.match(session, /<div data-beam-bloom \/>/);
	assert.match(promote, /<circle cx="4" cy="12" r="2"/);
	assert.match(promote, /<animate/);
	assert.match(promote, /stream-word/);
	assert.match(promote, /stream-caret/);
	assert.match(promptHelper, /enhance-particle/);
	assert.match(appCss, /@property --beam-angle-apixbeamd/);
	assert.match(appCss, /\[data-beam="apixbeaml"\]/);
	assert.doesNotMatch(session, /提示词优化——把粗糙的草稿/);
});

test("new composer copy has English translations", () => {
	for (const key of ["增强提示词——把粗糙的草稿改写成更清晰的指令", "正在增强提示词", "最多添加 12 张图片", "张图片", "已添加图片", "输入 / 输出", "缓存命中率", "会话平均", "缓存读 / 写", "会话费用"]) {
		assert.ok(i18n.includes(`"${key}":`), `missing i18n key: ${key}`);
	}
});

test("draft start surface reuses the external-left deck grid and keeps one backdrop stable", () => {
	assert.match(session, /const virginDraft = session\?\.virgin === true/);
	assert.match(session, /else if \(virginDraft\) \{\s*setLoadState\("ready"\)/);
	assert.match(backdrops, /const epochPicks = new Map<number, BackdropVariant>\(\)/);
	assert.match(backdrops, /const cached = epochPicks\.get\(epoch\)/);
	assert.match(atoms, /set\(backdropEpochAtom, \(n\) => n \+ 1\)/);
	assert.match(appCss, /\.session-detail\.is-draft \.composer \{[\s\S]*?display:\s*grid/);
	assert.match(appCss, /\.session-detail\.is-draft \.composer-above \{ grid-column: 2; grid-row: 1; \}/);
	assert.match(appCss, /\.session-detail\.is-draft \.composer-image-stack \{ grid-column: 1; grid-row: 2; \}/);
	assert.match(appCss, /\.session-detail\.is-draft \.composer-beam \{ grid-column: 2; grid-row: 2; width: 100%; \}/);
});

test("a lone image stays upright while two or more keep the CardSwap tilt", () => {
	assert.match(deck, /function slot\(k: number, count: number\): string \{[\s\S]*?if \(count <= 1\) return "translate3d\(0,0,0\)"/);
	assert.match(deck, /slot\(k, activeCount\)/);
	assert.match(userBubble, /images\.length > 1[\s\S]*?skewY\(5deg\)[\s\S]*?"translate3d\(0, 0, 0\)"/);
});
