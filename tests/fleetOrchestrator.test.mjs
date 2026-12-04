import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { FleetStore } = loadTsCommonJs("src/main/fleet/FleetStore.ts");

// VM 沙箱返回的对象跨 realm，deepEqual 前统一克隆到本 realm
const jsonClone = (v) => JSON.parse(JSON.stringify(v));
const { FleetOrchestrator } = loadTsCommonJs("src/main/fleet/FleetOrchestrator.ts");
const { validatePlanCard, hasCycle, topoLayers } = loadTsCommonJs("src/main/fleet/fleetPlan.ts");

function makePlan(overrides = {}) {
	return {
		understanding: { goal: "采集某接口", deliverables: ["capture.js"], boundary: "" },
		consent: { networkEgress: "local", allowedHighRisk: [] },
		budget: { maxTokens: 100000, concurrencyCap: 2 },
		nodes: [
			{ id: "dump", kind: "agent", role: "reverse", title: "抓包", brief: "抓目标接口", deps: [] },
			{ id: "register", kind: "agent", role: "register", title: "注册流程", brief: "分析注册", deps: ["dump"] },
		],
		...overrides,
	};
}

function makeOrch(opts = {}, effects = {}) {
	const store = new FleetStore(":memory:");
	return { store, orch: new FleetOrchestrator(store, effects, opts) };
}

test("validatePlanCard: catches cycle, missing dep, bad artifact path, empty check", () => {
	const cyc = makePlan({
		nodes: [
			{ id: "a", kind: "agent", role: "r", title: "t", brief: "b", deps: ["b"] },
			{ id: "b", kind: "agent", role: "r", title: "t", brief: "b", deps: ["a"] },
		],
	});
	assert.equal(hasCycle(cyc.nodes), true);
	assert.ok(validatePlanCard(cyc).some((i) => i.code === "cycle"));

	const missingDep = makePlan({ nodes: [{ id: "a", kind: "agent", role: "r", title: "t", brief: "b", deps: ["ghost"] }] });
	assert.ok(validatePlanCard(missingDep).some((i) => i.code === "missing-dep"));

	const badPath = makePlan({ nodes: [{ id: "a", kind: "agent", role: "r", title: "t", brief: "b", deps: [], expectedArtifacts: ["../escape.txt"] }] });
	assert.ok(validatePlanCard(badPath).some((i) => i.code === "bad-artifact-path"));

	const emptyCheck = makePlan({ nodes: [{ id: "c", kind: "check", role: "check", title: "t", brief: "b", deps: [] }] });
	assert.ok(validatePlanCard(emptyCheck).some((i) => i.code === "no-check-command"));

	assert.equal(validatePlanCard(makePlan()).length, 0);
});

test("topoLayers: deps land in deeper layers", () => {
	const layers = topoLayers(makePlan().nodes);
	assert.equal(layers.length, 2);
	assert.equal(layers[0][0].id, "dump");
	assert.equal(layers[1][0].id, "register");
});

test("orchestrator: clarify → plan → approve → dispatch lifecycle", async () => {
	const { store, orch } = makeOrch({}, { spawnWorker: async () => "sess-x" });
	const task = orch.createTask("p1", "采集", "要采集某接口");
	assert.equal(task.status, "intake");

	orch.appendClarifyTurn(task.id, { role: "leader", text: "目标域名？", ts: 1 });
	const t2 = orch.appendClarifyTurn(task.id, { role: "user", text: "example.com", ts: 2 });
	assert.equal(t2.status, "clarify");
	assert.equal(t2.clarifyLog.length, 2);
	assert.equal(orch.clarifyTurnCount(task.id), 1);
	assert.equal(orch.clarifyCapped(task.id), false);

	const bad = orch.proposePlan(task.id, makePlan({ nodes: [] }));
	assert.equal(bad.ok, false);
	assert.ok(bad.issues.length > 0);
	assert.equal(store.getTask(task.id).status, "clarify");

	const good = orch.proposePlan(task.id, makePlan());
	assert.equal(good.ok, true);
	assert.equal(store.getTask(task.id).status, "awaiting-plan-approval");

	const after = await orch.approvePlan(task.id);
	assert.equal(after.status, "dispatch");
	// tick 已跑：dump 进 running（spawnWorker 返回 sess-x），register 仍 blocked
	const subs = store.listSubtasks(task.id);
	const byNode = Object.fromEntries(subs.map((s) => [s.nodeId, s]));
	assert.equal(byNode.dump.status, "running");
	assert.equal(byNode.dump.sessionId, "sess-x");
	assert.equal(byNode.register.status, "blocked");
	assert.equal(store.getTask(task.id).status, "monitor");

	// dump 完成 → register 解锁并被 spawn
	await orch.completeSubtask(byNode.dump.id, "抓到包", [{ path: "dump/req.har", kind: "capture" }]);
	const subs2 = store.listSubtasks(task.id);
	const reg = subs2.find((s) => s.nodeId === "register");
	assert.equal(reg.status, "running");
	assert.equal(store.listArtifacts(task.id).length, 1);

	// register 完成 → 全部 done → review
	await orch.completeSubtask(reg.id, "注册流程拆解完成");
	assert.equal(store.getTask(task.id).status, "review");

	// 验收通过直接 done（自动交付：review 态已蕴含 check 全绿，签字权在计划卡阶段已授权）
	const approved = orch.reviewApprove(task.id, "满足需求");
	assert.equal(approved.status, "done");
});

test("orchestrator: reviewReject requeues node and cascades dependents to blocked", async () => {
	const { store, orch } = makeOrch({}, { spawnWorker: async () => undefined });
	const task = orch.createTask("p1", "t", "x");
	orch.proposePlan(task.id, makePlan());
	await orch.approvePlan(task.id);

	const subs = store.listSubtasks(task.id);
	const dump = subs.find((s) => s.nodeId === "dump");
	const reg = subs.find((s) => s.nodeId === "register");
	await orch.completeSubtask(dump.id, "done");
	await orch.completeSubtask(reg.id, "done");
	assert.equal(store.getTask(task.id).status, "review");

	// 返工 dump → register 应级联 blocked
	await orch.reviewReject(task.id, ["dump"], "抓包不完整");
	const after = store.listSubtasks(task.id);
	assert.equal(after.find((s) => s.nodeId === "dump").reworkCount, 1);
	assert.equal(after.find((s) => s.nodeId === "register").status, "blocked");
	assert.equal(after.find((s) => s.nodeId === "dump").status, "running"); // rework 当轮被调度拉起
	assert.equal(store.getTask(task.id).status, "monitor");
});

test("orchestrator: 返工无上限——反复 reviewReject 不会判死任务", async () => {
	const { store, orch } = makeOrch({}, { spawnWorker: async () => undefined });
	const task = orch.createTask("p1", "t", "x");
	orch.proposePlan(task.id, makePlan({ nodes: [{ id: "a", kind: "agent", role: "r", title: "t", brief: "b", deps: [] }] }));
	await orch.approvePlan(task.id);
	const st = store.listSubtasks(task.id)[0];
	// 连续 5 轮返工（远超旧 cap 2）：任务始终不 failed，reworkCount 持续累计（仅供展示）
	for (let round = 1; round <= 5; round++) {
		await orch.completeSubtask(st.id, `done round ${round}`);
		assert.equal(store.getTask(task.id).status, "review");
		await orch.reviewReject(task.id, ["a"], `第 ${round} 次返工`);
		assert.notEqual(store.getTask(task.id).status, "failed");
		assert.equal(store.getSubtask(st.id).reworkCount, round);
	}
});

test("orchestrator: check 连续失败 3 次触发会诊，不再机械返工", async () => {
	let checkRuns = 0;
	const consults = [];
	const { store, orch } = makeOrch(
		{},
		{
			spawnWorker: async () => "s",
			runCheck: async () => {
				checkRuns += 1;
				return { pass: false, outputTail: `boom${checkRuns}` };
			},
			consultLeader: (ctx) => consults.push(ctx),
		},
	);
	const plan = makePlan({
		nodes: [
			{ id: "impl", kind: "agent", role: "reverse", title: "实现", brief: "写脚本", deps: [] },
			{ id: "verify", kind: "check", role: "check", title: "校验", brief: "跑脚本", deps: ["impl"], checkCommand: "node capture.js" },
		],
	});
	const task = orch.createTask("p1", "t", "x");
	orch.proposePlan(task.id, plan);
	await orch.approvePlan(task.id);
	const impl = store.listSubtasks(task.id).find((s) => s.nodeId === "impl");

	// 前两轮失败：机械返工（无上限），无会诊
	for (let round = 1; round <= 2; round++) {
		await orch.completeSubtask(impl.id, `round ${round}`, [{ path: "capture.js", kind: "script" }]);
		assert.equal(consults.length, 0);
		assert.equal(store.getSubtask(impl.id).reworkCount, round);
	}
	// 第三轮失败：连续 3 次 → 会诊触发，impl 不再被机械回炉，check 留 blocked 等会诊
	await orch.completeSubtask(impl.id, "round 3", [{ path: "capture.js", kind: "script" }]);
	assert.equal(checkRuns, 3);
	assert.equal(consults.length, 1);
	assert.equal(consults[0].subtask.nodeId, "verify");
	const byNode = Object.fromEntries(store.listSubtasks(task.id).map((s) => [s.nodeId, s]));
	assert.equal(byNode.impl.status, "done"); // 未被回炉
	assert.equal(byNode.verify.status, "consulting"); // 专属等待态——blocked 会被不动点循环立刻重新拉起
	assert.match(byNode.verify.resultSummary, /会诊/);
	// 会诊事件落账
	assert.ok(store.listEvents(task.id).some((e) => e.type === "leader-consult"));

	// 会诊结论「换思路」：上游按新指令回炉，check 等重跑
	await orch.applyConsultRework(task.id, "verify", "换用 undici 重写请求层");
	const after = Object.fromEntries(store.listSubtasks(task.id).map((s) => [s.nodeId, s]));
	assert.equal(after.impl.reworkCount, 3);
	assert.match(after.impl.resultSummary, /换用 undici/);
	assert.equal(after.verify.status, "blocked");
});

test("orchestrator: failTaskImpossible 证据宣判终态", async () => {
	const { store, orch } = makeOrch({}, { spawnWorker: async () => undefined });
	const task = orch.createTask("p1", "t", "x");
	orch.proposePlan(task.id, makePlan({ nodes: [{ id: "a", kind: "agent", role: "r", title: "t", brief: "b", deps: [] }] }));
	await orch.approvePlan(task.id);
	const failed = orch.failTaskImpossible(task.id, "接口已下线：check 输出 410 Gone 连续 3 次");
	assert.equal(failed.status, "failed");
	assert.match(failed.rejectReason, /410 Gone/);
	const ev = store.listEvents(task.id).find((e) => e.type === "task-impossible");
	assert.ok(ev);
	assert.match(ev.payload.evidence, /410 Gone/);
});

test("orchestrator: failSubtask retries then marks failed; recover requeues expired leases", async () => {
	const { store, orch } = makeOrch({ maxRetry: 1 }, { spawnWorker: async () => undefined });
	const task = orch.createTask("p1", "t", "x");
	orch.proposePlan(task.id, makePlan({ nodes: [{ id: "a", kind: "agent", role: "r", title: "t", brief: "b", deps: [] }] }));
	await orch.approvePlan(task.id);
	const st = store.listSubtasks(task.id)[0];

	await orch.failSubtask(st.id, "model timeout");
	assert.equal(store.getSubtask(st.id).retryCount, 1);
	assert.equal(store.getSubtask(st.id).status, "running"); // 重排后 tick 立刻又拉起

	await orch.failSubtask(st.id, "model timeout again");
	assert.equal(store.getSubtask(st.id).status, "failed");
	assert.equal(store.getTask(task.id).status, "failed");
});

test("orchestrator: recover requeues running subtasks with expired leases", async () => {
	const { store, orch } = makeOrch({}, { spawnWorker: async () => undefined });
	const task = orch.createTask("p1", "t", "x");
	orch.proposePlan(task.id, makePlan({ nodes: [{ id: "a", kind: "agent", role: "r", title: "t", brief: "b", deps: [] }] }));
	await orch.approvePlan(task.id);
	const st = store.listSubtasks(task.id)[0];
	assert.equal(st.status, "running");

	// 租约已过期（ttl 5min）→ recover 回收
	assert.equal(store.expiredLeases(Date.now() + 6 * 60_000).length, 1);
	// recover() 用当前时间判断，直接把租约拨到过去模拟
	store.acquireLease(st.id, -1);
	const recovered = await orch.recover();
	assert.deepEqual(jsonClone(recovered), [st.id]);
	// recover 末尾的收官 tick 会把重排的节点立刻重新派工——queued 只是中间态，
	// 完整恢复的终点是 running（旧断言只验证半成品：重排了却永远等不到派工）。
	assert.equal(store.getSubtask(st.id).status, "running");
});

test("orchestrator: status guards reject illegal transitions", async () => {
	const { orch } = makeOrch();
	const task = orch.createTask("p1", "t", "x");
	assert.throws(() => orch.reviewApprove(task.id, "x"), /expected review/);
	assert.throws(() => orch.resumeTask(task.id), /expected paused/);
	assert.throws(() => orch.rejectPlan(task.id, "x"), /expected awaiting-plan-approval/);
});

test("orchestrator: check 节点的下游在同一次 tick 链内解锁（不动点）", async () => {
	const { store, orch } = makeOrch({}, { spawnWorker: async () => "s", runCheck: async () => ({ pass: true, outputTail: "ok" }) });
	const plan = makePlan({
		nodes: [
			{ id: "impl", kind: "agent", role: "reverse", title: "实现", brief: "写脚本", deps: [] },
			{ id: "verify", kind: "check", role: "check", title: "校验", brief: "跑脚本", deps: ["impl"], checkCommand: "node capture.js --dry" },
			{ id: "doc", kind: "agent", role: "reverse", title: "文档", brief: "写文档", deps: ["verify"] },
		],
	});
	const task = orch.createTask("p1", "t", "x");
	orch.proposePlan(task.id, plan);
	await orch.approvePlan(task.id);

	const impl = store.listSubtasks(task.id).find((s) => s.nodeId === "impl");
	// impl 完成 → check 同链跑过 → doc 必须在同一串 tick 里被拉起，不需要外部触发
	await orch.completeSubtask(impl.id, "实现完成", [{ path: "capture.js", kind: "script" }]);
	const byNode = Object.fromEntries(store.listSubtasks(task.id).map((s) => [s.nodeId, s]));
	assert.equal(byNode.verify.status, "done");
	assert.equal(byNode.doc.status, "running");
});

test("orchestrator: check 失败 → 上游回炉 rework，check 退回 blocked，重做后重跑", async () => {
	let checkRuns = 0;
	const { store, orch } = makeOrch(
		{},
		{
			spawnWorker: async () => "s",
			runCheck: async () => {
				checkRuns += 1;
				return checkRuns >= 2 ? { pass: true, outputTail: "ok" } : { pass: false, outputTail: "TypeError: boom" };
			},
		},
	);
	const plan = makePlan({
		nodes: [
			{ id: "impl", kind: "agent", role: "reverse", title: "实现", brief: "写脚本", deps: [] },
			{ id: "verify", kind: "check", role: "check", title: "校验", brief: "跑脚本", deps: ["impl"], checkCommand: "node capture.js --dry" },
		],
	});
	const task = orch.createTask("p1", "t", "x");
	orch.proposePlan(task.id, plan);
	await orch.approvePlan(task.id);

	let impl = store.listSubtasks(task.id).find((s) => s.nodeId === "impl");
	await orch.completeSubtask(impl.id, "实现完成", [{ path: "capture.js", kind: "script" }]);

	// 第一次 check 失败：impl 应被回炉（rework 当轮拉起 = running），check 退回 blocked
	let byNode = Object.fromEntries(store.listSubtasks(task.id).map((s) => [s.nodeId, s]));
	assert.equal(checkRuns, 1);
	assert.equal(byNode.impl.status, "running");
	assert.equal(byNode.impl.reworkCount, 1);
	assert.match(byNode.impl.resultSummary, /返工原因/);
	assert.equal(byNode.verify.status, "blocked");

	// impl 重做完成 → check 自动重跑，第二次通过 → 全 done → review
	await orch.completeSubtask(impl.id, "修复完成", [{ path: "capture.js", kind: "script" }]);
	byNode = Object.fromEntries(store.listSubtasks(task.id).map((s) => [s.nodeId, s]));
	assert.equal(checkRuns, 2);
	assert.equal(byNode.verify.status, "done");
	assert.equal(store.getTask(task.id).status, "review");
});

test("A10 skipSubtask: 标记 skipped 并级联跳过不可达下游，done 节点不受影响", async () => {
	const { store, orch } = makeOrch();
	const plan = makePlan({
		nodes: [
			{ id: "a", kind: "agent", role: "reverse", title: "A", brief: "b", deps: [] },
			{ id: "b", kind: "agent", role: "reverse", title: "B", brief: "b", deps: ["a"] },
			{ id: "c", kind: "agent", role: "reverse", title: "C", brief: "b", deps: ["b"] },
			{ id: "indep", kind: "agent", role: "reverse", title: "独立", brief: "b", deps: [] },
		],
	});
	const task = orch.createTask("p1", "t", "intake");
	assert.equal(orch.proposePlan(task.id, plan).ok, true);
	await orch.approvePlan(task.id);
	const subs = store.listSubtasks(task.id);
	const a = subs.find((x) => x.nodeId === "a");
	// a 在跑（或无效果时 running），中止它 → b、c 级联 skipped，indep 不动
	await orch.skipSubtask(task.id, a.id);
	const after = store.listSubtasks(task.id);
	assert.equal(after.find((x) => x.nodeId === "a").status, "skipped");
	assert.equal(after.find((x) => x.nodeId === "b").status, "skipped");
	assert.equal(after.find((x) => x.nodeId === "c").status, "skipped");
	assert.notEqual(after.find((x) => x.nodeId === "indep").status, "skipped");
	// 级联事件留痕
	const skipEvents = store.listEvents(task.id).filter((e) => e.type === "subtask-skipped");
	assert.equal(skipEvents.length, 3);
	// 已终态节点再中止是 no-op（不炸不重复记事件）
	await orch.skipSubtask(task.id, a.id);
	assert.equal(store.listEvents(task.id).filter((e) => e.type === "subtask-skipped").length, 3);
});

test("T3 回归：skipped 参与收官——幸存节点全终态后任务进 review 而非永居 monitor", async () => {
	const { store, orch } = makeOrch();
	const plan = makePlan({
		nodes: [
			{ id: "a", kind: "agent", role: "reverse", title: "A", brief: "b", deps: [] },
			{ id: "b", kind: "agent", role: "reverse", title: "B", brief: "b", deps: ["a"] },
			{ id: "indep", kind: "agent", role: "reverse", title: "独立", brief: "b", deps: [] },
		],
	});
	const task = orch.createTask("p1", "t", "intake");
	assert.equal(orch.proposePlan(task.id, plan).ok, true);
	await orch.approvePlan(task.id);
	const subs = store.listSubtasks(task.id);
	const a = subs.find((x) => x.nodeId === "a");
	const indep = subs.find((x) => x.nodeId === "indep");
	// 用户中止 a → b 级联 skipped；幸存独立节点完工后全部节点终态
	await orch.skipSubtask(task.id, a.id);
	await orch.completeSubtask(indep.id, "独立交付完成", [{ path: "out.html", kind: "html" }]);
	// skipped 是用户意志的裁量不是失败——剩余交付物必须能走进验收收官，禁止永居 monitor
	assert.equal(store.getTask(task.id).status, "review");
});
