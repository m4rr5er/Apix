// Regression: every session appeared to share one composer.
//
// Reported symptom (2026-12): type half a prompt in session 1, switch to
// session 2, and session 1's text is sitting in the new session's box.
//
// Cause: the per-session draft map was consulted only when an entry existed —
// `if (saved) setDraft(saved)` — so entering a session with no stash left the
// previous session's text in place. Clearing is part of the same contract as
// restoring. The stash also covered text only, so image decks and paste chips
// bled across sessions the same way.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { composerFor, makeComposerStash } = loadTsCommonJs("app/ui/src/components/composerStash.ts");
// values come back from a vm sandbox: their Array/Object prototypes differ from
// this realm's, so structural comparison goes through JSON
const plain = (value) => JSON.parse(JSON.stringify(value));
const page = readFileSync(new URL("../app/ui/src/pages/SessionDetailPage.tsx", import.meta.url), "utf8");

test("entering a session with no stash empties the composer — it never keeps the previous session's", () => {
	const restored = composerFor(undefined);
	assert.equal(restored.text, "");
	assert.deepEqual(plain(restored), { text: "", images: [], pastes: [] });
});

test("the target session's own stash comes back whole, attachments included", () => {
	const stash = makeComposerStash("半句话", [{ id: "img1" }], [{ id: "p1" }]);
	const restored = composerFor(stash);
	assert.equal(restored.text, "半句话");
	assert.deepEqual(plain(restored), { text: "半句话", images: [{ id: "img1" }], pastes: [{ id: "p1" }] });
});

test("restoring copies the arrays so the two sides can never alias", () => {
	const images = [{ id: "img1" }];
	const stash = makeComposerStash("t", images, []);
	const restored = composerFor(stash);
	assert.notEqual(restored.images, images);
	restored.images.push({ id: "img2" });
	assert.equal(stash.images.length, 1, "the stash is unaffected by later composer edits");
});

test("an empty composer leaves no stash behind", () => {
	assert.equal(makeComposerStash("", [], []), null);
	// a single attachment is still worth keeping — the message is half-written
	assert.deepEqual(plain(makeComposerStash("", [{ id: "img1" }], [])), { text: "", images: [{ id: "img1" }], pastes: [] });
	assert.deepEqual(plain(makeComposerStash("x", [], [])), { text: "x", images: [], pastes: [] });
});

test("the page restores unconditionally and stashes all three parts", () => {
	assert.match(page, /const restored = composerFor\(sessionDrafts\.get\(sessionId\)\);/);
	assert.match(page, /setDraft\(restored\.text\);/);
	assert.match(page, /setImages\(restored\.images\);/);
	assert.match(page, /setPasteChips\(restored\.pastes\);/);
	// the exact bug: a guarded restore leaves the old text in the box
	assert.ok(!/if \(saved\) setDraft\(saved\)/.test(page), "restore must not be conditional on a stash existing");
	assert.match(page, /makeComposerStash\(draftRef\.current, imagesRef\.current, pastesRef\.current\)/);
});
