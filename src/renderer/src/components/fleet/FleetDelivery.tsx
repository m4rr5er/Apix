import { CheckCircle2, ExternalLink, File, FileCode2, FileText, PackageCheck } from "lucide-react";
import { useEffect, useState } from "react";
import type { FleetArtifact } from "../../../../shared/types/fleet";
import { desktopApi } from "../../desktopApi";
import { t } from "../../i18n";

interface FleetDeliveryProps {
	taskId: string;
	needsConfirm: boolean;
	onChanged: () => void;
}

function fileIcon(path: string) {
	const ext = path.split(".").pop()?.toLowerCase() ?? "";
	if (["js", "ts", "tsx", "jsx", "py", "sh", "ps1", "c", "cpp", "rs", "go"].includes(ext)) return FileCode2;
	if (["md", "txt", "json", "csv", "log", "yaml", "yml"].includes(ext)) return FileText;
	return File;
}

function fileName(path: string): string {
	return path.split(/[\\/]/).pop() ?? path;
}

function fileDir(path: string): string {
	const idx = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
	return idx > 0 ? path.slice(0, idx) : "";
}

/**
 * 交付视图：产物清单 + 「确认交付」签字。
 * 纪律——无绿色洗底大卡片；交付容器走中性边框+海拔，状态语义只留在标题图标。
 */
export function FleetDelivery({ taskId, needsConfirm, onChanged }: FleetDeliveryProps) {
	const [artifacts, setArtifacts] = useState<FleetArtifact[]>([]);
	const [busy, setBusy] = useState(false);

	useEffect(() => {
		void desktopApi.fleet.listArtifacts(taskId).then(setArtifacts);
	}, [taskId]);

	return (
		<div className="m-3 rounded-lg border border-border/60 bg-bg-panel">
			<div className="flex items-center gap-2 border-b border-border/50 px-3.5 py-2.5">
				<PackageCheck className="size-4 text-emerald-500" aria-hidden="true" />
				<h3 className="flex-1 text-body font-medium text-foreground/90">{t("fleet.delivery.title")}</h3>
				{artifacts.length > 0 && <span className="text-micro tabular-nums text-muted-foreground/60">{artifacts.length}</span>}
			</div>
			<div className="p-2">
				{artifacts.length === 0 ? (
					<p className="px-2 py-3 text-micro text-muted-foreground">{t("fleet.delivery.noArtifacts")}</p>
				) : (
					// 清单限高内滚：产物多时不能吃掉下方看板的空间（T0 实证 14 条清单把看板挤没）
					<ul className="max-h-56 space-y-0.5 overflow-y-auto">
						{artifacts.map((a) => {
							const Icon = fileIcon(a.path);
							const dir = fileDir(a.path);
							return (
								<li key={a.id}>
									<button type="button" title={t("fleet.delivery.openHint")} className="group flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left transition-colors duration-150 hover:bg-bg-hover" onClick={() => void desktopApi.fleet.openArtifact(taskId, a.path)}>
										<Icon className="size-3.5 shrink-0 text-muted-foreground/70" aria-hidden="true" />
										<div className="min-w-0 flex-1">
											<span className="block truncate text-body text-foreground/90 group-hover:text-foreground">{fileName(a.path)}</span>
											{dir && <span className="block truncate font-mono text-micro text-muted-foreground/50">{dir}</span>}
											{a.summary && <span className="mt-0.5 block truncate text-micro text-muted-foreground/70">{a.summary}</span>}
										</div>
										<span className="shrink-0 text-micro text-muted-foreground/60">{a.kind}</span>
										<ExternalLink className="size-3 shrink-0 text-muted-foreground/40 opacity-0 transition-opacity group-hover:opacity-100" aria-hidden="true" />
									</button>
								</li>
							);
						})}
					</ul>
				)}
			</div>
			{needsConfirm && (
				<div className="border-t border-border/50 p-2.5">
					<button
						type="button"
						disabled={busy}
						className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-primary px-4 py-2 text-body font-medium text-primary-foreground transition-opacity disabled:opacity-50"
						onClick={() => {
							setBusy(true);
							void desktopApi.fleet.deliver(taskId).finally(() => {
								setBusy(false);
								onChanged();
							});
						}}
					>
						<CheckCircle2 className="size-4" aria-hidden="true" />
						{t("fleet.delivery.confirm")}
					</button>
				</div>
			)}
		</div>
	);
}
