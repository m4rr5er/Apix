import { join } from "node:path";
import type { AgentProfile } from "../../shared/types/agentProfile";
import type { FleetAgent } from "../../shared/types/fleet";
import type { FleetStore } from "./FleetStore";

/**
 * roster 统一（工蚁实验室 → fleet 花名册）：智能体页标记 fleetWorker 的用户档案
 * 同步进 fleet agents 表——role 直接用档案 id（uuid 无碰撞，Leader 照抄即可，避免名字模糊匹配）。
 * 编排器/看板/派遣链路零改动：它们本来就读这张表。
 *
 * 同步语义：
 * - upsert 保留用户在 fleet 侧累积的 stats/permission/knowledgeDir（与 seedBuiltinAgents 同原则）；
 * - 非内置且不在当前 worker 集合里的行被清除（取消标记/删除档案 = 退出花名册）；
 * - 内置种子（builtin=true）只在全新安装时作脚手架；用户花名册一旦非空即整体退役。
 */

/** 工蚁档案在花名册里的 role 键 = 档案 id。计划 prompt 里 role 键原样列出，指挥蚁照抄。 */
export function rosterRoleOf(profileId: string): string {
	return profileId;
}

export function syncWorkerProfiles(store: FleetStore, profiles: readonly AgentProfile[], userDataDir: string): { added: number; removed: number } {
	const workers = profiles.filter((p) => p.fleetWorker === true && p.systemPrompt.trim().length > 0);
	const workerRoles = new Set(workers.map((p) => rosterRoleOf(p.id)));
	let added = 0;

	for (const profile of workers) {
		const role = rosterRoleOf(profile.id);
		const existing = store.getAgentByRole(role);
		const agent: Omit<FleetAgent, "id" | "createdAt" | "updatedAt"> = {
			name: profile.name,
			description: profile.description,
			role,
			systemPrompt: profile.systemPrompt,
			modelChain: profile.model ? [profile.model] : (existing?.modelChain ?? []),
			permissionProfile: existing?.permissionProfile ?? "default",
			knowledgeDir: existing?.knowledgeDir ?? join(userDataDir, "fleet", "kb", role),
			builtin: false,
			stats: existing?.stats ?? { tasks: 0, succeeded: 0 },
		};
		if (!existing || existing.name !== agent.name || existing.systemPrompt !== agent.systemPrompt || JSON.stringify(existing.modelChain) !== JSON.stringify(agent.modelChain)) added += 1;
		store.upsertAgent(agent);
	}

	let removed = 0;
	for (const row of store.listAgents()) {
		if (row.builtin) continue;
		if (!workerRoles.has(row.role)) {
			store.deleteAgent(row.id);
			removed += 1;
		}
	}
	// 种子退役：用户一旦策展了自己的花名册（至少一个档案工蚁），内置种子全部退出——
	// 种子的意义只是全新安装的引导脚手架，并存就是列表里的重影双份。
	if (workers.length > 0) {
		for (const row of store.listAgents()) {
			if (!row.builtin) continue;
			store.deleteAgent(row.id);
			removed += 1;
		}
	}
	return { added, removed };
}
