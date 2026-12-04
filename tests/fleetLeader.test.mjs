import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { FleetStore } = loadTsCommonJs("src/main/fleet/FleetStore.ts");
const { FleetOrchestrator } = loadTsCommonJs("src/main/fleet/FleetOrchestrator.ts");
const { FleetLeaderRuntime, LeaderProtocolError, parseLeaderJson } = loadTsCommonJs("src/main/fleet/FleetLeaderRuntime.ts");
const { FleetService } = loadTsCommonJs("src/main/fleet/FleetService.ts");

const jsonClone = (v) => JSON.parse(JSON.stringify(v));

function stubPort(respond) {
	return { complete: async (input) => respond(input) };
}

function makeTask(store) {
	return store.createTask({ projectId: "p1", title: "采集", intakeText: "采集某接口数据" });
}

test("parseLeaderJson: tolerates fences, noise, rejects non-JSON", () => {
	assert.equal(parseLeaderJson('```json\n{"a":1}\n```').a, 1);
	assert.equal(parseLeaderJson('前文 {"a":2} 后缀').a, 2);
	assert.throws(() => parseLeaderJson("没有对象"), LeaderProtocolError);
	assert.throws(() => parseLeaderJson("{bad json"), LeaderProtocolError);
});

test("leader.clarify: questions / ready / protocol error", async () => {
	const store = new FleetStore(":memory:");
	const task = makeTask(store);

	const qLeader = new FleetLeaderRuntime(stubPort(() => '{"type":"questions","questions":["目标域名？","要什么格式？"]}'));
	assert.deepEqual(jsonClone(await qLeader.clarify(task)), { type: "questions", questions: ["目标域名？", "要什么格式？"] });

	const rLeader = new FleetLeaderRuntime(stubPort(() => '{"type":"ready","understanding":{"goal":"采集feed","deliverables":["capture.js"],"boundary":"只读"}}'));
	const res = await rLeader.clarify(task);
	assert.equal(res.type, "ready");
	assert.equal(res.understanding.goal, "采集feed");

	const badLeader = new FleetLeaderRuntime(stubPort(() => '{"type":"questions","questions":[]}'));
	await assert.rejects(() => badLeader.clarify(task), LeaderProtocolError);
});

test("leader.review: drops invented reworkNodes", async () => {
	const store = new FleetStore(":memory:");
	const task = makeTask(store);
	const subs = store.insertSubtasks(task.id, {
		understanding: { goal: "g", deliverables: [], boundary: "" },
		consent: { networkEgress: "local", allowedHighRisk: [] },
		budget: {},
		nodes: [{ id: "a", kind: "agent", role: "r", title: "t", brief: "b", deps: [] }],
	});
	const leader = new FleetLeaderRuntime(stubPort(() => '{"approved":false,"reworkNodes":["a","ghost"],"reason":"不完整"}'));
	const res = await leader.review(task, subs, []);
	assert.deepEqual(jsonClone(res), { approved: false, verdict: "rework", reworkNodes: ["a"], reason: "不完整" });
});

test("FleetService: answerClarify drives leader turn; ready auto-drafts plan", async () => {
	const store = new FleetStore(":memory:");
	const orch = new FleetOrchestrator(store);
	const calls = [];
	const leader = new FleetLeaderRuntime(
		stubPort((input) => {
			calls.push(input.systemPrompt.slice(0, 30));
			if (input.systemPrompt.includes("questions")) {
				return '{"type":"ready","understanding":{"goal":"g","deliverables":["d"],"boundary":"b"}}';
			}
			return '{"understanding":{"goal":"g","deliverables":["d"],"boundary":"b"},"consent":{"networkEgress":"local","allowedHighRisk":[]},"budget":{},"nodes":[{"id":"a","kind":"agent","role":"r","title":"t","brief":"b","deps":[]}]}';
		}),
	);
	const events = [];
	const svc = new FleetService({ store, orchestrator: orch, leader, resolveProjectDir: () => "/tmp/p", onChanged: (e) => events.push(e) });
	const task = svc.createTask("p1", "采集", "采接口");

	// Leader 会先问一轮（stepClarify 手动驱动）
	const first = await svc.stepClarify(task.id);
	assert.equal(first.leaderTurn, undefined); // ready 分支没有 leaderTurn
	assert.equal(first.ready, true);
	// ready 后自动起草计划卡 → awaiting-plan-approval
	assert.equal(store.getTask(task.id).status, "awaiting-plan-approval");
	assert.ok(calls.length >= 2); // clarify + plan 两次模型调用
	assert.ok(events.length > 0);
});
test("leader.review: impossible verdict 需要非空 evidence", async () => {
	const store = new FleetStore(":memory:");
	const task = makeTask(store);
	const subs = store.insertSubtasks(task.id, {
		understanding: { goal: "g", deliverables: [], boundary: "" },
		consent: { networkEgress: "local", allowedHighRisk: [] },
		budget: {},
		nodes: [{ id: "a", kind: "agent", role: "r", title: "t", brief: "b", deps: [] }],
	});
	const okLeader = new FleetLeaderRuntime(stubPort(() => '{"approved":false,"verdict":"impossible","evidence":"check 输出 410 Gone 连续3次，接口已下线"}'));
	const res = await okLeader.review(task, subs, [], "", "");
	assert.deepEqual(jsonClone(res), { approved: false, verdict: "impossible", evidence: "check 输出 410 Gone 连续3次，接口已下线" });

	// 空 evidence = 幻觉放弃，协议错误回绝
	const emptyLeader = new FleetLeaderRuntime(stubPort(() => '{"approved":false,"verdict":"impossible","evidence":"  "}'));
	await assert.rejects(() => emptyLeader.review(task, subs, [], "", ""), LeaderProtocolError);
});

test("leader.consult: rework 新思路 / impossible 证据 / 空话拒绝", async () => {
	const store = new FleetStore(":memory:");
	const task = makeTask(store);
	const subs = store.insertSubtasks(task.id, {
		understanding: { goal: "g", deliverables: [], boundary: "" },
		consent: { networkEgress: "local", allowedHighRisk: [] },
		budget: {},
		nodes: [{ id: "verify", kind: "check", role: "check", title: "校验", brief: "b", deps: [], checkCommand: "node x.js" }],
	});
	const checkNode = subs[0];
	const rLeader = new FleetLeaderRuntime(stubPort(() => '{"decision":"rework","instructions":"fetch 被 WAF 拦截，改用 undici 并带浏览器 UA"}'));
	assert.deepEqual(jsonClone(await rLeader.consult(task, checkNode, "boom")), { decision: "rework", instructions: "fetch 被 WAF 拦截，改用 undici 并带浏览器 UA" });

	const iLeader = new FleetLeaderRuntime(stubPort(() => '{"decision":"impossible","evidence":"410 Gone x3"}'));
	assert.deepEqual(jsonClone(await iLeader.consult(task, checkNode, "boom")), { decision: "impossible", evidence: "410 Gone x3" });

	const badLeader = new FleetLeaderRuntime(stubPort(() => '{"decision":"rework","instructions":"  "}'));
	await assert.rejects(() => badLeader.consult(task, checkNode, "boom"), LeaderProtocolError);
});
test("leader: 坏 JSON 自动重试——前两次废品第三次好货，clarify 成功", async () => {
	const store = new FleetStore(":memory:");
	const task = makeTask(store);
	let calls = 0;
	const port = { complete: async () => { calls += 1; return calls < 3 ? "{bad json" : '{"type":"questions","questions":["目标？"]}'; } };
	const leader = new FleetLeaderRuntime(port);
	const res = await leader.clarify(task);
	assert.equal(res.type, "questions");
	assert.equal(calls, 3);
});

test("leader: 三次都坏才抛出，不多不少", async () => {
	const store = new FleetStore(":memory:");
	const task = makeTask(store);
	let calls = 0;
	const port = { complete: async () => { calls += 1; return "not json at all"; } };
	const leader = new FleetLeaderRuntime(port);
	await assert.rejects(() => leader.clarify(task), LeaderProtocolError);
	assert.equal(calls, 3);
});
