// SessionTabs — the multi-open switcher strip. Quiet chrome anatomy:
// active tab = lighter surface connecting to the content below, inactive tabs
// recede. Working/approval dots reuse the tree's live atoms — the strip reads
// live session state without opening anything.
//
// Drag reorder is pointer-based floating-follow: the dragged tab rides the
// cursor (free translateX, no layout cost), the others slide aside with a
// transition to open the gap — the strip's arrangement composes itself under
// the operator's hand, and ONE reorder commits on release. Entry-based swap:
// the cursor inside a neighbor's rect is commitment enough — no half-tab
// marches. HTML5 DnD is dead here: WebView2's OS gesture pipeline eats it.
import { useEffect, useRef, useState } from "react";
import { useAtom, useAtomValue, useSetAtom } from "jotai";
import { closeSessionTabAtom, openSessionAtom, openTabsAtom, securityAsksAtom, sessionActivityAtom, tabColorsPersistAtom as tabColorsAtom, pageAtom, projectsAtom, settingsAtom, settingsOpenAtom } from "../atoms";
import { showProjectTabs } from "./navigationPolicy";
import { ContextMenu } from "./ContextMenu";
import type { ScannedSession } from "../bridge";
import { useT } from "../i18n";

/// Muted palette — tints are washes (20% over the strip), never saturated fills.
const TAB_PALETTE: { name: string; hex: string | null }[] = [
  { name: "默认", hex: null },
  { name: "红", hex: "#e05252" },
  { name: "橙", hex: "#e0882f" },
  { name: "黄", hex: "#d4b02a" },
  { name: "绿", hex: "#4caf6d" },
  { name: "蓝", hex: "#4a90e2" },
  { name: "紫", hex: "#9b6dd7" },
];

const DRAG_THRESHOLD_PX = 5;

interface DragSession {
  tabId: string;
  startX: number;
  fromIndex: number;
  width: number;
  origX: number;
  /// every tab slot's static x at dragstart (dragged tab's own included),
  /// sorted — chromium's "ideal bounds": where the tab would rest per candidate
  slots: number[];
  /// strip bounds — chrome clamps: the floating tab never leaves the rail
  minX: number;
  maxX: number;
  active: boolean;
  lastX: number;
}

/** Hide only the tab strip; session state and the active conversation stay mounted. */
export function SessionTabs() {
  const page = useAtomValue(pageAtom);
  const session = useAtomValue(openSessionAtom);
  const projects = useAtomValue(projectsAtom);
  const settings = useAtomValue(settingsAtom);
  const overlay = useAtomValue(settingsOpenAtom);
  return showProjectTabs(page, session, projects, settings?.default_workspace_id, overlay) ? <ProjectTabStrip /> : null;
}

function ProjectTabStrip() {
  const t = useT();
  const tabs = useAtomValue(openTabsAtom);
  const setTabs = useSetAtom(openTabsAtom);
  const [active, setActive] = useAtom(openSessionAtom);
  const closeTab = useSetAtom(closeSessionTabAtom);
  const activity = useAtomValue(sessionActivityAtom);
  const asks = useAtomValue(securityAsksAtom);
  const [tabColors, setTabColors] = useAtom(tabColorsAtom);
  const [menu, setMenu] = useState<{ x: number; y: number; tabId: string } | null>(null);
  const [committing, setCommitting] = useState(false);
  /// live drag render state: which tab floats, how far, where the gap opens
  const [drag, setDrag] = useState<{ tabId: string; dx: number; insertIndex: number; width: number; settling?: boolean } | null>(null);
  const dragRef = useRef<DragSession | null>(null);
  const suppressClickRef = useRef(false);
  const dragEvents = useRef<AbortController | null>(null);
  const settleTimer = useRef(0);
  const clickTimer = useRef(0);
  const frame = useRef(0);

  // The strip unmounts when leaving project chat. A pending gesture must not reorder hidden tabs.
  useEffect(() => () => {
    dragEvents.current?.abort();
    window.clearTimeout(settleTimer.current);
    window.clearTimeout(clickTimer.current);
    cancelAnimationFrame(frame.current);
  }, []);

  if (tabs.length === 0) return null;


  /// Insertion geometry, chrome-spec: the dragged tab's LEADING EDGE crossing
  /// a neighbor's midpoint commits the slot — right edge traveling rightward,
  /// left edge traveling leftward. Rulers are the static rects captured at
  /// dragstart (mid-drag transforms make live rects liars).
  const computeInsertIndex = (d: DragSession, dx: number): number => {
    const currentX = d.origX + dx;
    let best = 0;
    let bestDist = Infinity;
    for (let k = 0; k < d.slots.length; k++) {
      const dist = Math.abs(d.slots[k] - currentX);
      if (dist < bestDist - 0.5) {
        bestDist = dist;
        best = k;
      }
    }
    return best;
  };

  const beginPress = (tabId: string, index: number, width: number, e: React.PointerEvent) => {
    if (e.button !== 0 || drag?.settling) return;
    dragEvents.current?.abort();
    const events = new AbortController();
    dragEvents.current = events;
    const self = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const strip = (e.currentTarget as HTMLElement).closest(".session-tabs")?.getBoundingClientRect();
    const slots = [...document.querySelectorAll<HTMLElement>(".session-tab")]
      .map((el) => el.getBoundingClientRect().x)
      .sort((a, b) => a - b);
    dragRef.current = {
      tabId,
      startX: e.clientX,
      fromIndex: index,
      width,
      origX: self.x,
      slots,
      minX: strip?.x ?? -Infinity,
      maxX: strip ? strip.x + strip.width : Infinity,
      active: false,
      lastX: e.clientX,
    };

    const onMove = (ev: PointerEvent) => {
      const d = dragRef.current;
      if (!d) return;
      const rawDx = ev.clientX - d.startX;
      if (!d.active && Math.abs(rawDx) > DRAG_THRESHOLD_PX) d.active = true;
      if (d.active) {
        d.lastX = ev.clientX;
        // rail clamp — the tab rides the cursor but never leaves the strip:
        // left edge not past the rail's left, right edge not past its right
        const minDx = d.minX - d.origX;
        const maxDx = d.maxX - (d.origX + d.width);
        const dx = Math.max(minDx, Math.min(rawDx, maxDx));
        const next = computeInsertIndex(d, dx);
        setDrag((prev) =>
          prev && prev.tabId === d.tabId && prev.insertIndex === next
            ? { ...prev, dx }
            : { tabId: d.tabId, dx, insertIndex: next, width: d.width },
        );
      }
    };

    const onUp = () => {
      events.abort();
      const d = dragRef.current;
      dragRef.current = null;
      if (!d || !d.active) {
        setDrag(null);
        return;
      }
      suppressClickRef.current = true;
      const minDx = d.minX - d.origX;
      const maxDx = d.maxX - (d.origX + d.width);
      const dx = Math.max(minDx, Math.min(d.lastX - d.startX, maxDx));
      const insertIndex = computeInsertIndex(d, dx);
      // settle: glide from release position into the committed slot, THEN
      // commit the reorder — chromium settles the drag view, never teleports
      const targetDx = (d.slots[insertIndex] ?? d.origX) - d.origX;
      setDrag({ tabId: d.tabId, dx, insertIndex, width: d.width, settling: true });
      frame.current = requestAnimationFrame(() => {
        setDrag((prev) => (prev && prev.settling ? { ...prev, dx: targetDx } : prev));
      });
      settleTimer.current = window.setTimeout(() => {
        // the shift-transform cancellation is exact against the layout jump —
        // silence transitions for this one frame or they read as a twitch
        setCommitting(true);
        setTabs((prev) => {
          const cur = prev.findIndex((x) => x.id === d.tabId);
          if (cur < 0) return prev;
          const others = prev.filter((x) => x.id !== d.tabId);
          const to = Math.min(insertIndex, others.length);
          if (to === cur) return prev;
          const next = [...others];
          next.splice(to, 0, prev[cur]);
          return next;
        });
        setDrag(null);
        frame.current = requestAnimationFrame(() => {
          frame.current = requestAnimationFrame(() => setCommitting(false));
        });
      }, 150);
      window.clearTimeout(clickTimer.current);
      clickTimer.current = window.setTimeout(() => {
        suppressClickRef.current = false;
      }, 220);
    };

    const { signal } = events;
    window.addEventListener("pointermove", onMove, { signal });
    window.addEventListener("pointerup", onUp, { signal });
    window.addEventListener("pointercancel", () => {
      events.abort();
      dragRef.current = null;
      setDrag(null);
    }, { signal });
  };

  // shift math: simulate the final arrangement and diff positions. every
  // affected tab crosses exactly one dragged-width boundary, so the shift is
  // uniformly ±width — transform-only, compositor-cheap, CSS-transitioned.
  const finalOrder = (() => {
    if (!drag) return null;
    const ids = tabs.filter((t) => t.id !== drag.tabId).map((t) => t.id);
    ids.splice(Math.min(drag.insertIndex, ids.length), 0, drag.tabId);
    return ids;
  })();
  const shiftFor = (index: number, id: string): number => {
    if (!finalOrder || !drag) return 0;
    const finalIdx = finalOrder.indexOf(id);
    if (finalIdx < 0 || finalIdx === index) return 0;
    return finalIdx < index ? -drag.width : drag.width;
  };

  return (
    <div className={`session-tabs${committing ? " is-committing" : ""}`} role="tablist">
      {tabs.map((tab, index) => (
        <TabRow
          key={tab.id}
          tab={tab}
          isActive={active?.id === tab.id}
          working={activity[tab.id] === true}
          pendingAsk={asks.some((a) => a.sessionId === tab.id)}
          tint={tabColors[tab.id] ?? null}
          floatDx={drag?.tabId === tab.id ? drag.dx : null}
          settling={drag?.tabId === tab.id ? drag.settling === true : false}
          shiftX={drag && drag.tabId !== tab.id ? shiftFor(index, tab.id) : 0}
          onActivate={() => {
            if (suppressClickRef.current) return;
            setActive(tab);
          }}
          onClose={() => closeTab(tab.id)}
          onPress={(e) => beginPress(tab.id, index, (e.currentTarget as HTMLElement).getBoundingClientRect().width, e)}
          onContextMenu={(x, y) => setMenu({ x, y, tabId: tab.id })}
        />
      ))}
      <div className="tabs-drag-tail" data-tauri-drag-region aria-hidden="true" />
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          onClose={() => setMenu(null)}
          items={[
            {
              label: t("关闭"),
              action: () => closeTab(menu.tabId),
            },
            {
              label: t("关闭其他标签"),
              disabled: tabs.length <= 1,
              action: () => {
                // the survivor becomes the view — filtering alone strands the
                // user inside a session whose tab no longer exists
                const survivor = tabs.find((x) => x.id === menu.tabId);
                setTabs((prev) => prev.filter((x) => x.id === menu.tabId));
                if (survivor) setActive(survivor);
              },
            },
            {
              label: t("复制工作区路径"),
              // virgin drafts have a picker cwd but no committed workspace —
              // copying a maybe-about-to-change path is a lie; grey it out
              disabled: tabs.find((x) => x.id === menu.tabId)?.virgin === true,
              action: () => {
                const tab = tabs.find((x) => x.id === menu.tabId);
                if (tab) void navigator.clipboard.writeText(tab.cwd);
              },
            },
            { divider: true },
            {
              custom: (
                <div className="ctx-swatches">
                  {TAB_PALETTE.map((c) => (
                    <button
                      key={c.name}
                      className={`tab-color-swatch${(tabColors[menu.tabId] ?? null) === c.hex ? " is-current" : ""}`}
                      data-tip={t(c.name)}
                      onClick={() => {
                        setTabColors((prev) => {
                          const next = { ...prev };
                          if (c.hex) next[menu.tabId] = c.hex;
                          else delete next[menu.tabId];
                          return next;
                        });
                        setMenu(null);
                      }}
                    >
                      {c.hex ? <span className="tab-color-dot" style={{ background: c.hex }} /> : <span className="tab-color-dot tab-color-none" />}
                    </button>
                  ))}
                </div>
              ),
            },
          ]}
        />
      )}
    </div>
  );
}

function TabRow({
  tab,
  isActive,
  working,
  pendingAsk,
  tint,
  floatDx,
  settling,
  shiftX,
  onActivate,
  onClose,
  onPress,
  onContextMenu,
}: {
  tab: ScannedSession;
  isActive: boolean;
  working: boolean;
  pendingAsk: boolean;
  tint: string | null;
  floatDx: number | null;
  settling: boolean;
  shiftX: number;
  onActivate: () => void;
  onClose: () => void;
  onPress: (e: React.PointerEvent) => void;
  onContextMenu: (x: number, y: number) => void;
}) {
  const t = useT();
  const label = tab.custom_title?.trim() || tab.first_user_text?.trim() || (tab.virgin === true || !tab.path ? t("新会话") : t("(空会话)"));
  const style: React.CSSProperties = {
    ...(tint ? ({ "--tab-tint": tint } as React.CSSProperties) : {}),
  };
  if (floatDx !== null) {
    style.transform = `translateX(${floatDx}px)`;
    style.zIndex = 30;
    style.position = "relative";
  } else if (shiftX !== 0) {
    style.transform = `translateX(${shiftX}px)`;
  }
  return (
    <div
      className={`session-tab${isActive ? " is-active" : ""}${tint ? " is-tinted" : ""}${floatDx !== null ? " is-dragging" : ""}${settling ? " is-settling" : ""}${shiftX !== 0 ? " is-shifting" : ""}`}
      style={style}
      role="tab"
      aria-selected={isActive}
      data-tab-id={tab.id}
      data-tip={`${label}\n${tab.cwd}\n${t("右键改颜色 · 拖拽排序")}`}
      onClick={onActivate}
      onPointerDown={onPress}
      onContextMenu={(e) => {
        e.preventDefault();
        onContextMenu(e.clientX, e.clientY);
      }}
    >
      {(working || pendingAsk) && <span className={`tree-session-dot${pendingAsk ? " is-ask" : ""}`} aria-hidden="true" />}
      <span className="session-tab-label">{label}</span>
      <button
        className="session-tab-close"
        aria-label={t("关闭页签")}
        onClick={(e) => {
          e.stopPropagation();
          onClose();
        }}
        onPointerDown={(e) => e.stopPropagation()}
      >
        ✕
      </button>
    </div>
  );
}
