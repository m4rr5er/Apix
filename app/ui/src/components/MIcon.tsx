/* Material Symbols (rounded) — one renderer, fill=currentColor rides the theme.
   viewBox 0 -960 960 960 is the material grid; optical size reads at 15px. */
import { MATERIAL_ICONS, SMALL_GRID } from "./materialIcons";

export function MIcon({ name, size: px = 15 }: { name: keyof typeof MATERIAL_ICONS | string; size?: number }) {
  const d = MATERIAL_ICONS[name];
  if (!d) return null;
  return (
    <svg width={px} height={px} viewBox={SMALL_GRID[name] ? "0 0 24 24" : "0 -960 960 960"} aria-hidden style={{ flexShrink: 0, display: "block" }}>
      <path d={d} fill="currentColor" />
    </svg>
  );
}
