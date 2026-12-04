import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { FleetStore } = loadTsCommonJs("src/main/fleet/FleetStore.ts");

// VM 沙箱返回的对象跨 realm，deepEqual 前统一克隆到本 realm
const jsonClone = (v) => JSON.parse(JSON.stringify(v));

function makePlan(overrides = {}) {
	return {
		understanding: { goal: "采集某接口", deliverables: ["capture.js"], boundary: "不碰生产" },
		consent: { networkEgress: "local", allowedHighRisk: [] },
		budget: { maxTokens: 100000, concurrencyCap: 2 },
		nodes: [
			{ id: "dump", kind: "agent", role: "reverse", title: "抓包", brief: "抓目标接口", deps: [], expectedArtifacts: ["dump/req.har"] },
			{ id: "register", kind: "agent", role: "register", title: "注册流程", brief: "分析注册接口", deps: ["dump"] },
			{ id: "check-run", kind: "check", role: "check", title: "脚本连通", brief: "跑采集脚本", deps: ["register"], checkCommand: "node capture.js --dry" },
		],
		...overrides,
	};
}

test("FleetStore: task CRUD + status events", () => {
	const store = new FleetStore(":memory:");
	const task = store.createTask({ projectId: "p1", title: "采集任务", intakeText: "我要采集某接口" });
	assert.equal(task.status, "intake");
	assert.equal(task.projectId, "p1");

	const got = store.getTask(task.id);
	assert.equal(got.title, "采集任务");
	assert.deepEqual(jsonClone(got.clarifyLog), []);

	const updated = store.updateTask(task.id, { status: "clarify", clarifyLog: [{ role: "user", text: "接口是 /api/feed", ts: 1 }] });
	assert.equal(updated.status, "clarify");
	assert.equal(updated.clarifyLog.length, 1);
	assert.ok(updated.updatedAt >= task.updatedAt);

	const events = store.listEvents(task.id);
	assert.deepEqual(jsonClone(events.map((e) => e.type)), ["task-created", "task-status"]);
	assert.equal(events[1].payload.from, "intake");
	assert.equal(events[1].payload.to, "clarify");

	assert.equal(store.listTasks("p1").length, 1);
	assert.equal(store.listTasks("other").length, 0);
	store.close();
});

test("FleetStore: subtasks seeded from plan keep dep edges and start blocked/queued", () => {
	const store = new FleetStore(":memory:");
	const task = store.createTask({ projectId: "p1", title: "t", intakeText: "x" });
	const subs = store.insertSubtasks(task.id, makePlan());
	assert.equal(subs.length, 3);

	const byNode = Object.fromEntries(subs.map((s) => [s.nodeId, s]));
	assert.equal(byNode.dump.status, "queued");
	assert.equal(byNode.register.status, "blocked");
	assert.equal(byNode["check-run"].status, "blocked");
	assert.deepEqual(jsonClone(byNode.register.deps), ["dump"]);
	assert.equal(byNode["check-run"].kind, "check");
	assert.equal(byNode["check-run"].checkCommand, "node capture.js --dry");
	assert.deepEqual(jsonClone(byNode.dump.expectedArtifacts), ["dump/req.har"]);

	const updated = store.updateSubtask(byNode.dump.id, { status: "running", sessionId: "sess-1" });
	assert.equal(updated.status, "running");
	assert.equal(updated.sessionId, "sess-1");

	const events = store.listEvents(task.id).map((e) => e.type);
	assert.ok(events.includes("subtask-status"));
	store.close();
});

test("FleetStore: artifacts, agents upsert, leases, budget ledger", () => {
	const store = new FleetStore(":memory:");
	const task = store.createTask({ projectId: "p1", title: "t", intakeText: "x" });
	const [st] = store.insertSubtasks(task.id, makePlan({ nodes: [{ id: "a", kind: "agent", role: "r", title: "t", brief: "b", deps: [] }] }));

	const art = store.addArtifact({ taskId: task.id, subtaskId: st.id, path: "dump/req.har", kind: "capture", summary: "抓包" });
	assert.equal(store.listArtifacts(task.id)[0].id, art.id);

	const agent = store.upsertAgent({ name: "逆向蚁", role: "reverse", systemPrompt: "sp", modelChain: [{ provider: "a", modelId: "m" }], permissionProfile: "net", knowledgeDir: "kb/reverse", builtin: true, stats: { tasks: 0, succeeded: 0 } });
	assert.equal(agent.builtin, true);
	const again = store.upsertAgent({ name: "逆向蚁v2", role: "reverse", systemPrompt: "sp2", modelChain: [], permissionProfile: "net", knowledgeDir: "kb/reverse", builtin: true, stats: { tasks: 1, succeeded: 1 } });
	assert.equal(again.id, agent.id);
	assert.equal(again.name, "逆向蚁v2");
	assert.equal(store.listAgents().length, 1);
	assert.equal(store.getAgentByRole("reverse").stats.tasks, 1);

	store.acquireLease(st.id, 60_000);
	assert.deepEqual(jsonClone(store.expiredLeases()), []);
	assert.deepEqual(jsonClone(store.expiredLeases(Date.now() + 61_000)), [st.id]);
	store.releaseLease(st.id);
	assert.deepEqual(jsonClone(store.expiredLeases(Date.now() + 61_000)), []);

	store.recordBudget(task.id, "openai", 100, 50, 0.01);
	store.recordBudget(task.id, "anthropic", 200, 100, 0.02);
	assert.deepEqual(jsonClone(store.budgetUsed(task.id)), { tokens: 450, costUsd: 0.03 });
	store.close();
});
