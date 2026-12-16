// ComposerImageDeck — pasted images as a poker hand floating at the
// composer's top-left. the deck lives outside the composer flow so the input
// never inflates; cards enter with a fly-up from the input direction, lift
// on hover, click to zoom, delete via the corner × or a drag-out fling —
// every departure is animated, nothing blinks out of existence.
//
// identity discipline: cards are keyed by stable image id, never by index —
// index bookkeeping turns every splice into a state-leak (a stale "leaving"
// index used to resurrect on the next pasted card and instantly dismiss it).
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useT } from "../i18n";

export interface DeckImage {
  id: string;
  data: string;
  mimeType: string;
  preview: string;
}

interface DeckProps {
  images: DeckImage[];
  onRemove: (id: string) => void;
}

/// drag-out threshold in px — a fling shorter than this snaps back home
const FLING_THRESHOLD = 70;
/// click/drag disambiguation — movement below this reads as a click
const CLICK_SLOP = 6;

export function ComposerImageDeck({ images, onRemove }: DeckProps) {
  const t = useT();
  const [leaving, setLeaving] = useState<Set<string>>(new Set());
  const [zoomed, setZoomed] = useState<string | null>(null);

  // animated departure: mark first, splice after the animation completes.
  // removal is resolved by id at timeout time — the array may have shifted
  // during the 240ms window and an index captured now would hit the wrong card
  const dismiss = (id: string) => {
    if (leaving.has(id)) return;
    setLeaving((prev) => new Set(prev).add(id));
    setTimeout(() => onRemove(id), 240);
  };

  // prune departure bookkeeping once the card is actually gone — stale ids
  // must never survive into the next paste generation
  useEffect(() => {
    setLeaving((prev) => {
      if (prev.size === 0) return prev;
      const alive = new Set(images.map((img) => img.id));
      const next = new Set([...prev].filter((id) => alive.has(id)));
      return next.size === prev.size ? prev : next;
    });
  }, [images]);

  useEffect(() => {
    if (zoomed === null) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setZoomed(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [zoomed]);

  if (images.length === 0) return null;
  const mid = (images.length - 1) / 2;
  const zoomedImg = zoomed === null ? undefined : images.find((img) => img.id === zoomed);

  return (
    <>
      <div className="composer-deck">
        {images.map((img, i) => (
          <DeckCard
            key={img.id}
            img={img}
            rotation={(i - mid) * 4}
            leaving={leaving.has(img.id)}
            onZoom={() => setZoomed(img.id)}
            onDismiss={() => dismiss(img.id)}
          />
        ))}
      </div>
      {/* portal to body — composer-card's backdrop-filter hijacks fixed
          positioning (it becomes a containing block), shrinking the lightbox
          to the card's strip and stranding outside clicks. modals never
          render inside filtered/transformed ancestors */}
      {zoomedImg &&
        createPortal(
          <div className="deck-lightbox" onClick={() => setZoomed(null)}>
            <img src={zoomedImg.preview} alt={t("查看图片")} onClick={(e) => e.stopPropagation()} />
          </div>,
          document.body,
        )}
    </>
  );
}

function DeckCard({
  img,
  rotation,
  leaving,
  onZoom,
  onDismiss,
}: {
  img: DeckImage;
  rotation: number;
  leaving: boolean;
  onZoom: () => void;
  onDismiss: () => void;
}) {
  const t = useT();
  const [drag, setDrag] = useState<{ x: number; y: number } | null>(null);
  const startRef = useRef<{ x: number; y: number } | null>(null);
  const movedRef = useRef(false);

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    startRef.current = { x: e.clientX, y: e.clientY };
    movedRef.current = false;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };
  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!startRef.current) return;
    const dx = e.clientX - startRef.current.x;
    const dy = e.clientY - startRef.current.y;
    if (Math.hypot(dx, dy) > CLICK_SLOP) movedRef.current = true;
    if (movedRef.current) setDrag({ x: dx, y: dy });
  };
  const onPointerUp = () => {
    if (drag && Math.hypot(drag.x, drag.y) > FLING_THRESHOLD) {
      setDrag(null);
      onDismiss();
    } else {
      setDrag(null); // snap back — the transition does the spring
    }
    startRef.current = null;
  };
  const onClick = () => {
    if (!movedRef.current) onZoom();
  };

  const style: React.CSSProperties = {
    ["--fan-rot" as string]: `${rotation}deg`,
    transform: drag
      ? `translate(${drag.x}px, ${drag.y}px) rotate(${rotation * 2}deg)`
      : undefined,
    transition: drag ? "none" : undefined,
    zIndex: drag ? 30 : undefined,
  };

  return (
    <div
      className={`deck-card${leaving ? " is-leaving" : ""}${drag ? " is-dragging" : ""}`}
      style={style}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onClick={onClick}
    >
      {/* visual layer — hover transforms live here, never on the hit shell.
          the shell stays put under the cursor, so the lift can never escape
          the pointer and oscillate */}
      <div className="deck-card-visual">
        <img src={img.preview} alt={t("附件")} draggable={false} />
        <button
          className="deck-card-x"
          data-tip={t("移除")}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            onDismiss();
          }}
        >
          <svg width="9" height="9" viewBox="0 0 10 10">
            <path d="M1 1l8 8M9 1l-8 8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
          </svg>
        </button>
      </div>
    </div>
  );
}
