// Regression: a brand-new session took a whole turn to appear in the workspace
// tree.
//
// Reported symptom (2026-12): send the first prompt of a new session and the
// folder tree stays empty until the assistant has finished replying.
//
// Two facts make this a UI problem, not a pi problem:
//   1. pi creates the session FILE at the first persisted user message, not at
//      spawn — SessionManager._persist() holds everything in memory until
//      _hasConversation() sees a user/assistant message ("keeps the prompt on
//      disk if the first turn never completes"). So the file exists ~1s after
//      Enter, not after the reply.
//   2. The workspace tree is disk truth: Sidebar builds it from sessionsAtom,
//      which only changes when a scan runs. The scans used to be: at turn
//      settle, and nowhere else — hence "the session shows up when the AI
//      answers".
//
// The fix asks for a (coalesced) rescan at that exact frame, so the tree row
// appears as soon as the file does.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const page = readFileSync(new URL("../app/ui/src/pages/SessionDetailPage.tsx", import.meta.url), "utf8");
const sidebar = readFileSync(new URL("../app/ui/src/components/Sidebar.tsx", import.meta.url), "utf8");
const atoms = readFileSync(new URL("../app/ui/src/atoms.ts", import.meta.url), "utf8");

test("the user-message frame is the moment the session becomes listable", () => {
	// pi persists at the user message; that frame is message_end with role user.
	// Asserts the trigger exists and is tied to that frame, not to turn end.
	assert.match(page, /type === "message_end" && \(p\.message as \{ role\?: unknown \} \| undefined\)\?\.role === "user"/);
	assert.match(page, /requestSessionRescan\(\)/);
});

test("the rescan is coalesced and cannot outlive the page", () => {
	// a full scan walks every session directory; several frames may announce the
	// same prompt (steer, multi-message turns)
	assert.match(page, /if \(rescanTimer !== undefined\) return;/);
	assert.match(page, /void rescanSessions\(\);\s*\}, 200\);/);
	assert.match(page, /if \(rescanTimer !== undefined\) window\.clearTimeout\(rescanTimer\);/);
});

test("the workspace tree has no other source of truth than the scan", () => {
	// documents WHY the early rescan is the fix: the tree cannot invent a row
	assert.match(sidebar, /const sessions = useAtomValue\(sessionsAtom\)/);
	const treeBlock = sidebar.slice(sidebar.indexOf("const tree = useMemo("), sidebar.indexOf("const openInMain"));
	assert.ok(!/openTabsAtom/.test(treeBlock), "a draft must not be faked into the tree — rows are disk truth");
	// and the scan is unconditional, so a rescan really re-reads the disk
	assert.match(atoms, /const list = await bridge\.sessionsScan\(\);/);
});
