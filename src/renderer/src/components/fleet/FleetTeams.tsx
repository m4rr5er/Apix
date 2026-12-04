import { useAtom, useAtomValue } from "jotai";
import { atom } from "jotai";
import { Plus, Users, X } from "lucide-react";
import { useEffect, useState } from "react";
import type { FleetTeam } from "../../../../shared/types/fleet";
import { fleetAgentsAtom } from "../../atoms/fleet-atoms";
import { desktopApi } from "../../desktopApi";
import { t } from "../../i18n";
import { cn } from "../../lib/utils";
import { Button } from "../ui-shadcn/button";
import { Checkbox } from "../ui-shadcn/checkbox";
import { Input } from "../ui-shadcn/input";

/** 团队预设存 fleet.db（C1）：localStorage 时代的遗留数据首启一次性迁移入库。 */
const LEGACY_STORAGE_KEY = "apix:fleet-teams:v1";

export const fleetTeamsAtom = atom<FleetTeam[]>([]);

/** 遗留数据迁移：localStorage 时代的团队首启一次性入库。 */
async function migrateLegacyTeams(): Promise<void> {
	const api = desktopApi.fleet;
	const legacy = localStorage.getItem(LEGACY_STORAGE_KEY);
	if (!legacy) return;
	try {
		const arr = JSON.parse(legacy) as unknown;
		if (Array.isArray(arr)) {
			for (const item of arr) {
				const lt = item as { name?: unknown; roles?: unknown };
				if (lt && typeof lt.name === "string" && lt.name.trim() && Array.isArray(lt.roles)) {
					const roles = lt.roles.filter((r): r is string => typeof r === "string");
					if (roles.length > 0) await api.createTeam({ name: lt.name.trim(), roles });
				}
			}
		}
	} catch {
		// 遗留数据损坏则丢弃——迁移失败不该阻塞团队加载
	}
	localStorage.removeItem(LEGACY_STORAGE_KEY);
}

/** 模块级单例只管「迁移只跑一次」防并发重复入库——数据绝不缓存：
 * fleet.db 是团队列表唯一事实源，每个消费者挂载都重新拉取。
 * 曾把首次 fetch 的数据也缓存进单例——后挂载的组件（新建任务对话框的 TeamPicker）
 * 会把已解决的陈旧快照重新写回共享 atom，覆盖掉用户刚刚保存的编辑（团队 7 人退回 6 人）。 */
let migrateOnce: Promise<void> | null = null;
function ensureLegacyMigration(): Promise<void> {
	if (!migrateOnce) migrateOnce = migrateLegacyTeams();
	return migrateOnce;
}

function useFleetTeams() {
	const [teams, setTeams] = useAtom(fleetTeamsAtom);
	useEffect(() => {
		let alive = true;
		void ensureLegacyMigration()
			.then(() => desktopApi.fleet.listTeams())
			.then((list) => {
				if (alive) setTeams(list);
			});
		return () => {
			alive = false;
		};
	}, [setTeams]);
	const refresh = async () => setTeams(await desktopApi.fleet.listTeams());
	return { teams, refresh };
}

/** 专家勾选栅格：真 Checkbox + 行级 hover，两列排布。创建对话框与团队编辑共用。 */
export function AgentCheckGrid({ checked, onToggle }: { checked: Set<string>; onToggle: (role: string) => void }) {
	const agents = useAtomValue(fleetAgentsAtom);
	return (
		<div className="grid grid-cols-2 gap-1">
			{agents.map((a) => {
				const on = checked.has(a.role);
				return (
					<label key={a.id} className={cn("flex cursor-pointer items-center gap-2 rounded-md border px-2 py-1.5 transition-colors duration-150", on ? "border-foreground/25 bg-bg-active/60" : "border-border/40 hover:border-foreground/15 hover:bg-bg-hover/50")}>
						<Checkbox checked={on} onCheckedChange={() => onToggle(a.role)} className="pointer-events-none" aria-label={a.name} />
						<span className={cn("truncate text-micro transition-colors", on ? "text-foreground" : "text-muted-foreground")}>{a.name}</span>
					</label>
				);
			})}
		</div>
	);
}

function toggleInSet(prev: Set<string>, role: string): Set<string> {
	const next = new Set(prev);
	if (next.has(role)) next.delete(role);
	else next.add(role);
	return next;
}

/** 创建任务对话框的专家编组选择器：预设团队一键填充 + 手动勾选微调。 */
export function TeamPicker({ value, onChange }: { value: string[] | undefined; onChange: (roles: string[] | undefined) => void }) {
	const agents = useAtomValue(fleetAgentsAtom);
	const { teams } = useFleetTeams();
	const [selectedTeam, setSelectedTeam] = useState<string>("all");

	const checked = new Set(value ?? agents.map((a) => a.role));

	const applyTeam = (teamId: string) => {
		setSelectedTeam(teamId);
		if (teamId === "all") {
			onChange(undefined);
			return;
		}
		const team = teams.find((tm) => tm.id === teamId);
		if (team) onChange(team.roles);
	};

	const toggle = (role: string) => {
		setSelectedTeam("custom");
		const next = toggleInSet(checked, role);
		onChange(next.size >= agents.length ? undefined : [...next]);
	};

	if (agents.length === 0) return null;

	return (
		<div className="flex flex-col gap-1.5">
			<div className="flex items-center gap-2">
				<span className="text-xs font-medium">{t("fleet.teams.title")}</span>
				<div className="flex flex-wrap gap-1">
					<Button type="button" size="xs" variant={selectedTeam === "all" ? "secondary" : "outline"} onClick={() => applyTeam("all")}>
						{t("fleet.teams.all")}
					</Button>
					{teams.map((tm) => (
						<Button key={tm.id} type="button" size="xs" variant={selectedTeam === tm.id ? "secondary" : "outline"} onClick={() => applyTeam(tm.id)}>
							{tm.name}
						</Button>
					))}
					<span className="mx-1 w-px self-stretch bg-border/40" aria-hidden="true" />
					<button
						type="button"
						onClick={() => {
							setSelectedTeam("all");
							onChange(undefined);
						}}
						className="text-micro text-muted-foreground/70 underline-offset-2 transition-colors hover:text-foreground hover:underline"
					>
						{t("fleet.teams.selectAll")}
					</button>
					<button
						type="button"
						onClick={() => {
							setSelectedTeam("custom");
							onChange([]);
						}}
						className="text-micro text-muted-foreground/70 underline-offset-2 transition-colors hover:text-foreground hover:underline"
					>
						{t("fleet.teams.clear")}
					</button>
				</div>
			</div>
			<AgentCheckGrid checked={checked} onToggle={toggle} />
		</div>
	);
}

/** fleet 总览页的团队管理区：团队 chips + 新建/编辑团队内联表单。数据存 fleet.db。 */
export function TeamsSection() {
	const agents = useAtomValue(fleetAgentsAtom);
	const { teams, refresh } = useFleetTeams();
	const [creating, setCreating] = useState(false);
	const [editingId, setEditingId] = useState<string | null>(null);
	const [name, setName] = useState("");
	const [picked, setPicked] = useState<Set<string>>(new Set());

	const openCreate = () => {
		setEditingId(null);
		setName("");
		setPicked(new Set());
		setCreating(true);
	};

	const openEdit = (tm: FleetTeam) => {
		setEditingId(tm.id);
		setName(tm.name);
		setPicked(new Set(tm.roles));
		setCreating(true);
	};

	const closeForm = () => {
		setCreating(false);
		setEditingId(null);
		setName("");
		setPicked(new Set());
	};

	const save = async () => {
		if (!name.trim() || picked.size === 0) return;
		if (editingId) {
			await desktopApi.fleet.updateTeam(editingId, { name: name.trim(), roles: [...picked] });
		} else {
			await desktopApi.fleet.createTeam({ name: name.trim(), roles: [...picked] });
		}
		closeForm();
		await refresh();
	};

	const remove = async (id: string) => {
		await desktopApi.fleet.deleteTeam(id);
		await refresh();
	};

	return (
		<div className="mx-auto mb-5 max-w-2xl">
			<div className="mb-2 flex items-baseline gap-2">
				<p className="text-micro font-medium uppercase tracking-wider text-muted-foreground">{t("fleet.teams.title")}</p>
				<span className="text-micro text-muted-foreground/60">{teams.length > 0 ? teams.length : agents.length}</span>
				<Button type="button" size="xs" variant="outline" className="ml-auto" onClick={() => (creating ? closeForm() : openCreate())}>
					<Plus className="size-3" aria-hidden="true" />
					{t("fleet.teams.new")}
				</Button>
			</div>

			{creating && (
				<div className="mb-3 rounded-lg border border-border/60 bg-bg-panel p-3">
					<Input value={name} onChange={(e) => setName(e.target.value)} placeholder={t("fleet.teams.namePlaceholder")} className="mb-2 h-7 text-micro" />
					<div className="mb-2.5">
						<AgentCheckGrid checked={picked} onToggle={(role) => setPicked((prev) => toggleInSet(prev, role))} />
					</div>
					<div className="flex justify-end gap-1.5">
						<Button type="button" size="xs" variant="ghost" onClick={closeForm}>
							{t("fleet.cancel")}
						</Button>
						<Button type="button" size="xs" disabled={!name.trim() || picked.size === 0} onClick={() => void save()}>
							{t("fleet.teams.save")}
						</Button>
					</div>
				</div>
			)}

			{teams.length === 0 && !creating ? (
				<p className="text-micro leading-relaxed text-muted-foreground/70">{t("fleet.teams.empty")}</p>
			) : (
				<div className="flex flex-wrap gap-1.5">
					{teams.map((tm) => (
						<span key={tm.id} className="group flex items-center gap-1.5 rounded-md border border-border/50 px-2 py-1 text-micro transition-colors duration-150 hover:border-foreground/25">
							<Users className="size-3 text-muted-foreground/70" aria-hidden="true" />
							<button type="button" onClick={() => openEdit(tm)} className="font-medium text-foreground/90 transition-colors hover:text-foreground" title={t("fleet.teams.editHint")}>
								{tm.name}
							</button>
							<span className="tabular-nums text-muted-foreground/60">{tm.roles.length}</span>
							<button type="button" aria-label={t("docs.delete")} onClick={() => void remove(tm.id)} className="hidden size-4 items-center justify-center rounded text-muted-foreground/60 transition-colors hover:text-red-500 group-hover:flex">
								<X className="size-3" />
							</button>
						</span>
					))}
				</div>
			)}
		</div>
	);
}
