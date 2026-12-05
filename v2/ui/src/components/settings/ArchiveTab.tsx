// ArchiveTab — the attic door. Archiving means OUT OF SIGHT (the sidebar
// carries no trace), and this tab is the single recovery entrance: archived
// workspaces and sessions listed plainly, each one click from coming home.
// Session rows come from the on-disk archive scan (structure-preserving —
// the encoded project dir travels with the file, so restore is a move back,
// no manifest, no guesswork).
import { useCallback, useEffect, useState } from "react";
import { useAtomValue, useSetAtom } from "jotai";
import { loadProjectsAtom, loadSessionsAtom, projectsAtom, toastAtom } from "../../atoms";
import { bridge, type ScannedSession } from "../../bridge";
import { useT } from "../../i18n";
import { MIcon } from "../MIcon";

function formatSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

function formatWhen(ms: number): string {
  if (!ms) return "";
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function ArchiveTab() {
  const t = useT();
  const projects = useAtomValue(projectsAtom);
  const loadProjects = useSetAtom(loadProjectsAtom);
  const loadSessions = useSetAtom(loadSessionsAtom);
  const setToast = useSetAtom(toastAtom);
  const [archivedSessions, setArchivedSessions] = useState<ScannedSession[] | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      setArchivedSessions(await bridge.sessionsListArchived());
      setError(null);
    } catch (e) {
      setError(String(e));
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const archivedProjects = projects.filter((p) => p.archived);

  const restoreProject = (id: string) => {
    void (async () => {
      setBusyKey(`p:${id}`);
      try {
        await bridge.projectsSetArchived(id, false);
        await loadProjects();
        setToast(t("工作区已恢复——已回到侧栏"));
      } catch (e) {
        setToast(String(e));
      } finally {
        setBusyKey(null);
      }
    })();
  };

  const restoreSession = (path: string) => {
    void (async () => {
      setBusyKey(`s:${path}`);
      try {
        await bridge.sessionsRestoreArchived(path);
        await Promise.all([refresh(), loadSessions()]);
        setToast(t("会话已恢复——已回到侧栏列表"));
      } catch (e) {
        setToast(String(e));
      } finally {
        setBusyKey(null);
      }
    })();
  };

  const emptyProjects = archivedProjects.length === 0;
  const emptySessions = (archivedSessions ?? []).length === 0;

  return (
    <section className="settings-section">
      <div className="settings-section-title">{t("归档")}</div>
      <div className="archive-intro">{t("归档的内容从侧栏彻底隐去，在这里可以随时恢复——文件始终原样保留，什么都没丢")}</div>

      {!emptyProjects && (
        <>
          <div className="archive-group-title">{t("已归档的工作区")}</div>
          {archivedProjects.map((p) => (
            <div key={p.id} className="archive-row">
              <div className="archive-row-text">
                <div className="archive-row-title">{p.name}</div>
                <div className="archive-row-meta fleet-mono">{p.path}</div>
              </div>
              <button type="button" className="btn" disabled={busyKey !== null} onClick={() => restoreProject(p.id)}>
                <MIcon name="undo" size={13} /> {busyKey === `p:${p.id}` ? t("恢复中…") : t("恢复")}
              </button>
            </div>
          ))}
        </>
      )}

      {!emptySessions && (
        <>
          <div className="archive-group-title">{t("已归档的会话")}</div>
          {(archivedSessions ?? []).map((s) => (
            <div key={s.id} className="archive-row">
              <div className="archive-row-text">
                <div className="archive-row-title">{s.custom_title?.trim() || s.first_user_text?.trim() || s.id}</div>
                <div className="archive-row-meta fleet-mono">
                  {formatWhen(s.modified_ms)} · {formatSize(s.size_bytes)}
                  {s.cwd ? ` · ${s.cwd}` : ""}
                </div>
              </div>
              <button type="button" className="btn" disabled={busyKey !== null} onClick={() => restoreSession(s.path)}>
                <MIcon name="undo" size={13} /> {busyKey === `s:${s.path}` ? t("恢复中…") : t("恢复")}
              </button>
            </div>
          ))}
        </>
      )}

      {archivedSessions === null && !error && <div className="archive-empty">{t("正在读取归档…")}</div>}
      {error && <div className="archive-empty">{t("读取归档失败：{err}").replace("{err}", error)}</div>}
      {archivedSessions !== null && emptyProjects && emptySessions && <div className="archive-empty">{t("没有已归档的内容")}</div>}
    </section>
  );
}
