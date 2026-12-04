/**
 * 造蚁蒸馏的 IPC handler（薄层：入参校验 + 适配，业务在 AgentDistillService /
 * 模板在 agentDistillPrompt）。渲染层只能传四个答案字段与模型引用——蒸馏师
 * system prompt 永不离开主进程。
 */

import type { IpcMain } from "electron";
import { ipcChannels } from "../../shared/ipc";
import type { AgentDistillService, AgentDistillResult } from "../agents/AgentDistillService";
import { DISTILL_ANSWER_FIELD_MAX_CHARS, type AgentDistillAnswers } from "../agents/agentDistillPrompt";
import type { AgentModelRef } from "../../shared/types/agentProfile";

const MAX_MODEL_ID_LENGTH = 200;
const MODEL_ID_CONTROL_CHARACTERS = /[\p{Cc}\u2028\u2029]/u;

function isModelId(value: unknown): value is string {
	return typeof value === "string" && value.trim().length > 0 && value.length <= MAX_MODEL_ID_LENGTH && !MODEL_ID_CONTROL_CHARACTERS.test(value);
}

function answerField(value: unknown): string {
	// 缺字段按空串处理（向导允许留空），超长/非字符串直接拒绝。
	if (value === undefined || value === null) return "";
	if (typeof value !== "string" || value.length > DISTILL_ANSWER_FIELD_MAX_CHARS) throw new Error("Invalid distill input: answers");
	return value;
}

/** 严格解析蒸馏入参（导出供单测锁定边界）：白名单字段新对象，多余字段丢弃。 */
export function parseAgentDistillInput(value: unknown): { answers: AgentDistillAnswers; model: AgentModelRef } {
	if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error("Invalid distill input: not an object");
	const record = value as Record<string, unknown>;
	const answersRaw = (typeof record.answers === "object" && record.answers !== null ? record.answers : {}) as Record<string, unknown>;
	const answers: AgentDistillAnswers = {
		mission: answerField(answersRaw.mission),
		example: answerField(answersRaw.example),
		decisionStyle: answerField(answersRaw.decisionStyle),
		outputRules: answerField(answersRaw.outputRules),
	};
	const modelRaw = (typeof record.model === "object" && record.model !== null ? record.model : {}) as Record<string, unknown>;
	if (!isModelId(modelRaw.provider) || !isModelId(modelRaw.modelId)) throw new Error("Invalid distill input: model");
	return { answers, model: { provider: modelRaw.provider, modelId: modelRaw.modelId } };
}

export function registerAgentDistillIpc(ipc: IpcMain, service: AgentDistillService | null): void {
	ipc.handle(ipcChannels.agentProfilesDistill, async (_event, input: unknown): Promise<AgentDistillResult> => {
		const parsed = parseAgentDistillInput(input);
		if (!service) return { ok: false, errorKind: "sdk-unavailable", message: "agent-distill-unavailable" };
		return service.distill(parsed);
	});
	ipc.handle(ipcChannels.agentProfilesDistillCancel, async (): Promise<void> => {
		service?.cancel();
	});
}
