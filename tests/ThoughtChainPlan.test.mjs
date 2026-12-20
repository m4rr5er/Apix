// Thought chain = current task's hierarchical todo plan (subtasks + grandchildren).
// Pins the pure plan state, the history parser, and the "current task only" UI contract.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const todo = loadTsCommonJs("app/pi-host/extensions/apix-todo-state.ts");
const plan = loadTsCommonJs("app/ui/src/pages/todoPlan.ts");

test("replace builds a hierarchical plan from preorder depth and formats indented text", () => {
	const result = todo.reduceTodoState(todo.emptyTodoState(), {
		action: "replace",
		items: [
			{ text: "定位卡顿", depth: 0, status: "in_progress" },
			{ text: "检查文件关联", depth: 1 },
			{ text: "读取注册表", depth: 2 },
			{ text: "检查磁盘队列", depth: 1 },
			{ text: "给出修复方案", depth: 0 },
		],
	});
	assert.equal(result.ok, true);
	const todos = result.state.activePlan.todos;
	assert.equal(
		JSON.stringify(todos.map((item) => [item.id, item.parentId ?? null])),
		JSON.stringify([
			[1, null],
			[2, 1],
			[3, 2],
			[4, 1],
			[5, null],
		]),
	);
	const text = todo.formatTodoPlanModelText(result.state.activePlan);
	assert.match(text, /^\[in_progress\] #1: 定位卡顿$/m);
	assert.match(text, /^  \[in_progress\] #2: 检查文件关联$/m);
	assert.match(text, /^    \[pending\] #3: 读取注册表$/m);
	// persisted v3 snapshots keep the additive parent links
	const decoded = todo.decodeTodoState(JSON.parse(JSON.stringify(result.state)));
	assert.equal(decoded?.activePlan?.todos[2].parentId, 2);
});

test("depth without a preceding parent is rejected; deleting a parent removes its subtree", () => {
	const bad = todo.reduceTodoState(todo.emptyTodoState(), {
		action: "replace",
		items: [{ text: "orphan child", depth: 1 }],
	});
	assert.equal(bad.ok, false);
	const result = todo.reduceTodoState(todo.emptyTodoState(), {
		action: "replace",
		items: [
			{ text: "parent", depth: 0 },
			{ text: "child", depth: 1 },
			{ text: "grandchild", depth: 2 },
		],
	});
	const added = todo.reduceTodoState(result.state, { action: "add", text: "another child", parentId: 1 });
	assert.equal(added.ok, true);
	assert.equal(added.state.activePlan.todos.at(-1).parentId, 1);
	const removed = todo.reduceTodoState(added.state, { action: "delete", id: 1 });
	assert.equal(removed.ok, true);
	assert.equal(removed.state.activePlan, undefined);
});

test("the UI history parser reads indentation into parent links", () => {
	const state = todo.reduceTodoState(todo.emptyTodoState(), {
		action: "replace",
		items: [
			{ text: "主任务：拆解问题", depth: 0 },
			{ text: "子任务：收集信息", depth: 1 },
			{ text: "孙任务：查官方文档", depth: 2 },
		],
	});
	const resultText = `Replaced the current plan\n\n${todo.formatTodoPlanModelText(state.state.activePlan)}`;
	const entries = [
		{ key: 1, role: "user", text: "q" },
		{ key: 2, role: "tool", text: "", tool: { id: "t1", name: "todo", args: {}, result_text: resultText } },
	];
	const parsed = plan.readTodoPlan(entries);
	assert.equal(parsed.items.length, 3);
	assert.equal(parsed.items[1].parentId, 1);
	assert.equal(parsed.items[1].depth, 1);
	assert.equal(parsed.items[2].parentId, 2);
	assert.equal(parsed.items[2].depth, 2);
	assert.equal(JSON.stringify(plan.splitTodoLabel("主任务：拆解问题")), JSON.stringify({ title: "主任务", detail: "拆解问题" }));
});

test("live replace args fallback also builds the nested chain", () => {
	const parsed = plan.readTodoPlan([
		{ key: 1, role: "user", text: "q" },
		{
			key: 2,
			role: "tool",
			text: "",
			tool: { id: "t1", name: "todo", args: { action: "replace", items: [{ text: "A" }, { text: "B", depth: 1 }] }, result_text: "" },
		},
	]);
	assert.equal(
		JSON.stringify(parsed.items.map((item) => [item.id, item.parentId ?? null, item.depth])),
		JSON.stringify([
			[1, null, 0],
			[2, 1, 1],
		]),
	);
});

test("thought chain follows only the latest task and the execution process is a borderless outline", () => {
	const chain = readFileSync(new URL("../app/ui/src/components/ThoughtChain.tsx", import.meta.url), "utf8");
	assert.doesNotMatch(chain, /focusTurnKey/);
	assert.match(chain, /lastUser/);
	assert.match(chain, /turnHasTodo/);
	const stream = readFileSync(new URL("../app/ui/src/components/ThoughtStream.tsx", import.meta.url), "utf8");
	assert.match(stream, /useState\(false\)/);
	assert.doesNotMatch(stream, /t\("中途回复"\)/);
	assert.doesNotMatch(stream, /t\("工具调用"\)/);
	assert.match(stream, /t\("思考"\)/);
	assert.match(stream, /data-category=/);
	assert.match(stream, /apix-interim-reply/);
	const page = readFileSync(new URL("../app/ui/src/pages/SessionDetailPage.tsx", import.meta.url), "utf8");
	assert.match(page, /tp-live-head[\s\S]*t\("执行过程"\)/);
});

test("every tool category maps to a distinct Google Material icon and CSS color token", () => {
	const { toolVisual } = loadTsCommonJs("app/ui/src/pages/toolDisplay.ts");
	const visuals = ["bash", "read", "grep", "glob", "write", "edit", "fetch", "image", "todo", "subagent", "delete", "context_compress", "context_budget"].map(toolVisual);
	const icons = visuals.map((v) => v.icon);
	assert.equal(new Set(icons).size, icons.length, "each tool kind gets a distinct icon");
	const iconsSource = readFileSync(new URL("../app/ui/src/components/materialIcons.ts", import.meta.url), "utf8");
	for (const icon of icons) assert.ok(iconsSource.includes("  " + icon + ":"), `missing Material icon ${icon}`);
	const css = readFileSync(new URL("../app/ui/src/app.css", import.meta.url), "utf8");
	for (const category of new Set(visuals.map((v) => v.category))) assert.match(css, new RegExp(`data-category="${category}"`));
});

test("file change card defaults collapsed, titles 修改, and pages five at a time", () => {
	const card = readFileSync(new URL("../app/ui/src/components/FileChangeCard.tsx", import.meta.url), "utf8");
	assert.match(card, /useState\(false\)/);
	assert.match(card, /PAGE_SIZE = 5/);
	assert.match(card, /t\("修改"\)/);
	assert.match(card, /t\("加载更多"\)/);
	assert.match(card, /setLimit\(\(n\) => n \+ PAGE_SIZE\)/);
	const stream = readFileSync(new URL("../app/ui/src/components/ThoughtStream.tsx", import.meta.url), "utf8");
	assert.match(stream, /renderMarkdown \? renderMarkdown\(e\.text\)/);
	assert.match(stream, /apix-interim-reply tl-markdown/);
});

test("mid-turn narration with a tool call is marked so it cannot settle the process", () => {
	const { applyAssistantFrame } = loadTsCommonJs("app/ui/src/pages/sessionDetailEvents.ts");
	const rows = { thinkingKey: 11, textKey: 12 };
	const base = { type: "message_update", message: { role: "assistant", content: [{ type: "text", text: "先检查" }], stopReason: "pending" } };
	let entries = applyAssistantFrame([], rows, base, 1);
	assert.equal(entries[0].streaming, true);
	assert.equal(entries[0].hasToolCall, undefined, "before toolcall_start it still looks like plain text");
	const withTool = {
		type: "message_update",
		assistantMessageEvent: { type: "toolcall_start" },
		message: {
			role: "assistant",
			content: [
				{ type: "text", text: "先检查" },
				{ type: "toolCall", id: "t1", name: "bash", arguments: {} },
			],
			stopReason: "pending",
		},
	};
	entries = applyAssistantFrame(entries, rows, withTool, 2);
	assert.equal(entries[0].hasToolCall, true);
	const ended = applyAssistantFrame(entries, rows, { type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "先检查" }], stopReason: "toolUse" } }, 3);
	assert.equal(ended[0].hasToolCall, true, "stopReason toolUse is also marked");
	const page = readFileSync(new URL("../app/ui/src/pages/SessionDetailPage.tsx", import.meta.url), "utf8");
	assert.match(page, /liveFinalAssistantKeys/);
	assert.match(page, /flush\(false, entry, !entry\.streaming\)/);
});

test("auto compaction keeps working and shows the compacting phrase instead of a stop marker", () => {
	const { deriveWorkingPhase } = loadTsCommonJs("app/ui/src/pages/workingPhase.ts");
	const phase = deriveWorkingPhase([], { working: true, zh: true, runStartKey: 1, compacting: true });
	assert.equal(phase?.orb, "compacting");
	assert.equal(phase?.phrases[0], "正在自动压缩上下文");
	const page = readFileSync(new URL("../app/ui/src/pages/SessionDetailPage.tsx", import.meta.url), "utf8");
	assert.match(page, /setCompactingActive\(true\)/);
	assert.match(page, /internalAbort/);
	assert.match(page, /settle-aborted-deferred/);
	assert.match(page, /compacting: compactingActive/);
});

test("switching back to a running session adopts the active turn and keeps history toolCall metadata", () => {
	const page = readFileSync(new URL("../app/ui/src/pages/SessionDetailPage.tsx", import.meta.url), "utf8");
	assert.match(page, /resumeLiveRun\(lastUser\.key/);
	assert.match(page, /hasToolCall: h\.has_tool_call === true/);
	assert.match(page, /h\.stop_reason !== "toolUse"/);
	const bubble = readFileSync(new URL("../app/ui/src/components/UserBubble.tsx", import.meta.url), "utf8");
	const pasteAt = bubble.indexOf("{pastes.map((att, i) => (");
	const imageAt = bubble.indexOf("{images.length > 0 && (");
	assert.ok(pasteAt > 0 && imageAt > 0 && pasteAt < imageAt, "long paste sits under the bubble, image deck at the bottom");
	const card = readFileSync(new URL("../app/ui/src/components/WorkingIndicator.tsx", import.meta.url), "utf8");
	assert.match(card, /working-cube/);
	assert.doesNotMatch(card, /<ThinkingOrb/);
});

test("plan gate blocks non-todo tool calls without shrinking the active toolset", () => {
	const src = readFileSync(new URL("../app/pi-host/extensions/apix-todo.ts", import.meta.url), "utf8");
	assert.doesNotMatch(src, /pi\.setActiveTools\(\["todo"\]\)/);
	assert.doesNotMatch(src, /restoreStuckGate|apix-todo-toolgate/);
	assert.match(src, /pi\.on\("tool_call"[\s\S]*?event\.toolName === "todo"[\s\S]*?block: true/);
	assert.match(src, /event\.messageType === "user"[\s\S]*?planGate = true/);
	assert.match(src, /if \(planGate && params\.action !== "list" && state\.activePlan\) \{\s*clearPlanGate\(\);/);
	assert.match(src, /pi\.on\("agent_settled"[\s\S]*?clearPlanGate\(\);/);
	assert.match(src, /pi\.on\("session_start"[\s\S]*?clearPlanGate\(\);/);
});

test("thought chain uses the OdysseyUI step UI and the Checklist icon", () => {
	const chain = readFileSync(new URL("../app/ui/src/components/ThoughtChain.tsx", import.meta.url), "utf8");
	assert.match(chain, /apix-oc-step/);
	assert.match(chain, /apix-oc-trigger/);
	assert.match(chain, /apix-oc-badge/);
	assert.match(chain, /apix-oc-spinner/);
	assert.match(chain, /t\("进行中"\)/);
	assert.match(chain, /MIcon name="checklist"/);
	assert.doesNotMatch(chain, /from "motion|from "lucide-react/);
	const page = readFileSync(new URL("../app/ui/src/pages/SessionDetailPage.tsx", import.meta.url), "utf8");
	assert.match(page, /apix-chain-toggle[\s\S]*?onClick=\{\([^)]*\) => setChainOpen[\s\S]*?<MIcon name="checklist" size=\{20\} \/>/);
	assert.match(page, /data-tip=\{t\("查看思考链"\)\}[\s\S]*?<MIcon name="checklist" size=\{14\} \/>/);
	const css = readFileSync(new URL("../app/ui/src/app.css", import.meta.url), "utf8");
	assert.match(css, /\.apix-oc-shimmer|apix-oc-title\.is-shimmer/);
	assert.match(css, /@keyframes apix-oc-spin/);
	assert.match(css, /prefers-reduced-motion: reduce[\s\S]*?\.apix-oc-spinner/);
	const icons = readFileSync(new URL("../app/ui/src/components/materialIcons.ts", import.meta.url), "utf8");
	assert.match(icons, /  checklist:/);
});

test("the first-plan gate rejects a flat plan and requires a child under every top-level item", () => {
	const flat = todo.reduceTodoState(todo.emptyTodoState(), {
		action: "replace",
		items: [{ text: "抓取榜单" }, { text: "拉取详情" }, { text: "汇总推荐" }],
	});
	assert.equal(flat.ok, true);
	assert.equal(todo.firstBareTopLevel(flat.state.activePlan)?.text, "抓取榜单");

	const partial = todo.reduceTodoState(todo.emptyTodoState(), {
		action: "replace",
		items: [
			{ text: "抓取榜单", depth: 0 },
			{ text: "检查代理", depth: 1 },
			{ text: "拉取详情", depth: 0 },
		],
	});
	assert.equal(todo.firstBareTopLevel(partial.state.activePlan)?.text, "拉取详情");

	const complete = todo.reduceTodoState(todo.emptyTodoState(), {
		action: "replace",
		items: [
			{ text: "抓取榜单", depth: 0 },
			{ text: "检查代理", depth: 1 },
			{ text: "拉取详情", depth: 0 },
			{ text: "解析页面", depth: 1 },
		],
	});
	assert.equal(todo.firstBareTopLevel(complete.state.activePlan), undefined);

	const src = readFileSync(new URL("../app/pi-host/extensions/apix-todo.ts", import.meta.url), "utf8");
	assert.match(src, /planGate && params\.action === "replace"/);
	assert.match(src, /firstBareTopLevel\(result\.state\.activePlan/);
	assert.match(src, /split every main task into concrete subtasks/);
	const chain = readFileSync(new URL("../app/ui/src/components/ThoughtChain.tsx", import.meta.url), "utf8");
	assert.match(chain, /!working && <span className="apix-chainbar-status">/);
	assert.doesNotMatch(chain, /working\s*\?\s*t\("思考中"\)/);
});

test("parent rows turn green when every child is complete, and todo mutations run sequentially", () => {
	const items = [
		{ id: 1, text: "抓取榜单", status: "pending", depth: 0 },
		{ id: 2, text: "检查代理", status: "completed", depth: 1, parentId: 1 },
		{ id: 3, text: "抓取页面", status: "completed", depth: 1, parentId: 1 },
		{ id: 4, text: "整理推荐", status: "pending", depth: 0 },
		{ id: 5, text: "分组输出", status: "in_progress", depth: 1, parentId: 4 },
	];
	assert.equal(plan.effectiveTodoStatus(items[0], items), "completed");
	assert.equal(plan.effectiveTodoStatus(items[3], items), "in_progress");
	const source = readFileSync(new URL("../app/pi-host/extensions/apix-todo.ts", import.meta.url), "utf8");
	assert.match(source, /executionMode: "sequential"/);
	const chain = readFileSync(new URL("../app/ui/src/components/ThoughtChain.tsx", import.meta.url), "utf8");
	assert.match(chain, /effectiveTodoStatus\(node\.item, items\)/);
	assert.match(chain, /effectiveTodoStatus\(child\.item, items\)/);
	const css = readFileSync(new URL("../app/ui/src/app.css", import.meta.url), "utf8");
	assert.match(css, /\.apix-oc-item-text \{[^}]*color: var\(--fg-100\)/);
	assert.doesNotMatch(css, /data-status="done"\] \.apix-oc-item-text/);
});

test("status normalization follows the active child and auto-completes ancestors", () => {
	const active = todo.reduceTodoState(todo.emptyTodoState(), {
		action: "replace",
		items: [
			{ text: "大项 A", depth: 0, status: "in_progress" },
			{ text: "子任务 A1", depth: 1 },
			{ text: "子任务 A2", depth: 1 },
		],
	});
	assert.equal(active.ok, true);
	assert.equal(active.state.activePlan.todos[1].status, "in_progress", "first child starts with its parent");
	const childDone = todo.reduceTodoState(active.state, { action: "update", id: 2, status: "completed" });
	assert.equal(childDone.state.activePlan.todos[0].status, "in_progress");
	assert.equal(childDone.state.activePlan.todos[1].status, "completed");
	const allDone = todo.reduceTodoState(childDone.state, { action: "update", id: 3, status: "completed" });
	assert.equal(allDone.state.activePlan.todos[0].status, "completed", "parent completes with its last child");
	const parentDone = todo.reduceTodoState(active.state, { action: "update", id: 1, status: "completed" });
	assert.equal(parentDone.state.activePlan.todos[1].status, "completed");
	assert.equal(parentDone.state.activePlan.todos[2].status, "completed");

	const path = plan.activeTodoPath(active.state.activePlan.todos);
	assert.equal(path?.root.text, "大项 A");
	assert.equal(path?.active.text, "子任务 A1");
	const source = readFileSync(new URL("../app/pi-host/extensions/apix-todo.ts", import.meta.url), "utf8");
	assert.match(source, /NEVER batch all status updates/);
});

test("a mid-task route change keeps the old plan as a struck-through revision", () => {
	const oldResult = `Replaced the current plan with 2 todos

Todo plan #1: 0 completed, 1 in progress, 1 pending (2 items)
[in_progress] #1: 旧路线
  [pending] #2: 旧子任务`;
	const newResult = `Replaced the current plan with 2 todos

Todo plan #2: 0 completed, 1 in progress, 1 pending (2 items)
[in_progress] #3: 新路线
  [pending] #4: 新子任务`;
	const entries = [
		{ key: 1, role: "user", text: "做一个长任务" },
		{ key: 2, role: "tool", text: "", tool: { id: "t1", name: "todo", args: { action: "replace", items: [{ text: "旧路线" }, { text: "旧子任务", depth: 1 }] }, result_text: oldResult } },
		{ key: 3, role: "tool", text: "", tool: { id: "t2", name: "todo", args: { action: "replace", items: [{ text: "新路线" }, { text: "新子任务", depth: 1 }] }, result_text: newResult } },
	];
	const revisions = plan.readAbandonedPlans(entries, entries.length, 1);
	assert.equal(revisions.length, 1);
	assert.equal(revisions[0][0].text, "旧路线");
	assert.equal(revisions[0][1].parentId, 1);
	// completing the same route with a status-only replace is not a reroute
	const finalResult = `Replaced the current plan with 2 todos

Todo plan #3: 2 completed, 0 in progress, 0 pending (2 items)
[completed] #5: 新路线
  [completed] #6: 新子任务`;
	const statusOnly = [
		...entries,
		{
			key: 4,
			role: "tool",
			text: "",
			tool: {
				id: "t3",
				name: "todo",
				args: {
					action: "replace",
					items: [
						{ text: "新路线", status: "completed" },
						{ text: "新子任务", depth: 1, status: "completed" },
					],
				},
				result_text: finalResult,
			},
		},
	];
	assert.equal(plan.readAbandonedPlans(statusOnly, statusOnly.length, 1).length, 1);
	const chain = readFileSync(new URL("../app/ui/src/components/ThoughtChain.tsx", import.meta.url), "utf8");
	assert.match(chain, /readAbandonedPlans/);
	assert.match(chain, /apix-oc-reroute/);
	assert.match(chain, /t\("已调整路线"\)/);
});

test("session load delegates tool repair to the persistent tool-health check", () => {
	const todoSrc = readFileSync(new URL("../app/pi-host/extensions/apix-todo.ts", import.meta.url), "utf8");
	const healthSrc = readFileSync(new URL("../app/pi-host/extensions/apix-tool-health.ts", import.meta.url), "utf8");
	assert.doesNotMatch(todoSrc, /restoreStuckGate|GATE_ENTRY_TYPE/);
	assert.match(healthSrc, /pi\.on\("session_start"/);
	assert.match(healthSrc, /pi\.on\("session_tree"/);
	assert.match(healthSrc, /pi\.on\("before_agent_start"/);
});

test("the next top-level item starts when the previous big item completes", () => {
	const created = todo.reduceTodoState(todo.emptyTodoState(), {
		action: "replace",
		items: [
			{ text: "大项一", depth: 0, status: "in_progress" },
			{ text: "一号子任务", depth: 1 },
			{ text: "大项二", depth: 0 },
			{ text: "二号子任务", depth: 1 },
		],
	});
	assert.equal(created.ok, true);
	const firstDone = todo.reduceTodoState(created.state, { action: "update", id: 2, status: "completed" });
	const items = firstDone.state.activePlan.todos;
	assert.equal(items[0].status, "completed");
	assert.equal(items[2].status, "in_progress", "next big item starts after previous completes");
	assert.equal(items[3].status, "in_progress", "its first child starts automatically");
	assert.equal(plan.activeTodoPath(items)?.root.text, "大项二");
});
