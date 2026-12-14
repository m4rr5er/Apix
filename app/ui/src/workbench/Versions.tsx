import { useEffect, useState } from "react";
import { bridge, type GitCommitEntry, type GitStatusEntry } from "../bridge";
import type { Room } from "../company";
import { ct } from "../companyCopy";
import { MIcon } from "../components/MIcon";
import { Sheet } from "../pages/StaffControls";
import { workApi } from "./api";
import { Scenes } from "./Scenes";
import { FileVersions } from "./FileVersions";

const labels = { staged: "已暂存", workingTree: "未暂存", untracked: "未跟踪", conflicted: "冲突" };
type Snapshot = { branch: string; changes: GitStatusEntry[]; history: GitCommitEntry[]; logError: string };
/** Read the current working directory, never auto-init, stage, or change branches. */
export function Versions({ room }: { room: Room }) {
	const [rev, reload] = useState(0),
		[value, set] = useState<Snapshot | null>(null),
		[error, fail] = useState(""),
		[file, pick] = useState<GitStatusEntry | null>(null);
	const cwd = room.cwd;
	useEffect(() => {
		let live = true;
		set(null);
		fail("");
		pick(null);
		async function load() {
			if (!cwd || !(await bridge.gitIsRepo(cwd))) throw Error(ct("工作目录未检测到 Git 仓库"));
			const [branches, changes, h] = await Promise.all([
				bridge.gitBranches(cwd),
				bridge.gitStatus(cwd),
				bridge.gitLog(cwd, 24).then(
					(history) => ({ history, logError: "" }),
					(e) => ({ history: [], logError: String(e) }),
				),
			]);
			if (live) set({ branch: branches.current || ct("分离的 HEAD"), changes, ...h });
		}
		void load().catch((e) => {
			if (live) fail(String(e));
		});
		return () => {
			live = false;
		};
	}, [cwd, rev]);
	return (
		<>
			<div className="mb-3 flex items-center gap-2">
				<MIcon name="call_split" />
				<b className="min-w-0 flex-1 truncate">{value?.branch || ct("版本")}</b>
				<button className="co-btn is-sm is-ghost" onClick={() => reload((x) => x + 1)}>
					{ct("刷新")}
				</button>
			</div>
			<div className="mb-3 break-all text-caption text-dim">{cwd}</div>
			{error ? (
				<p role="alert" className="break-words text-secondary">
					{error}
				</p>
			) : !value ? (
				<p>{ct("读取中…")}</p>
			) : (
				<>
					<b>
						{ct("工作区变更")} · {value.changes.length}
					</b>
					{value.branch === "apix/room/" + room.id && <p className="my-2 text-caption text-secondary">{ct("独立会话分支")}</p>}
					{!value.changes.length && <p className="my-2 text-caption text-secondary">{ct("此工作树没有待提交的变更")}</p>}
					{value.changes.slice(0, 200).map((f) => (
						<button
							key={f.path + ":" + f.group}
							className="flex w-full items-center gap-2 rounded-md py-2 text-left hover:bg-muted"
							title={f.path}
							onClick={() => pick(f)}
						>
							<span className="min-w-0 flex-1 truncate">{f.path}</span>
							<small className="text-secondary">{ct(labels[f.group])}</small>
						</button>
					))}
					{value.changes.length > 200 && <small>{ct("仅显示前 200 条变更")}</small>}
					{value.branch === "apix/room/" + room.id && !room.archived && (
						<>
							<Scenes key={room.id} roomId={room.id} reload={() => reload((x) => x + 1)} />
							<FileVersions key={room.id} roomId={room.id} reload={() => reload((x) => x + 1)} />
						</>
					)}
					<h3 className="mb-2 mt-5">{ct("提交历史")}</h3>
					{value.logError && <p className="break-words text-caption text-secondary">{value.logError}</p>}
					{!value.logError && !value.history.length && <p className="text-secondary">{ct("没有提交记录")}</p>}
					{value.history.map((c) => (
						<div key={c.hash} className="border-0 border-b border-solid border-edge py-2">
							<p className="break-words">{c.subject}</p>
							<small className="text-dim">
								{c.shortHash} · {c.author}
							</small>
						</div>
					))}
				</>
			)}
			{cwd && file && (
				<ReadDiff
					cwd={cwd}
					file={file}
					close={() => pick(null)}
					roomId={!room.archived && value?.branch === "apix/room/" + room.id && file.group === "workingTree" ? room.id : undefined}
					reload={() => reload((x) => x + 1)}
				/>
			)}
		</>
	);
}
function ReadDiff({
	cwd,
	file,
	close,
	roomId,
	reload,
}: {
	cwd: string;
	file: GitStatusEntry;
	close: () => void;
	roomId?: string;
	reload: () => void;
}) {
	const [digest, bind] = useState("");
	const [problem, fail] = useState("");
	useEffect(() => {
		let live = true;
		if (roomId)
			void workApi.inspectFile(roomId, file.path).then(
				(v) => {
					if (live) bind(v.digest);
				},
				(e) => {
					if (live) fail(String(e));
				},
			);
		return () => {
			live = false;
		};
	}, [roomId, file.path]);
	const [diff, set] = useState(ct("读取中…"));
	useEffect(() => {
		let live = true;
		if (file.group === "untracked") {
			set(ct("未跟踪文件没有 Git 差异"));
			return;
		}
		void bridge.gitDiffFile(cwd, file.group, file.path).then(
			(v) => {
				if (live) set(v.slice(0, 120000) + (v.length > 120000 ? "…" : "") || ct("没有可显示的差异"));
			},
			(e) => {
				if (live) set(String(e));
			},
		);
		return () => {
			live = false;
		};
	}, [cwd, file]);
	return (
		<div className="staff">
			<Sheet
				wide
				name={ct("版本对比")}
				close={close}
				yes={roomId ? ct("保存文件快照") : undefined}
				off={!digest}
				save={
					roomId
						? async () => {
								await workApi.saveFile(roomId, file.path, digest);
								reload();
							}
						: undefined
				}
			>
				{roomId && (
					<p className="my-2 text-caption text-secondary">{ct("快照将保存完整文件到本机，限未暂存的普通 UTF-8 文本，最大 512 KiB。")}</p>
				)}
				{problem && (
					<p role="alert" className="text-danger">
						{problem}
					</p>
				)}
				<p className="break-all">{file.path}</p>
				<pre className="whitespace-pre-wrap break-all text-caption">
					{diff.split("\n").map((line, i) => (
						<span key={i} className={line.startsWith("+") ? "text-[var(--ok)]" : line.startsWith("-") ? "text-danger" : ""}>
							{line}
							{"\n"}
						</span>
					))}
				</pre>
			</Sheet>
		</div>
	);
}
