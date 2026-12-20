// Session tool health: every load/branch switch must reconcile pi's active
// loadout with all declarable registered tools so a stale transcript snapshot
// can never leave the model with `Tool bash not found`.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const health = loadTsCommonJs("app/pi-host/extensions/apix-tool-health.ts");

test("declarable tools keep built-ins and extension tools while dropping non-direct exposures", () => {
	assert.equal(
		JSON.stringify(
			health.declarableToolNames([{ name: "read", exposure: "direct" }, { name: "bash" }, { name: "todo", exposure: "model-only" }, { name: "hidden-tool", exposure: "hidden" }, { name: "script-tool", exposure: "codemode" }, { name: "deferred-tool", exposure: "deferred" }, { name: "read", exposure: "direct" }]),
		),
		JSON.stringify(["read", "bash", "todo"]),
	);
});

test("loadout merge repairs missing tools, drops stale names, and preserves a toolless session", () => {
	assert.equal(health.mergedToolLoadout(["read", "bash", "todo"], ["read", "bash", "todo"]), null);
	assert.equal(health.mergedToolLoadout([], []), null);
	assert.equal(JSON.stringify(health.mergedToolLoadout(["todo"], ["read", "bash", "todo", "write"])), JSON.stringify(["todo", "read", "bash", "write"]));
	assert.equal(JSON.stringify(health.mergedToolLoadout(["read", "ghost"], ["read", "bash", "todo"])), JSON.stringify(["read", "bash", "todo"]));
});

test("session load and branch switch repair a degraded active loadout", async () => {
	const events = new Map();
	let active = ["todo"];
	const calls = [];
	const pi = {
		on(event, handler) {
			const list = events.get(event) ?? [];
			list.push(handler);
			events.set(event, list);
		},
		getAllTools() {
			return [
				{ name: "read", exposure: "direct" },
				{ name: "bash", exposure: "direct" },
				{ name: "edit", exposure: "direct" },
				{ name: "write", exposure: "direct" },
				{ name: "todo", exposure: "direct" },
				{ name: "context_budget", exposure: "direct" },
				{ name: "context_compress", exposure: "direct" },
				{ name: "codemode", exposure: "codemode" },
			];
		},
		getActiveTools() {
			return [...active];
		},
		setActiveTools(next) {
			calls.push([...next]);
			active = [...next];
		},
	};
	health.default(pi);
	assert.ok(events.get("session_start")?.length);
	assert.ok(events.get("session_tree")?.length);
	assert.ok(events.get("before_agent_start")?.length);
	assert.ok(events.get("agent_settled")?.length);

	await events.get("session_start")[0]({}, {});
	assert.equal(JSON.stringify(calls.at(-1)), JSON.stringify(["todo", "read", "bash", "edit", "write", "context_budget", "context_compress"]));
	assert.ok(active.includes("bash"));
	assert.ok(!active.includes("codemode"));

	// A second load with a complete loadout must be a no-op.
	const before = calls.length;
	await events.get("session_tree")[0]({}, {});
	assert.equal(calls.length, before);
});

test("a toolless session is never granted tools by the health check", async () => {
	const events = new Map();
	const calls = [];
	const pi = {
		on(event, handler) {
			events.set(event, handler);
		},
		getAllTools() {
			return [];
		},
		getActiveTools() {
			return [];
		},
		setActiveTools(next) {
			calls.push(next);
		},
	};
	health.default(pi);
	await events.get("session_start")({}, {});
	await events.get("before_agent_start")({}, {});
	assert.equal(JSON.stringify(calls), "[]");
});

test("host loads the tool health extension alongside apix-todo", () => {
	const host = readFileSync(new URL("../app/pi-host/host.mjs", import.meta.url), "utf8");
	assert.match(host, /\.filter\(\(f\) => f\.endsWith\("\.ts"\) && f !== "apix-todo-state\.ts"/);
	const todo = readFileSync(new URL("../app/pi-host/extensions/apix-todo.ts", import.meta.url), "utf8");
	assert.doesNotMatch(todo, /pi\.setActiveTools/);
});

test("plan mode's explicit read-only restriction is not undone by tool health", async () => {
	const events = new Map();
	let active = ["read", "bash"];
	const calls = [];
	let stateListener;
	const pi = {
		on(event, handler) {
			events.set(event, handler);
		},
		events: {
			on(event, callback) {
				if (event === "apix:plan-mode-state") stateListener = callback;
				return () => {};
			},
		},
		getAllTools() {
			return [
				{ name: "read", exposure: "direct" },
				{ name: "bash", exposure: "direct" },
				{ name: "edit", exposure: "direct" },
				{ name: "write", exposure: "direct" },
			];
		},
		getActiveTools() {
			return [...active];
		},
		setActiveTools(next) {
			calls.push([...next]);
			active = [...next];
		},
	};
	health.default(pi);
	stateListener({ restricted: true });
	await events.get("session_start")({}, {});
	assert.equal(JSON.stringify(calls), "[]");
	stateListener({ restricted: false });
	await events.get("before_agent_start")({}, {});
	assert.ok(active.includes("edit") && active.includes("write"));
});

test("plan mode announces its restriction state so tool health can yield", () => {
	const planMode = readFileSync(new URL("../app/pi-host/extensions/apix-plan-mode.ts", import.meta.url), "utf8");
	assert.match(planMode, /pi\.events\.emit\("apix:plan-mode-state", \{ restricted: planModeEnabled \}\)/);
});
