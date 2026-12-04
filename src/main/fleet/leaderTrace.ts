import { mkdirSync, readdirSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Leader 一次性调用 trace（F1）：print 模式进程绕过 modelTrace 体系，leader 的每次
 * 判断（clarify/plan/review/consult）都是黑盒——这里每次调用落一份完整 JSON
 *（systemPrompt/userText/response/耗时/模型），排障与成本观测的数据源。
 * 滚动保留最近 MAX_FILES 份；trace 失败只丢观测，绝不影响 leader 调用本身。
 */

const MAX_FILES = 200;

export type LeaderTraceEntry = {
	ts: string;
	durationMs: number;
	model?: string;
	ok: boolean;
	error?: string;
	systemPrompt: string;
	userText: string;
	response?: string;
};

export function recordLeaderTrace(dir: string, entry: LeaderTraceEntry): void {
	try {
		mkdirSync(dir, { recursive: true });
		const name = `${entry.ts.replace(/[:.]/g, "-")}-${Math.random().toString(36).slice(2, 8)}.json`;
		writeFileSync(join(dir, name), JSON.stringify(entry, null, 2), "utf8");
		rotate(dir);
	} catch {
		// fail-safe：观测不能影响业务
	}
}

function rotate(dir: string): void {
	try {
		const files = readdirSync(dir)
			.filter((f) => f.endsWith(".json"))
			.sort();
		for (const f of files.slice(0, Math.max(0, files.length - MAX_FILES))) {
			try {
				unlinkSync(join(dir, f));
			} catch {}
		}
	} catch {}
}
