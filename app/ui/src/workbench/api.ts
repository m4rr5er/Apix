import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
export interface ExitActivity {
	stages?: Record<string,string>;
	operations?: string[];
	approvals?: string[];
	queued?: number;
	help?: number;
	handoffs?: number;
	rooms: string[];
	normal: string[];
	turns: string[];
	unknown: boolean;
}
export type InterruptedChat = { ids:string[]; accepted:number };
export const exitApi = {
	onInterruption: (refresh:()=>void) => listen("apix://chat-interrupted",refresh),
	interruptions: (sessionId:string,expected:string[]|null=null) => invoke<InterruptedChat>("chat_interruptions",{sessionId,expected}),
	inspect: () => invoke<ExitActivity>("app_exit_inspect"),
	finish: (approved: ExitActivity) => invoke<boolean>("app_exit_finish", { approved }),
	background: () => invoke<void>("app_exit_background"),
	listen: (receive: () => void) => listen("apix://quit-requested", receive),
};
import type { BoardPlan, Plan, PlanAction } from "./policy";

export type LeadBrief = { understanding: string; questions: string[]; scope: string; plan: Plan | null };
export type ProjectBaseline = { root: string; head: string; dirty: boolean };
export type ActionRecord = {
	reference: string;
	status: "end" | "failed" | "unknown";
	name: string;
	started: number;
	decision: string | null;
};
export type ActionReview = { reference: string; decision: string; evidence: string };
export type RecoveryPreview = { manifest: string; model: string; rev: number; checkpoint: number };
export type Evidence = {
	actions: ActionRecord[];
	recovery: RecoveryPreview | null;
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
export type DeviceTarget = {turnId:string;employeeId:string;node:number;kind:'main'|'quick';title:string;goal:string;revision:number;scope:string};
export type DirectoryHold = {
 queue?:DeviceTarget[];
	device?: string | null;
	actions: ActionRecord[];
	hire: string | null;
	turnId: string;
	employeeId: string;
	missing: number;
	unknown: boolean;
	updated: number;
};
export type DirectoryStatus = { blocked: boolean; holds: DirectoryHold[] };
import type { KnowledgeBoard, KnowledgeEdit } from "./policy";
export type SceneVersion = { id: string; kind: string; created: number; parent: string | null; digest: string; tasks: number };
export type SceneBoard = {
	versions: SceneVersion[];
	copies: { id: string; turn: string | null; origin: string; result: string | null; phase: string; path: string }[];
	pending: string | null;
};
export type ScenePreview = {
	token: string;
	changes: { file: string; before: string; after: string; base: string | null; conflict: boolean }[];
};
export type SceneWrite =
	| { action: "save" }
	| { action: "fork" | "capture"; id: string }
	| { action: "apply"; id: string; merge: boolean; token: string; choices: Record<string, "current" | "incoming"> }
	| { action: "recover"; id: string; undo: boolean };
export type AssigneeSuggestion = { employee: string; matched: number; queued: number; running: boolean };
import type { UsageReport } from "./usagePolicy";
export const workApi = {
	usage: (roomId: string, plan: string | null) => invoke<UsageReport>("company_usage", { roomId, plan }),
	usageLimit: (roomId: string, expected: number, tokens: number) => invoke<void>("company_usage_limit", { roomId, expected, tokens }),
	observeUsage(roomId: string, reload: () => void) {
		let closed = false, timer = 0;
		const stop = listen<string>("company://usage", ({ payload }) => {
			if (closed || payload !== roomId || timer) return;
			timer = window.setTimeout(() => { timer = 0; reload(); }, 150);
		});
		return () => {
			closed = true;
			window.clearTimeout(timer);
			void stop.then(unlisten => unlisten()).catch(() => undefined);
		};
	},
	suggestAssignees: (roomId: string, query: string, exclude: string[]) => invoke<AssigneeSuggestion[]>("company_suggest_assignees", { roomId, query, exclude }),
	qualityRework: (roomId: string, item: BoardPlan, node: number, turnId: string, title: string) =>
		invoke<void>("company_quality_rework", { roomId, id: item.plan.id, rev: item.rev, node, turnId, title }),
	scenes: (roomId: string) => invoke<SceneBoard>("company_scene", { roomId, request: { action: "list" } }),
	scenePreview: (roomId: string, id: string, merge: boolean) => invoke<ScenePreview>("company_scene", { roomId, request: { action: "preview", id, merge } }),
	sceneWrite: (roomId: string, request: SceneWrite) => invoke<unknown>("company_scene", { roomId, request }),
	knowledge: (roomId: string, projectId: string, edit?: KnowledgeEdit) => invoke<KnowledgeBoard>("company_knowledge", { roomId, projectId, edit: edit ?? null }),
	directoryStatus: (roomId: string) => invoke<DirectoryStatus>("company_directory_status", { roomId }),
	reviewDirectory: (roomId: string, turnId: string, evidence: string, actions: ActionReview[], transfer: string | null = null) =>
		invoke<void>("company_directory_review", { roomId, turnId, evidence, actions, transfer }),
	rebuild: (roomId: string, turnId: string, preview: RecoveryPreview, nextStep: string) =>
		invoke<void>("company_text_rebuild", { roomId, turnId, rev: preview.rev, manifest: preview.manifest, nextStep }),
	versions: (roomId: string) => invoke<FileVersion[]>("company_file_version", { roomId, request: { action: "list" } }),
	inspectFile: (roomId: string, file: string) => invoke<{ digest: string }>("company_file_version", { roomId, request: { action: "inspect", file } }),
	saveFile: (roomId: string, file: string, digest: string) => invoke<{ id: string }>("company_file_version", { roomId, request: { action: "save", file, digest } }),
	previewFile: (roomId: string, id: string) => invoke<RestorePreview>("company_file_version", { roomId, request: { action: "preview", id } }),
	restoreFile: (roomId: string, id: string, digest: string, parts: number[] | null) =>
		invoke<{ id: string; before: string }>("company_file_version", { roomId, request: { action: "restore", id, digest, parts } }),
	decideHelp:(roomId:string,request:string,approve:boolean)=>invoke<void>("company_help_decide",{roomId,request,approve}),
 discardProposal: (roomId:string,scope:string)=>invoke<void>("company_proposal_discard",{roomId,scope}),
 lead: (roomId: string, goal: string, model: string) => invoke<LeadBrief>("company_lead_preview", { roomId, goal, model }),
	preview: (roomId: string, plan: Plan, planner: string) => invoke<Plan>("company_plan_preview", { roomId, plan, planner }),
	evidence: (roomId: string, turnId: string) => invoke<Evidence>("company_attempt_evidence", { roomId, turnId }),
	baseline: (projectId: string) => invoke<ProjectBaseline>("company_project_baseline", { projectId }),
	list: (roomId: string) => invoke<BoardPlan[]>("company_plans", { roomId }),
	revise: (roomId: string, rev: number, plan: Plan, interrupt = false,leadScope?:string) => invoke<void>("company_plan_revise", { roomId, rev, plan, interrupt,leadScope }),
	start: (roomId: string, plan: Plan, leadScope?: string) => invoke<void>("company_plan_start", { roomId, plan, leadScope: leadScope ?? null }),
	reassign: (roomId: string, item: BoardPlan, turnId: string, owner: string) =>
		invoke<void>("company_plan_reassign", { roomId, id: item.plan.id, rev: item.rev, turnId, owner }),
	control: (roomId: string, item: BoardPlan, action: PlanAction, evidence?: string) =>
		invoke<void>("company_plan_control", { roomId, id: item.plan.id, rev: item.rev, action, evidence: evidence ?? null,digest:item.delivery?.digest??null }),
	notes: (roomId: string, employeeId: string, projectId: string, edit?: [string, boolean]) =>
		invoke<string[]>("company_project_notes", { roomId, employeeId, projectId, edit }),
};
