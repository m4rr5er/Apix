import { useState, type CSSProperties } from "react";
import { useT } from "../i18n";

type Props = {
  levels: string[];
  selected: string;
  open: boolean;
  onToggle: () => void;
  onCommit: (level: string) => void;
};

/** Thinking-level picker: a plain slider in the font-scale instrument family.
    Dragging previews the stop; releasing commits. The level names below double
    as jump targets. */
export function ThinkingControl({ levels, selected, open, onToggle, onCommit }: Props) {
  const t = useT();
  const [preview, setPreview] = useState<string>();
  const shown = open && preview && levels.includes(preview) ? preview : selected;
  const index = levels.indexOf(shown);
  const fill = levels.length > 1 ? (index / (levels.length - 1)) * 100 : 0;
  function commit(index: number) {
    const level = levels[index];
    if (level && level !== selected) onCommit(level);
    setPreview(undefined);
  }
  return (
    <>
      <span className="composer-dot" aria-hidden="true">|</span>
      <div className="composer-picker">
        <button type="button" className="composer-ctl composer-text-ctl" data-tip={t("思考强度")}
          disabled={levels.length < 2} aria-expanded={open}
          onClick={() => { setPreview(undefined); onToggle(); }}>
          <span className="composer-ctl-label">{shown}</span>
        </button>
        {open && levels.length > 1 && (
          <div className="composer-menu thinking-slider-menu" style={{ "--stops": levels.length } as CSSProperties}>
            <input className="thinking-range" type="range" min={0} max={levels.length - 1} step={1}
              value={index} aria-label={t("思考强度")} aria-valuetext={shown} autoFocus
              style={{ "--fill": fill + "%" } as CSSProperties}
              onChange={(e) => setPreview(levels[e.currentTarget.valueAsNumber])}
              onPointerUp={(e) => commit(e.currentTarget.valueAsNumber)}
              onPointerCancel={() => setPreview(undefined)}
              onKeyUp={(e) => { if (preview !== undefined) commit(e.currentTarget.valueAsNumber); }} />
            <div className="thinking-ticks">
              {levels.map((level, i) => (
                <button key={level} type="button" className={level === shown ? "active" : undefined}
                  tabIndex={-1} onClick={() => commit(i)}>
                  {level}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </>
  );
}
