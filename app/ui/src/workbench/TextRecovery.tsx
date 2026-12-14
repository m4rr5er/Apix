import { useState } from "react";
import { useSetAtom } from "jotai";
import { toastAtom } from "../atoms";
import { ct } from "../companyCopy";
import { Sheet } from "../pages/StaffControls";
import { workApi, type RecoveryPreview } from "./api";

/** A new, explicitly approved text-only request. Never retry from an effect. */
export function TextRecovery({
	roomId,
	id,
	preview,
	progress,
	reload,
}: {
	roomId: string;
	id: string;
	preview: RecoveryPreview;
	progress: string;
	reload: () => void;
}) {
	const [next, set] = useState<string | null>(null),
		toast = useSetAtom(toastAtom);
	return (
		<div className="staff mt-2">
			<button type="button" className="co-btn is-sm" onClick={() => set("")}>
				{ct("从检查点续写")}
			</button>
			{next !== null && (
				<Sheet
					name={ct("从检查点续写")}
					yes={ct("确认只读续写")}
					off={!next.trim()}
					close={() => set(null)}
					save={async () => {
						try {
							await workApi.rebuild(roomId, id, preview, next.trim());
							toast(ct("续写已保存，请核对结果后恢复派工。"));
						} catch {
							toast(ct("续写未确认，请重新核对任务和检查点。"));
						} finally {
							reload();
						}
					}}
				>
					<p className="text-caption text-secondary break-words">
						v{preview.rev} · #{preview.checkpoint} · {preview.model}
					</p>
					<p className="my-2 whitespace-pre-wrap break-words max-h-48 overflow-y-auto">
						{progress || ct("只有原任务依据，未保存进度正文。")}
					</p>
					<p className="mb-2 text-caption">{ct("将原任务、进度摘录和下一步发给原员工模型一次。不能使用工具，计划仍暂停。")}</p>
					<label>
						{ct("待完成的文字工作")}
						<textarea className="field min-h-24 w-full" value={next} maxLength={600} onChange={(e) => set(e.target.value)} />
					</label>
				</Sheet>
			)}
		</div>
	);
}
