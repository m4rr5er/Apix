// ContextMeter — Bencho ContextMeter visual adapted to Apix's real session
// telemetry. Field-grid layout is the shipped look; hover a category chip or
// dot to inspect its share, click the ring anchor to pin the popup. Compact
// invokes the existing visible context-handoff action (never fakes a lower
// context count).
import { useEffect, useMemo, useRef, useState } from "react";
import { useT } from "../i18n";
import { contextPercentText, formatContextTokens, type ContextExtraRow, type ContextKind, type ContextKindId } from "./contextMeterModel";

const COLS = 20;
const ROWS = 10;
const KIND_LABELS: Record<ContextKindId, string> = {
  sys: "系统",
  tools: "工具",
  files: "文件",
  chat: "聊天",
  mem: "记忆",
};

interface Props {
  tokens: number | null;
  contextWindow: number;
  kinds: ContextKind[];
  extras: ContextExtraRow[];
  compactDisabled: boolean;
  compactTip: string;
  onCompact: () => void;
}

export function ContextMeter({ tokens, contextWindow, kinds, extras, compactDisabled, compactTip, onCompact }: Props) {
  const t = useT();
  const [hot, setHot] = useState<ContextKindId | null>(null);
  const [pinned, setPinned] = useState(false);
  const wrapRef = useRef<HTMLSpanElement | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);

  const total = kinds.reduce((n, k) => n + k.tokens, 0);
  const usedTotal = tokens !== null && Number.isFinite(tokens) ? Math.max(0, tokens) : total;
  const pct = tokens !== null && contextWindow > 0 ? tokens / contextWindow : null;
  const pctText = contextPercentText(pct);
  const ringCls = pct === null ? "" : pct >= 0.85 ? " is-hot" : pct >= 0.6 ? " is-mid" : "";
  const C = 2 * Math.PI * 5.5;

  const ordered = useMemo(() => kinds.slice().sort((a, b) => b.tokens - a.tokens), [kinds]);
  const owners = useMemo(() => {
    const out: Array<ContextKind | null> = [];
    if (contextWindow > 0) {
      for (const kind of ordered) {
        const count = Math.min(200 - out.length, Math.max(0, Math.round((kind.tokens / contextWindow) * 200)));
        for (let i = 0; i < count; i++) out.push(kind);
      }
    }
    while (out.length < 200) out.push(null);
    return out;
  }, [ordered, contextWindow]);

  const hotKind = hot ? kinds.find((k) => k.id === hot) ?? null : null;
  const target = hotKind ? hotKind.tokens : usedTotal;
  const [shown, setShown] = useState(target);
  const shownRef = useRef(target);
  useEffect(() => {
    const start = shownRef.current;
    const delta = target - start;
    if (Math.abs(delta) < 0.01) {
      shownRef.current = target;
      setShown(target);
      return;
    }
    let raf = 0;
    const t0 = performance.now();
    const tick = (now: number) => {
      const t = Math.min(1, (now - t0) / 460);
      const eased = 1 - Math.pow(1 - t, 3);
      const value = start + delta * eased;
      shownRef.current = value;
      setShown(value);
      if (t < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [target]);

  useEffect(() => {
    if (!pinned) return;
    const onDown = (e: PointerEvent) => {
      const el = rootRef.current;
      if (el && e.target instanceof Node && el.contains(e.target)) return;
      setPinned(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setPinned(false);
    };
    document.addEventListener("pointerdown", onDown, true);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("keydown", onKey);
    };
  }, [pinned]);

  const hotId = hotKind?.id ?? null;

  return (
    <div
      ref={rootRef}
      className={`composer-stats-ringwrap ctx-anchor${pinned ? " pinned" : ""}`}
      tabIndex={0}
      role="button"
      aria-label={t("上下文计量")}
      onClick={(e) => {
        e.stopPropagation();
        setPinned((v) => !v);
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          e.stopPropagation();
          setPinned((v) => !v);
        } else if (e.key === "Escape") {
          setPinned(false);
        }
      }}
    >
      <span className="ctx-trigger-pct">{pctText}</span>
      <svg className={`composer-stats-ring${ringCls}`} width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
        <circle cx="7" cy="7" r="5.5" fill="none" className="ring-track" />
        {pct !== null && (
          <circle
            cx="7"
            cy="7"
            r="5.5"
            fill="none"
            className="ring-fill"
            strokeDasharray={`${(pct * C).toFixed(2)} ${C.toFixed(2)}`}
            transform="rotate(-90 7 7)"
            strokeLinecap="round"
          />
        )}
      </svg>
      <div className="ctx-pop" role="dialog" aria-label={t("上下文计量")} onClick={(e) => e.stopPropagation()}>
        <div className="ctx">
          <div className="ctx-head">
            <span className="ctx-title">{t("上下文")}</span>
            <button
              type="button"
              className="ctx-act"
              disabled={compactDisabled}
              data-tip={compactTip}
              aria-label={compactTip}
              onClick={(e) => {
                e.stopPropagation();
                if (compactDisabled) return;
                setPinned(false);
                onCompact();
              }}
            >
              {t("压缩")}
            </button>
          </div>
          <div className="ctx-figure" aria-live="polite">
            <span ref={wrapRef} className="ctx-num">{formatContextTokens(shown)}</span>
            <span className="ctx-of">{hotKind ? t(KIND_LABELS[hotKind.id]) : `${t("总量")} ${formatContextTokens(contextWindow)}`}</span>
            <span className="ctx-pct">{pct === null ? "—" : `${(pct * 100).toFixed(1)}%`}</span>
          </div>
          <div
            className="ctx-grid"
            aria-hidden="true"
            onPointerOver={(e) => {
              const target = e.target;
              const dot = target instanceof Element ? target.closest(".ctx-dot") : null;
              const kind = dot instanceof HTMLElement ? dot.dataset.kind : undefined;
              setHot(kind === "sys" || kind === "tools" || kind === "files" || kind === "chat" || kind === "mem" ? kind : null);
            }}
            onPointerLeave={() => setHot(null)}
          >
            {owners.map((kind, i) => (
              <i
                key={i}
                className="ctx-dot"
                data-kind={kind?.id}
                data-dim={hotId && kind?.id !== hotId ? "" : undefined}
              />
            ))}
          </div>
          <div className="ctx-chips">
            {ordered.map((kind) => (
              <button
                key={kind.id}
                type="button"
                className="ctx-chip"
                data-kind={kind.id}
                data-on={hotId === kind.id ? "" : undefined}
                onPointerEnter={() => setHot(kind.id)}
                onPointerLeave={() => setHot(null)}
                onFocus={() => setHot(kind.id)}
                onBlur={() => setHot(null)}
              >
                <i className="ctx-swatch" data-kind={kind.id} />
                {t(KIND_LABELS[kind.id])}
              </button>
            ))}
          </div>
          <div className="ctx-extra">
            {extras.map((row) => (
              <div key={row.label} className="ctx-stat">
                <span>{row.label}</span>
                <b>
                  {row.value}
                  {row.meta ? <em>{row.meta}</em> : null}
                </b>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
