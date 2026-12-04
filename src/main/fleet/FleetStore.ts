import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { existsSync, mkdirSync, renameSync, unlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import type { FleetTeam, FleetAgent, FleetArtifact, FleetEvent, FleetEventType, FleetPlanCard, FleetPlaybook, FleetSubtask, FleetSubtaskStatus, FleetTask, FleetTaskStatus } from "../../shared/types/fleet";

/**
 * Fleet 台账：SQLite 是任务状态唯一事实来源（docs/fleet-plan.md §4）。
 * 所有 JSON 列在读写边界做序列化；查询只返回契约类型，不泄 row 形状。
 * 写路径不依赖 Electron——构造只收 dbPath，便于 node:test 用 :memory: 直测。
 */

const SCHEMA = `
CREATE TABLE IF NOT EXISTS tasks (
	id TEXT PRIMARY KEY,
	project_id TEXT NOT NULL,
	title TEXT NOT NULL,
	intake_text TEXT NOT NULL,
	clarify_log TEXT NOT NULL DEFAULT '[]',
	understanding TEXT,
	consent TEXT,
	budget TEXT,
	plan TEXT,
	status TEXT NOT NULL,
	workspace_dir TEXT,
	leader_session_id TEXT,
	reject_reason TEXT,
	created_at INTEGER NOT NULL,
	updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tasks_project ON tasks(project_id);
CREATE INDEX IF NOT EXISTS idx_tasks_status ON tasks(status);

CREATE TABLE IF NOT EXISTS subtasks (
	id TEXT PRIMARY KEY,
	task_id TEXT NOT NULL REFERENCES tasks(id),
	node_id TEXT NOT NULL,
	seq INTEGER NOT NULL,
	kind TEXT NOT NULL,
	role TEXT NOT NULL,
	agent_entity_id TEXT,
	title TEXT NOT NULL,
	brief TEXT NOT NULL,
	deps TEXT NOT NULL DEFAULT '[]',
	expected_artifacts TEXT,
	check_command TEXT,
	model_chain TEXT,
	timeout_minutes INTEGER,
	started_at INTEGER,
	status TEXT NOT NULL,
	session_id TEXT,
	result_summary TEXT,
	retry_count INTEGER NOT NULL DEFAULT 0,
	rework_count INTEGER NOT NULL DEFAULT 0,
	failover_count INTEGER NOT NULL DEFAULT 0,
	created_at INTEGER NOT NULL,
	updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_subtasks_task ON subtasks(task_id);
CREATE INDEX IF NOT EXISTS idx_subtasks_status ON subtasks(status);

CREATE TABLE IF NOT EXISTS artifacts (
	id TEXT PRIMARY KEY,
	task_id TEXT NOT NULL,
	subtask_id TEXT NOT NULL,
	path TEXT NOT NULL,
	kind TEXT NOT NULL,
	summary TEXT,
	created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_artifacts_task ON artifacts(task_id);

CREATE TABLE IF NOT EXISTS agents (
	id TEXT PRIMARY KEY,
	name TEXT NOT NULL,
	description TEXT NOT NULL DEFAULT '',
	role TEXT NOT NULL,
	system_prompt TEXT NOT NULL,
	model_chain TEXT NOT NULL,
	permission_profile TEXT NOT NULL DEFAULT 'default',
	knowledge_dir TEXT NOT NULL,
	builtin INTEGER NOT NULL DEFAULT 0,
	stats TEXT NOT NULL DEFAULT '{}',
	created_at INTEGER NOT NULL,
	updated_at INTEGER NOT NULL,
	UNIQUE(role)
);

CREATE TABLE IF NOT EXISTS teams (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  roles TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS playbooks (
	id TEXT PRIMARY KEY,
	title TEXT NOT NULL,
	goal TEXT NOT NULL,
	intake_summary TEXT NOT NULL,
	plan_json TEXT NOT NULL,
	created_at INTEGER NOT NULL,
	use_count INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS leases (
	subtask_id TEXT PRIMARY KEY,
	acquired_at INTEGER NOT NULL,
	ttl_ms INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS budget_ledger (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	task_id TEXT NOT NULL,
	provider TEXT NOT NULL,
	tokens_in INTEGER NOT NULL DEFAULT 0,
	tokens_out INTEGER NOT NULL DEFAULT 0,
	cost_est REAL NOT NULL DEFAULT 0,
	ts INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_budget_task ON budget_ledger(task_id);

CREATE TABLE IF NOT EXISTS approvals (
	id TEXT PRIMARY KEY,
	task_id TEXT NOT NULL,
	kind TEXT NOT NULL,
	payload TEXT NOT NULL,
	status TEXT NOT NULL DEFAULT 'pending',
	created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS events (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	task_id TEXT NOT NULL,
	type TEXT NOT NULL,
	payload TEXT NOT NULL,
	ts INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_events_task ON events(task_id);
`;

type Json = string | number | boolean | null | Json[] | { [k: string]: Json };

const parseJson = <T>(text: string | null | undefined, fallback: T): T => {
	if (text == null || text === "") return fallback;
	try {
		return JSON.parse(text) as T;
	} catch {
		return fallback;
	}
};

const now = () => Date.now();

export class FleetStore {
	readonly db: DatabaseSync;

	constructor(dbPath: string) {
		if (dbPath !== ":memory:") mkdirSync(dirname(dbPath), { recursive: true });
		this.db = new DatabaseSync(dbPath);
		this.db.exec("PRAGMA journal_mode = WAL;");
		this.db.exec(SCHEMA);
		// 轻量迁移：旧库补 agents.description 列（新库 schema 已含，PRAGMA 判存幂等）
		const agentCols = this.db.prepare("PRAGMA table_info(agents)").all() as { name: string }[];
		if (!agentCols.some((c) => c.name === "description")) {
			this.db.exec("ALTER TABLE agents ADD COLUMN description TEXT NOT NULL DEFAULT ''");
		}
		// 轻量迁移：旧库补 tasks.agent_ids 列（团队约束，NULL = 全员）
		const taskCols = this.db.prepare("PRAGMA table_info(tasks)").all() as { name: string }[];
		if (!taskCols.some((c) => c.name === "agent_ids")) {
			this.db.exec("ALTER TABLE tasks ADD COLUMN agent_ids TEXT");
		}
		// 轻量迁移：旧库补 subtasks.timeout_minutes / started_at 列（A6 超时分级 + F2 耗时观测）
		const subCols = this.db.prepare("PRAGMA table_info(subtasks)").all() as { name: string }[];
		if (!subCols.some((c) => c.name === "timeout_minutes")) {
			this.db.exec("ALTER TABLE subtasks ADD COLUMN timeout_minutes INTEGER");
		}
		if (!subCols.some((c) => c.name === "started_at")) {
			this.db.exec("ALTER TABLE subtasks ADD COLUMN started_at INTEGER");
		}
	}

	close() {
		this.db.close();
	}

	/** C2 滚动备份：VACUUM INTO 是 SQLite 在线备份原语（WAL 下也一致），启动时调用留最近 keep 份。
	 * 失败只丢备份不阻塞启动——备份是保险丝，不能变成单点故障。 */
	backupRolling(dir: string, keep = 5): string | null {
		try {
			mkdirSync(dir, { recursive: true });
			const oldest = join(dir, `fleet-backup.${keep}.db`);
			if (existsSync(oldest)) unlinkSync(oldest);
			for (let i = keep - 1; i >= 1; i--) {
				const src = join(dir, `fleet-backup.${i}.db`);
				if (existsSync(src)) renameSync(src, join(dir, `fleet-backup.${i + 1}.db`));
			}
			const target = join(dir, "fleet-backup.1.db");
			this.db.prepare("VACUUM INTO ?").run(target);
			return target;
		} catch {
			return null;
		}
	}

	recordEvent(taskId: string, type: FleetEventType, payload: Record<string, Json> = {}) {
		this.db.prepare("INSERT INTO events (task_id, type, payload, ts) VALUES (?, ?, ?, ?)").run(taskId, type, JSON.stringify(payload), now());
	}

	listEvents(taskId: string, afterId = 0): FleetEvent[] {
		const rows = this.db.prepare("SELECT id, task_id, type, payload, ts FROM events WHERE task_id = ? AND id > ? ORDER BY id").all(taskId, afterId) as Record<string, unknown>[];
		return rows.map((r) => ({ id: r.id as number, taskId: r.task_id as string, type: r.type as FleetEventType, payload: parseJson(r.payload as string, {}), ts: r.ts as number }));
	}

	listTeams(): FleetTeam[] {
		const rows = this.db.prepare("SELECT id, name, roles, created_at, updated_at FROM teams ORDER BY created_at").all() as Record<string, unknown>[];
		return rows.map((r) => ({ id: r.id as string, name: r.name as string, roles: parseJson(r.roles as string, []), createdAt: r.created_at as number, updatedAt: r.updated_at as number }));
	}

	createTeam(input: { name: string; roles: string[] }): FleetTeam {
		const t = now();
		const team: FleetTeam = { id: randomUUID(), name: input.name, roles: input.roles, createdAt: t, updatedAt: t };
		this.db.prepare("INSERT INTO teams (id, name, roles, created_at, updated_at) VALUES (?, ?, ?, ?, ?)").run(team.id, team.name, JSON.stringify(team.roles), t, t);
		return team;
	}

	updateTeam(id: string, patch: { name?: string; roles?: string[] }): FleetTeam | null {
		const cur = this.db.prepare("SELECT id, name, roles, created_at, updated_at FROM teams WHERE id = ?").get(id) as Record<string, unknown> | undefined;
		if (!cur) return null;
		const name = typeof patch.name === "string" && patch.name.trim() ? patch.name.trim() : (cur.name as string);
		const roles = Array.isArray(patch.roles) ? patch.roles : parseJson<string[]>(cur.roles as string, []);
		this.db.prepare("UPDATE teams SET name = ?, roles = ?, updated_at = ? WHERE id = ?").run(name, JSON.stringify(roles), now(), id);
		return { id, name, roles, createdAt: cur.created_at as number, updatedAt: now() };
	}

	deleteTeam(id: string): void {
		this.db.prepare("DELETE FROM teams WHERE id = ?").run(id);
	}

	createTask(input: { projectId: string; title: string; intakeText: string; agentIds?: string[] }): FleetTask {
		const t = now();
		const task: FleetTask = {
			id: randomUUID(),
			projectId: input.projectId,
			title: input.title,
			intakeText: input.intakeText,
			clarifyLog: [],
			status: "intake",
			agentIds: input.agentIds,
			createdAt: t,
			updatedAt: t,
		};
		this.db.prepare("INSERT INTO tasks (id, project_id, title, intake_text, clarify_log, status, agent_ids, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)").run(task.id, task.projectId, task.title, task.intakeText, "[]", task.status, input.agentIds ? JSON.stringify(input.agentIds) : null, t, t);
		this.recordEvent(task.id, "task-created", { title: task.title });
		return task;
	}

	getTask(id: string): FleetTask | null {
		const r = this.db.prepare("SELECT * FROM tasks WHERE id = ?").get(id) as Record<string, unknown> | undefined;
		return r ? this.mapTask(r) : null;
	}

	listTasks(projectId?: string): FleetTask[] {
		const rows = (projectId ? this.db.prepare("SELECT * FROM tasks WHERE project_id = ? ORDER BY updated_at DESC").all(projectId) : this.db.prepare("SELECT * FROM tasks ORDER BY updated_at DESC").all()) as Record<string, unknown>[];
		return rows.map((r) => this.mapTask(r));
	}

	updateTask(id: string, patch: Partial<Omit<FleetTask, "id" | "projectId" | "createdAt">>): FleetTask {
		const cur = this.getTask(id);
		if (!cur) throw new Error(`fleet task not found: ${id}`);
		const next: FleetTask = { ...cur, ...patch, id, updatedAt: now() };
		const prevStatus = cur.status;
		this.db
			.prepare("UPDATE tasks SET title=?, clarify_log=?, understanding=?, consent=?, budget=?, plan=?, status=?, workspace_dir=?, leader_session_id=?, reject_reason=?, agent_ids=?, updated_at=? WHERE id=?")
			.run(
				next.title,
				JSON.stringify(next.clarifyLog),
				next.understanding ? JSON.stringify(next.understanding) : null,
				next.consent ? JSON.stringify(next.consent) : null,
				next.budget ? JSON.stringify(next.budget) : null,
				next.plan ? JSON.stringify(next.plan) : null,
				next.status,
				next.workspaceDir ?? null,
				next.leaderSessionId ?? null,
				next.rejectReason ?? null,
				next.agentIds ? JSON.stringify(next.agentIds) : null,
				next.updatedAt,
				id,
			);
		if (next.status !== prevStatus) this.recordEvent(id, "task-status", { from: prevStatus, to: next.status });
		return next;
	}

	insertSubtasks(taskId: string, plan: FleetPlanCard): FleetSubtask[] {
		const t = now();
		const stmt = this.db.prepare(
			`INSERT INTO subtasks (id, task_id, node_id, seq, kind, role, title, brief, deps, expected_artifacts, check_command, model_chain, timeout_minutes, status, created_at, updated_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		);
		const out: FleetSubtask[] = [];
		plan.nodes.forEach((n, i) => {
			const st: FleetSubtask = {
				id: randomUUID(),
				taskId,
				nodeId: n.id,
				seq: i,
				kind: n.kind,
				role: n.role,
				title: n.title,
				brief: n.brief,
				deps: [...n.deps],
				expectedArtifacts: n.expectedArtifacts ? [...n.expectedArtifacts] : undefined,
				checkCommand: n.checkCommand,
				modelChain: n.modelChainOverride,
				timeoutMinutes: n.timeoutMinutes,
				status: n.deps.length > 0 ? "blocked" : "queued",
				retryCount: 0,
				reworkCount: 0,
				failoverCount: 0,
				createdAt: t,
				updatedAt: t,
			};
			stmt.run(st.id, taskId, st.nodeId, st.seq, st.kind, st.role, st.title, st.brief, JSON.stringify(st.deps), st.expectedArtifacts ? JSON.stringify(st.expectedArtifacts) : null, st.checkCommand ?? null, st.modelChain ? JSON.stringify(st.modelChain) : null, st.timeoutMinutes ?? null, st.status, t, t);
			out.push(st);
		});
		return out;
	}

	getSubtask(id: string): FleetSubtask | null {
		const r = this.db.prepare("SELECT * FROM subtasks WHERE id = ?").get(id) as Record<string, unknown> | undefined;
		return r ? this.mapSubtask(r) : null;
	}

	listSubtasks(taskId: string): FleetSubtask[] {
		const rows = this.db.prepare("SELECT * FROM subtasks WHERE task_id = ? ORDER BY seq").all(taskId) as Record<string, unknown>[];
		return rows.map((r) => this.mapSubtask(r));
	}

	updateSubtask(id: string, patch: Partial<Omit<FleetSubtask, "id" | "taskId" | "createdAt">>): FleetSubtask {
		const cur = this.getSubtask(id);
		if (!cur) throw new Error(`fleet subtask not found: ${id}`);
		const next: FleetSubtask = { ...cur, ...patch, id, updatedAt: now() };
		const prevStatus = cur.status;
		this.db
			.prepare(`UPDATE subtasks SET agent_entity_id=?, title=?, brief=?, deps=?, expected_artifacts=?, check_command=?, model_chain=?,
				timeout_minutes=?, started_at=?, status=?, session_id=?, result_summary=?, retry_count=?, rework_count=?, failover_count=?, updated_at=? WHERE id=?`)
			.run(
				next.agentEntityId ?? null,
				next.title,
				next.brief,
				JSON.stringify(next.deps),
				next.expectedArtifacts ? JSON.stringify(next.expectedArtifacts) : null,
				next.checkCommand ?? null,
				next.modelChain ? JSON.stringify(next.modelChain) : null,
				next.timeoutMinutes ?? null,
				next.startedAt ?? null,
				next.status,
				next.sessionId ?? null,
				next.resultSummary ?? null,
				next.retryCount,
				next.reworkCount,
				next.failoverCount,
				next.updatedAt,
				id,
			);
		if (next.status !== prevStatus) this.recordEvent(next.taskId, "subtask-status", { subtaskId: id, nodeId: next.nodeId, from: prevStatus, to: next.status });
		return next;
	}

	addArtifact(input: Omit<FleetArtifact, "id" | "createdAt">): FleetArtifact {
		// upsert 语义：产物表是「现状读模型」不是流水账——返工重跑会重新产出同一批文件，
		// 同 task+path 重登记 = 刷新该行（归属/摘要/时间），否则交付清单会随返工次数线性膨胀（T0 实证重复 7 条）。
		// 历史痕迹由 subtask-artifact 事件流承载，不在此处丢失。
		const existing = this.db.prepare("SELECT id FROM artifacts WHERE task_id = ? AND path = ?").get(input.taskId, input.path) as { id: string } | undefined;
		const a: FleetArtifact = { ...input, id: existing?.id ?? randomUUID(), createdAt: now() };
		if (existing) {
			this.db.prepare("UPDATE artifacts SET subtask_id = ?, kind = ?, summary = ?, created_at = ? WHERE id = ?").run(a.subtaskId, a.kind, a.summary ?? null, a.createdAt, a.id);
		} else {
			this.db.prepare("INSERT INTO artifacts (id, task_id, subtask_id, path, kind, summary, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)").run(a.id, a.taskId, a.subtaskId, a.path, a.kind, a.summary ?? null, a.createdAt);
		}
		this.recordEvent(a.taskId, "subtask-artifact", { subtaskId: a.subtaskId, path: a.path, kind: a.kind });
		return a;
	}

	listArtifacts(taskId: string): FleetArtifact[] {
		const rows = this.db.prepare("SELECT * FROM artifacts WHERE task_id = ? ORDER BY created_at").all(taskId) as Record<string, unknown>[];
		return rows.map((r) => ({ id: r.id as string, taskId: r.task_id as string, subtaskId: r.subtask_id as string, path: r.path as string, kind: r.kind as FleetArtifact["kind"], summary: (r.summary as string) ?? undefined, createdAt: r.created_at as number }));
	}

	upsertAgent(agent: Omit<FleetAgent, "id" | "createdAt" | "updatedAt"> & { id?: string }): FleetAgent {
		const t = now();
		const existing = this.db.prepare("SELECT id, created_at FROM agents WHERE role = ?").get(agent.role) as { id: string; created_at: number } | undefined;
		const id = agent.id ?? existing?.id ?? randomUUID();
		const createdAt = existing?.created_at ?? t;
		this.db
			.prepare(`INSERT INTO agents (id, name, description, role, system_prompt, model_chain, permission_profile, knowledge_dir, builtin, stats, created_at, updated_at)
				VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
				ON CONFLICT(role) DO UPDATE SET name=excluded.name, description=excluded.description, system_prompt=excluded.system_prompt, model_chain=excluded.model_chain,
				permission_profile=excluded.permission_profile, knowledge_dir=excluded.knowledge_dir, builtin=excluded.builtin, stats=excluded.stats, updated_at=excluded.updated_at`)
			.run(id, agent.name, agent.description ?? "", agent.role, agent.systemPrompt, JSON.stringify(agent.modelChain), agent.permissionProfile, agent.knowledgeDir, agent.builtin ? 1 : 0, JSON.stringify(agent.stats), createdAt, t);
		return this.getAgentByRole(agent.role)!;
	}

	/** 战绩记账：派遣计 tasks、验收通过计 succeeded。无此行 = 静默（role 未注册不挡流程）。 */
	incrementAgentStat(role: string, field: "tasks" | "succeeded"): void {
		const agent = this.getAgentByRole(role);
		if (!agent) return;
		const stats = { ...agent.stats, [field]: (agent.stats[field] ?? 0) + 1, lastActiveAt: now() };
		this.db.prepare("UPDATE agents SET stats = ?, updated_at = ? WHERE role = ?").run(JSON.stringify(stats), now(), role);
	}

	insertPlaybook(input: { title: string; goal: string; intakeSummary: string; planJson: string }): void {
		this.db.prepare("INSERT INTO playbooks (id, title, goal, intake_summary, plan_json, created_at) VALUES (?, ?, ?, ?, ?, ?)").run(randomUUID(), input.title, input.goal, input.intakeSummary, input.planJson, now());
	}

	listPlaybooks(limit = 20): FleetPlaybook[] {
		const rows = this.db.prepare("SELECT * FROM playbooks ORDER BY created_at DESC, rowid DESC LIMIT ?").all(limit) as Record<string, unknown>[];
		return rows.map((r) => ({ id: r.id as string, title: r.title as string, goal: r.goal as string, intakeSummary: r.intake_summary as string, planJson: r.plan_json as string, createdAt: r.created_at as number, useCount: r.use_count as number }));
	}

	/** 同 goal 查重：验收通过回放时避免同任务重复沉淀。 */
	findPlaybookByGoal(goal: string): FleetPlaybook | null {
		const r = this.db.prepare("SELECT * FROM playbooks WHERE goal = ? ORDER BY created_at DESC LIMIT 1").get(goal) as Record<string, unknown> | undefined;
		return r ? { id: r.id as string, title: r.title as string, goal: r.goal as string, intakeSummary: r.intake_summary as string, planJson: r.plan_json as string, createdAt: r.created_at as number, useCount: r.use_count as number } : null;
	}

	deleteAgent(id: string): void {
		this.db.prepare("DELETE FROM agents WHERE id = ?").run(id);
	}

	getAgentByRole(role: string): FleetAgent | null {
		const r = this.db.prepare("SELECT * FROM agents WHERE role = ?").get(role) as Record<string, unknown> | undefined;
		return r ? this.mapAgent(r) : null;
	}

	getAgent(id: string): FleetAgent | null {
		const r = this.db.prepare("SELECT * FROM agents WHERE id = ?").get(id) as Record<string, unknown> | undefined;
		return r ? this.mapAgent(r) : null;
	}

	listAgents(): FleetAgent[] {
		const rows = this.db.prepare("SELECT * FROM agents ORDER BY name").all() as Record<string, unknown>[];
		return rows.map((r) => this.mapAgent(r));
	}

	acquireLease(subtaskId: string, ttlMs: number) {
		this.db.prepare("INSERT INTO leases (subtask_id, acquired_at, ttl_ms) VALUES (?, ?, ?) ON CONFLICT(subtask_id) DO UPDATE SET acquired_at=excluded.acquired_at, ttl_ms=excluded.ttl_ms").run(subtaskId, now(), ttlMs);
	}

	releaseLease(subtaskId: string) {
		this.db.prepare("DELETE FROM leases WHERE subtask_id = ?").run(subtaskId);
	}

	expiredLeases(before = now()): string[] {
		const rows = this.db.prepare("SELECT subtask_id FROM leases WHERE acquired_at + ttl_ms < ?").all(before) as { subtask_id: string }[];
		return rows.map((r) => r.subtask_id);
	}

	recordBudget(taskId: string, provider: string, tokensIn: number, tokensOut: number, costEst: number) {
		this.db.prepare("INSERT INTO budget_ledger (task_id, provider, tokens_in, tokens_out, cost_est, ts) VALUES (?, ?, ?, ?, ?, ?)").run(taskId, provider, tokensIn, tokensOut, costEst, now());
	}

	budgetUsed(taskId: string): { tokens: number; costUsd: number } {
		const r = this.db.prepare("SELECT COALESCE(SUM(tokens_in + tokens_out),0) AS tokens, COALESCE(SUM(cost_est),0) AS cost FROM budget_ledger WHERE task_id = ?").get(taskId) as { tokens: number; cost: number };
		return { tokens: r.tokens, costUsd: r.cost };
	}

	private mapTask(r: Record<string, unknown>): FleetTask {
		return {
			id: r.id as string,
			projectId: r.project_id as string,
			title: r.title as string,
			intakeText: r.intake_text as string,
			clarifyLog: parseJson(r.clarify_log as string, []),
			understanding: parseJson(r.understanding as string | null, undefined),
			consent: parseJson(r.consent as string | null, undefined),
			budget: parseJson(r.budget as string | null, undefined),
			plan: parseJson(r.plan as string | null, undefined),
			status: r.status as FleetTaskStatus,
			workspaceDir: (r.workspace_dir as string) ?? undefined,
			leaderSessionId: (r.leader_session_id as string) ?? undefined,
			rejectReason: (r.reject_reason as string) ?? undefined,
			agentIds: parseJson(r.agent_ids as string | null, undefined),
			createdAt: r.created_at as number,
			updatedAt: r.updated_at as number,
		};
	}

	private mapSubtask(r: Record<string, unknown>): FleetSubtask {
		return {
			id: r.id as string,
			taskId: r.task_id as string,
			nodeId: r.node_id as string,
			seq: r.seq as number,
			kind: r.kind as FleetSubtask["kind"],
			role: r.role as string,
			agentEntityId: (r.agent_entity_id as string) ?? undefined,
			title: r.title as string,
			brief: r.brief as string,
			deps: parseJson(r.deps as string, []),
			expectedArtifacts: parseJson(r.expected_artifacts as string | null, undefined),
			checkCommand: (r.check_command as string) ?? undefined,
			modelChain: parseJson(r.model_chain as string | null, undefined),
			timeoutMinutes: (r.timeout_minutes as number) ?? undefined,
			startedAt: (r.started_at as number) ?? undefined,
			status: r.status as FleetSubtaskStatus,
			sessionId: (r.session_id as string) ?? undefined,
			resultSummary: (r.result_summary as string) ?? undefined,
			retryCount: r.retry_count as number,
			reworkCount: r.rework_count as number,
			failoverCount: r.failover_count as number,
			createdAt: r.created_at as number,
			updatedAt: r.updated_at as number,
		};
	}

	private mapAgent(r: Record<string, unknown>): FleetAgent {
		return {
			id: r.id as string,
			name: r.name as string,
			description: (r.description as string) ?? "",
			role: r.role as string,
			systemPrompt: r.system_prompt as string,
			modelChain: parseJson(r.model_chain as string, []),
			permissionProfile: r.permission_profile as string,
			knowledgeDir: r.knowledge_dir as string,
			builtin: (r.builtin as number) === 1,
			stats: parseJson(r.stats as string, { tasks: 0, succeeded: 0 }),
			createdAt: r.created_at as number,
			updatedAt: r.updated_at as number,
		};
	}
}
