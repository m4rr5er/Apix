// fleetEvidence.mjs — fleet 实战验证取证工具（只读，不改库）
// 用法:
//   node scripts/fleetEvidence.mjs            → 最近任务的全景证据
//   node scripts/fleetEvidence.mjs <taskId>   → 指定任务
//   node scripts/fleetEvidence.mjs --playbooks → 只看 playbook 归档
//   node scripts/fleetEvidence.mjs --stats     → 只看专家战绩
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";

const dbPath = process.env.FLEET_DB ?? join(process.env.APPDATA ?? "", "PiDeck-dev", "fleet", "fleet.db");
const db = new DatabaseSync(dbPath, { readOnly: true });

const trim = (row) => {
	const out = {};
	for (const [k, v] of Object.entries(row)) {
		if (typeof v === "string" && v.length > 160) out[k] = `${v.slice(0, 160)}…`;
		else out[k] = v;
	}
	return out;
};
const show = (label, rows) => {
	console.log(`\n=== ${label} (${rows.length}) ===`);
	for (const r of rows) console.log(JSON.stringify(trim(r)));
};

const mode = process.argv[2];

if (mode === "--playbooks") {
	show("playbooks", db.prepare("SELECT * FROM playbooks ORDER BY rowid DESC LIMIT 10").all());
} else if (mode === "--stats") {
	show("agents(roster+战绩)", db.prepare("SELECT * FROM agents").all());
} else {
	const task = mode ? db.prepare("SELECT * FROM tasks WHERE id = ?").get(mode) : db.prepare("SELECT * FROM tasks ORDER BY rowid DESC LIMIT 1").get();
	if (!task) {
		console.log("没有找到任务");
		process.exit(1);
	}
	show("task", [task]);
	show("subtasks", db.prepare("SELECT * FROM subtasks WHERE task_id = ? ORDER BY rowid").all(task.id));
	show("events", db.prepare("SELECT id, type, payload, ts FROM events WHERE task_id = ? ORDER BY id").all(task.id));
	show("artifacts", db.prepare("SELECT * FROM artifacts WHERE task_id = ? ORDER BY rowid").all(task.id));
	const pb = db.prepare("SELECT COUNT(*) AS n FROM playbooks").get();
	console.log(`\nplaybooks 总数: ${pb.n}`);
	if (task.workspace_dir || task.workspaceDir) {
		console.log(`workspace: ${task.workspace_dir ?? task.workspaceDir}`);
	}
}
db.close();
