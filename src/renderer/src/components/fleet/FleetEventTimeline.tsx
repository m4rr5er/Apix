import { ChevronDown, ChevronUp } from "lucide-react";
import { useState } from "react";
import type { FleetEvent } from "../../../../shared/types/fleet";
import { t } from "../../i18n";
import { cn } from "../../lib/utils";

export type FleetTimelineItem = { id: number; ts: number; type: FleetEvent["type"]; label: string };

const COLLAPSED_COUNT = 12;

/**
 * 事件流水可视化：垂直时间线（脊柱+类型色点+mono 时间戳），最新在上。
 * 定位是右栏底部的操作日志区——对话线程只放对话，周期性循环事件在这里成带。
 */
export function FleetEventTimeline({ events }: { events: FleetTimelineItem[] }) {
	const [expanded, setExpanded] = useState(false);
	if (events.length === 0) return null;
	// 最新在上：活动流惯例，无需滚动即见当前态；同 ts 按 id 倒序保稳定
	const ordered = [...events].sort((a, b) => b.ts - a.ts || b.id - a.id);
	const visible = expanded ? ordered : ordered.slice(0, COLLAPSED_COUNT);
	const hidden = ordered.length - visible.length;

	return (
		<div className="px-4 py-3">
			<div className="flex items-baseline gap-2">
				<span className="text-micro font-medium text-muted-foreground">{t("fleet.events.title")}</span>
				<span className="text-micro tabular-nums text-muted-foreground/50">{events.length}</span>
			</div>
			<ol className="relative mt-2.5 space-y-1.5">
				{/* 脊柱：贯穿行的连续细线，色点压在其上——timeline 读感的来源 */}
				<span aria-hidden="true" className="absolute top-1 bottom-1 left-[3.5px] w-px bg-border/70" />
				{visible.map((e, i) => (
					<li key={e.id} className="relative flex items-baseline gap-2">
						<span aria-hidden="true" className={cn("relative z-10 mt-[5px] size-2 shrink-0 self-start rounded-full ring-2 ring-background", eventDot(e.type))} />
						<span className="shrink-0 font-mono text-[10px] tabular-nums leading-relaxed text-muted-foreground/50">{eventTime(e.ts)}</span>
						<span className={cn("min-w-0 text-micro leading-relaxed", eventTone(e.type), i === 0 && "font-medium")}>{e.label}</span>
					</li>
				))}
			</ol>
			{(hidden > 0 || expanded) && (
				<button type="button" className="mt-2 flex items-center gap-1 text-micro text-muted-foreground/70 transition-colors hover:text-foreground" onClick={() => setExpanded((v) => !v)}>
					{expanded ? <ChevronUp className="size-3" aria-hidden="true" /> : <ChevronDown className="size-3" aria-hidden="true" />}
					{expanded ? t("fleet.events.collapse") : t("fleet.events.showAll", { n: String(hidden) })}
				</button>
			)}
		</div>
	);
}

/** 事件时间戳：HH:MM:SS，mono 对齐让流水有控制台感。 */
function eventTime(ts: number): string {
	const d = new Date(ts);
	const pad = (n: number) => String(n).padStart(2, "0");
	return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

/** 事件类型色彩语义——扫一眼流水就能抓住注意态：失败红/返工紫/校验与重试琥珀/里程碑绿。 */
function eventTone(type: FleetEvent["type"]): string {
	if (type === "task-failed" || type === "subtask-failed") return "text-red-500";
	if (type === "subtask-rework") return "text-violet-400";
	if (type === "check-run" || type === "subtask-retry") return "text-amber-600/90";
	if (type === "task-done" || type === "review-approved" || type === "plan-approved") return "text-emerald-600/90";
	if (type === "task-impossible") return "text-red-500";
	return "text-muted-foreground/70";
}

/** 色点与文字同语义族：注意态饱和、例行事件沉底成中性灰——脊柱上的密度分布本身就是状态概览。 */
function eventDot(type: FleetEvent["type"]): string {
	if (type === "task-failed" || type === "subtask-failed" || type === "task-impossible") return "bg-red-500";
	if (type === "subtask-rework") return "bg-violet-400";
	if (type === "check-run" || type === "subtask-retry") return "bg-amber-500";
	if (type === "task-done" || type === "review-approved" || type === "plan-approved") return "bg-emerald-500";
	return "bg-muted-foreground/40";
}

export function fleetEventLabel(e: FleetEvent): string {
	const p = e.payload as Record<string, unknown>;
	switch (e.type) {
		case "task-created":
			return t("fleet.event.created");
		case "task-status":
			return `${t("fleet.event.status")} ${String(p.from ?? "?")} → ${String(p.to ?? "?")}`;
		case "plan-proposed":
			return t("fleet.event.planProposed");
		case "plan-approved":
			return t("fleet.event.planApproved");
		case "plan-rejected":
			return t("fleet.event.planRejected");
		case "subtask-status":
			return `${String(p.nodeId ?? "?")}: ${String(p.from ?? "?")} → ${String(p.to ?? "?")}`;
		case "subtask-artifact":
			return `${t("fleet.event.artifact")} ${String(p.path ?? "")}`;
		case "subtask-rework":
			return `${t("fleet.event.rework")} ${String(p.nodeId ?? "?")}`;
		case "subtask-retry":
			return `${t("fleet.event.retry")} ${String(p.subtaskId ?? "").slice(0, 8)}`;
		case "subtask-failed":
			return `${t("fleet.event.subtaskFailed")} ${String(p.nodeId ?? "?")}`;
		case "check-run":
			return `${t("fleet.event.check")} ${String(p.command ?? "")} ${p.pass ? "✓" : "✗"}`;
		case "review-approved":
			return t("fleet.event.reviewApproved");
		case "worker-recovered":
			return t("fleet.event.recovered");
		case "task-done":
			return t("fleet.event.taskDone");
		case "task-failed":
			return t("fleet.event.taskFailed");
		default:
			return e.type;
	}
}
