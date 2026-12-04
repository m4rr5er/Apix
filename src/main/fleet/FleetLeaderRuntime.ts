import type { AgentModelRef } from "../../shared/types/agentProfile";
import type { FleetArtifact, FleetPlanCard, FleetPlaybook, FleetSubtask, FleetTask, FleetTaskUnderstanding } from "../../shared/types/fleet";
import { buildClarifyPrompt, buildConsultPrompt, buildPlanPrompt, buildReviewPrompt } from "./fleetLeaderPrompt";

/**
 * 指挥蚁运行时：把三类结构化判断（clarify/plan/review）包装成对模型端口的调用。
 * 端口只承诺「systemPrompt+userText → 文本」，底层可接 pi 会话或一次性补全 sidecar。
 * 输出契约见 fleetLeaderPrompt.ts——解析失败/结构不符抛 LeaderProtocolError，由上层回喂重试。
 */

export type LeaderModelPort = {
	complete(input: { systemPrompt: string; userText: string; model?: AgentModelRef }): Promise<string>;
};

export class LeaderProtocolError extends Error {
	constructor(
		message: string,
		readonly raw: string,
	) {
		super(message);
		this.name = "LeaderProtocolError";
	}
}

/** 容忍 ```json 围栏与前后缀噪声的 JSON 提取。 */
export function parseLeaderJson<T>(text: string): T {
	const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(text);
	const body = fenced ? fenced[1] : text;
	const start = body.indexOf("{");
	const end = body.lastIndexOf("}");
	if (start === -1 || end <= start) throw new LeaderProtocolError("Leader 输出不含 JSON 对象", text);
	try {
		return JSON.parse(body.slice(start, end + 1)) as T;
	} catch (err) {
		throw new LeaderProtocolError(`Leader JSON 解析失败：${err instanceof Error ? err.message : String(err)}`, text);
	}
}

export type LeaderClarifyResult = { type: "questions"; questions: string[] } | { type: "ready"; understanding: FleetTaskUnderstanding };

export type LeaderReviewResult = { approved: true; report: string } | { approved: false; verdict: "rework"; reworkNodes: string[]; reason: string } | { approved: false; verdict: "impossible"; evidence: string };

export type LeaderConsultResult = { decision: "rework"; instructions: string } | { decision: "impossible"; evidence: string };

const MAX_PROMPT_CHARS = 32_000;
const clip = (s: string) => (s.length > MAX_PROMPT_CHARS ? `${s.slice(0, MAX_PROMPT_CHARS)}\n…(截断)` : s);

export class FleetLeaderRuntime {
	constructor(
		private readonly model: LeaderModelPort,
		private readonly opts: { modelRef?: AgentModelRef | (() => AgentModelRef | undefined); heavyModelRef?: AgentModelRef | (() => AgentModelRef | undefined) } = {},
	) {}

	/** modelRef 支持函数形式：装配层传 () => settingsStore.get().enhanceModel，用户在运行期改配置即时生效。
	 * A8 分阶段模型：clarify 是轻活（追问）走 modelRef（增强模型槽）；plan/review/consult 是重活
	 * （DAG 推理/证据裁决）走 heavyModelRef（缺省回落 modelRef）——重活用轻模型是质量问题，轻活用重模型是成本问题。 */
	private resolveModelRef(heavy = false): AgentModelRef | undefined {
		const pick = (ref: AgentModelRef | (() => AgentModelRef | undefined) | undefined) => (typeof ref === "function" ? ref() : ref);
		if (heavy) return pick(this.opts.heavyModelRef) ?? pick(this.opts.modelRef);
		return pick(this.opts.modelRef);
	}

	/** 协议错误自动重试：模型偶发输出坏 JSON（截断/尾逗号/混入解释）不该惊动用户——
	 * 把解析错误原样回喂，最多 3 次尝试；都失败才抛给上层（真实案例：qoder 输出在 3321 字符处截断）。 */
	private async callWithRetry<T>(systemPrompt: string, userText: string, parse: (raw: string) => T, heavy = true): Promise<T> {
		let text = userText;
		let lastErr: LeaderProtocolError | undefined;
		for (let attempt = 1; attempt <= 3; attempt++) {
			const raw = await this.model.complete({ systemPrompt, userText: text, model: this.resolveModelRef(heavy) });
			try {
				return parse(raw);
			} catch (err) {
				if (!(err instanceof LeaderProtocolError)) throw err;
				lastErr = err;
				text = `${userText}\n\n【协议错误】你上一次的输出无法解析（${err.message}）。严格只输出一个合法 JSON 对象：不要 markdown 围栏、不要解释文字、不要省略号、不要尾逗号。`;
			}
		}
		throw lastErr ?? new LeaderProtocolError("Leader 输出协议错误", "");
	}

	/** clarify：返回追问或 ready 的任务理解。 */
	async clarify(task: FleetTask): Promise<LeaderClarifyResult> {
		return this.callWithRetry(
			clip(buildClarifyPrompt(task)),
			"请输出下一轮 JSON。",
			(raw) => {
				const parsed = parseLeaderJson<{ type?: string; questions?: unknown; understanding?: unknown }>(raw);
				if (parsed.type === "ready" && isUnderstanding(parsed.understanding)) {
					return { type: "ready", understanding: parsed.understanding };
				}
				const questions = Array.isArray(parsed.questions) ? parsed.questions.filter((q): q is string => typeof q === "string" && q.trim() !== "").slice(0, 3) : [];
				if (parsed.type === "questions" && questions.length > 0) return { type: "questions", questions };
				throw new LeaderProtocolError("Leader clarify 输出既不是 questions 也不是合法 ready", raw);
			},
			// clarify 走重模型槽：澄清教义（需求判断/豁免裁决/假设禁令）是全链最高杠杆的判断——
			// 拆错方向比多烧几轮追问贵几个数量级。轻模型最爱走「规格明确可零提问」的豁免捷径（T0 实证）。
			true,
		);
	}

	/** plan：产出计划卡（结构合法性由 orchestrator.proposePlan 二道校验）。 */
	async draftPlan(task: FleetTask, roles: { role: string; name: string; description?: string }[], playbooks: FleetPlaybook[] = []): Promise<FleetPlanCard> {
		return this.callWithRetry(clip(buildPlanPrompt(task, roles, playbooks)), "请输出计划卡 JSON。", (raw) => {
			const parsed = parseLeaderJson<FleetPlanCard>(raw);
			if (!parsed || !Array.isArray(parsed.nodes)) throw new LeaderProtocolError("Leader plan 输出缺少 nodes 数组", raw);
			return parsed;
		});
	}

	/** review：验收结论。reworkNodes 必须是台账中真实 nodeId，编造项在这里就被剔掉。 */
	async review(task: FleetTask, subtasks: FleetSubtask[], artifacts: FleetArtifact[], evidenceText: string, checkRunsText: string): Promise<LeaderReviewResult> {
		return this.callWithRetry(clip(buildReviewPrompt(task, subtasks, artifacts, evidenceText, checkRunsText)), "请输出验收 JSON。", (raw) => this.parseReview(raw, subtasks));
	}

	private parseReview(raw: string, subtasks: FleetSubtask[]): LeaderReviewResult {
		const parsed = parseLeaderJson<{ approved?: boolean; report?: string; verdict?: string; reworkNodes?: unknown; reason?: string; evidence?: string }>(raw);
		if (parsed.approved === true) {
			return { approved: true, report: typeof parsed.report === "string" && parsed.report.trim() ? parsed.report : "验收通过" };
		}
		// 证据宣判：evidence 不能为空——空泛的「做不出来」正是要防的幻觉放弃
		if (parsed.verdict === "impossible") {
			const evidence = typeof parsed.evidence === "string" ? parsed.evidence.trim() : "";
			if (!evidence) throw new LeaderProtocolError("Leader review impossible 但未给出 evidence", raw);
			return { approved: false, verdict: "impossible", evidence };
		}
		const known = new Set(subtasks.map((s) => s.nodeId));
		const reworkNodes = Array.isArray(parsed.reworkNodes) ? parsed.reworkNodes.filter((n): n is string => typeof n === "string" && known.has(n)) : [];
		// 错误文案即重试反馈——必须携带可执行的修正信息：有效节点 id 清单+角色/节点 id 混淆点破。
		// T4 实战教训：指挥官把 role uuid 当节点 id，泛泛的「无效」反馈让它三次重试原样再错。
		if (reworkNodes.length === 0) {
			const given = Array.isArray(parsed.reworkNodes) ? parsed.reworkNodes.filter((n): n is string => typeof n === "string") : [];
			const hint = given.length > 0 ? `你给的 ${given.join(", ")} 不是节点 id（疑似角色 uuid）——` : "";
			throw new LeaderProtocolError(`${hint}reworkNodes 必须填节点 id，有效值只有：${[...known].join(", ")}`, raw);
		}
		return { approved: false, verdict: "rework", reworkNodes, reason: typeof parsed.reason === "string" && parsed.reason.trim() ? parsed.reason : "未达标" };
	}

	/** 会诊：check 连续失败后的定夺。evidence/instructions 必填，防空话。 */
	/** 通用结构化一次性补全（共享协议重试/模型解析）：风控会诊等非 Leader 人格的结构化判断走这里。 */
	async completeStructured<T>(systemPrompt: string, userText: string, parse: (raw: string) => T): Promise<T> {
		return this.callWithRetry(systemPrompt, userText, parse);
	}

	async consult(task: FleetTask, checkNode: FleetSubtask, failuresText: string): Promise<LeaderConsultResult> {
		return this.callWithRetry(clip(buildConsultPrompt(task, checkNode, failuresText)), "请输出会诊 JSON。", (raw) => {
			const parsed = parseLeaderJson<{ decision?: string; instructions?: string; evidence?: string }>(raw);
			if (parsed.decision === "impossible") {
				const evidence = typeof parsed.evidence === "string" ? parsed.evidence.trim() : "";
				if (!evidence) throw new LeaderProtocolError("Leader consult impossible 但未给出 evidence", raw);
				return { decision: "impossible", evidence };
			}
			const instructions = typeof parsed.instructions === "string" ? parsed.instructions.trim() : "";
			if (parsed.decision === "rework" && instructions) return { decision: "rework", instructions };
			throw new LeaderProtocolError("Leader consult 输出既不是合法 rework 也不是合法 impossible", raw);
		});
	}
}

function isUnderstanding(u: unknown): u is FleetTaskUnderstanding {
	if (!u || typeof u !== "object") return false;
	const o = u as Record<string, unknown>;
	return typeof o.goal === "string" && o.goal.trim() !== "" && Array.isArray(o.deliverables) && typeof o.boundary === "string";
}
