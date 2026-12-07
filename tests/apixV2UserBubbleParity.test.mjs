// User-bubble parity contract: ordinary chat and Nuwa forge must share the
// same component rather than maintaining parallel visual/action copies. The
// forge actions are not decorative: copy/edit-resend/fork/delete all wire to
// real lane behavior or pi tree operations.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const component = readFileSync(new URL("../v2/ui/src/components/UserBubble.tsx", import.meta.url), "utf8");
const detail = readFileSync(new URL("../v2/ui/src/pages/SessionDetailPage.tsx", import.meta.url), "utf8");
const forge = readFileSync(new URL("../v2/ui/src/pages/NuwaForge.tsx", import.meta.url), "utf8");

test("both ordinary chat and forge import the shared UserBubble", () => {
	assert.match(component, /export function UserBubble/);
	assert.match(detail, /import \{ UserBubble \} from "\.\.\/components\/UserBubble"/);
	assert.match(forge, /import \{ UserBubble \} from "\.\.\/components\/UserBubble"/);
	assert.doesNotMatch(forge, /<div className="tl-user-bubble">/);
});

test("forge wires the full user-bubble action set", () => {
	for (const needle of ["onCopy", "onEditResend", "onFork", "onDelete", "piForkSession", "piNavigateTree", "piResolveUserEntry"]) {
		assert.ok(forge.includes(needle), "missing " + needle);
	}
});
