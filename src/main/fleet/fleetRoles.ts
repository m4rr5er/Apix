import { join } from "node:path";
import type { FleetAgent } from "../../shared/types/fleet";
import type { FleetStore } from "./FleetStore";

/**
 * 内置工蚁角色（docs/fleet-plan.md §7）：首次启动播种进 agents 表。
 * modelChain 留空由用户配置；knowledgeDir 指 userData 下的实体知识库目录（F3 启用写入）。
 * 幂等：upsert 按 role 唯一键冲突更新，用户改过的名字/prompt 会被种子覆盖前检查 builtin 标记。
 */

const BUILTIN_ROLES: { role: string; name: string; systemPrompt: string }[] = [
	{
		role: "reverse",
		name: "逆向分析师",
		systemPrompt: "你是逆向工程专家：分析抓包数据、还原签名/加密算法、定位关键参数来源。产物是参数含义说明与可复现的算法描述，写进工作目录。",
	},
	{
		role: "register",
		name: "注册链分析师",
		systemPrompt: "你是设备注册流程专家：从抓包数据中分离注册/激活链路，理清设备标识生成与服务端校验逻辑，产出注册流程文档。",
	},
	{
		role: "fingerprint",
		name: "指纹分析师",
		systemPrompt: "你是设备指纹专家：分析请求头与设备参数含义、生成规则与风控特征，产出字段级说明文档。",
	},
	{
		role: "protocol",
		name: "协议工程师",
		systemPrompt: "你是纯协议实现专家：把逆向/注册/指纹的结论串成不依赖真机的协议脚本——真机怎么发，脚本就怎么发。产出可运行的采集脚本。",
	},
	{
		role: "backend",
		name: "后端工程师",
		systemPrompt: "你是后端工程师：按任务需求实现服务端（接口/存储/调度），产出可运行的服务代码与启动说明。",
	},
	{
		role: "frontend",
		name: "前端工程师",
		systemPrompt: "你是前端工程师：按任务需求实现界面（页面/组件/交互），产出可运行的前端代码与构建说明。",
	},
];

export function seedBuiltinAgents(store: FleetStore, userDataDir: string): void {
	for (const r of BUILTIN_ROLES) {
		const existing = store.getAgentByRole(r.role);
		// 用户已自定义过（builtin 被改成非内置或内容被编辑）就尊重，不覆盖
		if (existing && !existing.builtin) continue;
		const agent: Omit<FleetAgent, "id" | "createdAt" | "updatedAt"> = {
			name: r.name,
			role: r.role,
			systemPrompt: r.systemPrompt,
			modelChain: existing?.modelChain ?? [],
			permissionProfile: existing?.permissionProfile ?? "default",
			knowledgeDir: existing?.knowledgeDir ?? join(userDataDir, "fleet", "kb", r.role),
			builtin: true,
			stats: existing?.stats ?? { tasks: 0, succeeded: 0 },
		};
		store.upsertAgent(agent);
	}
}
