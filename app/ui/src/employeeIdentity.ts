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
}

interface CachedEmployee {
	name: string;
	role: string;
	purpose: string;
	systemPrompt: string;
}

/** 人格层上限：员工可以写长篇设定，但不能让一次 spawn 的 payload 无限膨胀 */
export const MAX_PERSONA_CHARS = 8000;

const employeeCache = new Map<string, CachedEmployee>();

export function cacheEmployee(e: EmployeeLite | null | undefined): void {
	if (!e || typeof e.id !== "string" || !e.id) return;
	employeeCache.set(e.id, {
		name: e.name ?? "",
		role: e.role ?? "",
		purpose: e.purpose ?? "",
		systemPrompt: e.system_prompt ?? "",
	});
}

/** 用一次完整名单重建缓存：员工被删/改名后，残留的旧人格不会再被 spawn 取到 */
export function refreshEmployeeCache(list: readonly EmployeeLite[]): void {
	employeeCache.clear();
	for (const e of list) cacheEmployee(e);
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
 * spawn 时用的身份 prompt。缓存尚未就绪（开机竞态 / 名单还没回来）时退化成
 * 「你是「名字」。」—— 至少身份不会静默消失；缓存落地后下一次 spawn 自动升级。
 */
export function employeeSpawnPrompt(binding: EmployeeBindingLite | undefined): string {
	if (!binding?.employeeId) return "";
	const full = employeePersona(binding.employeeId);
	if (full) return full;
	return binding.name ? `你是「${binding.name}」。` : "";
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
