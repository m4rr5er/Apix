import { useAtomValue } from "jotai";
import { Ban, CheckCircle2, CircleDashed, CircleDot, Gauge, Loader2, MessagesSquare, MinusCircle, RotateCcw, XCircle } from "lucide-react";
import type { FleetSubtask } from "../../../../shared/types/fleet";
import { fleetAgentsAtom } from "../../atoms/fleet-atoms";
import { t } from "../../i18n";
import { cn } from "../../lib/utils";
import { computeDagLayers } from "./fleetDag";
import { subtaskStatusMeta } from "./fleetStatusMeta";

const ICONS = {
	queued: CircleDashed,
	blocked: CircleDot,
	running: Loader2,
	done: CheckCircle2,
	rework: RotateCcw,
	failed: XCircle,
	skipped: MinusCircle,
	consulting: MessagesSquare,
} as const;

const ICON_CLASS: Record<string, string> = {
	queued: "text-muted-foreground/60",
	blocked: "text-amber-500",
	running: "text-emerald-500 animate-spin",
	done: "text-emerald-500",
	rework: "text-violet-400",
	failed: "text-red-500",
	skipped: "text-muted-foreground/60",
	consulting: "text-amber-500",
};

interface FleetBoardProps {
	subtasks: FleetSubtask[];
	/** A10：提供时活跃节点显示中止按钮。 */
	onSkip?: (subtaskId: string) => void;
	/** 在途工蚁实时观测（轮询级）：subtaskId → 上下文水位——压缩风险预警可视化。 */
	liveStats?: Record<string, { contextPercent?: number; tokensIn?: number; tokensOut?: number }>;
}

/** 水位芯片配色：<60 安稳绿 / 60-80 警戒琥珀 / ≥80 危险红（逼近强制压缩区）。 */
function waterClass(percent: number): string {
	if (percent >= 80) return "text-red-500";
	if (percent >= 60) return "text-amber-500";
	return "text-emerald-500/80";
}

/** 可人工中止的活跃态。 */
const SKIPPABLE = new Set(["queued", "blocked", "running", "rework"]);

/** F2 耗时观测：终态子任务的执行时长（updatedAt - startedAt）。不足 1 分钟按 1 分钟计。 */
function durationLabel(st: FleetSubtask): string | null {
	if (!st.startedAt || (st.status !== "done" && st.status !== "failed" && st.status !== "skipped")) return null;
	const ms = Math.max(0, st.updatedAt - st.startedAt);
	const mins = Math.max(1, Math.round(ms / 60000));
	if (mins < 60) return t("fleet.board.durationMin", { n: String(mins) });
	return t("fleet.board.durationHrMin", { h: String(Math.floor(mins / 60)), m: String(mins % 60) });
}

/**
 * DAG 执行看板：流水线式节点列表。纪律——无状态色块洗底，状态全部走图标语义；
 * 角色显示解析后的专家名字而非内部 role id；序号列提供控制台式纵向对齐。
 */
export function FleetBoard({ subtasks, onSkip, liveStats }: FleetBoardProps) {
	const agents = useAtomValue(fleetAgentsAtom);

	if (subtasks.length === 0) {
		return <div className="flex h-full items-center justify-center text-micro text-muted-foreground">{t("fleet.board.empty")}</div>;
	}

	const agentName = (st: FleetSubtask): string => {
		if (st.kind === "check") return t("fleet.node.check");
		return agents.find((a) => a.id === (st.agentEntityId ?? st.role))?.name ?? st.role;
	};

	// 拓扑分层分组：与计划卡同一分层函数——批准时看到的串并行结构，执行时原样呈现。
	// deps 引用的是计划节点 id（nodeId），不是子任务行 id。
	const layers = computeDagLayers(subtasks.map((st) => ({ id: st.nodeId, deps: st.deps ?? [] })));
	const waveGroups = new Map<number, FleetSubtask[]>();
	for (const st of subtasks) {
		const layer = layers.get(st.nodeId) ?? 1;
		const list = waveGroups.get(layer) ?? [];
		list.push(st);
		waveGroups.set(layer, list);
	}
	const waves = [...waveGroups.entries()].sort((a, b) => a[0] - b[0]);
	const multiWave = waves.length > 1;
	let seq = 0;

	return (
		<div className="flex-1 overflow-y-auto p-3">
			{waves.map(([wave, items]) => (
				<div key={wave} className="mb-3 last:mb-0">
					{multiWave && (
						<div className="mb-1.5 flex items-center gap-2 px-1" aria-hidden="true">
							<span className="shrink-0 text-micro font-medium text-muted-foreground/60">
								{t("fleet.dag.wave", { n: String(wave) })}
								{items.length > 1 ? ` · ${t("fleet.dag.parallel", { n: String(items.length) })}` : ""}
							</span>
							<span className="h-px flex-1 bg-border/50" />
						</div>
					)}
					<ul className="space-y-1.5">
						{items.map((st) => {
							seq += 1;
							const meta = subtaskStatusMeta(st.status);
							const Icon = ICONS[meta.icon] ?? Ban;
							const active = st.status === "running";
							const attention = st.status === "failed" || st.status === "rework";
							const quiet = st.status === "queued" || st.status === "blocked" || st.status === "skipped";
							const isCheck = st.kind === "check";
							const seqLabel = String(seq).padStart(2, "0");
							return (
								<li
									key={st.id}
									className={cn(
										"rounded-md border px-3 py-2.5 transition-colors duration-150",
										active && "border-foreground/25",
										attention && st.status === "failed" && "border-red-500/40",
										attention && st.status === "rework" && "border-violet-400/40",
										!active && !attention && "border-border/50",
										quiet && "opacity-60",
									)}
								>
									<div className="flex items-center gap-2.5">
										<span className="w-5 shrink-0 text-right text-micro tabular-nums text-muted-foreground/50" aria-hidden="true">
											{seqLabel}
										</span>
										<Icon className={cn("size-3.5 shrink-0", ICON_CLASS[meta.icon])} aria-hidden="true" />
										<span className="min-w-0 flex-1 truncate text-body font-medium text-foreground/90">{st.title}</span>
										<span className={cn("shrink-0 text-micro", isCheck ? "text-sky-600" : "text-muted-foreground/80")}>{agentName(st)}</span>
										{st.status === "running" && liveStats?.[st.id]?.contextPercent != null && (
											<span className={cn("flex shrink-0 items-center gap-0.5 text-micro tabular-nums", waterClass(liveStats[st.id].contextPercent!))} title={t("fleet.board.waterHint")}>
												<Gauge className="size-3" aria-hidden="true" />
												{Math.round(liveStats[st.id].contextPercent!)}%
											</span>
										)}
										{onSkip && SKIPPABLE.has(st.status) && (
											<button
												type="button"
												title={t("fleet.board.skip")}
												aria-label={t("fleet.board.skip")}
												onClick={(e) => {
													e.stopPropagation();
													onSkip(st.id);
												}}
												className="flex size-4 shrink-0 items-center justify-center rounded text-muted-foreground/50 transition-colors hover:text-red-500"
											>
												<XCircle className="size-3" aria-hidden="true" />
											</button>
										)}
									</div>
									{(st.resultSummary || st.reworkCount > 0 || st.retryCount > 0) && (
										<div className="mt-1.5 flex items-baseline gap-2 pl-[30px]">
											{st.resultSummary && <p className="min-w-0 flex-1 truncate text-micro text-muted-foreground/70">{st.resultSummary}</p>}
											{st.reworkCount > 0 && <p className="shrink-0 text-micro text-violet-400">{t("fleet.board.reworkCount", { n: String(st.reworkCount) })}</p>}
											{st.retryCount > 0 && <p className="shrink-0 text-micro text-amber-500">{t("fleet.board.retryCount", { n: String(st.retryCount) })}</p>}
											{durationLabel(st) && <p className="shrink-0 text-micro tabular-nums text-muted-foreground/60">{durationLabel(st)}</p>}
										</div>
									)}
								</li>
							);
						})}
					</ul>
				</div>
			))}
		</div>
	);
}
