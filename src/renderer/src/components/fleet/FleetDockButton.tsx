import { useAtomValue, useSetAtom } from "jotai";
import { Waypoints } from "lucide-react";
import { FLEET_NEEDS_HUMAN, fleetTasksAtom, openFleetPageAtom } from "../../atoms/fleet-atoms";
import { t } from "../../i18n";

/**
 * 侧栏顶部动作区的「任务」入口（多蚂蚁编排，与定时任务/新建会话同排）。
 * 有任务停在「需要人」状态（待审计划/待确认交付）时显示黄脉冲点——
 * 复用 pendingAsk 的视觉语言：不看也知道哪个入口需要人。
 */
export function FleetDockButton() {
	const openFleetPage = useSetAtom(openFleetPageAtom);
	const tasks = useAtomValue(fleetTasksAtom);
	const needsHuman = tasks.filter((task) => FLEET_NEEDS_HUMAN.has(task.status)).length;
	const label = needsHuman > 0 ? `${t("fleet.title")} (${needsHuman})` : t("fleet.title");

	return (
		<button type="button" className="group flex h-8 w-full items-center gap-2 rounded-lg px-2 text-left text-body text-foreground transition-colors hover:bg-muted/60" aria-label={label} title={label} onClick={() => openFleetPage()}>
			<span className="relative shrink-0">
				<Waypoints className="size-4 text-muted-foreground" aria-hidden="true" />
				{needsHuman > 0 && <span className="pointer-events-none absolute -right-0.5 -top-0.5 size-1.5 rounded-full bg-amber-500 animate-pulse" aria-hidden="true" />}
			</span>
			<span className="min-w-0 flex-1 truncate font-medium">{t("fleet.title")}</span>
			{needsHuman > 0 && <span className="shrink-0 text-micro tabular-nums text-amber-600">{needsHuman}</span>}
		</button>
	);
}
