import { useRef, useState } from "react";
import { useT } from '../i18n';
import type { QueuedMessage } from "../atoms";

/// Mid-turn intent queue, rendered directly above the composer. One row per
/// message, actions inline — this is a density-first utility surface, not a
/// reading surface. Visual weight stays demoted (intentions, not facts); the
/// left accent tick carries the queue identity. Rows expand in place for long
/// text; editing is never inline — the composer IS the editor, content is
/// refunded there.
///
/// Order is semantic: the head is what goes out next, so rows can be dragged
/// (or moved with the keyboard on the grip) to choose which instruction runs
/// first. Reordering is live — the row follows the pointer instead of waiting
/// for a drop indicator, which keeps state and pixels identical at all times.

export interface QueueStripProps {
  items: QueuedMessage[];
  working: boolean;
  onInsert: (item: QueuedMessage) => void;
  onEdit: (item: QueuedMessage) => void;
  onRemove: (item: QueuedMessage) => void;
  onReorder: (from: number, to: number) => void;
}

export function QueueStrip({ items, working, onInsert, onEdit, onRemove, onReorder }: QueueStripProps) {
  const t=useT();
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const dragIndexRef = useRef<number | null>(null);

  /// Which row is under this pointer Y? Measured live from the DOM because the
  /// list is reordered on every crossing (the dragged row's own slot included).
  const indexAt = (clientY: number): number => {
    const rows = listRef.current?.querySelectorAll<HTMLElement>("[data-queue-row]");
    if (!rows || rows.length === 0) return -1;
    for (let i = 0; i < rows.length; i++) {
      const rect = rows[i].getBoundingClientRect();
      if (clientY < rect.top + rect.height / 2) return i;
    }
    return rows.length - 1;
  };

  const endDrag = () => {
    dragIndexRef.current = null;
    setDraggingId(null);
  };

  if (items.length === 0) return null;
  return (
    <div className="queue-strip">
      <div className="queue-strip-head">{t("队列")} · {items.length}</div>
      <div className="queue-strip-list" ref={listRef}>
        {items.map((item, index) => {
          const expanded = expandedId === item.id;
          const firstLine = item.text.split("\n")[0].trim() || (item.images.length > 0 ? t("[图片]") : t("（空）"));
          return (
            <div
              key={item.id}
              className={"queue-item" + (expanded ? " is-open" : "") + (draggingId === item.id ? " is-dragging" : "")}
              data-queue-row
            >
              <div className="queue-item-row">
                <button
                  type="button"
                  className="queue-grip"
                  aria-label={t("拖动调整顺序")}
                  title={t("拖动调整顺序（聚焦后可用 ↑ ↓ 移动）")}
                  onPointerDown={(event) => {
                    if (event.button !== 0) return;
                    event.preventDefault();
                    event.currentTarget.setPointerCapture(event.pointerId);
                    dragIndexRef.current = index;
                    setDraggingId(item.id);
                  }}
                  onPointerMove={(event) => {
                    if (dragIndexRef.current === null) return;
                    const target = indexAt(event.clientY);
                    if (target < 0 || target === dragIndexRef.current) return;
                    onReorder(dragIndexRef.current, target);
                    dragIndexRef.current = target;
                  }}
                  onPointerUp={(event) => {
                    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
                    endDrag();
                  }}
                  onPointerCancel={endDrag}
                  onKeyDown={(event) => {
                    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
                    event.preventDefault();
                    const target = event.key === "ArrowUp" ? index - 1 : index + 1;
                    if (target < 0 || target >= items.length) return;
                    onReorder(index, target);
                  }}
                >
                  <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
                    <circle cx="3" cy="2" r="1" />
                    <circle cx="7" cy="2" r="1" />
                    <circle cx="3" cy="5" r="1" />
                    <circle cx="7" cy="5" r="1" />
                    <circle cx="3" cy="8" r="1" />
                    <circle cx="7" cy="8" r="1" />
                  </svg>
                </button>
                <button
                  type="button"
                  className="queue-item-main"
                  onClick={() => setExpandedId(expanded ? null : item.id)}
                  title={expanded ? t("收起") : t("展开全文")}
                >
                  <span className="queue-item-text">{firstLine}</span>
                </button>
                {item.images.length > 0 && <span className="queue-item-badge">{t("图×")}{item.images.length}</span>}
                {item.text.length > 80 && <span className="queue-item-badge">{item.text.length}{t("字")}</span>}
                {item.held?<span className="queue-item-badge">{t('待核对，不会自动重发')}</span>:item.sending?<span className="queue-item-badge">{t('正在等待发送回执')}</span>:<button type="button" className="queue-act is-primary" onClick={() => onInsert(item)}>
                  {working ? t("插入") : t("发送")}
                </button>}
                <button type="button" className="queue-act" disabled={item.sending} onClick={() => onEdit(item)}>
                  {item.held?t("核对后编辑"):t("修改")}
                </button>
                <button type="button" className="queue-act is-danger" disabled={item.sending} onClick={() => onRemove(item)}>
                  删除
                </button>
              </div>
              {expanded && (
                <div className="queue-item-full">
                  {item.text || t("（无文本）")}
                  {item.images.length > 0 && (
                    <div className="queue-item-thumbs">
                      {item.images.map((img) => (
                        <img key={img.id} src={img.preview} alt={t("队列图片")} />
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
