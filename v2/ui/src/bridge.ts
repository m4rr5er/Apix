// bridge — typed Tauri IPC layer, mirroring v1's desktopApi shape to lower porting friction.
// Every command round-trips through here; components never import @tauri-apps/api directly.

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

// ---- shared types (mirror of Rust serde shapes) ----

export interface Project {
  id: string;
  name: string;
  path: string;
  pinned: boolean;
  archived: boolean;
  lastOpenedAt: number;
  sortOrder: number;
}

export interface ScannedSession {
  id: string;
  path: string;
  cwd: string;
  created_ms: number;
  modified_ms: number;
  size_bytes: number;
  first_user_text?: string;
  has_header: boolean;
  fleet_internal?: boolean;
  custom_title?: string;
  /// born-as-draft marker: survives identity adoption (path fills in at spawn)
  /// and clears only on first send — draftness is a lifecycle fact, not a path fact.
  virgin?: boolean;
}

export interface FileEntry {
  name: string;
  path: string;
  is_dir: boolean;
  size_bytes: number;
  modified_ms: number;
}

export interface UsageDay {
  day: string;
  input: number;
  output: number;
  cost: number;
  turns: number;
}

export interface UsageModelRow {
  provider: string;
  model: string;
  input: number;
  output: number;
  cost: number;
  turns: number;
}

export interface UsageReport {
  days: UsageDay[];
  models: UsageModelRow[];
  totals: { input: number; output: number; cacheRead: number; cacheWrite: number; cost: number; turns: number };
  sessionsScanned: number;
  windowDays: number;
}

export interface ArsenalSkill {
  dirName: string;
  name: string;
  description: string;
  whenToUse: string;
  path: string;
  enabled: boolean;
  sizeBytes: number;
  builtin?: boolean;
}

export interface ArsenalPrompt {
  name: string;
  path: string;
  sizeBytes: number;
}

export interface ArsenalScan {
  skills: ArsenalSkill[];
  prompts: ArsenalPrompt[];
  packages: string[];
}

export interface GitStatusEntry {
  path: string;
  group: "staged" | "workingTree" | "untracked" | "conflicted";
  xy: string;
  originalPath?: string;
}

export interface GitCommitEntry {
  hash: string;
  shortHash: string;
  author: string;
  email: string;
  timestamp: number;
  subject: string;
  parents: string[];
}

export interface FleetModelRef {
  provider: string;
  modelId: string;
  thinkingLevel?: string;
}

export interface FleetDecision {
  id: string;
  taskId: string;
  subtaskId?: string | null;
  kind: string;
  question: string;
  detail?: string | null;
  status: "pending" | "resolved";
  answer?: string | null;
  createdAt: number;
  resolvedAt?: number | null;
}

export interface FleetArtifact {
  id?: string;
  taskId?: string;
  subtaskId?: string;
  path: string;
  kind?: string;
  createdAt?: number;
}

export interface FleetModelsConfig {
  defaultChain: FleetModelRef[];
  agents: Record<string, FleetModelRef[]>;
  productDefaultChain?: FleetModelRef[];
}

export interface FleetTask {
  id: string;
  projectId: string;
  title: string;
  intakeText: string;
  status: string;
  clarifyLog?: unknown;
  plan?: unknown;
  understanding?: unknown;
  workspaceDir?: string;
  rejectReason?: string;
  /// Team constraint: restricted expert role ids — the team's fingerprint for
  /// sidebar grouping; absent/empty means every expert was available.
  agentIds?: string[];
  budget?: { maxTokens?: number; maxCostUsd?: number; concurrencyCap?: number };
  createdAt: number;
  updatedAt: number;
}

export interface FleetSubtask {
  id: string;
  taskId: string;
  nodeId: string;
  seq: number;
  kind: "agent" | "check";
  role: string;
  agentEntityId?: string;
  title: string;
  brief: string;
  deps: string[];
  status: "queued" | "blocked" | "running" | "done" | "rework" | "failed" | "skipped" | "consulting";
  sessionId?: string;
  sessionFile?: string;
  baseSha?: string;
  startedAt?: number;
  resultSummary?: string;
  retryCount: number;
  reworkCount: number;
  createdAt: number;
  updatedAt: number;
}

export interface FleetEvent {
  id: number;
  taskId: string;
  type: string;
  payload: Record<string, unknown>;
  ts: number;
}

export type HistoryEntry =
  | { kind: "message"; role: string; text: string; entry_id?: string; timestamp?: string; provider?: string; model?: string; level?: string; duration_ms?: number }
  | { kind: "aborted" }
  | { kind: "thinking"; text: string; duration_ms?: number }
  | {
      kind: "tool";
      id: string;
      name: string;
      summary: string;
      args?: Record<string, unknown>;
      result_text?: string;
      is_error: boolean;
      duration_ms?: number;
    };

export interface PiHostEvent {
  sessionId?: string;
  payload?: { type: string; [k: string]: unknown };
  type?: string;
  clean?: boolean;
  level?: string;
  message?: string;
}

// ---- model provider contracts (docs/providers-ipc-contract.md) ----
// These mirror pi's models.json shape. Index signatures are deliberate: pi-owned
// unknown fields must round-trip verbatim instead of being narrowed away.

export type ThinkingLevelMap = Partial<Record<"off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max", string | null>>;

export interface ModelCostTier {
  inputTokensAbove: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

export interface ModelCost {
  input?: number;
  output?: number;
  cacheRead?: number;
  cacheWrite?: number;
  tiers?: ModelCostTier[];
}

export interface ProviderCompat {
  supportsDeveloperRole?: boolean;
  supportsReasoningEffort?: boolean;
  requiresReasoningContentOnAssistantMessages?: boolean;
  supportsStrictMode?: boolean;
  [key: string]: unknown;
}

export interface ModelItem {
  id: string;
  name?: string;
  reasoning?: boolean;
  thinkingLevelMap?: ThinkingLevelMap;
  input?: string[];
  contextWindow?: number;
  maxTokens?: number;
  cost?: ModelCost;
  [key: string]: unknown;
}

export interface FetchedModel {
  id: string;
  name?: string;
  contextWindow?: number;
  maxTokens?: number;
  reasoning?: boolean;
  images?: boolean;
  /** Qoder enterprise billing multiplier (倍率) — from the extension cache, not pi's table */
  priceFactor?: number;
  // The contract guarantees the fields above. Newer pi listings may also carry
  // these richer capability fields; the editor consumes them when present.
  input?: string[];
  thinkingLevelMap?: ThinkingLevelMap;
  /** pi --list-models rows carry their source provider as an extra column. */
  provider?: string;
}

export interface ProviderConfig {
  baseUrl?: string;
  api?: string;
  apiKey?: string;
  userAgent?: string;
  compat?: ProviderCompat;
  models: ModelItem[];
  modelOverrides?: Record<string, Record<string, unknown>>;
  headers?: unknown;
  [key: string]: unknown;
}

export interface ModelsFile {
  providers: Record<string, ProviderConfig>;
}

export interface ProviderInfo {
  name: string;
  baseUrl?: string;
  api?: string;
  /** Not part of the documented list output, but accepted when the backend chooses
      to expose it; the editor treats keys as write-only otherwise. */
  apiKey?: string;
  /** Canonical v2 provider UA field (the contract's provider_save input shape). */
  userAgent?: string;
  hasKey: boolean;
  compat?: ProviderCompat;
  models: ModelItem[];
  modelOverrides?: Record<string, Record<string, unknown>>;
  /** Legacy pi files may carry headers; preserve them if the snapshot includes them. */
  headers?: unknown;
  [key: string]: unknown;
}

export interface QoderStatus {
  configured: boolean;
  models: FetchedModel[];
}

export interface SessionModelState {
  model?: { provider: string; id: string };
  thinkingLevel?: string;
  levels?: string[];
}

interface SessionRuntimeState extends SessionModelState {
  piSessionId?: string;
  sessionFile?: string;
  isStreaming?: boolean;
  isIdle?: boolean;
  isCompacting?: boolean;
}

export interface ProvidersSnapshot {
  providers: ProviderInfo[];
  qoder: QoderStatus;
}

export interface ProviderSaveInput {
  originalName?: string | null;
  name: string;
  baseUrl?: string;
  api?: string;
  apiKey?: string;
  userAgent?: string;
  compat?: ProviderCompat;
  models: ModelItem[];
  modelOverrides?: Record<string, Record<string, unknown>>;
  [key: string]: unknown;
}

export interface ProviderFetchModelsInput {
  baseUrl: string;
  apiKey?: string;
  api?: string;
}

export interface QoderSetupResult {
  ok: boolean;
  models: FetchedModel[];
  error?: string;
}

// ---- commands ----

export interface AppSettings {
  theme: string;
  accent: string;
  send_shortcut: string;
  boundary_constraint: boolean;
  agent_idle_timeout_secs: number;
  migration_version: number;
  default_workspace_id: string;
  font_scale: string;
  close_behavior: string;
  autostart: boolean;
  language: string;
  /** 「数字员工」模式开关（默认 true）。false 时侧栏回到旧的「智能体 / 多智能体任务」。 */
  company_mode_enabled?: boolean;
  /** PiDeck-side UI preference (`provider/modelId` entries), never written into
      pi-owned files. v2 settings keys use snake_case. */
  hidden_models?: string[];
  /** Multi-agent guardrails (camelCase inside, matching the Rust struct). */
  fleet?: {
    concurrencyDefault?: number;
    maxConcurrentTasks?: number;
    workerSecurityLevel?: string;
    autoDenyWorkerApprovals?: boolean;
    requireDeliverableApproval?: boolean;
    maxReworkRounds?: number;
    workerApprovalMode?: string;
    leaderPersona?: string;
  };
}

export interface AgentProfile {
  id: string;
  name: string;
  description?: string;
  icon?: string;
  systemPrompt: string;
  category?: string;
  usageCount?: string;
  updatedAt?: string;
}

export const bridge = {
  settingsGet: () => invoke<AppSettings>("settings_get"),
  settingsSet: (settings: AppSettings) => invoke<void>("settings_set", { settings }),

  providersList: () => invoke<ProvidersSnapshot>("providers_list"),
  providerSave: (input: ProviderSaveInput) => invoke<void>("provider_save", { input }),
  providerDelete: (name: string) => invoke<void>("provider_delete", { name }),
  providerFetchModels: (input: ProviderFetchModelsInput) =>
    invoke<FetchedModel[]>("provider_fetch_models", {
      baseUrl: input.baseUrl,
      apiKey: input.apiKey ?? null,
      api: input.api ?? null,
    }),
  qoderSetup: (pat: string) => invoke<QoderSetupResult>("qoder_setup", { pat }),
  qoderStatus: (refresh?: boolean) => invoke<QoderStatus>("qoder_status", { refresh: refresh ?? false }),

  projectsList: () => invoke<Project[]>("projects_list"),
  projectsAdd: (path: string, name?: string) => invoke<Project>("projects_add", { path, name }),
  pickFolder: () => invoke<string | null>("pick_folder"),
  projectsRemove: (id: string) => invoke<boolean>("projects_remove", { id }),
  projectsSetArchived: (id: string, archived: boolean) => invoke<void>("projects_set_archived", { id, archived }),
  projectsRename: (id: string, name: string) => invoke<void>("projects_rename", { id, name }),
  projectsSetPinned: (id: string, pinned: boolean) => invoke<void>("projects_set_pinned", { id, pinned }),

  sessionsScan: (root?: string) => invoke<ScannedSession[]>("sessions_scan", { root }),
  sessionsRename: (sessionId: string, title: string) => invoke<void>("sessions_rename", { sessionId, title }),
  sessionsDelete: (path: string, sessionId: string) => invoke<void>("sessions_delete", { path, sessionId }),
  sessionsArchive: (path: string) => invoke<string>("sessions_archive", { path }),
  sessionsListArchived: () => invoke<ScannedSession[]>("sessions_list_archived"),
  sessionsRestoreArchived: (path: string) => invoke<string>("sessions_restore_archived", { path }),
  sessionsSearch: (root: string | null, query: string) =>
    invoke<{ id: string; path: string; snippet: string; matches: number }[]>("sessions_search", { root, query }),
    sessionsReadToolImage: (path: string, toolCallId: string) => invoke<{ data: string; mimeType: string } | null>("sessions_read_tool_image", { path, toolCallId }),
  pasteFileWrite: (content: string) => invoke<{ path: string; bytes: number }>("paste_file_write", { content }),
  pasteFileRead: (path: string) => invoke<string>("paste_file_read", { path }),
  pasteFileDelete: (path: string) => invoke<void>("paste_file_delete", { path }),
sessionsReadHistory: (path: string, max?: number) =>
    invoke<HistoryEntry[]>("sessions_read_history", { path, max }),

  fleetListTasks: (projectId: string) => invoke<FleetTask[]>("fleet_list_tasks", { projectId }),
  fleetGetTask: (taskId: string) => invoke<FleetTask | null>("fleet_get_task", { taskId }),
  fleetCreateTask: async (projectId: string, title: string, intakeText: string, agentIds?: string[]) => {
    const task = await invoke<FleetTask>("fleet_create_task", { projectId, title, intakeText: intakeText, agentIds: agentIds ?? null });
    notifyFleetChanged();
    return task;
  },
  sessionsScanOne: (path: string) => invoke<ScannedSession | null>("sessions_scan_one", { path }),
  fleetListArtifacts: (taskId: string) => invoke<FleetArtifact[]>("fleet_list_artifacts", { taskId }),
  fleetSetNodeModel: (taskId: string, nodeId: string, model: string | null) =>
    invoke<unknown>("fleet_set_node_model", { taskId, nodeId, model }),
  fleetListDecisions: (taskId: string) => invoke<FleetDecision[]>("fleet_list_decisions", { taskId }),
  fleetAnswerDecision: (decisionId: string, answer: string) => invoke<void>("fleet_answer_decision", { decisionId, answer }),
  fleetPendingDecisions: () => invoke<number>("fleet_pending_decisions"),
  fleetPendingDecisionTasks: () => invoke<string[]>("fleet_pending_decision_tasks"),
  fleetEventsPaged: (taskId: string, afterId?: number, limit?: number) =>
    invoke<FleetEvent[]>("fleet_list_events_paged", { taskId, afterId: afterId ?? null, limit: limit ?? 600 }),
  fleetArchiveTask: async (taskId: string, archived: boolean) => {
    await invoke<void>("fleet_archive_task", { taskId, archived });
    notifyFleetChanged();
  },
  fleetRetrySubtask: async (taskId: string, subtaskId: string) => {
    await invoke<void>("fleet_retry_subtask", { taskId, subtaskId });
    notifyFleetChanged();
  },
  fleetBudget: (taskId: string) =>
    invoke<{ tokensIn: number; tokensOut: number; budget?: { maxTokens?: number; maxCostUsd?: number } }>("fleet_budget", { taskId }),
  fleetWorkspaceDiff: (taskId: string) =>
    invoke<{ base: string; stat: string; files: string[]; patch: string }>("fleet_workspace_diff", { taskId }),
  fleetApplyToProject: (taskId: string, dryRun: boolean) =>
    invoke<{ applied: string[]; conflicts: string[]; missing: string[]; dryRun: boolean }>("fleet_apply_to_project", { taskId, dryRun }),
  fleetCloneTask: async (taskId: string) => {
    const task = await invoke<FleetTask>("fleet_clone_task", { taskId });
    notifyFleetChanged();
    return task;
  },
  fleetDeleteTask: async (taskId: string) => {
    await invoke<void>("fleet_delete_task", { taskId });
    notifyFleetChanged();
  },
  fleetDeliver: (taskId: string) => invoke<FleetTask>("fleet_deliver", { taskId }),
  fleetModelsGet: () => invoke<FleetModelsConfig>("fleet_models_get"),
  fleetModelsSave: (agentId: string, chain: FleetModelRef[], setDefault?: boolean, agentName?: string) =>
    invoke<FleetModelsConfig>("fleet_models_save", { agentId, agentName: agentName ?? null, chain, setDefault: setDefault ?? false }),
  fleetListSubtasks: (taskId: string) => invoke<FleetSubtask[]>("fleet_list_subtasks", { taskId }),
  fleetStepClarify: async (taskId: string) => {
    const out = await invoke<string>("fleet_step_clarify", { taskId });
    notifyFleetChanged();
    return out;
  },
  fleetAnswerClarify: async (taskId: string, text: string) => {
    await invoke<void>("fleet_answer_clarify", { taskId, text });
    notifyFleetChanged();
  },
  fleetApprovePlan: async (taskId: string) => {
    const task = await invoke<FleetTask>("fleet_approve_plan", { taskId });
    notifyFleetChanged();
    return task;
  },
  fleetRejectPlan: async (taskId: string, reason: string) => {
    const task = await invoke<FleetTask>("fleet_reject_plan", { taskId, reason });
    notifyFleetChanged();
    return task;
  },
  fleetSkipSubtask: async (taskId: string, subtaskId: string) => {
    await invoke<void>("fleet_skip_subtask", { taskId, subtaskId });
    notifyFleetChanged();
  },
  gitIsRepo: (cwd: string) => invoke<boolean>("git_is_repo", { cwd }),
  gitBranches: (cwd: string) => invoke<{ current: string; local: string[]; remote: string[] }>("git_branches", { cwd }),
  gitStatus: (cwd: string) => invoke<GitStatusEntry[]>("git_status", { cwd }),
  gitLog: (cwd: string, maxEntries?: number) => invoke<GitCommitEntry[]>("git_log", { cwd, maxEntries }),
  gitDiffFile: (cwd: string, group: string, filePath: string) => invoke<string>("git_diff_file", { cwd, group, filePath }),
  gitStage: (cwd: string, paths: string[]) => invoke<void>("git_stage", { cwd, paths }),
  gitUnstage: (cwd: string, paths: string[]) => invoke<void>("git_unstage", { cwd, paths }),
  gitCommit: (cwd: string, message: string) => invoke<void>("git_commit", { cwd, message }),
  gitCheckout: (cwd: string, branch: string) => invoke<void>("git_checkout", { cwd, branch }),
  gitCreateBranch: (cwd: string, name: string) => invoke<void>("git_create_branch", { cwd, name }),
  arsenalScan: () => invoke<ArsenalScan>("arsenal_scan"),
  usageScan: (windowDays?: number, force?: boolean) => invoke<UsageReport>("usage_scan", { windowDays: windowDays ?? null, force: force ?? null }),
  fleetListEvents: (taskId: string) => invoke<FleetEvent[]>("fleet_list_events", { taskId }),
  fleetCancelTask: async (taskId: string) => {
    const task = await invoke<FleetTask>("fleet_cancel_task", { taskId });
    notifyFleetChanged();
    return task;
  },
  fleetPauseTask: async (taskId: string) => {
    const task = await invoke<FleetTask>("fleet_pause_task", { taskId });
    notifyFleetChanged();
    return task;
  },
  fleetResumeTask: async (taskId: string) => {
    const task = await invoke<FleetTask>("fleet_resume_task", { taskId });
    notifyFleetChanged();
    return task;
  },
  fleetListAgents: () => invoke<{ role: string; name: string }[]>("fleet_list_agents"),

  piSpawnSession: (sessionId: string, cwd: string, sessionFile?: string, model?: string, systemPrompt?: string, thinkingLevel?: string) =>
    invoke<SessionRuntimeState>("pi_spawn_session", { sessionId, cwd, sessionFile, model: model ?? null, systemPrompt: systemPrompt ?? null, thinkingLevel: thinkingLevel ?? null }),
  agentProfilesList: () =>
    invoke<{ agents: AgentProfile[] }>("agent_profiles_list"),
  securityGetLevel: () =>
    invoke<{ level: string; levels: { id: string; name: string; description: string }[] }>("security_get_level"),
  securitySetLevel: (level: string) =>
    invoke<void>("security_set_level", { level }),
  piSetModel: (sessionId: string, model: string, thinkingLevel?: string) =>
    invoke<SessionModelState>("pi_set_model", { sessionId, model, thinkingLevel: thinkingLevel ?? null }),
  piGetState: (sessionId: string) => invoke<SessionRuntimeState>("pi_get_state", { sessionId }),
  /// Identity adoption — see pi_rekey_session on the Rust side. Host retires
  /// the draft's provisional key in favor of pi's file uuid.
  piRekeySession: (oldId: string, newId: string) =>
    invoke<{ sessionId: string }>("pi_rekey_session", { oldId, newId }),
  piEnhance: (text: string, model?: string) =>
    invoke<{ text?: string; error?: string }>("pi_enhance", { text, model: model ?? null }),
  piExportHtml: (sessionId: string) => invoke<{ path: string }>("pi_export_html", { sessionId }),
  piImportScan: (source: string, projectPath: string) =>
    invoke<{ summaries: { sessionId: string; title: string; messageCount: number; status: string; sourcePath: string; updatedAt: number }[] }>("pi_import_scan", { source, projectPath }),
  piImportRun: (source: string, projectPath: string, sourcePaths: string[]) =>
    invoke<{ report: { imported: number; failed: number; results: { success: boolean; error?: string }[] } }>("pi_import_run", { source, projectPath, sourcePaths }),
  piNavigateTree: (sessionId: string, entryId: string) =>
    invoke<{ cancelled: boolean }>("pi_navigate_tree", { sessionId, entryId }),
  piForkSession: (sessionId: string, entryId: string) =>
    invoke<{ forkedSessionId: string; path: string; text: string }>("pi_fork_session", { sessionId, entryId }),
  piResolveUserEntry: (sessionId: string, text: string) =>
    invoke<{ id: string; parentId: string | null }>("pi_resolve_user_entry", { sessionId, text }),
  piGetStats: (sessionId: string) =>
    invoke<{ stats: { tokens?: { input: number; output: number; cacheRead: number; total: number }; cost?: number; userMessages?: number; assistantMessages?: number } | null }>("pi_get_stats", { sessionId }),
  filesList: (path: string) => invoke<FileEntry[]>("files_list", { path }),
  filesRead: (path: string) => invoke<string>("files_read", { path }),
  revealPath: (path: string) => invoke<void>("reveal_path", { path }),
  thinkingDurationsWrite: (sessionPath: string, entries: [string, number][]) =>
    invoke<void>("thinking_durations_write", { sessionPath, entries }),
  debugAppendUiLog: (sessionId: string, lines: string[]) =>
    invoke<void>("debug_append_ui_log", { sessionId, lines }),
  openPath: (path: string) => invoke<void>("open_path", { path }),
  filesWrite: (path: string, content: string) => invoke<void>("files_write", { path, content }),
  filesSearch: (root: string, query: string) => invoke<FileEntry[]>("files_search", { root, query }),
  filesMentionIndex: (root: string) => invoke<string[]>("files_mention_index", { root }),
  piPrompt: (sessionId: string, message: string, images?: { data: string; mimeType: string }[]) =>
    invoke<{ status?: string }>("pi_prompt", { sessionId, message, images: images ?? null }),
  piSteer: (sessionId: string, message: string, images?: { data: string; mimeType: string }[]) =>
    invoke<{ steered: boolean }>("pi_steer", { sessionId, message, images: images ?? null }),
  piAbort: (sessionId: string) => invoke("pi_abort", { sessionId }),
  piDestroySession: (sessionId: string) => invoke("pi_destroy_session", { sessionId }),

  terminalSpawn: (cwd: string, shell?: string, cols?: number, rows?: number) =>
    invoke<{ id: string; shell: string }>("terminal_spawn", { cwd, shell, cols, rows }),
  terminalWrite: (id: string, data: string) => invoke<void>("terminal_write", { id, data }),
  terminalResize: (id: string, cols: number, rows: number) => invoke<void>("terminal_resize", { id, cols, rows }),
  terminalClose: (id: string) => invoke<void>("terminal_close", { id }),
};

// ---- events ----

export function onPiHostEvent(handler: (event: PiHostEvent) => void): () => void {
  const unlisten = listen<PiHostEvent>("pihost://event", (e) => handler(e.payload));
  return () => {
    void unlisten.then((f) => f());
  };
}

// Fleet change bus. Two sources feed it: the backend's `fleet://changed`
// (background worker settlements) and every mutation issued from this client
// (create/approve/pause…). Without the local half the UI would only refresh on
// the next app restart — Tauri events never fire for in-process calls.
const fleetChangeHandlers = new Set<() => void>();

export function notifyFleetChanged(): void {
  for (const handler of fleetChangeHandlers) handler();
}

export function onFleetChanged(handler: () => void): () => void {
  fleetChangeHandlers.add(handler);
  const unlisten = listen("fleet://changed", () => handler());
  return () => {
    fleetChangeHandlers.delete(handler);
    void unlisten.then((f) => f());
  };
}
