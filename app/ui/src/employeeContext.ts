// Employee runtime context for ordinary project conversations.
// Keeps the system prompt + hidden turn context fresh with current skills,
// global memory, and (for HR) the roster needed to modify existing employees.
import { companyApi, type Employee } from "./company";
import {
	cacheEmployee,
	cacheEmployeeMemory,
	employeeSpawnPrompt,
	type EmployeeBindingLite,
} from "./employeeIdentity";

export const HR_EMPLOYEE_ID = "builtin-hr";

export function isHrBinding(binding: EmployeeBindingLite | undefined): boolean {
	return binding?.employeeId === HR_EMPLOYEE_ID;
}

function hrRoster(employees: readonly Employee[]): string {
	const lines = employees
		.filter((e) => e.id !== HR_EMPLOYEE_ID)
		.map((e) => {
			const flags = e.builtin ? " [内置/不可修改]" : "";
			const skills = e.skills?.length ? e.skills.join("、") : "无";
			return `- ${e.id} | ${e.name}${flags} | ${e.role} | 技能：${skills}`;
		});
	if (!lines.length) return "";
	return `\n\n【当前员工名册（只读；修改已有普通员工时，调用 hire_employee 并传 employeeId + 要改的字段）】\n${lines.join("\n")}`;
}

/** Fetch current employee profile + global memory, compose the full identity prompt. */
export async function freshEmployeeSpawnPrompt(binding: EmployeeBindingLite | undefined): Promise<string> {
	if (!binding?.employeeId) return "";
	let employees: Employee[] | null = null;
	try {
		const [rows, memory] = await Promise.all([companyApi.listEmployees(), companyApi.memory(binding.employeeId)]);
		employees = rows;
		const row = rows.find((e) => e.id === binding.employeeId);
		if (row) cacheEmployee({ ...row, memory_facts: memory.facts });
		else cacheEmployeeMemory(binding.employeeId, memory.facts, binding.name);
	} catch {
		/* backend unavailable — fall back to cached identity/memory */
	}
	let prompt = employeeSpawnPrompt(binding);
	if (isHrBinding(binding) && employees) prompt += hrRoster(employees);
	return prompt;
}
