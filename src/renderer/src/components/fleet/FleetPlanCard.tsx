import { CheckCircle2, FileOutput, Network, ScanLine, Timer } from "lucide-react";
import { useState } from "react";
import type { FleetPlanCard } from "../../../../shared/types/fleet";
import { desktopApi } from "../../desktopApi";
import { t } from "../../i18n";
import { computeDagLayers } from "./fleetDag";

interface FleetPlanCardProps {
	taskId: string;
	plan: FleetPlanCard;
	onChanged: () => void;
}

/**
 * 计划卡：任务理解 + 授权契约 + DAG 分工预览 + 签字开工（docs/fleet-plan.md §8.7.3）。
 * F1 只读展示 + 批准/驳回；DAG 编辑（改分工/换模型）在 F2。
 */
export function FleetPlanCard({ taskId, plan, onChanged }: FleetPlanCardProps) {
	const [busy, setBusy] = useState(false);
	const [rejecting, setRejecting] = useState(false);
	const [reason, setReason] = useState("");

	const act = async (fn: () => Promise<unknown>) => {
		setBusy(true);
		try {
			await fn();
			onChanged();
		} finally {
			setBusy(false);
		}
	};

	const egressLabel = plan.consent.networkEgress === "proxy" ? `${t("fleet.consent.proxy")}: ${plan.consent.proxyUrl ?? ""}` : t("fleet.consent.local");
	// 拓扑分层：同层节点即可并行——审批时一眼判断「该并行的有没有被串行」（拆解教义第三条的考场）
	const layers = computeDagLayers(plan.nodes.map((n) => ({ id: n.id, deps: n.deps })));

	return (
		<div className="m-3 space-y-4 rounded-xl border border-amber-500/40 bg-amber-500/5 p-4">
			<section>
				<h3 className="mb-1 text-micro font-semibold uppercase tracking-wide text-muted-foreground">{t("fleet.plan.understanding")}</h3>
				<p className="text-body">{plan.understanding.goal}</p>
				{plan.understanding.deliverables.length > 0 && (
					<ul className="mt-1 list-inside list-disc text-micro text-muted-foreground">
						{plan.understanding.deliverables.map((d) => (
							<li key={d}>{d}</li>
						))}
					</ul>
				)}
				{plan.understanding.boundary && <p className="mt-1 text-micro text-muted-foreground">{plan.understanding.boundary}</p>}
			</section>

			<section>
				<h3 className="mb-1 text-micro font-semibold uppercase tracking-wide text-muted-foreground">{t("fleet.plan.consent")}</h3>
				<p className="text-micro text-muted-foreground">
					{egressLabel} · {plan.consent.allowedHighRisk.length > 0 ? plan.consent.allowedHighRisk.join(", ") : t("fleet.consent.noHighRisk")}
					{plan.budget.concurrencyCap ? ` · ${t("fleet.consent.cap", { n: String(plan.budget.concurrencyCap) })}` : ""}
				</p>
			</section>

			<section>
				<h3 className="mb-2 flex items-center gap-1.5 text-micro font-semibold uppercase tracking-wide text-muted-foreground">
					<Network className="size-3.5" aria-hidden="true" />
					{t("fleet.plan.dag")}
				</h3>
				<ul className="space-y-1.5">
					{plan.nodes.map((n) => {
						const layer = layers.get(n.id) ?? 1;
						const isCheck = n.kind === "check";
						return (
							<li key={n.id} className="rounded-lg border border-border bg-background px-3 py-2">
								<div className="flex items-center gap-2 text-body">
									<span className="shrink-0 rounded border border-border/70 bg-muted/40 px-1 font-mono text-[10px] tabular-nums text-muted-foreground/70" title={t("fleet.dag.layerHint")}>
										L{layer}
									</span>
									<span className="min-w-0 flex-1 truncate font-medium">{n.title}</span>
									<span className={isCheck ? "flex shrink-0 items-center gap-1 rounded-full bg-sky-500/10 px-2 py-0.5 text-micro text-sky-600" : "shrink-0 rounded-full bg-muted px-2 py-0.5 text-micro text-muted-foreground"}>
										{isCheck && <ScanLine className="size-3" aria-hidden="true" />}
										{isCheck ? t("fleet.node.check") : n.role}
									</span>
									{n.timeoutMinutes != null && (
										<span className="flex shrink-0 items-center gap-0.5 text-micro tabular-nums text-muted-foreground/70" title={t("fleet.plan.timeoutHint")}>
											<Timer className="size-3" aria-hidden="true" />
											{n.timeoutMinutes}m
										</span>
									)}
								</div>
								{n.deps.length > 0 && (
									<div className="mt-1 flex flex-wrap items-center gap-1">
										{n.deps.map((d) => (
											<span key={d} className="rounded border border-border/60 px-1 font-mono text-[10px] text-muted-foreground/70">
												← {d}
											</span>
										))}
									</div>
								)}
								<p className="mt-1 whitespace-pre-wrap text-micro leading-relaxed text-muted-foreground">{n.brief}</p>
								{isCheck && n.checkCommand && (
									<p className="mt-1.5 rounded border border-sky-500/20 bg-sky-500/5 px-1.5 py-1 font-mono text-[11px] text-sky-700 dark:text-sky-400">
										<span className="mr-1.5 select-none text-sky-500/70">$</span>
										{n.checkCommand}
									</p>
								)}
								{n.expectedArtifacts && n.expectedArtifacts.length > 0 && (
									<div className="mt-1.5 flex flex-wrap items-center gap-1">
										<FileOutput className="size-3 text-muted-foreground/50" aria-hidden="true" />
										{n.expectedArtifacts.map((a) => (
											<span key={a} className="rounded bg-muted/60 px-1 font-mono text-[10px] text-muted-foreground/80">
												{a}
											</span>
										))}
									</div>
								)}
							</li>
						);
					})}
				</ul>
			</section>

			<div className="flex items-center justify-end gap-2">
				<button type="button" disabled={busy} className="rounded-lg px-3 py-1.5 text-body text-muted-foreground hover:bg-muted/60" onClick={() => setRejecting((v) => !v)}>
					{t("fleet.plan.reject")}
				</button>
				<button type="button" disabled={busy} className="flex items-center gap-1.5 rounded-lg bg-primary px-4 py-1.5 text-body font-medium text-primary-foreground disabled:opacity-50" onClick={() => void act(() => desktopApi.fleet.approvePlan(taskId))}>
					<CheckCircle2 className="size-4" aria-hidden="true" />
					{t("fleet.plan.approve")}
				</button>
			</div>
			{rejecting && (
				<div className="flex gap-2">
					<input className="flex-1 rounded-lg border border-border bg-background px-2 py-1.5 text-body" placeholder={t("fleet.plan.rejectPlaceholder")} value={reason} onChange={(e) => setReason(e.target.value)} />
					<button type="button" disabled={busy || !reason.trim()} className="rounded-lg border border-red-500/50 px-3 py-1.5 text-body text-red-600 disabled:opacity-50" onClick={() => void act(() => desktopApi.fleet.rejectPlan(taskId, reason.trim()))}>
						{t("fleet.plan.confirmReject")}
					</button>
				</div>
			)}
		</div>
	);
}
