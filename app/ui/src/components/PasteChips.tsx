// PasteChips — transcribed long-paste attachments above the composer. each
// chip is one dense line: icon + size + first-line preview, hover-revealed
// actions (preview / restore-to-text / remove). click the body for the
// readonly full-text overlay — no inline editor; editing means restoring.
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { MIcon } from "./MIcon";
import { useT } from "../i18n";

export interface PasteChipData {
  id: string;
  path: string;
  chars: number;
  lines: number;
  bytes: number;
  preview: string;
  content: string;
}

interface PasteChipsProps {
  chips: PasteChipData[];
  onRestore: (chip: PasteChipData) => void;
  onRemove: (chip: PasteChipData) => void;
}

export function PasteChips({ chips, onRestore, onRemove }: PasteChipsProps) {
  const t = useT();
  const [previewing, setPreviewing] = useState<PasteChipData | null>(null);

  useEffect(() => {
    if (!previewing) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setPreviewing(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [previewing]);

  if (chips.length === 0) return null;
  return (
    <>
      <div className="paste-chips">
        {chips.map((chip) => (
          <div key={chip.id} className="paste-chip" onClick={() => setPreviewing(chip)}>
            <span className="paste-chip-icon"><MIcon name="article" size={14} /></span>
            <span className="paste-chip-meta">{t("粘贴文本")} · {chip.chars.toLocaleString()} {t("字")}</span>
            <span className="paste-chip-preview">{chip.preview}</span>
            <span className="paste-chip-actions" onClick={(e) => e.stopPropagation()}>
              <button className="paste-chip-act" data-tip={t("还原为文本")} onClick={() => onRestore(chip)}>
                <MIcon name="undo" size={13} />
              </button>
              <button className="paste-chip-act is-danger" data-tip={t("移除")} onClick={() => onRemove(chip)}>
                <MIcon name="close" size={13} />
              </button>
            </span>
          </div>
        ))}
      </div>
      {previewing &&
        createPortal(
          <div className="paste-preview-stage" onClick={() => setPreviewing(null)}>
            <div className="paste-preview-panel" onClick={(e) => e.stopPropagation()}>
              <div className="paste-preview-head">
                <span className="paste-preview-title">
                  {t("粘贴文本")} · {previewing.chars.toLocaleString()} {t("字")} · {previewing.lines.toLocaleString()} {t("行")}
                </span>
                <button className="paste-preview-close" onClick={() => setPreviewing(null)}>
                  <MIcon name="close" size={15} />
                </button>
              </div>
              <pre className="paste-preview-body">{previewing.content}</pre>
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}
