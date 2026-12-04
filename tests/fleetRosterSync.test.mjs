import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { FleetStore } = loadTsCommonJs("src/main/fleet/FleetStore.ts");
const { syncWorkerProfiles } = loadTsCommonJs("src/main/fleet/fleetRosterSync.ts");

function profile(id, over = {}) {
	return {
		id,
		name: "数据蚁",
		description: "",
		icon: "",
		systemPrompt: "你是数据采集专家",
		category: "general",
		createdAt: 1,
		updatedAt: 1,
		usageCount: 0,
		...over,
	};
}

test("roster sync: 标记 fleetWorker 的档案进花名册，role = 档案 id", () => {
	const store = new FleetStore(":memory:");
	const result = syncWorkerProfiles(store, [profile("p-1", { fleetWorker: true, model: { provider: "builtin", modelId: "m" } })], "/tmp/ud");
	assert.equal(result.added, 1);
	const agent = store.getAgentByRole("p-1");
	assert.ok(agent);
	assert.equal(agent.name, "数据蚁");
	assert.equal(agent.builtin, false);
	assert.equal(agent.modelChain.length, 1);
	assert.equal(agent.modelChain[0].provider, "builtin");
});

test("roster sync: 未标记/空 prompt 的档案不进花名册", () => {
	const store = new FleetStore(":memory:");
	syncWorkerProfiles(store, [profile("p-1"), profile("p-2", { fleetWorker: true, systemPrompt: "  " })], "/tmp/ud");
	assert.equal(store.listAgents().length, 0);
});

test("roster sync: 取消标记后下次同步出列；stats 在 upsert 间保留", () => {
	const store = new FleetStore(":memory:");
	syncWorkerProfiles(store, [profile("p-1", { fleetWorker: true })], "/tmp/ud");
	// 模拟战绩累积
	const agent = store.getAgentByRole("p-1");
	store.upsertAgent({ ...agent, stats: { tasks: 5, succeeded: 4 } });
	// 改名再同步：内容更新但 stats 不丢
	const r2 = syncWorkerProfiles(store, [profile("p-1", { fleetWorker: true, name: "数据蚁Pro" })], "/tmp/ud");
	assert.equal(r2.added, 1);
	const after = store.getAgentByRole("p-1");
	assert.equal(after.name, "数据蚁Pro");
	assert.equal(after.stats.tasks, 5);
	// 取消标记 → 出列
	const r3 = syncWorkerProfiles(store, [profile("p-1")], "/tmp/ud");
	assert.equal(r3.removed, 1);
	assert.equal(store.getAgentByRole("p-1"), null);
});

test("roster sync: 内置种子蚁不受同步影响", () => {
	const store = new FleetStore(":memory:");
	store.upsertAgent({ name: "协议蚁", role: "protocol", systemPrompt: "x", modelChain: [], permissionProfile: "default", knowledgeDir: "/k", builtin: true, stats: { tasks: 0, succeeded: 0 } });
	syncWorkerProfiles(store, [], "/tmp/ud");
	assert.ok(store.getAgentByRole("protocol"));
});

test("distill draft 解析：剥围栏 + 截取首尾花括号", async () => {
	const { parseDistillDraft } = loadTsCommonJs("src/main/agents/agentDistillPrompt.ts");
	const ok = parseDistillDraft('前言废话```json\n{"name":"数据蚁","icon":"🐜","description":"采集","systemPrompt":"你是…"}\n```后记');
	assert.equal(ok.name, "数据蚁");
	assert.equal(ok.systemPrompt, "你是…");
	assert.equal(parseDistillDraft("not json"), null);
	assert.equal(parseDistillDraft('{"name":"x"}'), null);
});

test("stats 记账：incrementAgentStat 累加 tasks/succeeded + lastActiveAt", () => {
	const store = new FleetStore(":memory:");
	syncWorkerProfiles(store, [profile("p-1", { fleetWorker: true })], "/tmp/ud");
	store.incrementAgentStat("p-1", "tasks");
	store.incrementAgentStat("p-1", "tasks");
	store.incrementAgentStat("p-1", "succeeded");
	const agent = store.getAgentByRole("p-1");
	assert.equal(agent.stats.tasks, 2);
	assert.equal(agent.stats.succeeded, 1);
	assert.ok(agent.stats.lastActiveAt > 0);
	// 未注册 role 静默不抛
	store.incrementAgentStat("ghost", "tasks");
});

test("playbook：沉淀/查重/列表倒序", () => {
	const store = new FleetStore(":memory:");
	assert.equal(store.findPlaybookByGoal("采集数据"), null);
	store.insertPlaybook({ title: "任务A", goal: "采集数据", intakeSummary: "需求…", planJson: JSON.stringify({ nodes: [{ id: "cap", kind: "agent", role: "p-1" }] }) });
	const found = store.findPlaybookByGoal("采集数据");
	assert.ok(found);
	assert.equal(found.title, "任务A");
	store.insertPlaybook({ title: "任务B", goal: "写报告", intakeSummary: "…", planJson: "{}" });
	const list = store.listPlaybooks();
	assert.equal(list.length, 2);
	assert.equal(list[0].title, "任务B");
});

test("roster sync: description 同步进花名册", () => {
	const store = new FleetStore(":memory:");
	syncWorkerProfiles(store, [profile("p-1", { fleetWorker: true, description: "专做采集" })], "/tmp/ud");
	assert.equal(store.getAgentByRole("p-1").description, "专做采集");
});
