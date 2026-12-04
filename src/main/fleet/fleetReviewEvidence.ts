import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

/**
 * 验收证据采集：指挥蚁是纯文本补全、没有文件系统权限——验收所需的一切证据
 * （文件清单/内容/check 输出）必须由编排器采集后喂进 prompt，否则它只能
 * 幻觉「我 ls 过了文件不存在」（真实事故，见 2026-11 复盘）。
 */

export type ReviewEvidence = {
	/** workspace 文件清单（相对路径 + 大小），证明产物真实存在。 */
	files: { path: string; size: number }[];
	/** 文本产物内容（截断），供逐项核对质量与一致性。 */
	contents: { path: string; text: string; truncated: boolean }[];
	/** 采集失败说明（目录不存在等），也作为证据呈现。 */
	note?: string;
};

const SKIP_DIRS = new Set([".git", "node_modules"]);
const MAX_FILE_CONTENT_CHARS = 6000;
const MAX_TOTAL_CONTENT_CHARS = 24_000;
const MAX_FILES = 200;
const TEXT_EXTENSIONS = new Set([".js", ".cjs", ".mjs", ".ts", ".json", ".md", ".txt", ".html", ".css", ".py", ".sh", ".har", ".yml", ".yaml", ".toml", ".sql", ".csv"]);

function extOf(path: string): string {
	const idx = path.lastIndexOf(".");
	return idx === -1 ? "" : path.slice(idx).toLowerCase();
}

function walk(dir: string, root: string, out: { path: string; size: number }[]) {
	if (out.length >= MAX_FILES) return;
	let entries;
	try {
		entries = readdirSync(dir, { withFileTypes: true });
	} catch {
		return;
	}
	for (const entry of entries) {
		if (out.length >= MAX_FILES) return;
		const full = join(dir, entry.name);
		if (entry.isDirectory()) {
			if (!SKIP_DIRS.has(entry.name)) walk(full, root, out);
		} else if (entry.isFile()) {
			try {
				out.push({ path: relative(root, full).replace(/\\/g, "/"), size: statSync(full).size });
			} catch {}
		}
	}
}

export function collectReviewEvidence(workspaceDir: string | undefined): ReviewEvidence {
	if (!workspaceDir) return { files: [], contents: [], note: "workspace 目录未记录" };
	const files: { path: string; size: number }[] = [];
	try {
		walk(workspaceDir, workspaceDir, files);
	} catch (err) {
		return { files: [], contents: [], note: `workspace 读取失败：${err instanceof Error ? err.message : String(err)}` };
	}
	if (files.length === 0) return { files: [], contents: [], note: "workspace 为空（目录存在但没有任何文件）" };

	const contents: ReviewEvidence["contents"] = [];
	let total = 0;
	for (const f of files) {
		if (total >= MAX_TOTAL_CONTENT_CHARS) break;
		if (!TEXT_EXTENSIONS.has(extOf(f.path))) continue;
		try {
			const raw = readFileSync(join(workspaceDir, f.path), "utf8");
			const clipped = raw.slice(0, MAX_FILE_CONTENT_CHARS);
			contents.push({ path: f.path, text: clipped, truncated: raw.length > clipped.length });
			total += clipped.length;
		} catch {}
	}
	return { files, contents };
}

export function formatReviewEvidence(evidence: ReviewEvidence): string {
	const inventory = evidence.files.map((f) => `- ${f.path} (${f.size} bytes)`).join("\n");
	const contents = evidence.contents.map((c) => `--- ${c.path}${c.truncated ? "（截断）" : ""} ---\n${c.text}`).join("\n\n");
	return `【workspace 文件清单（真实采集，非幻觉）】\n${inventory || "（空）"}\n\n【文本产物内容】\n${contents || "（无文本产物）"}${evidence.note ? `\n\n【采集备注】${evidence.note}` : ""}`;
}
