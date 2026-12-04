import { type ChildProcess, spawn } from "node:child_process";
import type { AppSettings } from "../../shared/types/settings";
import type { PiLocator } from "../pi/PiLocator";
import type { LeaderModelPort } from "./FleetLeaderRuntime";
import { recordLeaderTrace } from "./leaderTrace";

/**
 * 指挥蚁模型端口：pi CLI print 模式一次性补全。
 *
 * 为什么不用 EnhancePromptService sidecar：sidecar 内建裸 ModelRuntime，不加载
 * pi 扩展包——qoder 这类由扩展注册的供应商（COSY 签名/WAF 绕过都在扩展里）
 * 在 sidecar 的模型目录里根本不存在。pi CLI 的 --print 模式走完整资源加载
 * （用户扩展包正常生效），且原生支持 --system-prompt，语义上与「一次性
 * 结构化判断」完全对齐。代价是每次调用一个进程（pi boot 数秒），对
 * clarify/plan/review 这种低频判断可以接受。
 *
 * userText 走 stdin 而非位置参数：Windows CreateProcess 命令行上限 ~32k，
 * 计划卡起草的 prompt 可能接近这个量级。
 */

const DEFAULT_TIMEOUT_MS = 5 * 60 * 1000;
const MAX_ERROR_OUTPUT_CHARS = 2000;

export type PiCliLeaderPortDeps = {
	piLocator: PiLocator;
	getSettings: () => AppSettings;
	timeoutMs?: number;
	/** 测试注入：替换进程 spawn。 */
	spawnImpl?: typeof spawn;
	/** trace 落盘目录（F1）：未提供则不记录。 */
	traceDir?: string;
};

export function createPiCliLeaderPort(deps: PiCliLeaderPortDeps): LeaderModelPort {
	const spawnFn = deps.spawnImpl ?? spawn;
	const timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS;

	return {
		complete(input) {
			return new Promise<string>((resolveRaw, rejectRaw) => {
				const startedAt = Date.now();
				const trace = (ok: boolean, response?: string, error?: string) => {
					if (!deps.traceDir) return;
					recordLeaderTrace(deps.traceDir, {
						ts: new Date(startedAt).toISOString(),
						durationMs: Date.now() - startedAt,
						model: input.model?.provider && input.model?.modelId ? `${input.model.provider}/${input.model.modelId}` : undefined,
						ok,
						error,
						systemPrompt: input.systemPrompt,
						userText: input.userText,
						response,
					});
				};
				const resolve = (v: string) => {
					trace(true, v);
					resolveRaw(v);
				};
				const reject = (e: Error) => {
					trace(false, undefined, e.message);
					rejectRaw(e);
				};
				const settings = deps.getSettings();
				const command = deps.piLocator.resolveCommand(settings.customPiPath, settings.wslEnabled, settings.wslDistro, settings.wslUser);
				const cliArgs = ["--print"];
				if (input.model?.provider && input.model?.modelId) {
					cliArgs.push("--model", `${input.model.provider}/${input.model.modelId}`);
				}
				cliArgs.push("--system-prompt", input.systemPrompt);
				const invocation = deps.piLocator.createInvocation(command, cliArgs);
				const env = deps.piLocator.createProcessEnv(settings, invocation.pathPrefix, invocation.wsl);

				let child: ChildProcess;
				try {
					child = spawnFn(invocation.command, invocation.args, {
						env,
						shell: invocation.shell,
						windowsHide: true,
						stdio: ["pipe", "pipe", "pipe"],
					});
				} catch (err) {
					reject(new Error(`pi print 启动失败：${err instanceof Error ? err.message : String(err)}`));
					return;
				}

				let stdout = "";
				let stderr = "";
				let settled = false;
				const finish = (fn: () => void) => {
					if (settled) return;
					settled = true;
					clearTimeout(timer);
					fn();
				};
				const timer = setTimeout(() => {
					try {
						child.kill();
					} catch {}
					finish(() => reject(new Error(`pi print 超时（${Math.round(timeoutMs / 1000)}s）`)));
				}, timeoutMs);

				child.stdout?.on("data", (chunk: Buffer) => {
					stdout += chunk.toString("utf8");
				});
				child.stderr?.on("data", (chunk: Buffer) => {
					if (stderr.length < MAX_ERROR_OUTPUT_CHARS) stderr += chunk.toString("utf8");
				});
				child.once("error", (err) => finish(() => reject(new Error(`pi print 进程错误：${err.message}`))));
				child.once("exit", (code) => {
					if (code === 0 && stdout.trim()) {
						finish(() => resolve(stdout.trim()));
					} else {
						const detail = (stderr.trim() || stdout.trim()).slice(-MAX_ERROR_OUTPUT_CHARS);
						finish(() => reject(new Error(`pi print 失败（exit ${code ?? "null"}）：${detail || "无输出"}`)));
					}
				});

				child.once("spawn", () => {
					try {
						child.stdin?.write(input.userText);
						child.stdin?.end();
					} catch {
						// stdin 写入失败由 exit/error 分支结算
					}
				});
			});
		},
	};
}
