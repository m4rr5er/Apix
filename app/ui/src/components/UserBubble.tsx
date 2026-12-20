// UserBubble — the chat user's message card. Shared verbatim between ordinary
// sessions and Nuwa's forge lanes so the two surfaces cannot drift apart again.
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { MIcon } from "./MIcon";
import { needsExpand } from "./userBubbleClamp";
import { useT } from "../i18n";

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
type BubbleAttachment = import("../atoms").BubbleAttachment;

/// Attachments live below the bubble, never inside it. Images use the same
/// CardSwap stack language as the composer deck; pasted long text becomes a
/// collapsible card with size meta and preview.
function UserAttachments({
  attachments,
  onZoom,
  onViewPaste,
}: {
  attachments: BubbleAttachment[];
  onZoom: (att: BubbleAttachment) => void;
  onViewPaste: (att: BubbleAttachment) => void;
}) {
  const t = useT();
  const images = attachments.filter((a) => a.kind === "image");
  const pastes = attachments.filter((a) => a.kind === "paste");
  if (images.length === 0 && pastes.length === 0) return null;
  return (
    <div className="tl-user-attachments">
      {pastes.map((att, i) => (
        <button
          key={i}
          type="button"
          className="tl-user-paste-card"
          onClick={(e) => {
            e.stopPropagation();
            onViewPaste(att);
          }}
        >
          <span className="tl-user-paste-head">
            <span className="tl-user-paste-icon">
              <MIcon name="article" size={14} />
            </span>
            <span className="tl-user-paste-title">{t("长文本附件")}</span>
            <span className="tl-user-paste-meta">
              {(att.chars ?? 0).toLocaleString()} {t("字")} · {(att.lines ?? 0).toLocaleString()} {t("行")}
            </span>
            <span className="tl-user-paste-chev">
              <MIcon name="keyboard_arrow_right" size={14} />
            </span>
          </span>
          <span className="tl-user-paste-preview">{att.preview}</span>
        </button>
      ))}
      {images.length > 0 && (
        <div className="tl-user-deck">
          <div className="tl-user-deck-stage">
            {images.slice(0, 3).map((att, i) => (
              <button
                key={i}
                type="button"
                className="tl-user-deck-card"
                style={{
                  "--t": images.length > 1
                    ? `translate3d(${i * 15}px, ${-i * 11}px, ${-i * 28}px) skewY(5deg)`
                    : "translate3d(0, 0, 0)",
                  zIndex: 200 - i,
                } as CSSProperties}
                onClick={(e) => {
                  e.stopPropagation();
                  onZoom(att);
                }}
                title={t("图片")}
              >
                <img
                  className="tl-user-deck-photo"
                  src={`data:${att.mimeType};base64,${att.data}`}
                  alt={t("粘贴的图片")}
                  draggable={false}
                />
              </button>
            ))}
          </div>
          <div className="tl-user-deck-cap">
            {images.length} {t("张图片")}
          </div>
        </div>
      )}
    </div>
  );
}

export function UserBubble({ text, ts, actions, attachments }: { text: string; ts?: string; actions?: UserBubbleActions; attachments?: import("../atoms").BubbleAttachment[] }) {
  const t = useT();
  const [expanded, setExpanded] = useState(false);
  // affordance verdict comes from LAYOUT, never from the source string: the
  // clamp counts rendered lines (8), so a short-looking prompt with few
  // newlines but wide CJK wrapping is still cut — and that is exactly the case
  // where the expand pill used to be missing (operator-reported: "发长提示词后
  // 展开按钮消失，最后一行逐渐模糊也没有").
  const [overflowing, setOverflowing] = useState(false);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const measuredWidth = useRef<number | null>(null);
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
  useLayoutEffect(() => {
    const el = bodyRef.current;
    if (!el) return;
    // text changed → the old verdict is worthless
    measuredWidth.current = null;
    // open bubbles are unclamped: keep the verdict that justified opening (the
    // "收起" handle must not disappear just because there is nothing to clamp)
    if (expanded) return;
    const measure = () => {
      const width = el.clientWidth;
      // width is the only external input; re-measuring on every resize event of
      // a clamp toggle would fight the ResizeObserver below
      if (measuredWidth.current === width) return;
      measuredWidth.current = width;
      // the pill's own reserve (`is-long` adds bottom padding) must not be
      // counted as visible content — otherwise collapsing re-measures against
      // a taller box and can retract the affordance it just exercised
      const wasLong = el.classList.contains("is-long");
      el.classList.remove("is-long");
      // release the clamp for one synchronous read — layout truth for the FULL
      // content, then restore before paint (no flash, no visible reflow).
      // display:block rides along because legacy -webkit-box may report a
      // clamped scrollHeight in some Chromium builds.
      const priorClamp = el.style.getPropertyValue("-webkit-line-clamp");
      const priorDisplay = el.style.getPropertyValue("display");
      let fullHeight = 0;
      let clampedHeight = 0;
      try {
        el.style.setProperty("-webkit-line-clamp", "unset");
        el.style.setProperty("display", "block");
        fullHeight = el.scrollHeight;
        if (priorClamp) el.style.setProperty("-webkit-line-clamp", priorClamp);
        else el.style.removeProperty("-webkit-line-clamp");
        if (priorDisplay) el.style.setProperty("display", priorDisplay);
        else el.style.removeProperty("display");
        clampedHeight = el.clientHeight;
      } finally {
        if (priorClamp) el.style.setProperty("-webkit-line-clamp", priorClamp);
        else el.style.removeProperty("-webkit-line-clamp");
        if (priorDisplay) el.style.setProperty("display", priorDisplay);
        else el.style.removeProperty("display");
        if (wasLong) el.classList.add("is-long");
      }
      const next = needsExpand({ fullHeight, clampedHeight, expanded: false });
      setOverflowing((current) => (current === next ? current : next));
    };
    measure();
    let raf = 0;
    const observer = new ResizeObserver(() => {
      // window drags fire per frame — coalesce before forcing a reflow
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(measure);
    });
    observer.observe(el);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(raf);
    };
  }, [text, expanded, attachments]);
  const [copied, setCopied] = useState(false);
  const [zoomImg, setZoomImg] = useState<BubbleAttachment | null>(null);
  const [viewPaste, setViewPaste] = useState<BubbleAttachment | null>(null);
  useEffect(() => {
    if (!zoomImg && !viewPaste) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { setZoomImg(null); setViewPaste(null); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [zoomImg, viewPaste]);
  const showExpand = overflowing || expanded;
  const time = formatBubbleTime(ts);
  return (
    <>
    <div className="tl-user-wrap">
      <div className="tl-user-anchor" ref={anchorRef}>
        <div className={`tl-user-bubble${expanded ? " is-expanded" : ""}${showExpand ? " is-long" : ""}`} ref={bodyRef}>

        {text}
        {showExpand && (
          <button className="tl-user-expand" onClick={() => {
            if (!expanded) {
              const scroller = anchorRef.current?.closest(".timeline");
              scrollBeforeExpand.current = scroller ? scroller.scrollTop : null;
            }
            setExpanded(!expanded);
          }}>
            {expanded ? t("收起") : t("展开")}
          </button>
        )}
      </div>

      {actions && (
          <div className={`tl-user-actions${actions.busy ? " is-busy" : ""}`}>
              <button
                className="tl-user-action"
                data-tip={t("复制")}
                onClick={() => {
                  actions.onCopy();
                  setCopied(true);
                  setTimeout(() => setCopied(false), 1200);
                }}
              >
                <MIcon name={copied ? "check" : "content_copy"} size={15} />
              </button>
              <button className="tl-user-action" data-tip={t("修改提示词重新发送")} onClick={actions.onEditResend} disabled={actions.busy}>
                <MIcon name="edit" size={15} />
              </button>
              <button className="tl-user-action" data-tip={t("从此处分叉新会话")} onClick={actions.onFork} disabled={actions.busy}>
                <MIcon name="fork_right" size={15} />
              </button>
              <button className="tl-user-action is-danger" data-tip={t("删除这条及之后")} onClick={actions.onDelete} disabled={actions.busy}>
                <MIcon name="delete" size={15} />
              </button>
          </div>
        )}
      </div>
      {attachments && attachments.length > 0 && (
        <UserAttachments attachments={attachments} onZoom={setZoomImg} onViewPaste={setViewPaste} />
      )}
        {time && (
          <div className="tl-user-foot">
            <time className="tl-user-time">{time}</time>
          </div>
        )}
    </div>
    {zoomImg && createPortal(
      <div className="img-lightbox" onClick={() => setZoomImg(null)}>
        <img className="img-lightbox-img" src={`data:${zoomImg.mimeType};base64,${zoomImg.data}`} alt={t("粘贴的图片")} />
      </div>,
      document.body,
    )}
    {viewPaste && createPortal(
      <div className="paste-preview-stage" onClick={() => setViewPaste(null)}>
        <div className="paste-preview-panel" onClick={(e) => e.stopPropagation()}>
          <div className="paste-preview-head">
            <span className="paste-preview-title">
              {t("长文本附件")} · {(viewPaste.chars ?? 0).toLocaleString()} {t("字")} · {(viewPaste.lines ?? 0).toLocaleString()} {t("行")}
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


