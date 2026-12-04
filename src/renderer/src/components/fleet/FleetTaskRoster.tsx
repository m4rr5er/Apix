import { useAtomValue } from "jotai";
import { Pencil, RotateCcw, Users } from "lucide-react";
import { useMemo, useState } from "react";
import type { FleetSubtask, FleetTask } from "../../../../shared/types/fleet";
import { fleetAgentsAtom } from "../../atoms/fleet-atoms";
import { desktopApi } from "../../desktopApi";
import { t } from "../../i18n";
import { cn } from "../../lib/utils";
import { AgentCheckGrid } from "./FleetTeams";
import { FleetWarRoom, type FleetWarRoomStats } from "./FleetWarRoom";

/** 开工前状态才允许调整编制（与服务层守卫同一份语义——UI 只是呈现，真正拦截在主进程）。 */
// 与服务层守卫同一份语义：无在途执行即可编辑——开工前 + 待交付确认 + 终态（续作编排）
const EDITABLE_STATUSES = new Set(["intake", "clarify", "plan", "awaiting-plan-approval", "awaiting-deliverable-approval", "done", "failed", "canceled"]);

/**
 * 任务级编制卡片（§1）：指挥官派工只看编制内专家——用户掌控「这个任务谁能上」。
 * 全状态可见（编制永远是任务上下文的一部分）；开工前可编辑，开工后冻结只读。
 */
export function FleetTaskRoster({ task, subtasks = [], liveStats, onChanged }: { task: FleetTask; subtasks?: FleetSubtask[]; liveStats?: FleetWarRoomStats; onChanged: () => void }) {
	const agents = useAtomValue(fleetAgentsAtom);
	const [editing, setEditing] = useState(false);
	const [checked, setChecked] = useState<Set<string>>(new Set());
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);

	const editable = EDITABLE_STATUSES.has(task.status);
	const members = useMemo(() => {
		if (!task.agentIds || task.agentIds.length === 0) return agents;
		return agents.filter((a) => task.agentIds!.includes(a.role) || task.agentIds!.includes(a.id));
	}, [agents, task.agentIds]);
	const isFullTeam = !task.agentIds || task.agentIds.length === 0;

	const startEdit = () => {
		setChecked(new Set(members.map((a) => a.role)));
		setError(null);
		setEditing(true);
	};

	const toggle = (role: string) => {
		setChecked((prev) => {
			const next = new Set(prev);
			if (next.has(role)) next.delete(role);
			else next.add(role);
			return next;
		});
	};

	const save = async (roles: string[] | null) => {
		setBusy(true);
		setError(null);
		try {
			await desktopApi.fleet.setTaskAgents(task.id, roles);
			setEditing(false);
			onChanged();
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setBusy(false);
		}
	};

	return (
		<div className="px-4 py-2">
			<div className="flex items-center gap-2">
				<Users className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
				<span className="shrink-0 text-micro font-medium text-muted-foreground">{t("fleet.taskRoster.title")}</span>
				{!editing && (
					<>
						<div className="flex min-w-0 flex-1 items-center gap-1">
							<span className="text-micro text-muted-foreground/60">
								{members.length} 人{isFullTeam ? ` · ${t("fleet.taskRoster.fullTeam")}` : ""}
							</span>
						</div>
						{editable ? (
							<button type="button" className="flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-micro text-muted-foreground hover:bg-muted/60 hover:text-foreground" onClick={startEdit}>
								<Pencil className="size-3" aria-hidden="true" />
								{t("fleet.taskRoster.edit")}
							</button>
						) : (
							<span className="shrink-0 text-micro text-muted-foreground/50">{t("fleet.taskRoster.locked")}</span>
						)}
					</>
				)}
			</div>
			{/* 非编辑态：蚁群作战室——agent 中心的实时投影，chips 的信息已被卡片全覆盖 */}
			{!editing && <FleetWarRoom task={task} subtasks={subtasks} liveStats={liveStats} />}
			{editing && (
				<div className="mt-2 space-y-2">
					<AgentCheckGrid checked={checked} onToggle={toggle} />
					{task.status === "awaiting-plan-approval" && <p className="text-micro text-amber-600">{t("fleet.taskRoster.invalidatesPlan")}</p>}
					{error && <p className="text-micro text-red-500">{error}</p>}
					<div className="flex items-center gap-2">
						<button type="button" disabled={busy || checked.size === 0} className={cn("rounded-lg bg-primary px-3 py-1 text-micro text-primary-foreground disabled:opacity-50")} onClick={() => void save([...checked])} title={checked.size === 0 ? t("fleet.taskRoster.emptyHint") : undefined}>
							{t("fleet.taskRoster.save")}
						</button>
						<button type="button" disabled={busy} className="flex items-center gap-1 rounded-lg border border-border px-3 py-1 text-micro hover:bg-muted/60" onClick={() => void save(null)}>
							<RotateCcw className="size-3" aria-hidden="true" />
							{t("fleet.taskRoster.resetFull")}
						</button>
						<button type="button" disabled={busy} className="rounded-lg px-3 py-1 text-micro text-muted-foreground hover:bg-muted/60" onClick={() => setEditing(false)}>
							{t("fleet.taskRoster.cancel")}
						</button>
						{checked.size === 0 && <span className="text-micro text-muted-foreground/60">{t("fleet.taskRoster.emptyHint")}</span>}
					</div>
				</div>
			)}
		</div>
	);
}
