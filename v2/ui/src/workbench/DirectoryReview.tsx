import { useEffect, useState } from "react";
import type { Employee, Room, Turn } from "../company";
import { ct } from "../companyCopy";
import { Sheet } from "../pages/StaffControls";
import { AttemptEvidence } from "./Assistance";
import { type DirectoryStatus, workApi } from "./api";

/** Never display another room's operations, even if its files overlap this room. */
export function DirectoryReview({ room, members, turns, revision }: { room: Room; members: Employee[]; turns: Turn[]; revision: number }) {
	const [status, setStatus] = useState<DirectoryStatus | null>(null);
	const [error, setError] = useState(false);
	const [reload, refresh] = useState(0);
	const [review, select] = useState<{ turnId: string; evidence: string } | null>(null);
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
	return (
		<section className="mb-3 rounded-lg border border-solid border-edge p-3">
			<b>{ct("工作目录待核对")}</b>
			{status.holds.map((hold) => (
				<div className="mt-2 text-caption" key={hold.turnId}>
					<p>
						{members.find((m) => m.id === hold.employeeId)?.name ?? ct("成员已离开")} · {new Date(hold.updated).toLocaleString()}
					</p>
					<span className="mr-2 text-danger">
						{hold.unknown && <span className="mr-2">{ct("执行结果未知")}</span>}
						{hold.missing > 0 && (
							<span>
								{ct("回执缺失")} {hold.missing}
							</span>
						)}
					</span>
					<button className="co-btn is-sm" type="button" onClick={() => select({ turnId: hold.turnId, evidence: "" })}>
						{ct("核对工作目录")}
					</button>
				</div>
			))}
			{review && current && (
				<div className="staff">
					<Sheet
						name={ct("核对工作目录")}
						close={() => select(null)}
						yes={ct("确认解除占用")}
						off={!review.evidence.trim()}
						save={async () => {
							await workApi.reviewDirectory(room.id, current.turnId, review.evidence.trim());
							refresh((n) => n + 1);
						}}
					>
						<p>{ct("请在原会话核对文件和外部操作，确认任务已停止。解除占用后，等待中的任务可以开始，暂停的任务仍需单独恢复。")}</p>
						<p className="break-all text-caption text-secondary">{room.cwd}</p>
						<AttemptEvidence roomId={room.id} id={current.turnId} />
						<label>
							{ct("核对结果")}
							<textarea
								required
								maxLength={4000}
								className="field min-h-24 w-full"
								value={review.evidence}
								onChange={(event) => select({ ...review, evidence: event.target.value })}
							/>
						</label>
					</Sheet>
				</div>
			)}
		</section>
	);
}
