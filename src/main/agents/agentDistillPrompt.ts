/**
 * 造蚁蒸馏 prompt（nuwa 方法论落地）：把用户对一只工蚁的模糊想象蒸馏成
 * 可派遣的角色设定——心智模型、决策启发式、输出契约、禁忌四段式。
 *
 * 主进程-only：渲染层只能传蒸馏答案，拿不到这个模板（与 AgentInvokeService 同一边界原则）。
 */

export type AgentDistillAnswers = {
	/** 职责：这只工蚁解决哪类问题。 */
	mission: string;
	/** 典型任务例子：一个具体的工作场景。 */
	example: string;
	/** 决策风格：面对取舍时的偏好（质量/速度/谨慎程度）。 */
	decisionStyle: string;
	/** 输出要求与禁忌：格式契约、绝不能做的事。 */
	outputRules: string;
};

export const DISTILL_ANSWER_FIELD_MAX_CHARS = 2_000;

const DISTILLER_SYSTEM_PROMPT = `你是一位「角色蒸馏师」：把用户对一个 AI 工作角色的描述蒸馏成一份高质量的 system prompt。
用户会给你四个输入：职责、典型任务例子、决策风格、输出要求与禁忌。

你必须输出且只输出一个合法 JSON 对象（不要 markdown 围栏、不要任何多余文字），结构如下：
{
  "name": "角色名字（2-6个汉字，简洁有力，可带「蚁」字后缀体现工蚁身份，如「数据蚁」「审计蚁」）",
  "icon": "一个最能代表该角色的 emoji（单个）",
  "description": "一句话简介（30字以内，说明这个角色的价值）",
  "systemPrompt": "完整的角色设定正文"
}

systemPrompt 的写作要求（这是核心质量所在）：
1. 用第二人称「你是…」开头，一段话说清角色定位与使命；
2. 【心智模型】小节：这个角色应该如何理解问题、关注什么信号、忽略什么噪音——提炼 3-5 条思维方式，不是空泛的「认真仔细」，而是领域-specific 的认知习惯；
3. 【决策启发式】小节：面对取舍时的具体判断规则（if-then 形式最好），把用户的决策风格展开成可执行的规则；
4. 【输出契约】小节：交付物的格式、结构、质量底线——必须可检验；
5. 【禁忌】小节：绝不能做的事，每条给出后果或原因；
6. 总长度 300-800 字，密度要高，不写废话套话；
7. 如果用户的输入里提到具体工具/技术栈/格式，必须原样保留进契约，不得泛化掉。

如果用户输入太简略，也要尽力蒸馏出合理内容，宁可在 systemPrompt 里写明合理的默认假设，不要拒绝输出。`;

export function buildDistillSystemPrompt(): string {
	return DISTILLER_SYSTEM_PROMPT;
}

export function buildDistillUserText(answers: AgentDistillAnswers): string {
	return [`【职责】${answers.mission.trim() || "（未填写）"}`, `【典型任务例子】${answers.example.trim() || "（未填写）"}`, `【决策风格】${answers.decisionStyle.trim() || "（未填写）"}`, `【输出要求与禁忌】${answers.outputRules.trim() || "（未填写）"}`].join("\n\n");
}

export type AgentDistillDraft = {
	name: string;
	icon: string;
	description: string;
	systemPrompt: string;
};

/** 解析蒸馏产物：容忍 markdown 围栏与前后噪音，字段缺失/类型错误返回 null。 */
export function parseDistillDraft(raw: string): AgentDistillDraft | null {
	let text = raw.trim();
	// 剥围栏：模型经常不顾指令包 ```json … ```。
	const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/);
	if (fence) text = fence[1].trim();
	// 截取第一个 { 到最后一个 }：抗首尾废话。
	const start = text.indexOf("{");
	const end = text.lastIndexOf("}");
	if (start < 0 || end <= start) return null;
	let parsed: unknown;
	try {
		parsed = JSON.parse(text.slice(start, end + 1));
	} catch {
		return null;
	}
	if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
	const record = parsed as Record<string, unknown>;
	if (typeof record.systemPrompt !== "string" || !record.systemPrompt.trim()) return null;
	if (typeof record.name !== "string" || !record.name.trim()) return null;
	return {
		name: record.name.trim().slice(0, 60),
		icon: typeof record.icon === "string" ? record.icon.trim().slice(0, 16) : "",
		description: typeof record.description === "string" ? record.description.trim().slice(0, 300) : "",
		systemPrompt: record.systemPrompt.trim(),
	};
}
