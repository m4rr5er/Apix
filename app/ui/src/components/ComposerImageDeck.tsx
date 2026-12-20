// ComposerImageDeck — CardSwap stack living OUTSIDE the composer card on its
// left. Up to three cards are visible; further images stay in the ordered queue
// and are reachable through the count button's thumbnail tray. Insertions and
// removals animate, and a lone card always snaps home when released.
import { useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from "react";
import { useT } from "../i18n";

export interface DeckImage {
  id: string;
  data: string;
  mimeType: string;
  preview: string;
}

export const MAX_DECK_IMAGES = 12;
const LEAVE_MS = 360;
const ENTER_MS = 520;

interface DeckProps {
  images: DeckImage[];
  onRemove: (id: string) => void;
}

interface LeavingCard {
  img: DeckImage;
  transform: string;
}

function slot(k: number, count: number): string {
  if (count <= 1) return "translate3d(0,0,0)";
  if (k > 2) return "translate3d(30px,-22px,-84px) skewY(5deg)";
  return `translate3d(${k * 15}px,${-k * 11}px,${-k * 28}px) skewY(5deg)`;
}

export function ComposerImageDeck({ images, onRemove }: DeckProps) {
  const t = useT();
  const [order, setOrder] = useState<string[]>(() => images.map((img) => img.id));
  const [leaving, setLeaving] = useState<LeavingCard[]>([]);
  const [entering, setEntering] = useState<Record<string, number>>({});
  const [trayOpen, setTrayOpen] = useState(false);
  const [drag, setDrag] = useState<{ id: string; dx: number; dy: number } | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{ id: string; startX: number; startY: number; startT: number; dx: number; dy: number; moved: boolean; pointerId: number } | null>(null);
  const onRemoveRef = useRef(onRemove);
  onRemoveRef.current = onRemove;
  const prevIdsRef = useRef<string[]>(images.map((img) => img.id));
  const timersRef = useRef<number[]>([]);

  const imgMap = useMemo(() => new Map(images.map((img) => [img.id, img])), [images]);
  const leavingIds = useMemo(() => new Set(leaving.map((l) => l.img.id)), [leaving]);
  const activeIds = useMemo(() => {
    const ids = order.filter((id) => imgMap.has(id) && !leavingIds.has(id));
    for (const img of images) {
      if (!ids.includes(img.id) && !leavingIds.has(img.id)) ids.push(img.id);
    }
    return ids;
  }, [order, images, imgMap, leavingIds]);

  useEffect(() => {
    const currentIds = images.map((img) => img.id);
    const prevIds = prevIdsRef.current;
    const newIds = currentIds.filter((id) => !prevIds.includes(id));
    const removedIds = prevIds.filter((id) => !currentIds.includes(id));
    prevIdsRef.current = currentIds;
    setOrder((prev) => {
      let next = prev.filter((id) => currentIds.includes(id));
      if (newIds.length) next = [...newIds, ...next];
      for (const id of currentIds) if (!next.includes(id)) next.push(id);
      return next;
    });
    if (newIds.length) {
      setEntering((prev) => {
        const next = { ...prev };
        newIds.forEach((id, idx) => { next[id] = Math.min(idx * 65, 240); });
        return next;
      });
      const delay = ENTER_MS + Math.min(newIds.length * 65, 240);
      const timer = window.setTimeout(() => {
        setEntering((prev) => {
          const next = { ...prev };
          newIds.forEach((id) => { delete next[id]; });
          return next;
        });
        timersRef.current = timersRef.current.filter((id) => id !== timer);
      }, delay);
      timersRef.current.push(timer);
    }
    setEntering((prev) => {
      let changed = false;
      const next = { ...prev };
      for (const id of Object.keys(next)) {
        if (!currentIds.includes(id)) {
          delete next[id];
          changed = true;
        }
      }
      return changed ? next : prev;
    });
    if (removedIds.length) {
      setLeaving((prev) => {
        const next = prev.filter((l) => !removedIds.includes(l.img.id));
        return next.length === prev.length ? prev : next;
      });
    }
  }, [images]);

  useEffect(() => {
    if (activeIds.length <= 3 && trayOpen) setTrayOpen(false);
  }, [activeIds.length, trayOpen]);

  useEffect(() => {
    if (!trayOpen) return;
    const onDown = (e: PointerEvent) => {
      if (rootRef.current && e.target instanceof Node && rootRef.current.contains(e.target)) return;
      setTrayOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setTrayOpen(false);
    };
    document.addEventListener("pointerdown", onDown, true);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("keydown", onKey);
    };
  }, [trayOpen]);

  useEffect(() => {
    return () => {
      for (const id of timersRef.current) window.clearTimeout(id);
      timersRef.current = [];
    };
  }, []);

  const dismiss = (id: string) => {
    const img = imgMap.get(id);
    if (!img || leavingIds.has(id)) return;
    const idx = activeIds.indexOf(id);
    const saved = slot(idx < 0 ? 0 : Math.min(idx, 2), activeIds.length);
    setLeaving((prev) => [...prev, { img, transform: saved }]);
    setDrag(null);
    dragRef.current = null;
    if (activeIds.length <= 4) setTrayOpen(false);
    const timer = window.setTimeout(() => {
      // The parent removes the image; the images effect prunes this leaving
      // entry in the same commit so the card can never flash back for a frame.
      onRemoveRef.current(id);
      timersRef.current = timersRef.current.filter((tid) => tid !== timer);
    }, LEAVE_MS);
    timersRef.current.push(timer);
  };

  const swapFront = () => {
    if (activeIds.length < 2) return;
    setOrder([...activeIds.slice(1), activeIds[0]]);
  };

  const bringToFront = (id: string) => {
    if (!activeIds.includes(id)) return;
    setOrder([id, ...activeIds.filter((x) => x !== id)]);
    setTrayOpen(false);
  };

  const onCardDown = (e: ReactPointerEvent<HTMLDivElement>, id: string, index: number) => {
    if (e.button !== 0 || index !== 0) return;
    const target = e.target as HTMLElement;
    if (target.closest(".csw-remove")) return;
    e.preventDefault();
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* synthetic pointer */ }
    dragRef.current = { id, startX: e.clientX, startY: e.clientY, startT: performance.now(), dx: 0, dy: 0, moved: false, pointerId: e.pointerId };
    setDrag({ id, dx: 0, dy: 0 });
  };

  const onCardMove = (e: ReactPointerEvent<HTMLDivElement>, id: string) => {
    const d = dragRef.current;
    if (!d || d.id !== id || d.pointerId !== e.pointerId) return;
    const dx = e.clientX - d.startX;
    const dy = e.clientY - d.startY;
    if (Math.hypot(dx, dy) > 6) d.moved = true;
    d.dx = dx;
    d.dy = dy;
    setDrag({ id, dx, dy });
  };

  const onCardUp = (e: ReactPointerEvent<HTMLDivElement>, id: string, cancelled: boolean) => {
    const d = dragRef.current;
    if (!d || d.id !== id || d.pointerId !== e.pointerId) return;
    dragRef.current = null;
    setDrag(null);
    try {
      if (e.currentTarget.hasPointerCapture(d.pointerId)) e.currentTarget.releasePointerCapture(d.pointerId);
    } catch { /* already gone */ }
    if (cancelled) return;
    if (activeIds.length < 2) return;
    const far = Math.hypot(d.dx, d.dy);
    const quick = far / Math.max(1, performance.now() - d.startT) > 0.6;
    if (far < 6 || far > 70 || (quick && far > 24)) swapFront();
  };

  if (images.length === 0) return null;

  const activeCount = activeIds.length;

  return (
    <div className="composer-image-stack" ref={rootRef}>
      <div className={`csw${activeCount === 0 ? " is-empty" : ""}`}>
        <div className="csw-stage">
          {activeIds.map((id, k) => {
            const img = imgMap.get(id);
            if (!img) return null;
            const isFront = k === 0;
            const dragging = drag?.id === id;
            let transform = slot(k, activeCount);
            if (dragging && drag) {
              const rubX = 160 * Math.tanh(drag.dx / 160);
              const rubY = 160 * Math.tanh(drag.dy / 160);
              transform = `${slot(0, activeCount)} translate(${rubX.toFixed(1)}px,${rubY.toFixed(1)}px) rotate(${(rubX * 0.05).toFixed(2)}deg)`;
            }
            const enterDelay = entering[id];
            const style: CSSProperties = {
              transform,
              zIndex: dragging ? 250 : 200 - k,
              opacity: k > 2 ? 0 : 1,
              pointerEvents: k > 2 ? "none" : undefined,
              transition: dragging ? "none" : undefined,
              ...(enterDelay !== undefined && k <= 2 ? ({ "--enter-delay": `${enterDelay}ms` } as CSSProperties) : {}),
            };
            return (
              <div
                key={id}
                className={`csw-card${isFront ? " is-front" : ""}${enterDelay !== undefined && k <= 2 ? " is-entering" : ""}${dragging ? " is-dragging" : ""}`}
                data-id={id}
                data-front={isFront ? "" : undefined}
                style={style}
                onPointerDown={(e) => onCardDown(e, id, k)}
                onPointerMove={(e) => onCardMove(e, id)}
                onPointerUp={(e) => onCardUp(e, id, false)}
                onPointerCancel={(e) => onCardUp(e, id, true)}
              >
                <img className="csw-photo" src={img.preview} alt="" draggable={false} />
                <button
                  className="csw-remove"
                  type="button"
                  title={t("移除")}
                  aria-label={t("移除")}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation();
                    dismiss(id);
                  }}
                >
                  ×
                </button>
              </div>
            );
          })}
          {leaving.map((l) => (
            <div key={`leave-${l.img.id}`} className="csw-card is-leaving" data-id={l.img.id} style={{ transform: l.transform, zIndex: 300 }}>
              <img className="csw-photo" src={l.img.preview} alt="" draggable={false} />
            </div>
          ))}
        </div>
        {activeCount > 0 && (
          <button
            type="button"
            className={`csw-caption${activeCount > 3 ? " has-overflow" : ""}`}
            disabled={activeCount <= 3}
            aria-expanded={activeCount > 3 && trayOpen}
            aria-label={activeCount > 3 ? `${t("已添加图片")} ${activeCount}` : `${activeCount} ${t("张图片")}`}
            onClick={(e) => {
              e.stopPropagation();
              if (activeCount > 3) setTrayOpen((v) => !v);
            }}
          >
            <b>{activeCount} {t("张图片")}</b>
            <svg className="csw-caption-caret" width="9" height="9" viewBox="0 0 10 10" aria-hidden="true">
              <path d="M2 3.5 5 6.5 8 3.5" stroke="currentColor" strokeWidth="1.4" fill="none" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
        )}
        {activeCount > 3 && <span className="csw-more-badge">+{activeCount - 3}</span>}
        <div className={`csw-tray${trayOpen ? " is-open" : ""}`} aria-hidden={!trayOpen}>
          <div className="csw-tray-head">
            <span>{t("已添加图片")}</span>
            <span>{activeCount} {t("张图片")}</span>
          </div>
          <div className="csw-tray-grid">
            {trayOpen && activeIds.map((id) => {
              const img = imgMap.get(id);
              if (!img) return null;
              return (
                <div
                  key={id}
                  className="csw-tray-item"
                  role="button"
                  tabIndex={0}
                  data-front={activeIds[0] === id ? "" : undefined}
                  onClick={() => bringToFront(id)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      bringToFront(id);
                    }
                  }}
                >
                  <img src={img.preview} alt="" draggable={false} />
                  <button
                    type="button"
                    className="csw-tray-remove"
                    title={t("移除")}
                    aria-label={t("移除")}
                    onClick={(e) => {
                      e.stopPropagation();
                      dismiss(id);
                    }}
                  >
                    ×
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
