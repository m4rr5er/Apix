import { useEffect, useState } from "react";
import type { Employee, Room, Turn } from "../company";
import { ct } from "../companyCopy";
import { TransferChoice } from "./SharedResources";
import { Sheet } from "../pages/StaffControls";
import { AttemptEvidence } from "./Assistance";
import { type DirectoryStatus, workApi } from "./api";

/** Never display another room's operations, even if its files overlap this room. */
export function DirectoryReview({ room, members, turns, revision }: { room: Room; members: Employee[]; turns: Turn[]; revision: number }) {
	const [status, setStatus] = useState<DirectoryStatus | null>(null);
	const [error, setError] = useState(false);
	const [reload, refresh] = useState(0);
	const [review, select] = useState<{ turnId: string; transfer: string; evidence: string; decisions: Record<string, string> } | null>(null);
	useEffect(() => {
		let active = true;
		void workApi.directoryStatus(room.id).then(
			(result) => {
				if (!active) return;
				setStatus(result);
				setError(false);
			},
			() => {
				if (active) setError(true);
			},
		);
		return () => {
			active = false;
		};
	}, [room.id, room.cwd, turns, revision, reload]);
	if (error)
		return (
			<button type="button" className="co-btn is-sm" onClick={() => refresh((n) => n + 1)}>
				{ct("无法获取工作目录状态")} · {ct("刷新")}
			</button>
		);
	if (!status?.blocked) return null;
	if (!status.holds.length)
		return (
			<div role="status" className="mb-3 rounded-lg bg-muted p-3 text-caption">
				{ct("工作目录正在等待其他会话核对。")}
				<button type="button" className="co-btn is-sm is-ghost" onClick={() => refresh((n) => n + 1)}>
					{ct("刷新")}
				</button>
			</div>
		);
	const current = status.holds.find((h) => h.turnId === review?.turnId);
	const stale = !!review?.transfer && !current?.queue?.some((q) => q.scope === review.transfer);
	const uncertain = current?.actions.filter((a) => a.status !== "end") ?? [];
	return (
		<section className="mb-3 rounded-lg border border-solid border-edge p-3">
			<b>{ct("工作目录待核对")}</b>
			{status.holds.map((hold) => (
				<div className="mt-2 text-caption" key={hold.turnId}>
					<p>
						{members.find((m) => m.id === hold.employeeId)?.name ?? ct("成员已离开")} · {new Date(hold.updated).toLocaleString()}
					</p>
					<span className="mr-2 text-danger">
						{hold.device && (
							<span className="block">
								{ct("设备待核对释放")} · {hold.device}
							</span>
						)}
						{hold.unknown && <span className="mr-2">{ct("执行结果未知")}</span>}
						{hold.missing > 0 && (
							<span>
								{ct("回执缺失")} {hold.missing}
							</span>
						)}
					</span>
					<button className="co-btn is-sm" type="button" onClick={() => select({ turnId: hold.turnId, transfer: "", evidence: "", decisions: {} })}>
						{ct(hold.queue?.length ? "核对并选择转交" : "核对工作目录")}
					</button>
				</div>
			))}
			{review && current && (
				<div className="staff">
					<Sheet
						name={ct("核对工作目录")}
						close={() => select(null)}
						yes={ct(review.transfer ? "确认转交并启动" : "确认解除占用")}
						off={stale || !review.evidence.trim() || uncertain.some((a) => !review.decisions[a.reference])}
						save={async () => {
							try {
								await workApi.reviewDirectory(
									room.id,
									current.turnId,
									review.evidence.trim(),
									uncertain.map((a) => ({
										reference: a.reference,
										decision: review.decisions[a.reference],
										evidence: review.evidence.trim(),
									})),
									review.transfer || null,
								);
							} catch (error) {
								throw ct(error instanceof Error ? error.message : String(error));
							} finally {
								refresh((n) => n + 1);
							}
						}}
					>
						<p>{ct("请在原会话核对文件和外部操作，确认任务已停止。解除占用后，等待中的任务可以开始，暂停的任务仍需单独恢复。")}</p>
						<p className="break-all text-caption text-secondary">{room.cwd}</p>
						{current.device && (
							<p className="break-all text-caption text-danger">
								{ct("确认设备操作已结束")}: {current.device}
							</p>
						)}
						{current.device && (!!current.queue?.length || stale) && <TransferChoice queue={current.queue ?? []} members={members} selected={review.transfer} stale={stale} choose={(transfer) => select({ ...review, transfer })} />}
						<AttemptEvidence roomId={room.id} id={current.turnId} />
						{current.hire && (
							<p className="break-all">
								{ct("已查到建档回执，请勿重复招聘")} · {current.hire}
							</p>
						)}
						{uncertain.map((a) => (
							<div className="my-2 text-caption" key={a.reference}>
								<b>
									{a.name} · {a.reference.slice(0, 10)}
								</b>{" "}
								· {ct(a.status === "failed" ? "执行失败" : "执行结果未知")}
								<div className="mt-1 flex flex-wrap gap-1">
									{[
										["applied", "已生效"],
										["absent", "未生效"],
										["resolved", "已另行处理"],
									].map(([value, label]) => (
										<button type="button" className={"co-btn is-sm " + (review.decisions[a.reference] === value ? "is-primary" : "")} key={value} aria-pressed={review.decisions[a.reference] === value} onClick={() => select({ ...review, decisions: { ...review.decisions, [a.reference]: value } })}>
											{ct(label)}
										</button>
									))}
								</div>
							</div>
						))}
						{uncertain.length > 0 && <p className="text-caption text-secondary">{ct("请逐项核对后填写依据。结果不明时请保留占用。")}</p>}
						<label>
							{ct("核对结果")}
							<textarea required maxLength={4000} className="field min-h-24 w-full" value={review.evidence} onChange={(event) => select({ ...review, evidence: event.target.value })} />
						</label>
					</Sheet>
				</div>
			)}
		</section>
	);
}
