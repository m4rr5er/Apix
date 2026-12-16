import { useState } from "react";
import type { Employee } from "../company";
import { ct } from "../companyCopy";
import { Avatar } from "../components/RoomPortrait";
import { MIcon } from "../components/MIcon";
import { Sheet } from "../pages/StaffControls";
import { workApi } from "./api";
import type { BoardPlan } from "./policy";
import { BubbleContent } from "./BubbleContent";
import { evidenceBlocks } from "./bubblePolicy";
import "./reply.css";

function Excerpt({ body }: { body: string }) {
	return (
		<div className="reply-bubble mt-2 flex min-w-0 flex-col gap-2">
			{evidenceBlocks(body).map((node, index) => (
				<BubbleContent key={index} node={node} />
			))}
		</div>
	);
}

/** The manifest contains references and hashes, not a second copy of private outputs. */
export function Delivery({ roomId, item, members, reload }: { roomId: string; item: BoardPlan; members: Employee[]; reload: () => void }) {
	const [preview, open] = useState<BoardPlan | null>(null);
	const [expanded, expand] = useState<Record<string, boolean>>({});
	const [revision, select] = useState<number | null>(null);
	const d = item.delivery;
	const history = d?.rejected ?? [];
	const historical = history.find((r) => r.rev === revision);
	const name = (id: string) => members.find((m) => m.id === id)?.name ?? ct("成员已离开");
	const changed = !!preview && (preview.rev !== item.rev || preview.delivery?.digest !== d?.digest || preview.delivery?.phase !== d?.phase);
	const phaseLabel = (phase?: string) => (phase === "ready" ? "待提交交付包" : phase === "submitted" ? "待你验收" : phase === "accepted" ? "已验收" : "交付依据待核对");
	const prior = history.reduce<(typeof history)[number] | undefined>((last, r) => (!last || r.rev > last.rev ? r : last), undefined);
	const delivered = preview?.turns.filter((t) => t?.status === "done" && t.output?.trim()).length ?? 0;
	const results = preview?.quality?.results ?? [];
	const passed = results.filter((r) => r.state === "passed")?.length ?? 0;
	const reviewState = preview?.review_passed === true ? "passed" : preview?.review_passed === false ? "failed" : preview?.plan.independent_review ? "pending" : "off";
	return (
		<>
			{item.alerts?.map((a) => (
				<p key={a.node + ":" + a.kind} className="my-2 rounded-lg bg-muted p-2 text-caption" role="status">
					<time>{new Date(a.at).toLocaleTimeString()}</time> · {ct("步骤")} {a.node + 1} · {ct(a.kind === "repeat" ? "同一操作连续失败三次，需人工核对" : "曾连续三分钟无可见进展")}
				</p>
			))}
			{d &&
				(d.phase === "held" || d.phase === "invalid" ? (
					<p role="alert" className="my-2 text-caption text-danger">
						{ct(d.phase === "held" ? "仍有在途或待核对操作，暂不能签收。" : "交付依据待核对")}
					</p>
				) : (
					<div className="my-2 rounded-lg bg-muted p-3 text-caption">
						<div className="flex flex-wrap items-center justify-between gap-2">
							<b>
								{ct("交付包")} · v{d.rev}
							</b>
							<span className="text-secondary">{ct(phaseLabel(d.phase))}</span>
						</div>
						<div className="my-2 break-words text-secondary">
							{ct("实际环境未验证")}
							{!!d.failed && (
								<span className="text-danger">
									{" "}
									· {ct("工具失败记录")} {d.failed}
								</span>
							)}
						</div>
						<button
							className="co-btn is-sm"
							onClick={() => {
								select(null);
								open(item);
							}}
						>
							{ct("查看交付包")}
						</button>
					</div>
				))}
			{preview && (
				<div className="staff">
					<Sheet
						wide
						name={ct("交付包")}
						close={() => open(null)}
						off={changed}
						yes={preview.delivery?.phase === "ready" ? ct("提交交付包") : undefined}
						save={
							revision === null && preview.delivery?.phase === "ready"
								? async () => {
										if (changed || revision !== null) throw ct("交付包已变化，请重新核对");
										try {
											await workApi.control(roomId, preview, "submit");
										} catch (e) {
											throw ct(String(e));
										} finally {
											reload();
										}
									}
								: undefined
						}
					>
						{history.length > 0 && !changed && (
							<div role="group" aria-label={ct("版本核对")} className="mb-4 flex flex-wrap items-center gap-2">
								<span className="text-caption text-secondary">{ct("版本")}</span>
								{history.map((r) => (
									<button key={r.rev} type="button" className={"co-btn is-sm " + (revision === r.rev ? "is-primary" : "")} aria-pressed={revision === r.rev} onClick={() => select(r.rev)}>
										v{r.rev} · {ct("复核未通过")}
									</button>
								))}
								<button type="button" className={"co-btn is-sm " + (revision === null ? "is-primary" : "")} aria-pressed={revision === null} onClick={() => select(null)}>
									v{preview.rev} · {ct("当前交付")}
								</button>
							</div>
						)}
						{changed || (revision !== null && !historical) ? (
							<p role="alert" className="text-danger">
								{ct("交付包已变化，请重新核对")}
							</p>
						) : historical ? (
							<section className="flex flex-col gap-3 break-words text-control">
								<div className="flex items-start gap-2">
									<span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-muted text-danger">
										<MIcon name="warning" size={18} />
									</span>
									<div className="min-w-0">
										<b>
											v{historical.rev} · {ct("独立文本复核")} · {name(historical.reviewer)}
										</b>
										<p className="mt-0.5 text-caption text-secondary">{ct("旧版仅供核对，不能提交或签收。")}</p>
									</div>
								</div>
								<div className="rounded-lg border border-solid border-edge bg-muted p-3">
									<div className="mb-1 flex items-center gap-1.5 text-danger">
										<MIcon name="warning" size={15} />
										<b>{ct("退回原因")}</b>
									</div>
									<p className="whitespace-pre-wrap">{historical.reason}</p>
								</div>
								<dl className="flex flex-col gap-2 text-control">
									<div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
										<dt className="shrink-0 text-caption text-secondary">{ct("原步骤")}</dt>
										<dd className="min-w-0 break-words">
											{historical.node + 1} · {historical.title}
										</dd>
									</div>
									<div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
										<dt className="shrink-0 text-caption text-secondary">{ct("修正要求")}</dt>
										<dd className="min-w-0 break-words">{historical.correction}</dd>
									</div>
									<div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
										<dt className="shrink-0 text-caption text-secondary">{ct("已重做步骤")}</dt>
										<dd className="min-w-0 break-words">
											<span className="rounded-md bg-muted px-2 py-0.5 text-caption">{historical.changed.map((n) => n + 1).join(" / ")}</span>
										</dd>
									</div>
								</dl>
								<div className="rounded-lg bg-muted p-3 text-caption text-secondary">
									<span className="block">{ct("候选摘要")} · SHA-256</span>
									<span className="mt-1 block break-all font-mono">{historical.candidate}</span>
								</div>
							</section>
						) : (
							<>
								<div className="flex flex-wrap items-start justify-between gap-3 border-0 border-b border-solid border-edge pb-3">
									<div className="min-w-0">
										<h3 className="break-words">
											v{preview.rev} · {preview.plan.goal}
										</h3>
										<div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-caption text-secondary">
											<span className="flex min-w-0 items-center gap-1.5">
												<Avatar avatar={members.find((m) => m.id === preview.plan.delivery_owner)?.avatar ?? null} name={name(preview.plan.delivery_owner ?? "")} size="s24" />
												<span className="truncate">
													{name(preview.plan.delivery_owner ?? "")} · {ct("交付负责人")}
												</span>
											</span>
											<span>
												{delivered}/{preview.plan.nodes.length} {ct("步骤已交付")}
											</span>
										</div>
									</div>
									<span className="shrink-0 rounded-full bg-muted px-2.5 py-1 text-caption text-mark">{ct(phaseLabel(preview.delivery?.phase))}</span>
								</div>
								{prior && (
									<div className="mt-3 flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg bg-muted px-3 py-2 text-caption text-secondary">
										<MIcon name="history" size={15} />
										<span>
											{ct("相比")} v{prior.rev} · {ct("已重做步骤")}
										</span>
										{prior.changed.map((n) => (
											<span key={n} className="rounded-md bg-paper px-2 py-0.5 text-control">
												{n + 1}
											</span>
										))}
									</div>
								)}
								<p className="mt-3 whitespace-pre-wrap break-words">
									<b className="font-medium">{ct("验收要求")}</b> · {preview.plan.criteria}
								</p>
								<div className="mt-3 rounded-lg bg-muted p-3 text-control">
									<div className="mb-2 text-caption text-secondary">{ct("交付证据")}</div>
									<div className="flex flex-col gap-2">
										<div className="flex items-start gap-2">
											<span className={reviewState === "passed" ? "text-mark" : reviewState === "failed" ? "text-danger" : "text-secondary"}>
												<MIcon name={reviewState === "passed" ? "check_circle" : reviewState === "failed" ? "warning" : "info"} size={16} />
											</span>
											<span className="min-w-0 flex-1">{ct("独立文本复核")}</span>
											<span className={"text-caption " + (reviewState === "passed" ? "text-mark" : reviewState === "failed" ? "text-danger" : "text-secondary")}>
												{ct(reviewState === "passed" ? "文本复核通过" : reviewState === "failed" ? "复核未通过" : reviewState === "pending" ? "最后一步独立复核交付文本" : "未启用")}
											</span>
										</div>
										<div className="flex items-start gap-2">
											<span className={results.length && passed === results.length ? "text-mark" : "text-secondary"}>
												<MIcon name={results.length && passed === results.length ? "check_circle" : "info"} size={16} />
											</span>
											<span className="min-w-0 flex-1">{ct("产物检查")}</span>
											<span className="text-caption text-secondary">{results.length ? passed + "/" + results.length : ct("未配置")}</span>
										</div>
										<div className="flex items-start gap-2">
											<span className="text-secondary">
												<MIcon name="info" size={16} />
											</span>
											<span className="min-w-0 flex-1">{ct("实际环境未验证")}</span>
										</div>
										{!!preview.delivery?.failed && (
											<div className="flex items-start gap-2 text-danger">
												<span>
													<MIcon name="warning" size={16} />
												</span>
												<span className="min-w-0 flex-1">
													{ct("工具失败记录")} · {preview.delivery.failed}
												</span>
											</div>
										)}
									</div>
								</div>
								<div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-caption text-secondary">
									<span className="break-all font-mono" title={preview.delivery?.digest}>
										{ct("证据摘要")} · {preview.delivery?.digest?.slice(0, 12)}
									</span>
									<span>{ct("仅显示回复摘录，完整内容请查看执行记录。")}</span>
								</div>
								{preview.plan.nodes.map((node, i) => {
									const entry = preview.delivery?.entries?.[i];
									const owner = members.find((m) => m.id === node.owner);
									const reviewer = preview.plan.independent_review && i === preview.plan.nodes.length - 1;
									const status = reviewer ? (preview.review_passed === false ? "复核未通过" : preview.review_passed === true ? "复核通过" : "等待复核") : entry ? "已交付" : "暂无回复";
									return (
										<details
											key={i}
											className="my-1 rounded-lg border border-solid border-edge py-1 text-control"
											onToggle={(event) => {
												const visible = event.currentTarget.open;
												if (entry) expand((old) => ({ ...old, [entry.turn]: visible }));
											}}
										>
											<summary className="flex cursor-pointer list-none items-center gap-2 px-2 py-1">
												<span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-muted text-caption font-medium text-ink">{i + 1}</span>
												<Avatar avatar={owner?.avatar ?? null} name={owner?.name} size="s24" />
												<span className="min-w-0 flex-1 break-words">
													<b className="block truncate font-medium">{node.title}</b>
													<small className="text-caption text-secondary">{name(node.owner)}</small>
												</span>
												<span className={"shrink-0 text-caption " + (status === "复核未通过" ? "text-danger" : status === "已交付" || status === "复核通过" ? "text-mark" : "text-secondary")}>{ct(status)}</span>
												<MIcon name="expand_more" size={16} />
											</summary>
											{entry && (
												<div className="border-0 border-t border-solid border-edge px-2 pt-2">
													<small className="block break-all text-secondary">
														SHA-256 · {entry.output}
														{entry.workspace?.result && " · " + entry.workspace.result}
													</small>
													{expanded[entry.turn] && <Excerpt body={preview.turns[i]?.output ?? ""} />}
												</div>
											)}
										</details>
									);
								})}
								{preview.delivery?.phase === "ready" && <p className="mt-3 text-caption text-secondary">{ct("提交后会在会话中发布核对摘要，不会自动签收、提交代码或发布。")}</p>}
							</>
						)}
					</Sheet>
				</div>
			)}
		</>
	);
}
