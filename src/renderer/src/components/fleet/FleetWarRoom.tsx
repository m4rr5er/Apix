import { useAtomValue } from "jotai";
import { MessagesSquare, RotateCcw } from "lucide-react";
import { useMemo } from "react";
import type { FleetAgent, FleetSubtask, FleetTask } from "../../../../shared/types/fleet";
import { fleetAgentsAtom } from "../../atoms/fleet-atoms";
import { t } from "../../i18n";
import { cn } from "../../lib/utils";

export type FleetWarRoomStats = Record<string, { contextPercent?: number; tokensIn?: number; tokensOut?: number }>;

type AgentLive = {
	state: "working" | "consulting" | "reworking" | "queued" | "delivered" | "idle";
	sub?: FleetSubtask;
	doneCount: number;
};

/**
 * 蚁群作战室（编制 tab 主体）：agent 中心的实时投影——看板是「事」的视角，这里是「人」的视角。
 * 静态期展示身份与战绩（越用越聪明的肉眼证据）；执行期卡片点亮：当前节点/水位/token/返工会诊态。
 */
export function FleetWarRoom({ task, subtasks, liveStats }: { task: FleetTask; subtasks: FleetSubtask[]; liveStats?: FleetWarRoomStats }) {
	const agents = useAtomValue(fleetAgentsAtom);
	const members = useMemo(() => {
		if (!task.agentIds || task.agentIds.length === 0) return agents;
		return agents.filter((a) => task.agentIds!.includes(a.role) || task.agentIds!.includes(a.id));
	}, [agents, task.agentIds]);

	const liveByAgent = useMemo(() => {
		const map = new Map<string, AgentLive>();
		for (const agent of members) {
			// 与 scopeAgentsForTask 同一份双匹配语义：编制与派工都允许 role 或实体 id 指认
			const mine = subtasks.filter((s) => s.agentEntityId === agent.id || s.role === agent.role);
			const doneCount = mine.filter((s) => s.status === "done").length;
			const active = mine.find((s) => s.status === "running") ?? mine.find((s) => s.status === "consulting") ?? mine.find((s) => s.status === "rework") ?? mine.find((s) => s.status === "queued");
			let state: AgentLive["state"] = "idle";
			if (active?.status === "running") state = "working";
			else if (active?.status === "consulting") state = "consulting";
			else if (active?.status === "rework") state = "reworking";
			else if (active?.status === "queued") state = "queued";
			else if (doneCount > 0) state = "delivered";
			map.set(agent.id, { state, sub: active, doneCount });
		}
		return map;
	}, [members, subtasks]);

	// 数据流接力边：活跃消费者的 deps 落在别的 agent 产出的节点上——「谁的产物正在喂给谁」
	const flowEdges = useMemo(() => {
		const nameOf = (role: string, entityId?: string) => agents.find((a) => a.id === entityId || a.role === role)?.name ?? role;
		const edges = new Map<string, { producer: string; consumer: string; active: boolean }>();
		for (const consumer of subtasks) {
			if (consumer.status !== "running" && consumer.status !== "consulting" && consumer.status !== "rework") continue;
			for (const depNode of consumer.deps ?? []) {
				const producer = subtasks.find((s) => s.nodeId === depNode);
				if (!producer || producer.role === consumer.role) continue;
				const key = `${producer.role}→${consumer.role}`;
				edges.set(key, {
					producer: nameOf(producer.role, producer.agentEntityId),
					consumer: nameOf(consumer.role, consumer.agentEntityId),
					active: consumer.status === "running",
				});
			}
		}
		return [...edges.values()];
	}, [subtasks, agents]);

	if (members.length === 0) return null;
	return (
		<div className="px-3 pb-3 pt-1">
			{flowEdges.length > 0 && (
				<div className="mb-2 flex flex-wrap items-center gap-1.5">
					{flowEdges.map((e) => (
						<div key={`${e.producer}→${e.consumer}`} title={t("fleet.warroom.flowHint")} className="flex items-center gap-1.5 rounded-full border border-border/60 bg-bg-panel/40 py-0.5 pl-2.5 pr-2.5">
							<span className="text-micro text-foreground/80">{e.producer}</span>
							{/* 流道：dot 循环右移=产物接力方向；消费者非 running 时静止灰化（排队/返工不在消费） */}
							<span className="relative h-px w-8 bg-border">
								<span className={cn("fleet-flow-dot absolute -top-[1.5px] size-1 rounded-full", e.active ? "bg-accent [animation:fleet-flow-dot_1.4s_ease-in-out_infinite]" : "bg-muted-foreground/40")} aria-hidden="true" />
							</span>
							<span className="text-micro text-foreground/80">{e.consumer}</span>
						</div>
					))}
				</div>
			)}
			<div className="grid grid-cols-[repeat(auto-fill,minmax(190px,1fr))] gap-2">
				{members.map((agent) => (
					<WarRoomCard key={agent.id} agent={agent} live={liveByAgent.get(agent.id) ?? { state: "idle", doneCount: 0 }} liveStats={liveStats} />
				))}
			</div>
		</div>
	);
}

function WarRoomCard({ agent, live, liveStats }: { agent: FleetAgent; live: AgentLive; liveStats?: FleetWarRoomStats }) {
	const active = live.state !== "idle" && live.state !== "delivered";
	const stats = agent.stats ?? { tasks: 0, succeeded: 0 };
	const rate = stats.tasks > 0 ? Math.round((stats.succeeded / stats.tasks) * 100) : null;
	const water = live.sub ? liveStats?.[live.sub.id]?.contextPercent : undefined;
	const tokens = live.sub ? liveStats?.[live.sub.id] : undefined;
	const tokenSum = tokens ? (tokens.tokensIn ?? 0) + (tokens.tokensOut ?? 0) : 0;

	return (
		<div className={cn("relative rounded-xl border px-3 py-2.5 transition-colors", active ? "border-accent/40 bg-accent/[0.04]" : "border-border/70 bg-bg-panel/30")}>
			{/* 行军蚁边框：只有工作中才行军——dashoffset 循环位移，蚂蚁搬家的具象化（reduced-motion 全局降级） */}
			{live.state === "working" && (
				<svg aria-hidden="true" className="pointer-events-none absolute inset-0 size-full overflow-visible">
					<rect x="0.5" y="0.5" rx="11" className="fleet-ants-rect fill-none stroke-accent/60 [stroke-dasharray:5_9] [animation:fleet-ants-march_0.9s_linear_infinite]" style={{ width: "calc(100% - 1px)", height: "calc(100% - 1px)", strokeWidth: 1 }} />
				</svg>
			)}
			<div className="flex items-center gap-2">
				{/* 状态点：工作中 pulse，其余静态——动画只留给「活着」的语义 */}
				<span aria-hidden="true" className={cn("size-2 shrink-0 rounded-full", stateDot(live.state), live.state === "working" && "animate-pulse")} />
				<span className="min-w-0 flex-1 truncate text-control font-medium text-foreground">{agent.name}</span>
				<span className={cn("shrink-0 text-micro", stateText(live.state))}>{stateLabel(live.state, live.doneCount)}</span>
			</div>
			{/* 战绩：越用越聪明的肉眼证据——零战绩不羞耻，如实写新兵 */}
			<div className="mt-1 text-micro tabular-nums text-muted-foreground/70">{stats.tasks > 0 ? t("fleet.warroom.stats", { n: String(stats.tasks), rate: `${rate ?? 0}%` }) : t("fleet.warroom.noStats")}</div>
			{live.sub && (live.state === "working" || live.state === "consulting" || live.state === "reworking" || live.state === "queued") && (
				<div className="mt-1.5 border-t border-border/50 pt-1.5">
					<div className="flex items-center gap-1.5">
						{live.state === "reworking" && <RotateCcw className="size-3 shrink-0 text-violet-400" aria-hidden="true" />}
						{live.state === "consulting" && <MessagesSquare className="size-3 shrink-0 text-amber-500" aria-hidden="true" />}
						<span className="min-w-0 flex-1 truncate text-micro text-foreground/80" title={live.sub.title}>
							{live.sub.title}
						</span>
					</div>
					{live.state === "working" && water != null && (
						<div className="mt-1.5 flex items-center gap-1.5">
							{/* 水位条：与看板水位芯片同一套色阶语义（<60 绿 / 60-80 琥珀 / ≥80 红） */}
							<div className="h-1 min-w-0 flex-1 overflow-hidden rounded-full bg-muted/60">
								<div className={cn("relative h-full overflow-hidden rounded-full transition-[width]", waterBar(water))} style={{ width: `${Math.min(100, Math.max(2, water))}%` }}>
									{/* 条纹流动=上下文正在消耗——45° 斜纹循环位移，经典 active-progress 语义 */}
									<span className="fleet-water-stripes absolute inset-0 [animation:fleet-stripes-move_0.7s_linear_infinite]" style={{ backgroundImage: "repeating-linear-gradient(45deg, rgba(255,255,255,0.28) 0 5px, transparent 5px 11px)", backgroundSize: "16px 100%" }} aria-hidden="true" />
								</div>
							</div>
							<span className={cn("shrink-0 text-micro tabular-nums", waterText(water))}>{Math.round(water)}%</span>
						</div>
					)}
					{live.state === "working" && tokenSum > 0 && <div className="mt-0.5 text-micro tabular-nums text-muted-foreground/60">{formatTokens(tokenSum)}</div>}
				</div>
			)}
		</div>
	);
}

function stateLabel(state: AgentLive["state"], doneCount: number): string {
	switch (state) {
		case "working":
			return t("fleet.warroom.working");
		case "consulting":
			return t("fleet.warroom.consulting");
		case "reworking":
			return t("fleet.warroom.reworking");
		case "queued":
			return t("fleet.warroom.queued");
		case "delivered":
			return t("fleet.warroom.delivered", { n: String(doneCount) });
		default:
			return t("fleet.warroom.idle");
	}
}

function stateDot(state: AgentLive["state"]): string {
	switch (state) {
		case "working":
			return "bg-emerald-500";
		case "consulting":
			return "bg-amber-500";
		case "reworking":
			return "bg-violet-400";
		case "queued":
			return "bg-muted-foreground/50";
		case "delivered":
			return "bg-emerald-500/60";
		default:
			return "bg-muted-foreground/30";
	}
}

function stateText(state: AgentLive["state"]): string {
	switch (state) {
		case "working":
			return "text-emerald-500";
		case "consulting":
			return "text-amber-500";
		case "reworking":
			return "text-violet-400";
		case "delivered":
			return "text-emerald-600/80";
		default:
			return "text-muted-foreground/60";
	}
}

function waterBar(percent: number): string {
	if (percent >= 80) return "bg-red-500";
	if (percent >= 60) return "bg-amber-500";
	return "bg-emerald-500/70";
}

function waterText(percent: number): string {
	if (percent >= 80) return "text-red-500";
	if (percent >= 60) return "text-amber-500";
	return "text-emerald-500/80";
}

function formatTokens(n: number): string {
	return n >= 1000 ? `${(n / 1000).toFixed(1)}k tok` : `${n} tok`;
}
