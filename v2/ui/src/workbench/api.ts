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
export type Evidence = {
	latest: { seq: number; rev: number; phase: string; progress: string } | null;
	started: number;
	completed: number;
	failed: number;
};
export type FileVersion = { id: string; file: string; digest: string; kind: "manual" | "protection" | "restored"; created: number };
export type RestorePreview = {
	current: string;
	target: string;
	digest: string;
	changes: { start: number; end: number; from: number; to: number }[];
};
export type DirectoryHold = { turnId: string; employeeId: string; missing: number; unknown: boolean; updated: number };
export type DirectoryStatus = { blocked: boolean; holds: DirectoryHold[] };
export const workApi = {
	directoryStatus: (roomId: string) => invoke<DirectoryStatus>("company_directory_status", { roomId }),
	reviewDirectory: (roomId: string, turnId: string, evidence: string) =>
		invoke<void>("company_directory_review", { roomId, turnId, evidence }),
	versions: (roomId: string) => invoke<FileVersion[]>("company_file_version", { roomId, request: { action: "list" } }),
	inspectFile: (roomId: string, file: string) =>
		invoke<{ digest: string }>("company_file_version", { roomId, request: { action: "inspect", file } }),
	saveFile: (roomId: string, file: string, digest: string) =>
		invoke<{ id: string }>("company_file_version", { roomId, request: { action: "save", file, digest } }),
	previewFile: (roomId: string, id: string) =>
		invoke<RestorePreview>("company_file_version", { roomId, request: { action: "preview", id } }),
	restoreFile: (roomId: string, id: string, digest: string, parts: number[] | null) =>
		invoke<{ id: string; before: string }>("company_file_version", { roomId, request: { action: "restore", id, digest, parts } }),
	preview: (roomId: string, plan: Plan, planner: string) => invoke<Plan>("company_plan_preview", { roomId, plan, planner }),
	evidence: (roomId: string, turnId: string) => invoke<Evidence>("company_attempt_evidence", { roomId, turnId }),
	baseline: (projectId: string) => invoke<ProjectBaseline>("company_project_baseline", { projectId }),
	list: (roomId: string) => invoke<BoardPlan[]>("company_plans", { roomId }),
	revise: (roomId: string, rev: number, plan: Plan, interrupt = false) =>
		invoke<void>("company_plan_revise", { roomId, rev, plan, interrupt }),
	start: (roomId: string, plan: Plan) => invoke<void>("company_plan_start", { roomId, plan }),
	reassign: (roomId: string, item: BoardPlan, turnId: string, owner: string) =>
		invoke<void>("company_plan_reassign", { roomId, id: item.plan.id, rev: item.rev, turnId, owner }),
	control: (roomId: string, item: BoardPlan, action: PlanAction, evidence?: string) =>
		invoke<void>("company_plan_control", { roomId, id: item.plan.id, rev: item.rev, action, evidence: evidence ?? null }),
	notes: (roomId: string, employeeId: string, projectId: string, edit?: [string, boolean]) =>
		invoke<string[]>("company_project_notes", { roomId, employeeId, projectId, edit }),
};
