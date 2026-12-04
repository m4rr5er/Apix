import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { FleetWorkerRuntime, buildWorkerPrompt, collectArtifacts } = loadTsCommonJs("src/main/fleet/FleetWorkerRuntime.ts");
const { mkdtemp, writeFile, rm } = await import("node:fs/promises");
const { tmpdir } = await import("node:os");
const { join } = await import("node:path");

const jsonClone = (v) => JSON.parse(JSON.stringify(v));

function makeCtx(overrides = {}) {
	return {
		task: {
			id: "t1",
			projectId: "p1",
			title: "采集任务",
			intakeText: "x",
			clarifyLog: [],
			status: "monitor",
			workspaceDir: "/ws/t1",
			understanding: { goal: "采集feed接口", deliverables: ["capture.js"], boundary: "只读" },
			consent: { networkEgress: "local", allowedHighRisk: [] },
			createdAt: 1,
			updatedAt: 1,
		},
		subtask: {
			id: "st1",
			taskId: "t1",
			nodeId: "register",
			seq: 1,
			kind: "agent",
			role: "register",
			title: "注册流程拆解",
			brief: "分析设备注册接口",
			deps: ["dump"],
			expectedArtifacts: ["analysis/register.md"],
			status: "running",
			retryCount: 0,
			reworkCount: 0,
			failoverCount: 0,
			createdAt: 1,
			updatedAt: 1,
		},
		agent: {
			id: "a1",
			name: "注册蚁",
			role: "register",
			systemPrompt: "你专注设备注册协议",
			modelChain: [{ provider: "p", modelId: "m" }],
			permissionProfile: "net",
			knowledgeDir: "kb/reg",
			builtin: true,
			stats: { tasks: 0, succeeded: 0 },
			createdAt: 1,
			updatedAt: 1,
		},
		upstreamArtifacts: ["dump/req.har"],
		...overrides,
	};
}

test("buildWorkerPrompt: injects role, brief, workspace, upstream artifacts, consent", () => {
	const { message, agentMessage } = buildWorkerPrompt(makeCtx());
	assert.equal(message, "注册流程拆解：分析设备注册接口");
	assert.ok(agentMessage.includes("注册蚁"));
	assert.ok(agentMessage.includes("分析设备注册接口"));
	assert.ok(agentMessage.includes("/ws/t1"));
	assert.ok(agentMessage.includes("dump/req.har"));
	assert.ok(agentMessage.includes("analysis/register.md"));
	assert.ok(agentMessage.includes("本机直连"));
	assert.ok(agentMessage.includes("你专注设备注册协议"));
});

test("spawn: creates sideTask draft, sends agentMessage, tracks session", async () => {
	const drafts = [];
	const sends = [];
	const rt = new FleetWorkerRuntime({
		catalog: { createDraft: async (input) => (drafts.push(input), { id: "sess-1" }) },
		runtime: { send: async (input) => (sends.push(input), { accepted: true, agentId: "ag-1", runtimeGeneration: 3 }) },
		resolveProject: () => ({ path: "/proj", environment: "native" }),
		onDone: () => {},
	});
	const sessionId = await rt.spawn(makeCtx());
	assert.equal(sessionId, "sess-1");
	assert.equal(drafts[0].sideTask, true);
	assert.equal(drafts[0].model.provider, "p");
	assert.ok(drafts[0].title.includes("[Fleet]"));
	assert.equal(sends[0].sessionId, "sess-1");
	assert.ok(sends[0].agentMessage.includes("上游交付的产物"));
	assert.equal(rt.activeWorkerCount(), 1);
});

test("observeRuntimeEvent: idle after running = done; error = fail; heartbeat fires", async () => {
	const done = [];
	const heartbeats = [];
	const rt = new FleetWorkerRuntime({
		catalog: { createDraft: async () => ({ id: "sess-1" }) },
		runtime: { send: async () => ({ accepted: true, agentId: "a", runtimeGeneration: 1 }) },
		resolveProject: () => ({ path: "/p" }),
		onDone: (subtaskId, outcome) => done.push({ subtaskId, ok: outcome.ok, summary: outcome.summary }),
		onHeartbeat: (id) => heartbeats.push(id),
	});
	await rt.spawn(makeCtx());

	// 未 running 就 idle → 不算完成（残留空闲快照）
	rt.observeRuntimeEvent({ sessionId: "sess-1", agentId: "a", runtimeGeneration: 1, sourceChannel: "agents:state", payload: { status: "idle" } });
	await new Promise((r) => setImmediate(r));
	assert.equal(done.length, 0);

	rt.observeRuntimeEvent({ sessionId: "sess-1", agentId: "a", runtimeGeneration: 1, sourceChannel: "agents:state", payload: { status: "running" } });
	rt.observeRuntimeEvent({ sessionId: "sess-1", agentId: "a", runtimeGeneration: 1, sourceChannel: "agents:state", payload: { status: "idle" } });
	await new Promise((r) => setImmediate(r));
	assert.deepEqual(jsonClone(done), [{ subtaskId: "st1", ok: true, summary: "工蚁回合完成" }]);
	assert.ok(heartbeats.includes("st1"));
	assert.equal(rt.activeWorkerCount(), 0);
});

test("observeRuntimeEvent: error status fails the worker", async () => {
	const done = [];
	const rt = new FleetWorkerRuntime({
		catalog: { createDraft: async () => ({ id: "s" }) },
		runtime: { send: async () => ({ accepted: true }) },
		resolveProject: () => ({ path: "/p" }),
		onDone: (id, o) => done.push({ id, ok: o.ok }),
	});
	await rt.spawn(makeCtx());
	rt.observeRuntimeEvent({ sessionId: "s", agentId: "a", runtimeGeneration: 1, sourceChannel: "agents:state", payload: { status: "error", error: "model down" } });
	await new Promise((r) => setImmediate(r));
	assert.deepEqual(jsonClone(done), [{ id: "st1", ok: false }]);
});

test("collectArtifacts: only registers expected paths that exist on disk", async () => {
	const dir = await mkdtemp(join(tmpdir(), "fleet-ws-"));
	try {
		await writeFile(join(dir, "exists.txt"), "x");
		const st = makeCtx().subtask;
		st.expectedArtifacts = ["exists.txt", "missing.txt"];
		const found = await collectArtifacts(dir, st);
		assert.deepEqual(jsonClone(found.map((f) => f.path)), ["exists.txt"]);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});
test("worker: 回合超时处决——abort 失控会话并按失败终态上报", async () => {
	const done = [];
	let aborted = false;
	const rt = new FleetWorkerRuntime({
		catalog: { createDraft: async () => ({ id: "sess-timeout" }) },
		runtime: {
			send: async () => ({ accepted: true, agentId: "a1", runtimeGeneration: 1 }),
			abortRuntime: async () => { aborted = true; },
		},
		resolveProject: () => ({ path: "/p" }),
		onDone: (subtaskId, outcome) => done.push({ subtaskId, outcome }),
		turnTimeoutMs: 60,
	});
	const ctx = makeCtx();
	await rt.spawn(ctx);
	// 不等终态事件——60ms 后看门狗应自行处决
	await new Promise((r) => setTimeout(r, 160));
	assert.equal(done.length, 1);
	assert.equal(done[0].outcome.ok, false);
	assert.match(done[0].outcome.summary, /超时/);
	assert.equal(aborted, true);
});
