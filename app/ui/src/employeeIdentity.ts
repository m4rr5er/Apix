/**
 * employeeIdentity — 会话身份（数字员工）的纯策略层。
 *
 * 从 atoms.ts 抽出来的原因：这段逻辑是「绑定 → 人格 prompt」的唯一换算规则，
 * 需要能脱离 React/jotai 单独测（身份错了、人格丢了，UI 上完全看不出来，
 * 只会表现为 AI 答得不像那个人）。
 *
 * 设计要点：
 * - 绑定只存 `{ employeeId, name }`，人格永远现取 → 员工改了人格立即生效，
 *   不会像旧存档那样留一份过期 prompt。
 * - 缓存是跨 IPC 的边界数据，字段一律宽松处理；空 id 直接忽略。
 * - 缓存未就绪时 `employeeSpawnPrompt` 兜底成「你是「名字」。」：
 *   宁可只给名字，也不能让身份静默退化成通用助手。
 */

export interface EmployeeBindingLite {
	employeeId: string;
	name: string;
}

export interface EmployeeLite {
	id: string;
	name?: string;
	role?: string;
	purpose?: string;
	system_prompt?: string;
	skills?: readonly string[];
	memory_facts?: readonly string[];
}

interface CachedEmployee {
	name: string;
	role: string;
	purpose: string;
	systemPrompt: string;
	skills: string[];
	memoryFacts: string[];
}

/** 人格层上限：员工可以写长篇设定，但不能让一次 spawn 的 payload 无限膨胀 */
export const MAX_PERSONA_CHARS = 8000;

const employeeCache = new Map<string, CachedEmployee>();

export function cacheEmployee(e: EmployeeLite | null | undefined): void {
	if (!e || typeof e.id !== "string" || !e.id) return;
	const prev = employeeCache.get(e.id);
	const clean = (values: readonly string[] | undefined) =>
		Array.isArray(values) ? [...new Set(values.map((v) => String(v).trim()).filter(Boolean))] : undefined;
	employeeCache.set(e.id, {
		name: e.name ?? "",
		role: e.role ?? "",
		purpose: e.purpose ?? "",
		systemPrompt: e.system_prompt ?? "",
		skills: clean(e.skills) ?? prev?.skills ?? [],
		memoryFacts: Array.isArray(e.memory_facts) ? e.memory_facts.map((f) => String(f).trim()).filter(Boolean) : prev?.memoryFacts ?? [],
	});
}

/** 用一次完整名单重建缓存：员工被删/改名后，残留的旧人格不会再被 spawn 取到 */
export function refreshEmployeeCache(list: readonly EmployeeLite[]): void {
	const previous = new Map(employeeCache);
	employeeCache.clear();
	for (const e of list) {
		const prior = previous.get(e.id);
		cacheEmployee(
			prior && !Array.isArray(e.memory_facts)
				? { ...e, memory_facts: prior.memoryFacts }
				: e,
		);
	}
}

export function cacheEmployeeMemory(employeeId: string, facts: readonly string[], fallbackName = ""): void {
	if (!employeeId) return;
	const prev = employeeCache.get(employeeId);
	const cleaned = facts.map((f) => String(f).trim()).filter(Boolean);
	if (prev) {
		prev.memoryFacts = cleaned;
		return;
	}
	employeeCache.set(employeeId, {
		name: fallbackName,
		role: "",
		purpose: "",
		systemPrompt: "",
		skills: [],
		memoryFacts: cleaned,
	});
}

export function cachedEmployeeCount(): number {
	return employeeCache.size;
}

/**
 * 身份注入的人格层：员工的 system_prompt 优先，没填就用「岗位 + 职责」拼一条，
 * 最后按 MAX_PERSONA_CHARS 截断。
 */
export function employeePersona(employeeId: string | undefined): string {
	if (!employeeId) return "";
	const e = employeeCache.get(employeeId);
	if (!e) return "";
	const explicit = e.systemPrompt.trim();
	const text = explicit
		? explicit
		: (e.role.trim() ? `你是「${e.name}」，岗位：${e.role.trim()}。` : `你是「${e.name}」。`) +
			(e.purpose.trim() ? e.purpose.trim() : "");
	return text.length > MAX_PERSONA_CHARS ? text.slice(0, MAX_PERSONA_CHARS) : text;
}

/**
 * spawn 时用的完整身份 system prompt：
 * 当前是谁 → 必须用该身份回答 → 岗位/职责/自定义人格 → Skills → 全局记忆。
 * 即使缓存未就绪，也先钉住名字，避免静默退化成通用助手或 Apix。
 */
export function employeeSpawnPrompt(binding: EmployeeBindingLite | undefined): string {
	if (!binding?.employeeId) return "";
	const cached = employeeCache.get(binding.employeeId);
	const name = cached?.name?.trim() || binding.name || binding.employeeId;
	const parts: string[] = [
		"【当前身份 · 必须遵守】",
		`你现在是「${name}」。你正在以「${name}」的身份与用户对话，必须始终用这个身份、视角、口吻和职责边界回答；不要自称 Apix、桌面助手、通用 AI 或模型。被问到你是谁时，只回答你是「${name}」。`,
	];
	if (!cached) {
		parts.push("【你的全局记忆（跨会话，任何会话中成立）】", "（暂无）");
		return parts.join('\n');
	}
	if (cached.role.trim()) parts.push(`岗位：${cached.role.trim()}。`);
	if (cached.purpose.trim()) parts.push(`职责：${cached.purpose.trim()}。`);
	if (cached.systemPrompt.trim()) parts.push(cached.systemPrompt.trim());
	if (cached.skills.length) {
		parts.push(`相关任务优先使用以下已启用的 Skills（若可用）：${cached.skills.join("、")}。`);
	}
	parts.push("【你的全局记忆（跨会话，任何会话中成立）】");
	if (cached.memoryFacts.length) {
		const memoryLines: string[] = [];
		let used = 0;
		for (const fact of cached.memoryFacts.slice(0, 200)) {
			const line = `- ${fact}`;
			if (used + line.length > 8000) {
				memoryLines.push("- …（其余记忆在存档中，需要时查阅）");
				break;
			}
			memoryLines.push(line);
			used += line.length + 1;
		}
		parts.push(...memoryLines);
	} else {
		parts.push("（暂无）");
	}
	return parts.join('\n');
}

/**
 * 剪掉指向"名单里已不存在"的员工的绑定；返回被剪掉的数量。
 * 纯函数：只改传入的 Map，持久化交给调用方（避免这里再摸 localStorage）。
 */
export function pruneEmployeeBindingsIn(
	bindings: Map<string, EmployeeBindingLite>,
	validIds: readonly string[],
): number {
	const valid = new Set(validIds);
	let dropped = 0;
	for (const [sid, binding] of [...bindings]) {
		if (!binding || !binding.employeeId || !valid.has(binding.employeeId)) {
			bindings.delete(sid);
			dropped += 1;
		}
	}
	return dropped;
}


export interface ReplyEmployeeLite<A = unknown> {
	id: string;
	name?: string;
	avatar?: A | null;
}

export interface ReplyIdentityLite<A = unknown> {
	employeeId?: string;
	name: string;
	avatar?: A | null;
}

/**
 * Resolve the identity shown on an assistant reply header.
 * - explicit session binding wins and always uses the employee's current name/avatar
 * - legacy / room-originated session files whose first prompt is the employee
 *   persona header fall back to the matching employee in the directory
 */
export function resolveReplyIdentity<A>(
	binding: EmployeeBindingLite | undefined,
	directory: readonly ReplyEmployeeLite<A>[],
	firstUserText?: string,
): ReplyIdentityLite<A> | null {
	if (binding?.employeeId) {
		const current = directory.find((e) => e.id === binding.employeeId);
		return {
			employeeId: binding.employeeId,
			name: current?.name?.trim() || binding.name || binding.employeeId,
			avatar: current?.avatar,
		};
	}
	const match = firstUserText?.match(/^\s*【身份】\s*你是「([^」\r\n]{1,64})」/);
	if (!match) return null;
	const employee = directory.find((e) => e.name === match[1]);
	if (!employee) return null;
	return { employeeId: employee.id, name: employee.name ?? match[1], avatar: employee.avatar };
}
