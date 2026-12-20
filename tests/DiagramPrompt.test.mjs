// Apix diagram-first prompt contract.
// The prompt is behavior-critical host configuration: if it regresses, models
// flatten branching repair plans into unreadable inline-code arrow chains even
// though the v2 renderer has a native diagram pipeline.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { DIAGRAM_APPEND } from "../app/pi-host/prompts/diagram-append.mjs";

test("diagram prompt makes implicit branching structures diagram-first", () => {
	assert.match(DIAGRAM_APPEND, /even if the user did not explicitly ask/i);
	assert.match(DIAGRAM_APPEND, /如果\/否则\/成功\/失败\/重试\/回退/);
	assert.match(DIAGRAM_APPEND, /NEVER flatten[\s\S]*inline-code chain/i);
	assert.match(DIAGRAM_APPEND, /Do not use Mermaid/i);
});

test("diagram prompt embeds the diagram-design HTML fence contract", () => {
	const fence = DIAGRAM_APPEND.match(/```diagram\s*([\s\S]*?)```/);
	assert.ok(fence, "prompt must show the exact diagram fence shape");
	assert.match(fence[1], /<!DOCTYPE html>/i);
	assert.match(fence[1], /<svg>/i);
	assert.match(DIAGRAM_APPEND, /diagram-design\*\* skill|diagram-design skill/i);
	assert.match(DIAGRAM_APPEND, /54 types/);
	assert.match(DIAGRAM_APPEND, /NO <script>/);
	assert.match(DIAGRAM_APPEND, /sandboxed frame/);
});

test("pi-host wires the shared diagram append into interactive session prompts", () => {
	const source = readFileSync(new URL("../app/pi-host/host.mjs", import.meta.url), "utf8");
	assert.match(source, /import\s*\{\s*DIAGRAM_APPEND\s*\}\s*from\s*["']\.\/prompts\/diagram-append\.mjs["']/);
	assert.match(source, /const\s+appends\s*=\s*\[[^\]]*\bDIAGRAM_APPEND\b[^\]]*\]/);
});

test("host injects the exact bundled skill path and blocks whole-disk searches", () => {
	const host = readFileSync(new URL("../app/pi-host/host.mjs", import.meta.url), "utf8");
	assert.match(host, /Bundled diagram-design skill path/);
	assert.match(host, /diagram-design", "SKILL\.md"/);
	assert.match(host, /Do NOT run find \//);
	assert.match(host, /const bundledSkills = noSkills \? null : bundledSkillsPath\(\);\s*if \(typeof systemPrompt/);
	const shell = readFileSync(new URL("../app/pi-host/extensions/apix-shell-proxy.ts", import.meta.url), "utf8");
	assert.match(shell, /DEFAULT_SHELL_TIMEOUT_SECONDS = 180/);
	assert.match(shell, /ROOT_SCAN/);
	assert.match(shell, /Root-wide filesystem search blocked/);
});
