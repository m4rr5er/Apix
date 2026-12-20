import { useState } from "react";
import { MIcon } from "./MIcon";
import { useT } from "../i18n";
import type { FileChange } from "../pages/sessionFileChanges";

const PAGE_SIZE = 5;

/**
 * Reply-end file change summary: "修改 N 个文件" covering both added and edited
 * files. Collapsed by default; expanded shows the first 5 changes and a centered
 * "Load more" button reveals 5 more per click.
 */
export function FileChangeCard({ changes }: { changes?: FileChange[] }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [limit, setLimit] = useState(PAGE_SIZE);
  if (!changes || changes.length === 0) return null;
  const totalAdd = changes.reduce((n, f) => n + f.add, 0);
  const totalDel = changes.reduce((n, f) => n + f.del, 0);
  const visible = changes.slice(0, limit);
  const remaining = changes.length - visible.length;
  const toggle = () => {
    const next = !open;
    setOpen(next);
    if (!next) setLimit(PAGE_SIZE);
  };
  return (
    <div className={`tl-file-card${open ? "" : " is-collapsed"}`}>
      <button type="button" className="tl-file-head" aria-expanded={open} onClick={toggle}>
        <span className="tl-file-chev">
          <MIcon name={open ? "keyboard_double_arrow_down" : "keyboard_arrow_right"} size={15} />
        </span>
        <span className="tl-file-title">{`${t("修改")} ${changes.length} ${t("个文件")}`}</span>
        <span className="tl-file-stat add">+{totalAdd}</span>
        {totalDel > 0 && <span className="tl-file-stat del">−{totalDel}</span>}
      </button>
      {open && (
        <>
          <div className="tl-file-list">
            {visible.map((f) => (
              <div key={f.path} className="tl-file-row" title={f.path}>
                <span className="tl-file-icon">
                  <MIcon name="data_object" size={14} />
                </span>
                <span className="tl-file-name">{f.name}</span>
                <span className="tl-file-row-stat">
                  <span className="add">+{f.add}</span>
                  {f.del > 0 && <span className="del">−{f.del}</span>}
                </span>
              </div>
            ))}
          </div>
          {remaining > 0 && (
            <div className="tl-file-more-wrap">
              <button type="button" className="tl-file-more" onClick={() => setLimit((n) => n + PAGE_SIZE)}>
                {t("加载更多")}
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
