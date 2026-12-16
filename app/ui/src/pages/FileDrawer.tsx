// FileDrawer — project file browser docked in the session detail.
// Function-first iteration: tree navigation + read preview + filename search,
// all jailed to project roots backend-side.
import { useCallback, useEffect, useState } from "react";
import { bridge, type FileEntry } from "../bridge";
import { ContextMenu, useContextMenuState } from "../components/ContextMenu";
import { useT } from "../i18n";

interface Props {
  root: string;
  onClose: () => void;
}

export function FileDrawer({ root, onClose }: Props) {
  const t = useT();
  const [currentDir, setCurrentDir] = useState(root);
  const [entries, setEntries] = useState<FileEntry[]>([]);
  const [preview, setPreview] = useState<{ path: string; content: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [searchResults, setSearchResults] = useState<FileEntry[] | null>(null);
  const [menu, openMenu] = useContextMenuState();

  const load = useCallback(async (dir: string) => {
    try {
      const list = await bridge.filesList(dir);
      setEntries(list);
      setError(null);
    } catch (e) {
      setError(String(e));
      setEntries([]);
    }
  }, []);

  useEffect(() => {
    void load(currentDir);
  }, [currentDir, load]);

  useEffect(() => {
    if (!query.trim()) {
      setSearchResults(null);
      return;
    }
    const timer = setTimeout(() => {
      void bridge.filesSearch(root, query).then(setSearchResults).catch(() => setSearchResults([]));
    }, 250);
    return () => clearTimeout(timer);
  }, [query, root]);

  const openFile = async (entry: FileEntry) => {
    if (entry.is_dir) {
      setCurrentDir(entry.path);
      setPreview(null);
      return;
    }
    try {
      const content = await bridge.filesRead(entry.path);
      setPreview({ path: entry.path, content });
    } catch (e) {
      setPreview({ path: entry.path, content: `(${t("读取失败：")}${String(e).slice(0, 80)})` });
    }
  };

  const parentDir = () => {
    if (currentDir === root) return;
    const norm = currentDir.replace(/\\/g, "/");
    const idx = norm.lastIndexOf("/");
    if (idx > 0) {
      const parent = norm.slice(0, idx);
      if (parent.length >= root.replace(/\\/g, "/").length - 1) setCurrentDir(parent);
    }
  };

  const shown = searchResults ?? entries;

  return (
    <div className="file-drawer">
      <div className="file-drawer-head">
        <span className="file-drawer-title">{t("文件")}</span>
        <input
          className="file-drawer-search"
          placeholder={t("搜索文件名…")}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <button className="file-drawer-close" onClick={onClose} data-tip={t("关闭文件抽屉")}>
          ✕
        </button>
      </div>
      {!searchResults && (
        <div className="file-drawer-path">
          <button className="file-drawer-up" onClick={parentDir} disabled={currentDir === root} data-tip={t("上级目录")}>
            ↑
          </button>
          <span className="file-drawer-dir num-mono" data-tip={currentDir}>
            {currentDir.replace(/^.*?([^\\/]+)$/, "$1") || currentDir}
          </span>
        </div>
      )}
      {error && <div className="file-drawer-error">{error}</div>}
      <div className="file-drawer-body">
        {preview ? (
          <div className="file-preview">
            <div className="file-preview-head">
              <button className="file-drawer-up" onClick={() => setPreview(null)} data-tip={t("返回列表")}>
                ←
              </button>
              <span className="file-preview-name num-mono">{preview.path.replace(/^.*?([^\\/]+)$/, "$1")}</span>
            </div>
            <pre className="file-preview-content">{preview.content}</pre>
          </div>
        ) : (
          <div className="file-list">
            {shown.length === 0 && <div className="file-drawer-empty">{searchResults ? t("无匹配文件") : t("空目录")}</div>}
            {shown.map((entry) => (
              <button
                key={entry.path}
                className="file-row"
                onClick={() => void openFile(entry)}
                onContextMenu={(e) =>
                  openMenu(e, [
                    { label: t("打开"), action: () => void openFile(entry) },
                    { label: t("复制路径"), action: () => void navigator.clipboard.writeText(entry.path) },
                    { label: t("在文件管理器显示"), action: () => void bridge.revealPath(entry.path).catch(() => {}) },
                  ])
                }
                data-tip={entry.path}>
                <span className="file-row-icon">{entry.is_dir ? "▸" : "·"}</span>
                <span className="file-row-name">{entry.name}</span>
                {!entry.is_dir && <span className="file-row-size num-mono">{formatSize(entry.size_bytes)}</span>}
              </button>
            ))}
          </div>
        )}
        {menu && <ContextMenu {...menu} />}
      </div>
    </div>
  );
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes}B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)}K`;
  return `${(bytes / (1024 * 1024)).toFixed(1)}M`;
}
