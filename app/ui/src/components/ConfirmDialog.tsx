// ConfirmDialog — the in-app replacement for window.confirm. Native confirm
// leaks browser chrome ("localhost:5173 显示") and blocks the JS thread with
// zero styling control; this dialog is part of the app's visual language:
// dimmed backdrop, scale-in card, full keyboard semantics (Esc cancels,
// Enter confirms), safe-default focus on cancel for destructive actions.
import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { MIcon } from "./MIcon";
import { useT } from "../i18n";

export interface ConfirmDialogProps {
  /// dialog title — one short line
  title: string;
  /// body copy — what happens and why it matters
  body: string;
  /// confirm button label — verbs, not "确定" (a verb carries the consequence)
  confirmLabel: string;
  /// destructive confirms paint red and focus cancel by default
  danger?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

export function ConfirmDialog({ title, body, confirmLabel, danger, onConfirm, onCancel }: ConfirmDialogProps) {
  const t = useT();
  const cancelRef = useRef<HTMLButtonElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    // safe default: destructive dialogs focus cancel — an accidental Enter
    // must never execute an irreversible action
    (danger ? cancelRef : confirmRef).current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onCancel();
      } else if (e.key === "Enter") {
        e.preventDefault();
        onConfirm();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [danger, onCancel, onConfirm]);

  return createPortal(
    <div className="confirm-overlay" onClick={onCancel}>
      <div className="confirm-card" onClick={(e) => e.stopPropagation()} role="alertdialog" aria-modal="true">
        <div className="confirm-row">
          {danger && (
            <span className="confirm-glyph">
              <MIcon name="delete" size={17} />
            </span>
          )}
          <div className="confirm-text">
            <div className="confirm-title">{title}</div>
            <div className="confirm-body">{body}</div>
          </div>
        </div>
        <div className="confirm-actions">
          <button ref={cancelRef} className="confirm-btn is-cancel" onClick={onCancel}>
            {t("取消")}
          </button>
          <button ref={confirmRef} className={`confirm-btn${danger ? " is-danger" : " is-primary"}`} onClick={onConfirm}>
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
