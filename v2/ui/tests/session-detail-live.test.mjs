import assert from "node:assert/strict";
import test, { after, before } from "node:test";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { preview } from "vite";

// Run against `npm --prefix v2/ui run build`. Only the Tauri boundary is fake;
// the app, event handlers, Markdown parser, and layout are the production ones.
const session = {
	id: "test-chat",
	path: "C:/fixtures/chat.jsonl",
	cwd: "C:/fixtures",
	created_ms: 1,
	modified_ms: 1,
	size_bytes: 1,
	first_user_text: "Previous prompt",
	has_header: true,
};
const history = [
	{ kind: "message", role: "user", text: "Previous prompt" },
	{ kind: "message", role: "assistant", text: "Previous reply", model: "fixture-model", provider: "fixture", duration_ms: 900 },
];
const reply = (text) => ({ role: "assistant", content: [{ type: "text", text }], model: "fixture-model", provider: "fixture", stopReason: "stop" });

let server;
let browser;
let url;
before(async () => {
	server = await preview({ root: fileURLToPath(new URL("../", import.meta.url)), configFile: false, preview: { host: "127.0.0.1", port: 0 } });
	url = `http://127.0.0.1:${server.httpServer.address().port}`;
	browser = await chromium.launch({ executablePath: process.env.APIX_TEST_BROWSER });
});
after(async () => {
	await browser?.close();
	await server?.close();
});

async function openChat(t, runtimeState = { isIdle: false, isStreaming: true, isCompacting: false }) {
	const page = await browser.newPage({ viewport: { width: 950, height: 800 }, reducedMotion: "reduce" });
	page.setDefaultTimeout(6000);
	t.after(() => page.close());
	await page.addInitScript(({ session, history, runtimeState }) => {
		localStorage.setItem("apix.ui.active", JSON.stringify(session));
		localStorage.setItem("apix.ui.tabs", JSON.stringify([session]));

		const callbacks = new Map();
		const listeners = new Map();
		let callbackId = 0;
		let historyReads = 0;
		const requests = [];
		const emit = (event, payload) => {
			for (const id of listeners.get(event) ?? []) callbacks.get(id)?.({ event, id, payload });
		};
		window.__chatFixture = {
			sendEvent: (payload) => emit("pihost://event", { sessionId: session.id, payload }),
			requests,
			get historyReads() { return historyReads; },
		};
		window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: (event, id) => listeners.get(event)?.delete(id) };
		window.__TAURI_INTERNALS__ = {
			metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main", windowLabel: "main" } },
			transformCallback(fn) {
				callbacks.set(++callbackId, fn);
				return callbackId;
			},
			async invoke(command, args) {
				switch (command) {
					case "plugin:event|listen": {
						if (!listeners.has(args.event)) listeners.set(args.event, new Set());
						listeners.get(args.event).add(args.handler);
						return args.handler;
					}
					case "plugin:event|unlisten": return null;
					case "projects_list": return [];
					case "settings_get": return {};
					case "sessions_scan": return [session];
					case "sessions_rename": session.custom_title = args.title; return null;
					case "sessions_read_history": historyReads++; return history;
					case "pi_spawn_session": return { model: { provider: "fixture", id: "fixture-model" } };
					case "pi_prompt": requests.push(args.message); return { accepted: true, status: "started" };
					case "pi_get_state": return runtimeState;
					case "pi_get_stats": return { stats: null };
					case "providers_list": return { providers: [], qoder: { configured: false, models: [] } };
					case "security_get_level": return { level: "standard", levels: [] };
					default: return null;
				}
			},
		};
	}, { session, history, runtimeState });
	await page.goto(url);
	await page.locator(".splash").waitFor({ state: "hidden" });
	await page.getByText("Previous reply", { exact: true }).waitFor();
	return page;
}

async function emit(page, ...events) {
	await page.evaluate(async (events) => {
		for (const event of events) window.__chatFixture.sendEvent(event);
		await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
	}, events);
}

async function send(page, text) {
	const input = page.locator(".composer-input");
	await input.fill(text);
	await input.press("Enter");
}

test("thinking is visible from its start and stops pulsing when reasoning ends", async (t) => {
	const page = await openChat(t);
	await send(page, "Start thinking");
	const part = (thinking) => ({ role: "assistant", content: [{ type: "thinking", thinking }] });
	await emit(page,
		{ type: "agent_start" },
		{ type: "turn_start" },
		{ type: "message_update", message: part(""), assistantMessageEvent: { type: "thinking_start", contentIndex: 0 } },
	);
	assert.match(await page.locator(".thinking-row.is-streaming").allTextContents().then((rows) => rows.join()), /正在思考/);
	await emit(page, { type: "message_update", message: part("A real reasoning preview"), assistantMessageEvent: { type: "thinking_delta", delta: "A real reasoning preview" } });
	assert.equal(await page.locator(".thinking-row.is-streaming .thinking-preview").textContent(), "A real reasoning preview");
	await emit(page, { type: "message_update", message: part("A real reasoning preview"), assistantMessageEvent: { type: "thinking_end" } });
	assert.equal(await page.locator(".thinking-row").count(), 1);
	assert.equal(await page.locator(".thinking-row.is-streaming").count(), 0);
	assert.equal(await page.locator(".working-indicator").count(), 1);
});

test("renaming the current chat leaves its running tool in place without rereading history", async (t) => {
	const page = await openChat(t);
	await send(page, "Use a tool");
	await emit(page, { type: "turn_start" }, { type: "tool_execution_start", toolCallId: "call-1", toolName: "bash", args: { command: "example" } });
	assert.equal(await page.locator(".tool-row.is-running").count(), 1);
	assert.match(await page.locator(".tool-duration.is-live").textContent(), /执行中/);
	const readsBefore = await page.evaluate(() => window.__chatFixture.historyReads);
	await page.locator(".tree-session").filter({ hasText: "Previous prompt" }).click({ button: "right" });
	await page.getByRole("menuitem", { name: "重命名" }).click();
	const rename = page.locator(".tree-session-rename");
	await rename.fill("Renamed while working");
	await rename.press("Enter");
	await page.getByRole("heading", { name: "Renamed while working" }).waitFor();
	assert.equal(await page.locator(".tool-row.is-running").count(), 1);
	assert.equal(await page.evaluate(() => window.__chatFixture.historyReads), readsBefore);
	await page.locator(".tool-row .tool-trigger").click();
	await emit(page, { type: "tool_execution_update", toolCallId: "call-1", toolName: "bash", partialResult: { content: [{ type: "text", text: "Still running" }] } });
	assert.equal(await page.locator(".tool-row.is-running .tool-result").textContent(), "Still running");
	await emit(page, { type: "tool_execution_end", toolCallId: "call-1", toolName: "bash", durationMs: 2100, result: { content: [{ type: "text", text: "Done" }] } });
	assert.equal(await page.locator(".tool-row").count(), 1);
	assert.equal(await page.locator(".tool-row.is-running").count(), 0);
	assert.equal(await page.locator(".tool-row .tool-result").textContent(), "Done");
});

test("only settlement publishes a turn footer and releases queued prompts", async (t) => {
	const page = await openChat(t);
	await send(page, "First prompt");
	await send(page, "Queued prompt");
	const step = reply("Interim progress");
	const final = reply("Final reply");
	const footer = (text) => page.locator(".tl-assistant").filter({ hasText: text }).locator(".tl-turn-meta");
	await emit(page,
		{ type: "agent_start" },
		{ type: "turn_start" },
		{ type: "message_start", message: step },
		{ type: "message_end", message: step },
		{ type: "turn_end", message: step },
		{ type: "agent_end", messages: [step], willRetry: false },
	);
	assert.equal(await page.locator(".working-indicator").count(), 1);
	assert.equal(await footer("Previous reply").count(), 1);
	assert.equal(await footer("Interim progress").count(), 0);
	assert.deepEqual(await page.evaluate(() => window.__chatFixture.requests), ["First prompt"]);
	await emit(page,
		{ type: "agent_start" },
		{ type: "turn_start" },
		{ type: "message_end", message: final },
		{ type: "turn_end", message: final },
		{ type: "agent_end", messages: [final], willRetry: false },
	);
	assert.equal(await footer("Final reply").count(), 0);
	await emit(page, { type: "agent_settled", aborted: false });
	assert.equal(await footer("Final reply").count(), 1);
	assert.equal(await footer("Interim progress").count(), 0);
	assert.deepEqual(await page.evaluate(() => window.__chatFixture.requests), ["First prompt", "Queued prompt"]);
});

test("a missing settlement frame falls back to confirmed SDK idle", async (t) => {
	const page = await openChat(t, { isIdle: true, isStreaming: false, isCompacting: false });
	await send(page, "Legacy event stream");
	const final = reply("Idle reply");
	await emit(page, { type: "turn_start" }, { type: "message_end", message: final }, { type: "agent_end", messages: [final] });
	const footer = page.locator(".tl-assistant").filter({ hasText: "Idle reply" }).locator(".tl-turn-meta");
	assert.equal(await footer.count(), 0);
	await footer.waitFor();
	assert.equal(await page.locator(".working-indicator").count(), 0);
});

test("settlement after abort stops transient rows without draining the queue", async (t) => {
	const page = await openChat(t);
	await send(page, "Start a tool");
	await send(page, "Do not send this yet");
	await emit(page,
		{ type: "turn_start" },
		{ type: "tool_execution_start", toolCallId: "call-2", toolName: "bash", args: { command: "example" } },
		{ type: "agent_settled", aborted: true },
	);
	assert.equal(await page.locator(".working-indicator").count(), 0);
	assert.equal(await page.locator(".tool-row.is-running").count(), 0);
	assert.equal(await page.locator(".tl-abort-pill").count(), 1);
	assert.equal(await page.locator(".tl-turn-meta").count(), 1);
	assert.deepEqual(await page.evaluate(() => window.__chatFixture.requests), ["Start a tool"]);
});

test("long inline code wraps within the message while fenced code still scrolls", async (t) => {
	const page = await openChat(t);
	await page.setViewportSize({ width: 720, height: 700 });
	await send(page, "Show snippets");
	const final = reply(`Inline \`${"a".repeat(360)}\` stays readable.\n\n\`\`\`text\n${"b".repeat(360)}\n\`\`\``);
	await emit(page, { type: "turn_start" }, { type: "message_start", message: final }, { type: "message_end", message: final }, { type: "agent_end", messages: [final] }, { type: "agent_settled" });
	const inline = page.locator(".tl-markdown p code");
	const measured = await inline.evaluate((code) => {
		const range = document.createRange();
		range.selectNodeContents(code);
		const measure = code.closest(".tl-markdown").getBoundingClientRect();
		const fragments = [...range.getClientRects()];
		return { lines: fragments.length, inside: fragments.every((r) => r.right <= measure.right + 1) };
	});
	assert.ok(measured.lines > 1, "inline code must wrap even without spaces");
	assert.ok(measured.inside, "every line should remain within the message");
	const block = page.locator(".tl-markdown pre, .tl-markdown code[class*='language-']:not(pre *)");
	await block.waitFor({ state: "attached" });
	assert.ok(await block.evaluate((code) => {
		for (let el = code; el && !el.classList.contains("tl-markdown"); el = el.parentElement) {
			const { overflowX } = getComputedStyle(el);
			if ((overflowX === "auto" || overflowX === "scroll") && el.scrollWidth > el.clientWidth) return true;
		}
		return false;
	}, undefined, { timeout: 3000 }), "fenced code should keep its own horizontal scroll");
});
