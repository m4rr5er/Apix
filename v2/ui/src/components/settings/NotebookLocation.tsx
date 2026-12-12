import { useState } from "react";
import { useAtom } from "jotai";
import { settingsAtom } from "../../atoms";
import { useT } from "../../i18n";
import { displayFolder, notebookError, notebookIO } from "../../notebook/native";

/** Both the application settings and the editor use the same native picker and preference. */
export function useNotebookLocation() {
	const [settings, setSettings] = useAtom(settingsAtom);
	const [choosing, setChoosing] = useState(false);
	const [error, setError] = useState("");
	const t = useT();
	async function choose() {
		if (choosing || !settings) return;
		setError("");
		setChoosing(true);
		try {
			const dir = await notebookIO.choose();
			if (dir) {
				setSettings((s) => (s ? { ...s, notebook_dir: dir } : s));
				return dir;
			}
		} catch (e) {
			setError(notebookError(e, t));
		} finally {
			setChoosing(false);
		}
	}
	return { dir: settings?.notebook_dir, choose, choosing, error };
}
export function NotebookLocation() {
	const { dir, choose, choosing, error } = useNotebookLocation();
	const t = useT();
	return (
		<section className="settings-section">
			<div className="settings-section-title">{t("本地存储")}</div>
			<div className="settings-row">
				<div className="settings-row-text">
					<div className="settings-row-label">{t("笔记本文件夹")}</div>
					<div className="settings-row-hint" style={{ overflowWrap: "anywhere" }}>
						{dir ? displayFolder(dir) : t("尚未选择")}
					</div>
				</div>
				<div className="settings-row-control">
					<button className="btn" disabled={choosing} onClick={() => void choose()}>
						{t(dir ? "更改位置" : "选择文件夹")}
					</button>
				</div>
			</div>
			<p className="settings-row-hint">{t("文档自动保存至所选文件夹内的 Apix.notebook.json。更改位置会打开另一个笔记本，原文件会保留。")}</p>
			{error && (
				<p role="alert" className="state-detail">
					{error}
				</p>
			)}
		</section>
	);
}
