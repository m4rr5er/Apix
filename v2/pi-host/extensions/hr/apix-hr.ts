/**
 * Apix HR Extension — 招聘写工具（唯一用途）
 *
 * 只注册一个工具 `hire_employee`：HR 会话用它把「候选人」真正建成数字员工。
 * 这是 PiDeck/Apix 里**唯一**允许 agent 写宿主业务数据的入口，边界写死：
 *
 * - 工具参数是结构化的岗位卡（姓名 / 岗位 / 职责 / 人格层 / 模型链 / 技能），
 *   不接受任意 system prompt 直通、不接受任意文件或 shell 参数；
 * - 执行只 POST 到主进程的本地端点（`APIX_HR_CONFIG` 指向的 JSON：{url, token}），
 *   地址绑定 127.0.0.1、每次启动随机 token、只承载这一条写路由；
 * - 端点缺失 / token 不对 / 校验失败一律 fail-closed：工具抛错，不建档。
 *
 * 只注入给 HR 会话（host.mjs 的 `hrTool: true`），普通会话拿不到这个工具。
 */

import { readFileSync } from "node:fs";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

/** 模型引用必须是 provider/model 形状；主进程还会再校验一次。 */
const MODEL_REF = Type.String({ minLength: 3, maxLength: 200 });

const HireParams = Type.Object({
	name: Type.String({ minLength: 1, maxLength: 40, description: "员工名字，如「协议逆向工程师」" }),
	role: Type.String({ minLength: 1, maxLength: 60, description: "岗位短名，如「逆向 · iOS 协议」" }),
	purpose: Type.String({ minLength: 1, maxLength: 2000, description: "一句话职责：他负责什么、产出什么" }),
	persona: Type.Optional(Type.String({ maxLength: 8000, description: "人格层（可空）：进入群聊/私聊时拼进上下文最前面的设定" })),
	modelChain: Type.Optional(Type.Array(MODEL_REF, { maxItems: 4, description: "模型链：第一个是主模型，后面是降级顺序；留空跟随默认" })),
	skills: Type.Optional(Type.Array(Type.String({ minLength: 1, maxLength: 24 }), { maxItems: 8, description: "技能标签（数字员工专用技能从这里挂）" })),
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
			"Create a digital employee in the operator's company from a proposed role card. Use this ONLY after the operator has described the person they need and you have confirmed the role card with them. The tool writes to the company roster; the operator can edit or remove the employee afterwards.",
		promptSnippet: "Hire a digital employee from a role card (name / role / purpose / persona / model chain / skills)",
		promptGuidelines: [
			"先问清楚三件事再招人：这个人做什么、长期还是单次、要挂哪些技能。不要凭一句模糊描述直接建档。",
			"同一轮最多招一个人。招完把结果一话说清楚（谁入职了、技能挂了哪几项），不要再补第二个。",
			"modelChain 只在操作者点名要求时填写；不确定就留空，跟随默认通道。",
		],
		parameters: HireParams,

		async execute(toolCallId, params, signal, _onUpdate, ctx) {
   // The standalone HR chat uses its user entry as its local instruction.
   if (!instruction) throw new Error("Missing HR instruction");
   const session = ctx.sessionManager.getSessionId();
   if (!session || !toolCallId) throw new Error("Missing hire invocation identity");
   const body = JSON.stringify({
    operationKey: JSON.stringify([session,instruction]),
    ...(instruction.startsWith("standalone:") ? {} : {turnId:instruction}),
				name: params.name,
				role: params.role,
				purpose: params.purpose,
				persona: params.persona ?? "",
				modelChain: params.modelChain ?? [],
				skills: params.skills ?? [],
			});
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
				throw new Error(`招聘回执未确认，请先核对员工名册，不要直接重复建档：${String(err instanceof Error ? err.message : err)}`);
			}
			const text = await res.text();
			if (!res.ok) throw new Error(`建档被拒绝（${res.status}）：${text.slice(0, 300)}`);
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
							? `已建档：${parsed.name ?? params.name}（员工 id ${parsed.employeeId}），技能：${(params.skills ?? []).join("、") || "无"}.`
							: text.slice(0, 500),
					},
				],
			};
		},
	});
}
