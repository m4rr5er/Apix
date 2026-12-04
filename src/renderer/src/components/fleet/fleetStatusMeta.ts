import type { FleetSubtaskStatus, FleetTaskStatus } from "../../../../shared/types/fleet";
import { t } from "../../i18n";

/** 任务/子任务状态的展示元数据（label + 颜色类 + 状态色条），全 fleet UI 统一口径。 */
export function taskStatusMeta(status: FleetTaskStatus): { label: string; className: string; accent: string; pulse?: boolean } {
	switch (status) {
		case "intake":
		case "clarify":
			return { label: t("fleet.status.clarify"), className: "text-sky-500", accent: "bg-sky-500" };
		case "plan":
		case "awaiting-plan-approval":
			return { label: t("fleet.status.awaitingPlan"), className: "text-amber-500", accent: "bg-amber-500", pulse: true };
		case "dispatch":
		case "monitor":
			return { label: t("fleet.status.running"), className: "text-emerald-500", accent: "bg-emerald-500" };
		case "review":
			return { label: t("fleet.status.review"), className: "text-violet-400", accent: "bg-violet-500" };
		case "awaiting-deliverable-approval":
			return { label: t("fleet.status.awaitingDeliver"), className: "text-amber-500", accent: "bg-amber-500", pulse: true };
		case "done":
			return { label: t("fleet.status.done"), className: "text-emerald-500", accent: "bg-emerald-600" };
		case "failed":
			return { label: t("fleet.status.failed"), className: "text-red-500", accent: "bg-red-500" };
		case "paused":
			return { label: t("fleet.status.paused"), className: "text-muted-foreground/70", accent: "bg-muted-foreground/30" };
		case "canceled":
			return { label: t("fleet.status.canceled"), className: "text-muted-foreground/70", accent: "bg-muted-foreground/30" };
	}
}

export function subtaskStatusMeta(status: FleetSubtaskStatus): { label: string; icon: "queued" | "blocked" | "running" | "done" | "rework" | "failed" | "skipped" | "consulting" } {
	switch (status) {
		case "queued":
			return { label: t("fleet.subtask.queued"), icon: "queued" };
		case "blocked":
			return { label: t("fleet.subtask.blocked"), icon: "blocked" };
		case "running":
			return { label: t("fleet.subtask.running"), icon: "running" };
		case "done":
			return { label: t("fleet.subtask.done"), icon: "done" };
		case "rework":
			return { label: t("fleet.subtask.rework"), icon: "rework" };
		case "failed":
			return { label: t("fleet.subtask.failed"), icon: "failed" };
		case "skipped":
			return { label: t("fleet.subtask.skipped"), icon: "skipped" };
		case "consulting":
			return { label: t("fleet.subtask.consulting"), icon: "consulting" };
	}
}

/** 状态语义图标（Linear 式：图标替代色块）。spin=true 表示旋转动画（仅运行中，动效携带状态信息）。 */
export function taskStatusIcon(status: FleetTaskStatus): { icon: "clarify" | "awaiting" | "running" | "review" | "done" | "failed" | "paused" | "canceled"; spin?: boolean } {
	switch (status) {
		case "intake":
		case "clarify":
			return { icon: "clarify" };
		case "plan":
		case "awaiting-plan-approval":
		case "awaiting-deliverable-approval":
			return { icon: "awaiting" };
		case "dispatch":
		case "monitor":
			return { icon: "running", spin: true };
		case "review":
			return { icon: "review" };
		case "done":
			return { icon: "done" };
		case "failed":
			return { icon: "failed" };
		case "paused":
			return { icon: "paused" };
		case "canceled":
			return { icon: "canceled" };
	}
}
