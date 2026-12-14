import { useEffect, useState } from "react";
import { ct } from "../companyCopy";
import { Sheet } from "../pages/StaffControls";
import { workApi, type SceneBoard, type ScenePreview, type SceneVersion, type SceneWrite } from "./api";

const labels: Record<string, string> = {
	manual: "手动现场",
	protection: "保护现场",
	restored: "恢复结果",
	merged: "合并结果",
	variant: "方案快照",
	node: "节点交付",
	input: "节点输入",
	handoff: "交接现场",
};
function title(v: SceneVersion) {
	return [ct(labels[v.kind] ?? "工作现场"), v.id.slice(0, 8), new Date(v.created).toLocaleString()].join(" · ");
}
function useScenes(roomId: string) {
	const [board, set] = useState<SceneBoard>(),
		[error, fail] = useState(false),
		[revision, refresh] = useState(0);
	useEffect(() => {
		let live = true;
		set(undefined);
		fail(false);
		void workApi.scenes(roomId).then(
			(data) => {
				if (live) set(data);
			},
			() => {
				if (live) fail(true);
			},
		);
		return () => {
			live = false;
		};
	}, [roomId, revision]);
	return { board, error, refresh: () => refresh((n) => n + 1) };
}
export function ScenePicker({
	roomId,
	locked,
	selected,
	choose,
}: {
	roomId: string;
	locked: boolean;
	selected?: string;
	choose: (id?: string) => void;
}) {
	const { board } = useScenes(roomId);
	if (locked)
		return selected ? (
			<p>
				{ct("节点独立工作树")} · {selected.slice(0, 8)}
			</p>
		) : null;
	if (!board || board.pending) return null;
	return (
		<details>
			<summary className="cursor-pointer">
				{ct("节点独立工作树")} · {selected?.slice(0, 8) ?? ct("未启用")}
			</summary>
			<p className="my-2 text-caption text-secondary">
				{ct("每个执行节点从所选现场和上游交付创建独立副本。仅修改已有文本，完成后手动合并。工作树不是沙箱。")}
			</p>
			{!board.versions.length && <p>{ct("先在版本页保存工作现场。")}</p>}
			<div className="flex max-h-48 flex-col gap-1 overflow-y-auto">
				{board.versions.map((v) => (
					<button
						type="button"
						key={v.id}
						aria-pressed={selected === v.id}
						className={"co-btn is-sm shrink-0 " + (selected === v.id ? "is-primary" : "")}
						onClick={() => choose(selected === v.id ? undefined : v.id)}
					>
						{title(v)}
					</button>
				))}
			</div>
		</details>
	);
}

type Dialog = { label: string; request: SceneWrite; preview?: ScenePreview };
export function Scenes({ roomId, reload }: { roomId: string; reload: () => void }) {
	const { board, error, refresh } = useScenes(roomId);
	const [dialog, open] = useState<Dialog>(),
		[busy, lock] = useState(false),
		[problem, fail] = useState("");
	const pending = board?.pending;
	function ask(label: string, request: SceneWrite) {
		fail("");
		open({ label, request });
	}
	async function inspect(id: string, merge: boolean) {
		if (busy) return;
		lock(true);
		fail("");
		try {
			const preview = await workApi.scenePreview(roomId, id, merge);
			if (!preview.changes.length) {
				fail(ct("现场没有差异。"));
				return;
			}
			open({
				label: merge ? "合并到会话" : "恢复工作现场",
				preview,
				request: { action: "apply", id, merge, token: preview.token, choices: {} },
			});
		} catch {
			fail(ct("无法比较，请检查工作树、暂存区及进行中的任务。"));
		} finally {
			lock(false);
		}
	}
	const request = dialog?.request;
	const disabled =
		request?.action === "apply" && dialog?.preview?.changes.some((c) => c.conflict && !Object.hasOwn(request.choices, c.file));
	const update = async () => {
		if (!request) return;
		try {
			await workApi.sceneWrite(roomId, request);
			fail("");
		} catch (e) {
			refresh();
			throw Error(ct("未能确认操作，请刷新并核对现场。") + " " + String(e));
		}
		refresh();
		reload();
	};
	return (
		<section className="my-3 border-0 border-y border-solid border-edge py-3 text-caption">
			<div className="flex items-center justify-between gap-2">
				<b className="text-control">{ct("工作现场")}</b>
				<button className="co-btn is-sm" disabled={!board || !!pending || busy} onClick={() => ask("保存现场", { action: "save" })}>
					{ct("保存现场")}
				</button>
			</div>
			{error ? (
				<button className="co-btn is-ghost is-sm" onClick={refresh}>
					{ct("无法读取现场，点击重试")}
				</button>
			) : !board ? (
				<p>{ct("读取中…")}</p>
			) : pending ? (
				<div role="alert">
					<p className="my-2 text-danger">{ct("上次恢复尚未完成。核对后可继续，也可退回保护现场。")}</p>
					{[false, true].map((undo) => {
						const label = undo ? "退回保护现场" : "继续恢复";
						return (
							<button key={label} className="co-btn is-sm" onClick={() => ask(label, { action: "recover", id: pending, undo })}>
								{ct(label)}
							</button>
						);
					})}
				</div>
			) : (
				<>
					{!board.versions.length && <p className="mt-2 text-secondary">{ct("可保存已跟踪文本，随后恢复、分叉或交给任务。")}</p>}
					<div className="max-h-64 overflow-y-auto">
						{board.versions.map((v) => (
							<details key={v.id} className="mt-2 break-words">
								<summary className="cursor-pointer">{title(v)}</summary>
								<div className="my-2 text-secondary">
									{v.digest.slice(0, 12)} · {ct("任务记录")} {v.tasks}
								</div>
								<div className="flex flex-wrap gap-1">
									<button className="co-btn is-sm" disabled={busy} onClick={() => void inspect(v.id, false)}>
										{ct("预览恢复")}
									</button>
									<button className="co-btn is-sm" disabled={busy} onClick={() => ask("从此现场分叉", { action: "fork", id: v.id })}>
										{ct("从此现场分叉")}
									</button>
									{board.copies.some((c) => c.result === v.id) && (
										<button className="co-btn is-sm" disabled={busy} onClick={() => void inspect(v.id, true)}>
											{ct("预览合并")}
										</button>
									)}
								</div>
							</details>
						))}
					</div>
					{board.copies.length > 0 && (
						<details className="mt-3">
							<summary className="cursor-pointer">
								{ct("独立副本")} · {board.copies.length}
							</summary>
							{board.copies.map((c) => (
								<div key={c.id} className="my-2 break-all">
									<b>
										{c.turn ? ct("节点副本") : ct("方案副本")} · {c.id.slice(0, 8)}
									</b>
									<p className="text-secondary">{c.path}</p>
									{c.phase !== "ready" ? (
										<p className="text-danger">{ct("副本未就绪，请核对目录和分支。")}</p>
									) : (
										!c.turn && (
											<button className="co-btn is-sm" onClick={() => ask("保存方案快照", { action: "capture", id: c.id })}>
												{ct("保存方案快照")}
											</button>
										)
									)}
								</div>
							))}
						</details>
					)}
				</>
			)}
			{problem && (
				<p role="alert" className="mt-2 break-words text-danger">
					{problem}
				</p>
			)}
			{dialog && request && (
				<div className="staff">
					<Sheet
						name={ct(dialog.label)}
						wide={!!dialog.preview}
						close={() => open(undefined)}
						yes={ct("确认操作")}
						save={update}
						off={disabled}
					>
						<p className="mb-2 text-control">
							{request.action === "fork"
								? ct("将创建新分支和工作树，复制此现场的已跟踪文本。保留原目录。")
								: request.action === "save" || request.action === "capture"
									? ct("仅保存本地已跟踪的普通文本。最多 512 个文件，每份 512 KiB，合计 16 MiB。请确认不含私密资料。")
									: ct("只替换会话副本中的文件。保留保护现场，不回退聊天、任务或外部操作。")}
						</p>
						{"id" in request && <p className="mb-2 break-all text-caption text-secondary">{request.id}</p>}
						{request.action === "apply" &&
							dialog.preview?.changes.map((c) => (
								<details key={c.file} open={c.conflict} className="mb-3 break-words">
									<summary className="cursor-pointer">
										{c.file} {c.conflict && <b className="text-danger">{ct("冲突")}</b>}
									</summary>
									{c.conflict && (
										<>
											<small>{ct("共同基线")}</small>
											<pre className="max-h-40 overflow-auto whitespace-pre-wrap break-all text-caption">{c.base}</pre>
										</>
									)}
									{(["current", "incoming"] as const).map((side) => (
										<div key={side} className="my-2">
											<button
												type="button"
												disabled={!c.conflict}
												aria-pressed={request.choices[c.file] === side}
												className={"co-btn is-sm " + (request.choices[c.file] === side ? "is-primary" : "")}
												onClick={() => open({ ...dialog, request: { ...request, choices: { ...request.choices, [c.file]: side } } })}
											>
												{ct(side === "current" ? "保留当前文件" : "采用目标文件")}
											</button>
											<pre className="max-h-40 overflow-auto whitespace-pre-wrap break-all text-caption">
												{side === "current" ? c.before : c.after}
											</pre>
										</div>
									))}
								</details>
							))}
					</Sheet>
				</div>
			)}
		</section>
	);
}
