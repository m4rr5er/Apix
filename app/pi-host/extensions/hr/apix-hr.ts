/**
 * Apix HR Extension — 员工名册写工具（唯一用途）
 *
 * 只注册一个工具 `hire_employee`：HR 会话用它新建普通员工，或传入 employeeId
 * 修改已有普通员工（只改老板确认过的字段）。这是 Apix 里**唯一**允许 agent
 * 写宿主业务数据的入口，边界写死：
 *
 * - 工具参数是结构化的岗位卡（姓名 / 岗位 / 职责 / 人格层 / 模型链 / 技能），
 *   不接受任意 system prompt 直通、不接受任意文件或 shell 参数；
 * - 修改时 employeeId 只能指向普通员工，内置 HR / Leader 一律只读拒绝；
 * - 执行只 POST 到主进程的本地端点（`APIX_HR_CONFIG` 指向的 JSON：{url, token}），
 *   地址绑定 127.0.0.1、每次启动随机 token、只承载这一条写路由；
 * - 端点缺失 / token 不对 / 校验失败一律 fail-closed：工具抛错，不写库。
 *
 * 只注入给 HR 身份会话（host.mjs 的 `hrTool: true`）：独立 HR 会话、公司房间里的
 * HR 回合，以及普通项目会话绑定「HR · 招聘助手」身份时。其他身份拿不到这个工具。
 */

import { readFileSync } from "node:fs";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

/** 模型引用必须是 provider/model 形状；主进程还会再校验一次。 */
const MODEL_REF = Type.String({ minLength: 3, maxLength: 200 });

const HireParams = Type.Object({
	employeeId: Type.Optional(Type.String({ minLength: 1, maxLength: 128, description: "已有普通员工的 id：传入时修改该员工（只传要改的字段，不传 employeeId 才是招新人）" })),
	name: Type.Optional(Type.String({ minLength: 1, maxLength: 40, description: "招新人必填：员工名字，如「协议逆向工程师」" })),
	role: Type.Optional(Type.String({ minLength: 1, maxLength: 60, description: "招新人必填：岗位短名，如「逆向 · iOS 协议」" })),
	purpose: Type.Optional(Type.String({ minLength: 1, maxLength: 2000, description: "招新人必填：一句话职责：他负责什么、产出什么" })),
	persona: Type.Optional(Type.String({ maxLength: 8000, description: "人格层（可空）：进入群聊/私聊/普通会话时拼进上下文的设定" })),
	modelChain: Type.Optional(Type.Array(MODEL_REF, { maxItems: 4, description: "模型链：第一个是主模型，后面是降级顺序；留空跟随默认；修改时省略表示不改" })),
	skills: Type.Optional(Type.Array(Type.String({ minLength: 1, maxLength: 24 }), { maxItems: 8, description: "技能标签（数字员工专用技能从这里挂）；修改时省略表示不改" })),
});

interface HrConfig {
	url: string;
	token: string;
}

/** 端点配置由主进程写在 `APIX_HR_CONFIG` 指向的文件里；读不到就不注册工具。 */
function readConfig(): HrConfig | null {
	const path = process.env.APIX_HR_CONFIG;
	if (!path) return null;
	try {
		const raw = JSON.parse(readFileSync(path, "utf8")) as Partial<HrConfig>;
		if (typeof raw.url !== "string" || typeof raw.token !== "string" || !raw.url.startsWith("http://127.0.0.1:")) return null;
		return { url: raw.url, token: raw.token };
	} catch {
		return null;
	}
}

export default function apixHrExtension(pi: ExtensionAPI): void {
	const config = readConfig();
	if (!config) {
		// fail-safe：端点没起（或读不到配置）时，HR 会话照常能聊，只是没有招聘工具。
		return;
	}

    // The host supplies the attempt identity outside the model's schema.
    let instruction: string | null = null;
    pi.events.on("apix:hr-instruction", (id: unknown) => {
        instruction = typeof id === "string" && id.length <= 128 ? id : null;
    });
    pi.registerTool({
		name: "hire_employee",
		label: "Hire employee",
		description:
			"Create a new digital employee or update an existing non-builtin employee in the operator's company. Omit employeeId to create; pass employeeId plus only the fields to change to update. Use this ONLY after the operator has explicitly described/confirmed the role or requested change. Only ordinary (non-builtin, non-leader) employees can be modified.",
		promptSnippet: "Hire a new digital employee or update an existing one (employeeId + changed role cards fields)",
		promptGuidelines: [
			"招新人前先问清楚三件事：这个人做什么、长期还是单次、要挂哪些技能；不要凭一句模糊描述直接建档。",
			"修改已有普通员工时，从当前员工名册取 employeeId，只传老板要求改的字段；不能修改内置 HR、Leader 或自己的身份。",
			"同一轮最多写一次名册（新建或修改）。办完用一句话说清楚结果，不要重复调用。",
			"modelChain 只在操作者点名要求时填写；不确定就留空，跟随默认通道。",
		],
		parameters: HireParams,

		async execute(toolCallId, params, signal, _onUpdate, ctx) {
   // The standalone HR chat uses its user entry as its local instruction.
   if (!instruction) throw new Error("Missing HR instruction");
   const session = ctx.sessionManager.getSessionId();
   if (!session || !toolCallId) throw new Error("Missing hire invocation identity");
   const payload: Record<string, unknown> = {
    operationKey: JSON.stringify([session,instruction]),
    ...(instruction.startsWith("standalone:") ? {} : {turnId:instruction}),
   };
   if (params.employeeId) payload.employeeId = params.employeeId;
   if (params.name !== undefined) payload.name = params.name;
   if (params.role !== undefined) payload.role = params.role;
   if (params.purpose !== undefined) payload.purpose = params.purpose;
   if (params.persona !== undefined) payload.persona = params.persona;
   if (params.modelChain !== undefined) payload.modelChain = params.modelChain;
   if (params.skills !== undefined) payload.skills = params.skills;
   const body = JSON.stringify(payload);
			const timeout = AbortSignal.timeout?.(20_000);
			const merged = timeout && signal ? AbortSignal.any([signal, timeout]) : (signal ?? timeout);
			let res: Response;
			try {
				res = await fetch(config.url, {
					method: "POST",
					headers: { "content-type": "application/json", "x-apix-hr-token": config.token },
					body,
					signal: merged,
				});
			} catch (err) {
				throw new Error(`员工名册写入回执未确认，请先核对员工名册，不要直接重复写入：${String(err instanceof Error ? err.message : err)}`);
			}
			const text = await res.text();
			if (!res.ok) throw new Error(`员工名册写入被拒绝（${res.status}）：${text.slice(0, 300)}`);
			let parsed: { employeeId?: string; name?: string } = {};
			try {
				parsed = JSON.parse(text) as { employeeId?: string; name?: string };
			} catch {
				/* 端点约定回 JSON；解析失败也视为成功，正文原样返回给模型 */
			}
			return {
				content: [
					{
						type: "text" as const,
						text: parsed.employeeId
							? `${params.employeeId ? "已更新" : "已建档"}：${parsed.name ?? params.name ?? params.employeeId}（员工 id ${parsed.employeeId}）${params.skills ? `，技能：${params.skills.join("、") || "无"}` : ""}${params.employeeId ? "。" : "."}`
							: text.slice(0, 500),
					},
				],
			};
		},
	});
}
