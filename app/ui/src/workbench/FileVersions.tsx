import { useEffect, useMemo, useState } from "react";
import { ct } from "../companyCopy";
import { Sheet } from "../pages/StaffControls";
import { workApi, type FileVersion, type RestorePreview } from "./api";

const kinds = { manual: "手动快照", protection: "恢复前保护", restored: "恢复结果" };
type Props = { roomId: string; reload: () => void };

/** Only the room's own Git checkout has a local version history. */
export function FileVersions({ roomId, reload }: Props) {
	const [rows, set] = useState<FileVersion[] | null>(null);
	const [error, fail] = useState("");
	const [selected, open] = useState<FileVersion | null>(null);
	useEffect(() => {
		let live = true;
		void workApi.versions(roomId).then(
			(r) => {
				if (live) set(r);
			},
			(e) => {
				if (live) fail(String(e));
			},
		);
		return () => {
			live = false;
		};
	}, [roomId]);
	return (
		<section className="my-4">
			<b>{ct("本地文件快照")}</b>
			{error ? (
				<p role="alert" className="break-words text-danger">
					{error}
				</p>
			) : !rows ? (
				<p>{ct("读取中…")}</p>
			) : !rows.length ? (
				<p className="my-2 text-caption text-secondary">{ct("打开未暂存的文本变更，可为该文件保存快照。")}</p>
			) : null}
			{rows?.map((row) => (
				<button key={row.id} className="block w-full rounded-md py-2 text-left hover:bg-muted" onClick={() => open(row)}>
					<span className="block truncate">{row.file}</span>
					<small className="text-dim">
						{ct(kinds[row.kind])} · {new Date(row.created).toLocaleString()} · {row.digest.slice(0, 8)}
					</small>
				</button>
			))}
			{selected && <Restore key={selected.id} roomId={roomId} row={selected} reload={reload} close={() => open(null)} />}
		</section>
	);
}

/** Preserve LF/CRLF, including a missing final newline, when addressing line ranges. */
function lines(text: string) {
	return text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
}

function Restore({ roomId, row, reload, close }: Props & { row: FileVersion; close: () => void }) {
	const [preview, set] = useState<RestorePreview | null>(null);
	const [error, fail] = useState("");
	const [picked, pick] = useState<number[]>([]);
	const [whole, all] = useState(false);
	useEffect(() => {
		let live = true;
		void workApi.previewFile(roomId, row.id).then(
			(v) => {
				if (live) set(v);
			},
			(e) => {
				if (live) fail(String(e));
			},
		);
		return () => {
			live = false;
		};
	}, [roomId, row.id]);
	const [a, b] = useMemo(() => [lines(preview?.current ?? ""), lines(preview?.target ?? "")], [preview]);
	const identical = preview?.current === preview?.target;
	return (
		<div className="staff workbench-scope">
			<Sheet
				wide
				name={ct("恢复预览")}
				close={close}
				off={!preview || identical || (!whole && !picked.length)}
				yes={ct(whole ? "确认恢复整个文件" : "确认恢复选中部分")}
				save={async () => {
					if (!preview || identical) return;
					await workApi.restoreFile(roomId, row.id, preview.digest, whole ? null : picked);
					reload();
				}}
			>
				<p className="break-all">
					{row.file} · {row.digest.slice(0, 8)}
				</p>
				<p className="my-2 text-caption text-secondary">
					{ct("会先保存当前文件，仅替换会话工作树里的内容。请重新核对相关记忆和验收记录。")}
				</p>
				{error ? (
					<p role="alert" className="text-danger">
						{error}
					</p>
				) : !preview ? (
					<p>{ct("读取中…")}</p>
				) : identical ? (
					<p>{ct("当前文件与快照一致")}</p>
				) : (
					<>
						<button
							type="button"
							className={whole ? "co-btn is-primary" : "co-btn"}
							aria-pressed={whole}
							onClick={() => {
								all(!whole);
								pick([]);
							}}
						>
							{ct("整个文件")}
						</button>
						{preview.changes.length ? (
							preview.changes.map((h, i) => (
								<div className="my-3 rounded-lg bg-muted p-3" key={i}>
									<button
										type="button"
										className={picked.includes(i) || whole ? "co-btn is-sm is-primary" : "co-btn is-sm"}
										disabled={whole}
										aria-pressed={whole || picked.includes(i)}
										onClick={() => pick((prev) => (prev.includes(i) ? prev.filter((n) => n !== i) : [...prev, i].sort((x, y) => x - y)))}
									>
										{ct("变更块")} {i + 1} · L{h.start + 1}
									</button>
									<pre className="mt-2 whitespace-pre-wrap break-all text-caption text-danger">
										{a
											.slice(h.start, h.end)
											.map((s) => "− " + s)
											.join("")}
									</pre>
									<pre className="whitespace-pre-wrap break-all text-caption text-[var(--ok)]">
										{b
											.slice(h.from, h.to)
											.map((s) => "+ " + s)
											.join("")}
									</pre>
								</div>
							))
						) : (
							<>
								<p>{ct("文件较长，仅支持整份恢复。")}</p>
								<details>
									<summary>{ct("当前文件")}</summary>
									<pre className="whitespace-pre-wrap break-all text-caption">{preview.current}</pre>
								</details>
								<details>
									<summary>{ct("快照内容")}</summary>
									<pre className="whitespace-pre-wrap break-all text-caption">{preview.target}</pre>
								</details>
							</>
						)}
					</>
				)}
			</Sheet>
		</div>
	);
}
