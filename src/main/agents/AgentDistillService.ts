/**
 * 造蚁蒸馏服务：一次性补全（复用 enhance 侧车通道，独立实例——单飞语义见 AGENTS.md 例外四）。
 * 与 AgentInvokeService 的差别：不读档案库（角色还不存在）、systemPrompt 用内置蒸馏师模板、
 * 结果是结构化草稿（name/icon/description/systemPrompt）而非流式正文——所以用 Promise 形态
 * 一次性返回，渲染层向导不需要流式过程。
 */

import type { AgentModelRef } from "../../shared/types/agentProfile";
import type { EnhanceErrorKind } from "../../shared/types/enhance";
import { buildDistillSystemPrompt, buildDistillUserText, DISTILL_ANSWER_FIELD_MAX_CHARS, parseDistillDraft, type AgentDistillAnswers, type AgentDistillDraft } from "./agentDistillPrompt";

export type AgentDistillResult = { ok: true; draft: AgentDistillDraft } | { ok: false; errorKind: EnhanceErrorKind | "parse-failed"; message: string };

/** 与 AgentCompletionRunner 同形（结构化兼容，生产装配直接传 EnhancePromptService 实例）。 */
export type DistillCompletionRunner = {
	enhance: (
		input: { provider: string; modelId: string; userText: string; systemPrompt?: string },
		callbacks: { onDelta: (text: string) => void; onDone: (text: string) => void; onAborted: () => void; onError: (errorKind: EnhanceErrorKind, message: string) => void },
	) => Promise<{ ok: true; runId: string } | { ok: false; errorKind: EnhanceErrorKind; message: string }>;
	cancel: () => void;
};

function validField(value: unknown): value is string {
	return typeof value === "string" && value.length <= DISTILL_ANSWER_FIELD_MAX_CHARS;
}

export class AgentDistillService {
	constructor(private readonly completion: DistillCompletionRunner) {}

	/**
	 * 发起一次蒸馏：受理后等终态一次性结算（done 累积正文 → 解析 JSON 草稿）。
	 * 回调纪律与侧车一致：终态恰好一次；受理失败直接结算错误。
	 */
	async distill(input: { answers: AgentDistillAnswers; model: AgentModelRef }): Promise<AgentDistillResult> {
		const { answers, model } = input;
		if (!validField(answers.mission) || !validField(answers.example) || !validField(answers.decisionStyle) || !validField(answers.outputRules)) {
			return { ok: false, errorKind: "invalid-request", message: "invalid-answers" };
		}
		if (!answers.mission.trim() && !answers.example.trim()) {
			// 职责和例子全空 = 没有任何蒸馏素材，生成出来必是空泛套话——边界直接拒。
			return { ok: false, errorKind: "invalid-request", message: "empty-answers" };
		}

		return new Promise<AgentDistillResult>((resolve) => {
			let settled = false;
			const settle = (result: AgentDistillResult) => {
				if (settled) return;
				settled = true;
				resolve(result);
			};
			void this.completion
				.enhance(
					{ provider: model.provider, modelId: model.modelId, userText: buildDistillUserText(answers), systemPrompt: buildDistillSystemPrompt() },
					{
						onDelta: () => undefined,
						onDone: (text) => {
							const draft = parseDistillDraft(text);
							// 解析失败也算终态：把原文尾部带进 message 方便排查（模型不按契约输出是预期内故障面）。
							if (!draft) settle({ ok: false, errorKind: "parse-failed", message: `distill output not valid JSON: ${text.slice(-200)}` });
							else settle({ ok: true, draft });
						},
						onAborted: () => settle({ ok: false, errorKind: "aborted", message: "aborted" }),
						onError: (errorKind, message) => settle({ ok: false, errorKind, message }),
					},
				)
				.then((accept) => {
					if (!accept.ok) settle({ ok: false, errorKind: accept.errorKind, message: accept.message });
				})
				.catch((error: unknown) => {
					settle({ ok: false, errorKind: "model-error", message: error instanceof Error ? error.message : String(error) });
				});
		});
	}

	cancel(): void {
		this.completion.cancel();
	}
}
