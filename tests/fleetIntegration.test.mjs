import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { FleetStore } = loadTsCommonJs("src/main/fleet/FleetStore.ts");
const { FleetOrchestrator } = loadTsCommonJs("src/main/fleet/FleetOrchestrator.ts");
const { FleetWorkspace } = loadTsCommonJs("src/main/fleet/FleetWorkspace.ts");
const { FleetService } = loadTsCommonJs("src/main/fleet/FleetService.ts");
const { FleetLeaderRuntime } = loadTsCommonJs("src/main/fleet/FleetLeaderRuntime.ts");

const { mkdtemp, writeFile, readdir, rm } = await import("node:fs/promises");
const { tmpdir } = await import("node:os");
const { join } = await import("node:path");
const { execFile } = await import("node:child_process");
const { promisify } = await import("node:util");
const execFileAsync = promisify(execFile);

const jsonClone = (v) => JSON.parse(JSON.stringify(v));

/**
 * 真实效果集成测试：真 SQLite + 真 git workspace + 真编排器 + 真 FleetService。
 * 只有 LLM（Leader 端口）和 pi 会话（spawn）打桩——验的是「批准 → 开工 → 交付 → checkpoint」
 * 这条链在真实 FS/git 下成立，不是 mock 自洽。
 */

test("fleet integration: approve → git workspace → spawn stub → artifact → checkpoint commits", async () => {
	const dir = await mkdtemp(join(tmpdir(), "fleet-it-"));
	const projectDir = join(dir, "proj");
	const git = async (args, opts) => execFileAsync("git", args, { cwd: opts?.cwd ?? dir });
	// 项目根也得是 git 仓库？不需要——workspace 独立 init
	try {
		const store = new FleetStore(":memory:");
		const workspace = new FleetWorkspace();
		const spawned = [];
		const orch = new FleetOrchestrator(store, {
			initWorkspace: async ({ task }) => workspace.init(workspace.defaultDir(projectDir, task.id)),
			checkpointWorkspace: async ({ task, message }) => {
				if (task.workspaceDir) await workspace.checkpoint(task.workspaceDir, message);
			},
			spawnWorker: async (ctx) => {
				spawned.push(ctx);
				return "sess-stub";
			},
		});
		const svc = new FleetService({ store, orchestrator: orch, resolveProjectDir: () => projectDir, onChanged: () => {} });

		const task = svc.createTask("p1", "采集", "采接口");
		const plan = {
			understanding: { goal: "g", deliverables: ["out/result.txt"], boundary: "" },
			consent: { networkEgress: "local", allowedHighRisk: [] },
			budget: {},
			nodes: [{ id: "work", kind: "agent", role: "reverse", title: "干活", brief: "写结果到 out/result.txt", deps: [], expectedArtifacts: ["out/result.txt"] }],
		};
		assert.equal(orch.proposePlan(task.id, plan).ok, true);
		await svc.approvePlan(task.id);

		// workspace 初始化：git init 真发生了
		const wsDir = store.getTask(task.id).workspaceDir;
		assert.ok(wsDir);
		const { stdout: isRepo } = await execFileAsync("git", ["rev-parse", "--is-inside-work-tree"], { cwd: wsDir });
		assert.equal(isRepo.trim(), "true");

		// spawnWorker 被调：子任务 running，上游产物空
		assert.equal(spawned.length, 1);
		assert.equal(spawned[0].subtask.nodeId, "work");
		assert.deepEqual(jsonClone(spawned[0].upstreamArtifacts), []);
		const st = store.listSubtasks(task.id)[0];
		assert.equal(st.status, "running");

		// 工蚁「干活」：往 workspace 写产物 → handleWorkerDone → collectArtifacts 验收落盘 → checkpoint
		const { mkdir } = await import("node:fs/promises");
		await mkdir(join(wsDir, "out"), { recursive: true });
		await writeFile(join(wsDir, "out", "result.txt"), "hello fleet");
		await svc.handleWorkerDone(st.id, { ok: true, summary: "写完了", artifacts: [] });

		assert.equal(store.getSubtask(st.id).status, "done");
		assert.equal(store.listArtifacts(task.id).length, 1);
		assert.equal(store.listArtifacts(task.id)[0].path, "out/result.txt");
		assert.equal(store.getTask(task.id).status, "review"); // 无 Leader → 停在 review 待人验收

		// git log 里有 checkpoint 提交
		const { stdout: log } = await execFileAsync("git", ["log", "--oneline"], { cwd: wsDir });
		assert.ok(log.includes("fleet:"), `expected fleet checkpoint commit, got: ${log}`);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

/**
 * F3 全链路端到端：创建 → 澄清(ready) → 自动出计划 → 人审批准 → 工蚁交付 →
 * check 机器验收 → Leader 验收签字 → done + playbook 归档。
 * Leader 端口按 userText 固定串打桩（三个阶段的请求文本是常量），其余全真。
 */
test("fleet e2e: full lifecycle create→clarify→plan→execute→check→review→done→playbook", async () => {
	const dir = await mkdtemp(join(tmpdir(), "fleet-e2e-"));
	const projectDir = join(dir, "proj");
	try {
		const store = new FleetStore(":memory:");
		const workspace = new FleetWorkspace();
		const orch = new FleetOrchestrator(store, {
			initWorkspace: async ({ task }) => workspace.init(workspace.defaultDir(projectDir, task.id)),
			checkpointWorkspace: async ({ task, message }) => {
				if (task.workspaceDir) await workspace.checkpoint(task.workspaceDir, message);
			},
			spawnWorker: async () => "sess-stub",
			runCheck: async () => ({ pass: true, outputTail: "check ok" }),
		});
		const planJson = {
			understanding: { goal: "采集接口数据", deliverables: ["out/data.json"], boundary: "" },
			consent: { networkEgress: "local", allowedHighRisk: [] },
			budget: {},
			nodes: [
				{ id: "collect", kind: "agent", role: "reverse", title: "采集", brief: "采数据写 out/data.json", deps: [], expectedArtifacts: ["out/data.json"] },
				{ id: "verify", kind: "check", role: "check", title: "校验", brief: "跑校验", deps: ["collect"], checkCommand: "node check.js" },
			],
		};
		const leaderCalls = [];
		const leader = new FleetLeaderRuntime({
			complete: async ({ userText }) => {
				leaderCalls.push(userText);
				if (userText === "请输出下一轮 JSON。") return JSON.stringify({ type: "ready", understanding: planJson.understanding });
				if (userText === "请输出计划卡 JSON。") return JSON.stringify(planJson);
				if (userText === "请输出验收 JSON。") return JSON.stringify({ approved: true, report: "交付达标" });
				throw new Error("unexpected leader call: " + userText);
			},
		});
		const svc = new FleetService({ store, orchestrator: orch, leader, resolveProjectDir: () => projectDir, onChanged: () => {} });

		// 创建 → intake
		const task = svc.createTask("p1", "采集任务", "采接口数据存 json");
		assert.equal(store.getTask(task.id).status, "intake");

		// 澄清一轮：leader ready → 自动起草计划卡 → awaiting-plan-approval
		const step = await svc.stepClarify(task.id);
		assert.equal(step.ready, true);
		// stepClarify 的 ready 分支后台起草计划——等它落定
		for (let i = 0; i < 50 && store.getTask(task.id).status !== "awaiting-plan-approval"; i++) {
			await new Promise((r) => setTimeout(r, 100));
		}
		assert.equal(store.getTask(task.id).status, "awaiting-plan-approval");

		// 人审批准 → dispatch → spawn stub → running
		await svc.approvePlan(task.id);
		const subs = store.listSubtasks(task.id);
		assert.equal(subs.length, 2);
		const work = subs.find((x) => x.nodeId === "collect");
		assert.equal(work.status, "running");
		assert.ok(work.startedAt > 0, "running 转换必须打 startedAt（F2）");

		// 工蚁交付 → tick → check 节点自动跑（stub pass）→ 全 done → review → leader 签字 → done
		const { mkdir } = await import("node:fs/promises");
		const wsDir = store.getTask(task.id).workspaceDir;
		await mkdir(join(wsDir, "out"), { recursive: true });
		await writeFile(join(wsDir, "out", "data.json"), "{}");
		await svc.handleWorkerDone(work.id, { ok: true, summary: "采完", artifacts: [] });

		for (let i = 0; i < 50 && store.getTask(task.id).status !== "done"; i++) {
			await new Promise((r) => setTimeout(r, 100));
		}
		const final = store.getTask(task.id);
		assert.equal(final.status, "done", `expected done, got ${final.status}`);

		// check 节点确实跑过且通过
		const check = store.listSubtasks(task.id).find((x) => x.nodeId === "verify");
		assert.equal(check.status, "done");
		const checkEvents = store.listEvents(task.id).filter((e) => e.type === "check-run");
		assert.equal(checkEvents.length, 1);
		assert.equal(checkEvents[0].payload.pass, true);

		// worklog 观测事件落账（B3）
		assert.ok(store.listEvents(task.id).some((e) => e.type === "worklog-observed"));

		// 验收签字事件 +  playbook 归档（fleet 层学习环）
		assert.ok(store.listEvents(task.id).some((e) => e.type === "review-approved"));
		assert.equal(store.listPlaybooks(5).length, 1);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});
