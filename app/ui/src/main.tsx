import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { readThemePref, resolveThemePref } from "./uiState";
import "./tokens.css";
import "./app.css";

// first-paint theme decision (same cached preference the splash uses) — set
// before React mounts so a light-theme launch never flashes a dark splash.
try {
	document.documentElement.dataset.theme = resolveThemePref(
		readThemePref(localStorage),
		typeof matchMedia === "function" && matchMedia("(prefers-color-scheme: light)").matches,
	);
} catch {
	/* storage unavailable — dark token default */
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

// default browser context menu suppression — the app's surfaces all speak
// the custom menu language now; the browser's back/reload/save-as chorus is
// noise here. editable elements keep the native clipboard menu: cutting that
// would amputate paste in inputs we don't custom-serve.
// While selecting text inside an inline SVG diagram, make only the diagram
// selectable. Overshooting the label with the pointer stops at the figure edge
// instead of dragging the surrounding chat prose into the selection.
function diagramCanvasTarget(target: EventTarget | null): boolean {
	return target instanceof Element && Boolean(target.closest(".mmd-canvas"));
}
window.addEventListener(
	"pointerdown",
	(event) => {
		if (event.button === 0 && diagramCanvasTarget(event.target)) {
			document.documentElement.classList.add("apix-diagram-selecting");
		}
	},
	true,
);
const endDiagramSelection = () => document.documentElement.classList.remove("apix-diagram-selecting");
window.addEventListener("pointerup", endDiagramSelection, true);
window.addEventListener("pointercancel", endDiagramSelection, true);
window.addEventListener("blur", endDiagramSelection);

document.addEventListener(
  "contextmenu",
  (e) => {
    const el = e.target as HTMLElement;
    if (el.closest("input, textarea, [contenteditable='true']")) return;
    e.preventDefault();
  },
  true,
);
