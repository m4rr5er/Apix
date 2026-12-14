// WindowResizeHandles — frameless windows have no native resize edges. Eight
// invisible strips hug the window borders (5px edges, 12px corners) and call
// startResizeDragging with the matching direction, which hands the resize
// gesture to the OS — the window frame then tracks the cursor natively, no
// per-move geometry math in JS. Strips are pointer-events:auto but visually
// transparent; the hit cost is a few pixels of border dead-zone, the standard
// frameless trade.
import { getCurrentWindow } from "@tauri-apps/api/window";

const win = getCurrentWindow();

type Direction =
  | "North" | "South" | "East" | "West"
  | "NorthEast" | "NorthWest" | "SouthEast" | "SouthWest";

function strip(dir: Direction) {
  return (e: React.MouseEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    void win.startResizeDragging(dir).catch(() => {});
  };
}

const EDGE = 5;
const CORNER = 12;

export function WindowResizeHandles() {
  return (
    <>
      {/* edges */}
      <div className="win-rz win-rz-n" style={{ top: 0, left: CORNER, right: CORNER, height: EDGE, cursor: "ns-resize" }} onMouseDown={strip("North")} />
      <div className="win-rz win-rz-s" style={{ bottom: 0, left: CORNER, right: CORNER, height: EDGE, cursor: "ns-resize" }} onMouseDown={strip("South")} />
      <div className="win-rz win-rz-w" style={{ left: 0, top: CORNER, bottom: CORNER, width: EDGE, cursor: "ew-resize" }} onMouseDown={strip("West")} />
      <div className="win-rz win-rz-e" style={{ right: 0, top: CORNER, bottom: CORNER, width: EDGE, cursor: "ew-resize" }} onMouseDown={strip("East")} />
      {/* corners */}
      <div className="win-rz win-rz-nw" style={{ top: 0, left: 0, width: CORNER, height: CORNER, cursor: "nwse-resize" }} onMouseDown={strip("NorthWest")} />
      <div className="win-rz win-rz-ne" style={{ top: 0, right: 0, width: CORNER, height: CORNER, cursor: "nesw-resize" }} onMouseDown={strip("NorthEast")} />
      <div className="win-rz win-rz-sw" style={{ bottom: 0, left: 0, width: CORNER, height: CORNER, cursor: "nesw-resize" }} onMouseDown={strip("SouthWest")} />
      <div className="win-rz win-rz-se" style={{ bottom: 0, right: 0, width: CORNER, height: CORNER, cursor: "nwse-resize" }} onMouseDown={strip("SouthEast")} />
    </>
  );
}
