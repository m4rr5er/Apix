import { useState } from "react";
import type { QueuedMessage } from "../atoms";

/// Mid-turn intent queue, rendered directly above the composer. One row per
/// message, actions inline — this is a density-first utility surface, not a
/// reading surface. Visual weight stays demoted (intentions, not facts); the
/// left accent tick carries the queue identity. Rows expand in place for long
/// text; editing is never inline — the composer IS the editor, content is
/// refunded there.

export interface QueueStripProps {
  items: QueuedMessage[];
  working: boolean;
  onInsert: (item: QueuedMessage) => void;
  onEdit: (item: QueuedMessage) => void;
  onRemove: (item: QueuedMessage) => void;
}

export function QueueStrip({ items, working, onInsert, onEdit, onRemove }: QueueStripProps) {
  const [expandedId, setExpandedId] = useState<string | null>(null);
  if (items.length === 0) return null;
  return (
    <div className="queue-strip">
      <div className="queue-strip-head">队列 · {items.length}</div>
      {items.map((item) => {
        const expanded = expandedId === item.id;
        const firstLine = item.text.split("\n")[0].trim() || (item.images.length > 0 ? "[图片]" : "（空）");
        return (
          <div key={item.id} className={"queue-item" + (expanded ? " is-open" : "")}>
            <div className="queue-item-row">
              <button
                type="button"
                className="queue-item-main"
                onClick={() => setExpandedId(expanded ? null : item.id)}
                title={expanded ? "收起" : "展开全文"}
              >
                <span className="queue-item-text">{firstLine}</span>
              </button>
              {item.images.length > 0 && <span className="queue-item-badge">图×{item.images.length}</span>}
              {item.text.length > 80 && <span className="queue-item-badge">{item.text.length}字</span>}
              <button type="button" className="queue-act is-primary" onClick={() => onInsert(item)}>
                {working ? "插入" : "发送"}
              </button>
              <button type="button" className="queue-act" onClick={() => onEdit(item)}>
                修改
              </button>
              <button type="button" className="queue-act is-danger" onClick={() => onRemove(item)}>
                删除
              </button>
            </div>
            {expanded && (
              <div className="queue-item-full">
                {item.text || "（无文本）"}
                {item.images.length > 0 && (
                  <div className="queue-item-thumbs">
                    {item.images.map((img) => (
                      <img key={img.id} src={img.preview} alt="队列图片" />
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
