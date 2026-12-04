import { useAtomValue, useSetAtom } from "jotai";
import { CircleAlert, CircleCheck, CircleDashed, CirclePause, CircleSlash, CircleX, Eye, LoaderCircle, Plus, Waypoints } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { closeFleetPageAtom, fleetAgentsAtom, fleetPageOpenAtom, fleetPageProjectIdAtom, fleetSubtasksAtom, fleetTasksAtom, openFleetTaskAtom, refreshFleetAtom } from "../../atoms/fleet-atoms";
import { projectInventoryAtom } from "../../atoms/project-atoms";
import { TeamPicker, TeamsSection } from "./FleetTeams";
import { deactivateWorkspacePageAtom } from "../../atoms/workspace-page-atoms";
import { desktopApi } from "../../desktopApi";
import { t } from "../../i18n";
import { cn } from "../../lib/utils";
import { Button } from "../ui-shadcn/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../ui-shadcn/dialog";
import { Input } from "../ui-shadcn/input";
import { Label } from "../ui-shadcn/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../ui-shadcn/select";
import { Textarea } from "../ui-shadcn/textarea";
import { taskStatusMeta, taskStatusIcon } from "./fleetStatusMeta";

interface FleetPageProps {
	/** 当前呈现的是不是本页面（失活保持挂载、只隐藏）。 */
	active: boolean;
}

/**
 * 「任务」总览页：多蚂蚁编排的任务列表 + 新建任务（docs/fleet-plan.md §8.7.1）。
 * 任务详情是独立页签 fleet:<taskId>，从这里点开。
 */
export function FleetPage({ active }: FleetPageProps) {
	const open = useAtomValue(fleetPageOpenAtom);
	const scopeProjectId = useAtomValue(fleetPageProjectIdAtom);
	if (!open) return null;
	return <FleetPageSurface key={scopeProjectId ?? "all"} active={active} scopeProjectId={scopeProjectId ?? undefined} />;
}

function FleetPageSurface({ active, scopeProjectId }: { active: boolean; scopeProjectId?: string }) {
	const close = useSetAtom(closeFleetPageAtom);
	const deactivate = useSetAtom(deactivateWorkspacePageAtom);
	const refresh = useSetAtom(refreshFleetAtom);
	const tasks = useAtomValue(fleetTasksAtom);
	const subtasksMap = useAtomValue(fleetSubtasksAtom);
	const agents = useAtomValue(fleetAgentsAtom);
	const projects = useAtomValue(projectInventoryAtom);
	const openTask = useSetAtom(openFleetTaskAtom);

	useEffect(() => {
		void refresh();
		const unsub = desktopApi.fleet.onChanged(() => void refresh());
		return unsub;
	}, [refresh]);

	useEffect(() => {
		if (!active) return;
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key !== "Escape" || event.defaultPrevented) return;
			close();
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [active, close]);

	const STATUS_ICONS = {
		clarify: CircleDashed,
		awaiting: CircleAlert,
		running: LoaderCircle,
		review: Eye,
		done: CircleCheck,
		failed: CircleX,
		paused: CirclePause,
		canceled: CircleSlash,
	} as const;

	const displayAgents = useMemo(() => {
		const filtered = agents.filter((a) => !a.name.endsWith("蚁"));
		return filtered.length > 0 ? filtered : agents;
	}, [agents]);
	const visible = useMemo(() => (scopeProjectId ? tasks.filter((task) => task.projectId === scopeProjectId) : tasks), [tasks, scopeProjectId]);

	return (
		<div className={cn("absolute inset-0 z-30 flex flex-col bg-background", !active && "hidden")} role="region" aria-label={t("fleet.title")}>
			<header className="flex items-center gap-3 border-b border-border px-5 py-3">
				<Waypoints className="size-4 text-muted-foreground" aria-hidden="true" />
				<div className="min-w-0 flex-1">
					<h1 className="text-body font-semibold">{t("fleet.title")}</h1>
					<p className="text-micro text-muted-foreground">{t("fleet.subtitle")}</p>
				</div>
				<CreateFleetTaskDialog
					projects={projects}
					defaultProjectId={scopeProjectId}
					onCreated={(taskId) => {
						deactivate();
						openTask(taskId);
					}}
				/>
			</header>

			<div className="flex-1 overflow-y-auto px-5 py-4">
				<TeamsSection />
				{/* C5 专家战绩条：派遣/验收记账早在编排器里，这里把数据变成可见——成功率是排兵时的核心参考 */}
				{displayAgents.length > 0 && (
					<div className="mx-auto mb-5 max-w-2xl">
						<p className="mb-2 text-micro font-medium uppercase tracking-wider text-muted-foreground">{t("fleet.roster.title")}</p>
						<div className="flex flex-wrap gap-1.5">
							{displayAgents.map((a) => (
								<span key={a.id} title={a.description || a.name} className="flex items-center gap-1.5 rounded-md border border-border/50 px-2 py-1 text-micro transition-colors hover:border-foreground/25">
									<span className="font-medium text-foreground/90">{a.name}</span>
									<span className="tabular-nums text-muted-foreground/70" aria-label={t("fleet.roster.record")}>
										{a.stats.succeeded}/{a.stats.tasks}
									</span>
								</span>
							))}
						</div>
					</div>
				)}
				{visible.length === 0 && (
					<div className="flex h-full flex-col items-center justify-center gap-4 text-center">
						<div className="flex size-14 items-center justify-center rounded-xl border border-border/60 bg-bg-panel" aria-hidden="true">
							<Waypoints className="size-6 text-muted-foreground/60" />
						</div>
						<div className="space-y-1.5">
							<p className="text-body font-medium text-foreground/85">{t("fleet.emptyTitle")}</p>
							<p className="max-w-[280px] text-micro leading-relaxed text-muted-foreground">{t("fleet.empty")}</p>
						</div>
					</div>
				)}
				<ul className="mx-auto max-w-2xl space-y-2">
					{visible.map((task) => {
						const meta = taskStatusMeta(task.status);
						const iconMeta = taskStatusIcon(task.status);
						const StatusIcon = STATUS_ICONS[iconMeta.icon];
						const subs = subtasksMap[task.id] ?? [];
						const done = subs.filter((s) => s.status === "done").length;
						const project = projects.find((p) => p.id === task.projectId);
						return (
							<li key={task.id}>
								<button type="button" className="group flex w-full items-center gap-3 rounded-md border border-border/50 bg-card px-3.5 py-2.5 text-left transition-colors hover:border-foreground/25 hover:bg-muted/30" onClick={() => openTask(task.id)}>
									<StatusIcon className={cn("size-4 shrink-0", meta.className, iconMeta.spin && "animate-spin")} aria-hidden="true" />
									<div className="min-w-0 flex-1">
										<div className="flex items-center gap-2">
											<span className="min-w-0 flex-1 truncate text-body font-medium text-foreground/95">{task.title}</span>
											<span className="flex shrink-0 items-center gap-1.5">
												<span className={cn("size-1.5 rounded-full", meta.accent, meta.pulse && "animate-pulse")} aria-hidden="true" />
												<span className={cn("text-micro", meta.className)}>{meta.label}</span>
											</span>
										</div>
										<div className="mt-1 flex items-center gap-1.5 truncate text-micro text-muted-foreground">
											<span className="truncate">{project?.name ?? task.projectId}</span>
											{subs.length > 0 && (
												<span className="shrink-0 tabular-nums text-muted-foreground/80">
													· {done}/{subs.length} {t("fleet.subtaskCount")}
												</span>
											)}
											{task.rejectReason && <span className="truncate text-amber-600/90">· {task.rejectReason}</span>}
										</div>
										{subs.length > 0 && (
											<div className="mt-2 h-0.5 w-full overflow-hidden rounded-full bg-muted" aria-hidden="true">
												<div className="h-full rounded-full bg-emerald-500/80 transition-all duration-300" style={{ width: `${Math.round((done / subs.length) * 100)}%` }} />
											</div>
										)}
									</div>
								</button>
							</li>
						);
					})}
				</ul>
			</div>
		</div>
	);
}

/** 新建任务对话框：项目位置支持「新建干净子文件夹」（选父目录+命名）或「使用已有项目」。 */
function CreateFleetTaskDialog({ projects, defaultProjectId, onCreated }: { projects: { id: string; name: string }[]; defaultProjectId?: string; onCreated: (taskId: string) => void }) {
	const [open, setOpen] = useState(false);
	const [title, setTitle] = useState("");
	const [intake, setIntake] = useState("");
	const [mode, setMode] = useState<"new" | "existing">("new");
	const [parentDir, setParentDir] = useState("");
	const [subName, setSubName] = useState("");
	const [projectId, setProjectId] = useState(defaultProjectId ?? projects[0]?.id ?? "");
	const [agentIds, setAgentIds] = useState<string[] | undefined>(undefined);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);

	const reset = () => {
		setTitle("");
		setIntake("");
		setMode("new");
		setParentDir("");
		setSubName("");
		setProjectId(defaultProjectId ?? projects[0]?.id ?? "");
		setAgentIds(undefined);
		setError(null);
	};

	const browse = async () => {
		const paths = await desktopApi.dialog.pickFiles({ title: t("fleet.pickParent"), includeDirectories: true });
		if (paths.length > 0) setParentDir(paths[0]);
	};

	const ready = title.trim() && intake.trim() && (mode === "new" ? parentDir && subName.trim() : projectId);

	const submit = async () => {
		if (!ready || busy) return;
		setBusy(true);
		setError(null);
		try {
			let targetProjectId = projectId;
			if (mode === "new") {
				const dir = await desktopApi.fleet.prepareProjectDir({ parentDir, name: subName.trim() });
				const project = await desktopApi.projects.addByPath(dir);
				targetProjectId = project.id;
			}
			const task = await desktopApi.fleet.createTask({ projectId: targetProjectId, title: title.trim(), intakeText: intake.trim(), agentIds });
			setOpen(false);
			reset();
			onCreated(task.id);
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setBusy(false);
		}
	};

	const modeBtn = (value: "new" | "existing", label: string) => (
		<button type="button" onClick={() => setMode(value)} className={`flex-1 rounded-md px-2 py-1 text-micro transition-colors duration-150 ${mode === value ? "bg-bg-active font-medium text-foreground" : "text-muted-foreground hover:text-foreground"}`}>
			{label}
		</button>
	);

	return (
		<Dialog
			open={open}
			onOpenChange={(next) => {
				setOpen(next);
				if (!next) reset();
			}}
		>
			<Button size="sm" variant="outline" className="gap-1" onClick={() => setOpen(true)}>
				<Plus className="size-3.5" aria-hidden="true" />
				{t("fleet.newTask")}
			</Button>
			<DialogContent className="sm:max-w-xl">
				<DialogHeader>
					<DialogTitle>{t("fleet.newTask")}</DialogTitle>
					<DialogDescription>{t("fleet.createHint")}</DialogDescription>
				</DialogHeader>
				<div className="flex flex-col gap-4 py-1">
					<div className="flex flex-col gap-1.5">
						<Label htmlFor="fleet-name" className="text-xs font-medium">
							{t("fleet.taskName")} <span className="text-destructive">*</span>
						</Label>
						<Input id="fleet-name" className="h-8 text-xs" value={title} onChange={(e) => setTitle(e.target.value)} placeholder={t("fleet.taskTitlePlaceholder")} />
					</div>
					<div className="flex flex-col gap-1.5">
						<Label className="text-xs font-medium">
							{t("fleet.project")} <span className="text-destructive">*</span>
						</Label>
						<div className="flex rounded-lg border border-border/60 p-0.5">
							{modeBtn("new", t("fleet.mode.new"))}
							{modeBtn("existing", t("fleet.mode.existing"))}
						</div>
						{mode === "new" ? (
							<div className="flex flex-col gap-2 pt-1">
								<div className="flex items-center gap-2">
									<div className="flex h-8 min-w-0 flex-1 items-center rounded-md border border-border/60 px-2.5 text-xs">
										<span className={cn("truncate", parentDir ? "text-foreground/90" : "text-muted-foreground/60")}>{parentDir || t("fleet.parentPlaceholder")}</span>
									</div>
									<Button size="sm" variant="outline" className="h-8 shrink-0 text-xs" onClick={() => void browse()}>
										{t("fleet.browse")}
									</Button>
								</div>
								<Input className="h-8 text-xs" value={subName} onChange={(e) => setSubName(e.target.value)} placeholder={t("fleet.subNamePlaceholder")} />
								<p className="text-micro leading-snug text-muted-foreground">{t("fleet.newDirHint")}</p>
							</div>
						) : (
							<Select value={projectId} onValueChange={setProjectId}>
								<SelectTrigger size="sm" className="w-full text-xs">
									<SelectValue placeholder={t("fleet.project")} />
								</SelectTrigger>
								<SelectContent>
									{projects.map((p) => (
										<SelectItem key={p.id} value={p.id} className="text-xs">
											{p.name}
										</SelectItem>
									))}
								</SelectContent>
							</Select>
						)}
					</div>
					<TeamPicker value={agentIds} onChange={setAgentIds} />
					<div className="flex flex-col gap-1.5">
						<Label htmlFor="fleet-intake" className="text-xs font-medium">
							{t("fleet.intake")} <span className="text-destructive">*</span>
						</Label>
						<Textarea id="fleet-intake" className="min-h-28 text-xs" value={intake} onChange={(e) => setIntake(e.target.value)} placeholder={t("fleet.intakePlaceholder")} />
						<p className="text-micro leading-snug text-muted-foreground">{t("fleet.intakeHint")}</p>
					</div>
					{error && <p className="text-micro text-destructive">{error}</p>}
				</div>
				<DialogFooter>
					<Button size="sm" variant="ghost" onClick={() => setOpen(false)}>
						{t("fleet.cancel")}
					</Button>
					<Button size="sm" disabled={busy || !ready} onClick={() => void submit()}>
						{t("fleet.startTask")}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
