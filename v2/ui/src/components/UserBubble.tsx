// UserBubble — the chat user's message card. Shared verbatim between ordinary
// sessions and Nuwa's forge lanes so the two surfaces cannot drift apart again.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { MIcon } from "./MIcon";

/// User bubble actions — copy / edit-resend / fork / delete. file-level
/// rewind was deliberately rejected: git+AI covers it better (arbitrary
/// commit precision vs checkpoint granularity), and delete already owns
/// conversation-level rollback.
export interface UserBubbleActions {
  onCopy: () => void;
  onEditResend: () => void;
  onFork: () => void;
  onDelete: () => void;
  /// mutation in flight — action row stays visible but inert
  busy: boolean;
}

/// Timestamp in v1's `MM/DD HH:mm` — the bubble's provenance line.
function formatBubbleTime(iso?: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  const hh = String(d.getHours()).padStart(2, "0");
  const mi = String(d.getMinutes()).padStart(2, "0");
  return `${mm}/${dd} ${hh}:${mi}`;
}

/// User bubble with 8-line clamp for long messages — long instructions
/// must not dominate the timeline (v1 proven pattern). below the body:
/// timestamp right-aligned + hover-revealed action bar (v1 layout).
/// attachment zone — the bubble's second layer. images are real thumbnails
/// (the byte itself is the recognition cue), pastes are document cards with
/// size meta + first-line preview. both open their own viewing stage;
/// neither ever degenerates into bracket-litter inside the prose.
function AttachmentZone({ attachments }: { attachments: import("../atoms").BubbleAttachment[] }) {
  const [zoomImg, setZoomImg] = useState<import("../atoms").BubbleAttachment | null>(null);
  const [viewPaste, setViewPaste] = useState<import("../atoms").BubbleAttachment | null>(null);
  useEffect(() => {
    if (!zoomImg && !viewPaste) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { setZoomImg(null); setViewPaste(null); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [zoomImg, viewPaste]);
  return (
    <>
      <div className="att-zone">
        {attachments.map((att, i) => att.kind === "image" ? (
          <button key={i} className="att-img" onClick={(e) => { e.stopPropagation(); setZoomImg(att); }}>
            <img src={`data:${att.mimeType};base64,${att.data}`} alt="粘贴的图片" />
          </button>
        ) : (
          <button key={i} className="att-paste" onClick={(e) => { e.stopPropagation(); setViewPaste(att); }}>
            <span className="att-paste-tile"><MIcon name="article" size={16} /></span>
            <span className="att-paste-meta">
              <span className="att-paste-title">粘贴文本 · {(att.chars ?? 0).toLocaleString()} 字</span>
              <span className="att-paste-preview">{att.preview}</span>
            </span>
          </button>
        ))}
      </div>
      {zoomImg && createPortal(
        <div className="img-lightbox" onClick={() => setZoomImg(null)}>
          <img className="img-lightbox-img" src={`data:${zoomImg.mimeType};base64,${zoomImg.data}`} alt="粘贴的图片" />
        </div>,
        document.body,
      )}
      {viewPaste && createPortal(
        <div className="paste-preview-stage" onClick={() => setViewPaste(null)}>
          <div className="paste-preview-panel" onClick={(e) => e.stopPropagation()}>
            <div className="paste-preview-head">
              <span className="paste-preview-title">
                粘贴文本 · {(viewPaste.chars ?? 0).toLocaleString()} 字 · {(viewPaste.lines ?? 0).toLocaleString()} 行
              </span>
              <button className="paste-preview-close" onClick={() => setViewPaste(null)}>
                <MIcon name="close" size={15} />
              </button>
            </div>
            <pre className="paste-preview-body">{viewPaste.content}</pre>
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}

export function UserBubble({ text, ts, actions, attachments }: { text: string; ts?: string; actions?: UserBubbleActions; attachments?: import("../atoms").BubbleAttachment[] }) {
  const [expanded, setExpanded] = useState(false);
  // collapse scroll-restoration: expanding a long bubble then scrolling deep
  // into it and collapsing must return the viewport where the operator was —
  // without this the shrink yanks the ground away (operator-reported defect)
  const anchorRef = useRef<HTMLDivElement>(null);
  const scrollBeforeExpand = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (!expanded && scrollBeforeExpand.current != null) {
      const scroller = anchorRef.current?.closest(".timeline");
      if (scroller) scroller.scrollTop = scrollBeforeExpand.current;
      scrollBeforeExpand.current = null;
    }
  }, [expanded]);
  const [copied, setCopied] = useState(false);
  const lines = text.split("\n").length;
  const long = lines > 8 || text.length > 400;
  const time = formatBubbleTime(ts);
  return (
    <div className="tl-user-wrap">
      <div className="tl-user-anchor" ref={anchorRef}>
        <div className={`tl-user-bubble${expanded ? " is-expanded" : ""}${long ? " is-long" : ""}`}>

        {text}
        {attachments && attachments.length > 0 && <AttachmentZone attachments={attachments} />}
        {long && (
          <button className="tl-user-expand" onClick={() => {
            if (!expanded) {
              const scroller = anchorRef.current?.closest(".timeline");
              scrollBeforeExpand.current = scroller ? scroller.scrollTop : null;
            }
            setExpanded(!expanded);
          }}>
            {expanded ? "收起" : "展开"}
          </button>
        )}
      </div>

      {actions && (
          <div className={`tl-user-actions${actions.busy ? " is-busy" : ""}`}>
              <button
                className="tl-user-action"
                data-tip="复制"
                onClick={() => {
                  actions.onCopy();
                  setCopied(true);
                  setTimeout(() => setCopied(false), 1200);
                }}
              >
                <MIcon name={copied ? "check" : "content_copy"} size={15} />
              </button>
              <button className="tl-user-action" data-tip="修改提示词重新发送" onClick={actions.onEditResend} disabled={actions.busy}>
                <MIcon name="edit" size={15} />
              </button>
              <button className="tl-user-action" data-tip="从此处分叉新会话" onClick={actions.onFork} disabled={actions.busy}>
                <MIcon name="fork_right" size={15} />
              </button>
              <button className="tl-user-action is-danger" data-tip="删除这条及之后" onClick={actions.onDelete} disabled={actions.busy}>
                <MIcon name="delete" size={15} />
              </button>
          </div>
        )}
      </div>
        {time && (
          <div className="tl-user-foot">
            <time className="tl-user-time">{time}</time>
          </div>
        )}
    </div>
  );
}


