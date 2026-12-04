import { mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { execGit } from "../git/gitRun";

/**
 * 任务工作区：用户指定目录，强制 git init（docs/fleet-plan.md §6）。
 * 每个子任务完成即 checkpoint 提交——产物 diff 即审计轨迹，返工可回退到上一个 checkpoint。
 */
export class FleetWorkspace {
	constructor(private readonly git: typeof execGit = execGit) {}

	/** 初始化 workspace：目录不存在则创建；强制是 git 仓库。返回规范化路径。 */
	async init(dir: string): Promise<string> {
		const abs = resolve(dir);
		await mkdir(abs, { recursive: true });
		const top = await this.git(["rev-parse", "--is-inside-work-tree"], { cwd: abs }).catch(() => null);
		if (!top || top.stdout.trim() !== "true") {
			await this.git(["init"], { cwd: abs });
		}
		return abs;
	}

	/** checkpoint：git add -A + 提交；无变更时跳过（nothing to commit 不算失败）。 */
	async checkpoint(dir: string, message: string): Promise<void> {
		await this.git(["add", "-A"], { cwd: dir });
		const status = await this.git(["status", "--porcelain"], { cwd: dir });
		if (!status.stdout.trim()) return;
		await this.git(["-c", "user.name=fleet", "-c", "user.email=fleet@local", "commit", "-m", message], { cwd: dir });
	}

	/** 任务默认 workspace 路径：<projectDir>/.fleet/<taskId>/ */
	defaultDir(projectDir: string, taskId: string): string {
		return join(projectDir, ".fleet", taskId);
	}
}
