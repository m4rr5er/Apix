// v2 live-process regression: the operator must see an in-progress thinking
// row as soon as pi emits assistant message_start. Waiting for provider-specific
// thinking_delta frames makes the UI look dead during preflight and is exactly
// how "completed rows appear all at once" regressions re-enter.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const source = readFileSync(new URL("../app/ui/src/pages/sessionDetailEvents.ts", import.meta.url), "utf8");

test("assistant message_start materializes the live thinking row", () => {
	assert.match(source, /event\.type === "message_start"/);
	assert.match(source, /kind === "thinking_start"/);
	assert.match(source, /streaming: thinkingNow/);
});

test("tool execution frames still upsert running rows by toolCallId", () => {
	assert.match(source, /event\.type === "tool_execution_end"/);
	assert.match(source, /running: !ended/);
	assert.match(source, /row\.tool\?\.id === id/);
});
