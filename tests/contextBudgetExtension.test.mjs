// pi-deck-context-budget 扩展（resources/extensions/pi-deck-context-budget.ts）的行为测试。
// 用 createTsSandbox 真实执行扩展代码，注入假 pi API 捕获注册的工具与事件 handler：
// - 两个工具（context_budget/context_compress）+ session_compact 钩子必须注册——
//   基线纪律引用这些工具，注册名漂移会让纪律悬空；
// - 水位分级文案正确（危险/警戒/充裕），usage 缺失时诚实报未知；
// - context_compress 必须以 customInstructions 触发压缩且含 focus 与台账恢复指令；
// - 压缩完成后必须注入恢复消息（display:false、triggerTurn:true——机制级触发器）。
import assert from "node:assert/strict";
import test from "node:test";
import { createTsSandbox } from "./helpers/createTsSandbox.mjs";

function loadExtension() {
	const tools = new Map();
	const handlers = new Map();
	const sentMessages = [];
	const pi = {
		registerTool(def) {
			tools.set(def.name, def);
		},
		on(event, handler) {
			handlers.set(event, handler);
			return () => handlers.delete(event);
		},
		sendMessage(message, options) {
			sentMessages.push({ message, options });
		},
	};
	const sandbox = createTsSandbox();
	const extension = sandbox("resources/extensions/pi-deck-context-budget.ts");
	extension.default(pi);
	return { tools, handlers, sentMessages };
}

function makeCtx({ usage, compactCalls = [] } = {}) {
	return {
		getContextUsage: () => usage,
		compact: (opts) => compactCalls.push(opts),
	};
}

test("注册面：两个工具 + session_compact 钩子（基线纪律的引用不得悬空）", () => {
	const { tools, handlers } = loadExtension();
	assert.ok(tools.has("context_budget"), "context_budget 工具缺失");
	assert.ok(tools.has("context_compress"), "context_compress 工具缺失");
	assert.ok(handlers.has("session_compact"), "session_compact 钩子缺失");
});

test("context_budget：分级文案正确，usage 缺失诚实报未知", async () => {
	const { tools } = loadExtension();
	const budget = tools.get("context_budget");

	const danger = await budget.execute("c1", {}, undefined, undefined, makeCtx({ usage: { tokens: 170000, contextWindow: 200000, percent: 85 } }));
	assert.match(danger.content[0].text, /85%/);
	assert.match(danger.content[0].text, /危险/);

	const warn = await budget.execute("c2", {}, undefined, undefined, makeCtx({ usage: { tokens: 130000, contextWindow: 200000, percent: 65 } }));
	assert.match(warn.content[0].text, /警戒/);

	const plenty = await budget.execute("c3", {}, undefined, undefined, makeCtx({ usage: { tokens: 40000, contextWindow: 200000, percent: 20 } }));
	assert.match(plenty.content[0].text, /充裕/);

	const unknown = await budget.execute("c4", {}, undefined, undefined, makeCtx({ usage: undefined }));
	assert.match(unknown.content[0].text, /水位未知/);
	const nullTokens = await budget.execute("c5", {}, undefined, undefined, makeCtx({ usage: { tokens: null, contextWindow: 200000, percent: null } }));
	assert.match(nullTokens.content[0].text, /水位未知/);
});

test("context_compress：customInstructions 含摘要纪律+focus+台账恢复指令", async () => {
	const { tools } = loadExtension();
	const compress = tools.get("context_compress");
	const compactCalls = [];
	const ctx = makeCtx({ compactCalls });
	const result = await compress.execute("c1", { focus: "调试中的签名算法" }, undefined, undefined, ctx);

	assert.equal(compactCalls.length, 1, "必须触发一次压缩");
	const instructions = compactCalls[0].customInstructions;
	assert.match(instructions, /worklog\.md/);
	assert.match(instructions, /调试中的签名算法/, "focus 必须进入压缩指令");
	assert.match(instructions, /重读 worklog\.md/);
	assert.match(result.content[0].text, /压缩已触发/);
});

test("session_compact：机制级注入恢复指令（display:false / triggerTurn:true）", async () => {
	const { handlers, sentMessages } = loadExtension();
	await handlers.get("session_compact")({ type: "session_compact", reason: "threshold" }, {});
	assert.equal(sentMessages.length, 1);
	const { message, options } = sentMessages[0];
	assert.match(message.content, /重读 worklog\.md/);
	assert.equal(message.display, false, "恢复指令不进 UI 展示");
	assert.equal(options.triggerTurn, true, "必须触发新 turn——否则指令进了上下文却没人读");
	assert.equal(message.customType, "pi-deck-compact-recovery");
});
