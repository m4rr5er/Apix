import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
export interface ExitActivity {
	rooms: string[];
	normal: string[];
	turns: string[];
	unknown: boolean;
}
export const exitApi = {
	inspect: () => invoke<ExitActivity>("app_exit_inspect"),
	finish: (approved: ExitActivity) => invoke<boolean>("app_exit_finish", { approved }),
	background: () => invoke<void>("app_exit_background"),
	listen: (receive: () => void) => listen("apix://quit-requested", receive),
};
import type { BoardPlan, Plan, PlanAction } from "./policy";

export type ProjectBaseline = { root: string; head: string; dirty: boolean };
export const workApi = {
	baseline: (projectId: string) => invoke<ProjectBaseline>("company_project_baseline", { projectId }),
	list: (roomId: string) => invoke<BoardPlan[]>("company_plans", { roomId }),
	revise: (roomId: string, rev: number, plan: Plan) => invoke<void>("company_plan_revise", { roomId, rev, plan }),
	start: (roomId: string, plan: Plan) => invoke<void>("company_plan_start", { roomId, plan }),
	reassign: (roomId: string, item: BoardPlan, turnId: string, owner: string) =>
		invoke<void>("company_plan_reassign", { roomId, id: item.plan.id, rev: item.rev, turnId, owner }),
	control: (roomId: string, item: BoardPlan, action: PlanAction) =>
		invoke<void>("company_plan_control", { roomId, id: item.plan.id, rev: item.rev, action }),
	notes: (roomId: string, employeeId: string, projectId: string, edit?: [string, boolean]) =>
		invoke<string[]>("company_project_notes", { roomId, employeeId, projectId, edit }),
};
