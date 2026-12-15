import { useState } from "react";
import type { Employee } from "../company";
import { ct } from "../companyCopy";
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
	return (
		<>
			{item.alerts?.map((a) => (
				<p key={`${a.node}:${a.kind}`} className="my-2 rounded-lg bg-muted p-2 text-caption" role="status">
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
							<span className="text-secondary">{ct(d.phase === "ready" ? "待提交交付包" : d.phase === "submitted" ? "待你验收" : "已验收")}</span>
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
							<div role="group" aria-label={ct("版本核对")} className="mb-3 flex flex-wrap gap-2">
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
								<b>
									{ct("独立文本复核")} · {name(historical.reviewer)}
								</b>
								<div className="rounded-lg bg-muted p-3">
									<b className="text-danger">{ct("退回原因")}</b>
									<p className="whitespace-pre-wrap">{historical.reason}</p>
								</div>
								<p>
									{ct("原步骤")} {historical.node + 1} · {historical.title}
								</p>
								<p>
									{ct("修正要求")} · {historical.correction}
								</p>
								<p>
									{ct("已重做步骤")} · {historical.changed.map((n) => n + 1).join(" / ")}
								</p>
								<small className="break-all text-secondary">
									{ct("候选摘要")} · SHA-256 · {historical.candidate}
								</small>
								<p className="text-secondary">{ct("旧版仅供核对，不能提交或签收。")}</p>
							</section>
						) : (
							<>
								<h3 className="break-words">
									v{preview.rev} · {preview.plan.goal}
								</h3>
								<p className="text-caption text-secondary">
									{ct("交付负责人")} · {name(preview.plan.delivery_owner ?? "")} · {preview.delivery?.digest?.slice(0, 12)}
								</p>
								<p className="whitespace-pre-wrap break-words">
									{ct("验收要求")} · {preview.plan.criteria}
								</p>
								<div className="flex flex-col gap-2 rounded-lg bg-muted p-3 text-control">
									<span>
										{ct("独立文本复核")} · {ct(preview.review_passed === true ? "文本复核通过" : "未启用")}
									</span>
									<span>
										{ct("产物检查")} · {preview.quality?.results.length ? `${preview.quality.results.filter((x) => x.state === "passed").length}/${preview.quality.results.length}` : ct("未配置")}
									</span>
									<span>{ct("实际环境未验证")}</span>
									{!!preview.delivery?.failed && (
										<span className="text-danger">
											{ct("工具失败记录")} · {preview.delivery.failed}
										</span>
									)}
								</div>
								<small className="text-secondary">{ct("仅显示回复摘录，完整内容请查看执行记录。")}</small>
								{preview.plan.nodes.map((node, i) => {
									const entry = preview.delivery?.entries?.[i];
									return (
										<details
											key={i}
											className="my-2 break-words border-0 border-b border-solid border-edge py-2 text-control"
											onToggle={(event) => {
												const visible = event.currentTarget.open;
												if (entry) expand((old) => ({ ...old, [entry.turn]: visible }));
											}}
										>
											<summary className="cursor-pointer">
												{i + 1} · {name(node.owner)} · {node.title}
											</summary>
											{entry && (
												<small className="block break-all text-secondary">
													SHA-256 · {entry.output}
													{entry.workspace?.result && ` · ${entry.workspace.result}`}
												</small>
											)}
											{entry && expanded[entry.turn] && <Excerpt body={preview.turns[i]?.output ?? ""} />}
										</details>
									);
								})}
								{preview.delivery?.phase === "ready" && <p className="text-caption text-secondary">{ct("提交后会在会话中发布核对摘要，不会自动签收、提交代码或发布。")}</p>}
							</>
						)}
					</Sheet>
				</div>
			)}
		</>
	);
}
