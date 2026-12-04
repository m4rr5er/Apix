import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { FleetStore } = loadTsCommonJs("src/main/fleet/FleetStore.ts");
const { FleetOrchestrator } = loadTsCommonJs("src/main/fleet/FleetOrchestrator.ts");
const { FleetService } = loadTsCommonJs("src/main/fleet/FleetService.ts");
const { scopeAgentsForTask } = loadTsCommonJs("src/main/fleet/fleetPlan.ts");

// VM 沙箱返回的对象跨 realm，deepEqual 前统一克隆到本 realm
const jsonClone = (v) => JSON.parse(JSON.stringify(v));

const seedAgent = (store, role, id) => store.upsertAgent({ id, name: `专家${role}`, role, systemPrompt: "sp", modelChain: [], permissionProfile: "default", knowledgeDir: `kb/${role}`, builtin: true, stats: { tasks: 0, succeeded: 0 } });

function makeService() {
	const store = new FleetStore(":memory:");
	const orch = new FleetOrchestrator(store, {}, {});
	const svc = new FleetService({ store, orchestrator: orch, resolveProjectDir: () => ".", onChanged: () => {} });
	return { store, orch, svc };
}

test("scopeAgentsForTask: null/empty 全军，按 role/id 命中，全落空回退全军", () => {
	const agents = [
		{ id: "e1", role: "reverse" },
		{ id: "e2", role: "protocol" },
		{ id: "e3", role: "frontend" },
	];
	assert.equal(scopeAgentsForTask(agents, undefined).length, 3);
	assert.equal(scopeAgentsForTask(agents, []).length, 3);
	assert.deepEqual(jsonClone(scopeAgentsForTask(agents, ["reverse"]).map((a) => a.role)), ["reverse"]);
	assert.deepEqual(jsonClone(scopeAgentsForTask(agents, ["e2"]).map((a) => a.role)), ["protocol"]); // entity id 两可
	// 编制成员全部移出花名册 → 回退全军（不让任务锁死）
	assert.equal(scopeAgentsForTask(agents, ["ghost"]).length, 3);
});

test("proposePlan: role 校验认任务编制而非全军——编制外 role 结构拒稿", () => {
	const store = new FleetStore(":memory:");
	seedAgent(store, "reverse");
	seedAgent(store, "protocol");
	const orch = new FleetOrchestrator(store, {}, {});
	// 任务编制只含 reverse
	const task = orch.createTask("p1", "t", "intake", ["reverse"]);

	const inRoster = {
		understanding: { goal: "g", deliverables: ["x"], boundary: "" },
		consent: { networkEgress: "local", allowedHighRisk: [] },
		budget: {},
		nodes: [{ id: "work", kind: "agent", role: "reverse", title: "t", brief: "b", deps: [] }],
	};
	assert.equal(orch.proposePlan(task.id, inRoster).ok, true);

	const outOfRoster = {
		...inRoster,
		nodes: [{ id: "work", kind: "agent", role: "protocol", title: "t", brief: "b", deps: [] }],
	};
	const res = orch.proposePlan(task.id, outOfRoster);
	assert.equal(res.ok, false);
	assert.ok(
		res.issues.some((i) => i.code === "unknown-role"),
		`应为 unknown-role，实际: ${JSON.stringify(res.issues)}`,
	);

	// 无编制约束（null）的全队任务：protocol 合法
	const task2 = orch.createTask("p1", "t2", "intake");
	assert.equal(orch.proposePlan(task2.id, outOfRoster).ok, true);
});

test("setTaskAgents: 状态守卫+未知专家拒绝+空数组归一+往返", async () => {
	const { store, svc } = makeService();
	seedAgent(store, "reverse");
	seedAgent(store, "protocol");
	const task = svc.createTask("p1", "t", "intake");

	// intake 可编辑，往返一致
	svc.setTaskAgents(task.id, ["reverse"]);
	assert.deepEqual(jsonClone(store.getTask(task.id).agentIds), ["reverse"]);

	// 空数组归一为全军（undefined）
	svc.setTaskAgents(task.id, []);
	assert.equal(store.getTask(task.id).agentIds, undefined);

	// 未知专家拒绝
	assert.throws(() => svc.setTaskAgents(task.id, ["reverse", "ghost"]), /未知专家/);

	// 去重
	svc.setTaskAgents(task.id, ["reverse", "reverse", "protocol"]);
	assert.deepEqual(jsonClone(store.getTask(task.id).agentIds), ["reverse", "protocol"]);

	// 开工后冻结：手动把任务推到 dispatch 模拟已开工
	store.updateTask(task.id, { status: "dispatch" });
	assert.throws(() => svc.setTaskAgents(task.id, ["reverse"]), /编制冻结/);
});

test("setTaskAgents: awaiting-plan-approval 变更编制 → 计划作废回 clarify", async () => {
	const { store, orch, svc } = makeService();
	seedAgent(store, "reverse");
	seedAgent(store, "protocol");
	const task = svc.createTask("p1", "t", "intake");
	const plan = {
		understanding: { goal: "g", deliverables: ["x"], boundary: "" },
		consent: { networkEgress: "local", allowedHighRisk: [] },
		budget: {},
		nodes: [{ id: "work", kind: "agent", role: "reverse", title: "t", brief: "b", deps: [] }],
	};
	assert.equal(orch.proposePlan(task.id, plan).ok, true);
	assert.equal(store.getTask(task.id).status, "awaiting-plan-approval");

	svc.setTaskAgents(task.id, ["protocol"]);
	const after = store.getTask(task.id);
	assert.equal(after.status, "clarify");
	assert.deepEqual(jsonClone(after.agentIds), ["protocol"]);
	assert.match(after.rejectReason ?? "", /编制已变更/);
	// 事件留痕
	const events = store.listEvents(task.id, 0);
	assert.ok(events.some((e) => e.type === "task-roster-changed" && e.payload.invalidatedPlan === true));
});
