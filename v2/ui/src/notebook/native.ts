import { invoke } from "@tauri-apps/api/core";
import type { Snapshot } from "./model";

/** Only native selection can change the folder. expected guards against stale renderer state. */
export const notebookIO = {
	choose: () => invoke<string | null>("notebook_choose"),
	load: (expected: string) => invoke<Snapshot>("notebook_load", { expected }),
	save: (expected: string, body: string, revision: string | null) => invoke<string>("notebook_save", { expected, body, revision }),
	export: (title: string, extension: "txt" | "html", body: string) => invoke<boolean>("notebook_export", { title, extension, body }),
};
export function displayFolder(path: string) {
	return path.replace(/^\\\\\?\\UNC\\/, "\\\\").replace(/^\\\\\?\\/, "");
}
export function notebookError(error: unknown, t: (key: string) => string) {
	const key = error instanceof Error ? error.message : String(error);
	switch (key) {
		case "notebook_conflict":
			return t("磁盘文件已发生变化。请先导出当前文档，再重新打开笔记本。");
		case "notebook_directory":
			return t("无法访问存储位置，请重新选择文件夹。");
		case "notebook_invalid":
			return t("文件格式不正确，原文件已保留。");
		case "notebook_too_large":
			return t("笔记本超过 64 MB，请精简图片或导出文档。");
		default:
			return key;
	}
}
