// Ordinary sessions must retain every user message operation after the workspace migration.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const component = readFileSync(new URL("../app/ui/src/components/UserBubble.tsx", import.meta.url), "utf8");
const detail = readFileSync(new URL("../app/ui/src/pages/SessionDetailPage.tsx", import.meta.url), "utf8");
test("session transcripts use the shared user bubble", () => {
	assert.match(component, /export\s+function\s+UserBubble/);
	assert.match(detail, /import\s*\{\s*UserBubble\s*\}\s*from\s*"\.\.\/components\/UserBubble"/);
	assert.match(detail, /<UserBubble\b/);
	assert.doesNotMatch(detail, /<div\s+className="tl-user-bubble">/);
});
test("copy, edit, fork and delete remain connected to the active session", () => {
	for (const name of ["onCopy", "onEditResend", "onFork", "onDelete", "piForkSession", "piNavigateTree", "piResolveUserEntry"]) assert.ok(detail.includes(name), name);
	assert.match(detail, /onFork:\s*\(\)\s*=>\s*void\s+forkAtEntry\(entry\)/);
	assert.match(detail, /onDelete:\s*\(\)\s*=>\s*void\s+deleteAtEntry\(entry\)/);
});
