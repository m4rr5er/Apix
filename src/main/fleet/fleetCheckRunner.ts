import { type SpawnSyncReturns, spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";

/**
 * check 节点的机器验收执行器：在任务 workspace 里跑用户批准过的校验命令
 * （计划卡上可见即授权），exit 0 = 通过。输出尾部留证，看板/事件流可查。
 *
 * shell 选择：指挥蚁按 Unix 习惯写校验命令（单引号、&&、$VAR），而 Windows 的
 * cmd.exe 不解析单引号——`node -e '...'` 会被拆成碎片，check 永远假失败
 * （真实案例：'!Number.isFinite' 不是内部或外部命令，工蚁为 shell 解析错误白返工）。
 * 因此 Windows 上优先用 Git bash 执行；找不到 bash 才回退 cmd。
 */

const CHECK_TIMEOUT_MS = 5 * 60 * 1000;
const OUTPUT_TAIL_CHARS = 2000;

let cachedBash: string | null | undefined;

/** 定位可用的 bash（缓存结果，null = 没有）。 */
function resolveBash(): string | null {
	if (cachedBash !== undefined) return cachedBash;
	cachedBash = null;
	if (process.platform === "win32") {
		try {
			const probe: SpawnSyncReturns<Buffer> = spawnSync("where.exe", ["bash"], { windowsHide: true, timeout: 3000 });
			const first = probe.stdout?.toString("utf8").split(/\r?\n/)[0]?.trim();
			// where 可能找到 WSL 的 bash（System32\bash.exe）——wsl bash 启动进 Linux 侧，路径语义全错，排除
			if (probe.status === 0 && first && !first.toLowerCase().includes("\\system32\\")) {
				cachedBash = first;
			}
		} catch {}
		if (!cachedBash) {
			for (const p of ["C:\\Program Files\\Git\\bin\\bash.exe", "C:\\Program Files (x86)\\Git\\bin\\bash.exe"]) {
				if (existsSync(p)) {
					cachedBash = p;
					break;
				}
			}
		}
	}
	return cachedBash;
}

export type CheckRunResult = { pass: boolean; outputTail: string; exitCode: number | null; timedOut: boolean };

export async function runCheckCommand(command: string, cwd: string): Promise<CheckRunResult> {
	return new Promise((resolve) => {
		let child;
		try {
			const bash = resolveBash();
			// bash 存在则 unix 语义执行（Leader 按 unix 习惯写命令）；否则回退平台默认 shell
			child = bash
				? spawn(bash, ["-c", command], { cwd, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] })
				: spawn(command, {
						cwd,
						shell: true,
						windowsHide: true,
						stdio: ["ignore", "pipe", "pipe"],
					});
		} catch (err) {
			resolve({ pass: false, outputTail: `spawn 失败：${err instanceof Error ? err.message : String(err)}`, exitCode: null, timedOut: false });
			return;
		}

		let output = "";
		const append = (chunk: Buffer) => {
			output += chunk.toString("utf8");
			if (output.length > OUTPUT_TAIL_CHARS) output = output.slice(-OUTPUT_TAIL_CHARS);
		};
		child.stdout?.on("data", append);
		child.stderr?.on("data", append);

		let timedOut = false;
		const timer = setTimeout(() => {
			timedOut = true;
			try {
				child.kill();
			} catch {}
		}, CHECK_TIMEOUT_MS);

		child.once("error", (err) => {
			clearTimeout(timer);
			resolve({ pass: false, outputTail: `进程错误：${err.message}`, exitCode: null, timedOut: false });
		});
		child.once("exit", (code) => {
			clearTimeout(timer);
			const tail = output.trim().slice(-OUTPUT_TAIL_CHARS);
			resolve({
				pass: code === 0 && !timedOut,
				outputTail: timedOut ? `${tail}\n[超时 ${Math.round(CHECK_TIMEOUT_MS / 1000)}s 被终止]`.trim() : tail,
				exitCode: code,
				timedOut,
			});
		});
	});
}
