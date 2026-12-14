import { useEffect, useRef, useState } from "react";
import { ct } from "../companyCopy";
import { B } from "../pages/StaffControls";
import { workApi, type ProjectBaseline } from "./api";

/** Inspect only on demand. A clean repo is not consent to create a branch. */
export function WorkspaceChoice({
	projectId,
	head,
	select,
}: {
	projectId: string;
	head: string | null;
	select: (head: string | null) => void;
}) {
	const [value, set] = useState<ProjectBaseline | null>(null),
		[busy, lock] = useState(false),
		[error, fail] = useState("");
	const seq = useRef(0);
	useEffect(
		() => () => {
			seq.current++;
		},
		[projectId],
	);
	async function inspect() {
		const ticket = ++seq.current;
		lock(true);
		select(null);
		set(null);
		fail("");
		try {
			const baseline = await workApi.baseline(projectId);
			if (seq.current === ticket) set(baseline);
		} catch (e) {
			if (seq.current === ticket) fail(String(e));
		} finally {
			if (seq.current === ticket) lock(false);
		}
	}
	return (
		<div>
			<B c="area" disabled={busy} onClick={() => void inspect()} i="call_split">
				{ct(busy ? "读取中…" : "检测 Git 工作区")}
			</B>
			{error && (
				<p role="alert" className="red">
					{error}
				</p>
			)}
			{value && (
				<>
					<p>
						{value.root} · {value.head.slice(0, 10)}
					</p>
					{value.dirty ? (
						<p className="red">{ct("原目录有未提交内容，暂不创建工作树。请选择干净的项目或指定文件夹。")}</p>
					) : (
						<>
							<p>{ct("创建时会从此版本新建 apix/room 分支和独立工作树，不会合并、推送或部署。群成员共享工作树，它不是沙箱。")}</p>
							<B
								c="area"
								aria-pressed={!!head}
								i={head ? "check_circle" : "radio_button_unchecked"}
								onClick={() => select(head ? null : value.head)}
							>
								{ct("创建群聊时新建独立工作树")}
							</B>
						</>
					)}
				</>
			)}
		</div>
	);
}
