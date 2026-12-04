import { composeAgentBaseline } from "./agentBaseline";

export type ComposeAgentInstructionInput = {
	persona: string;

	/** 档案 id（稳定身份键）：提供时自动拼接平台基线（工作台账+三层进化机制）。 */
	agentKey?: string;

	message: string;

	existingAgentMessage?: string;

	backend: string | undefined;
};

export type ComposedAgentInstruction = {
	message: string;

	agentMessage?: string;
};

export function composeAgentInstruction(input: ComposeAgentInstructionInput): ComposedAgentInstruction {
	const persona = input.persona.trim();
	if (!persona) {
		return input.existingAgentMessage === undefined ? { message: input.message } : { message: input.message, agentMessage: input.existingAgentMessage };
	}

	const head = input.agentKey ? `${persona}\n\n${composeAgentBaseline(input.agentKey)}` : persona;
	return { message: input.message, agentMessage: `${head}\n\n${input.existingAgentMessage ?? input.message}` };
}
