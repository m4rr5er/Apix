import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import "./tokens.css";
import "./app.css";
import "./fleet-demo.css";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

// default browser context menu suppression — the app's surfaces all speak
// the custom menu language now; the browser's back/reload/save-as chorus is
// noise here. editable elements keep the native clipboard menu: cutting that
// would amputate paste in inputs we don't custom-serve.
document.addEventListener(
  "contextmenu",
  (e) => {
    const el = e.target as HTMLElement;
    if (el.closest("input, textarea, [contenteditable='true']")) return;
    e.preventDefault();
  },
  true,
);
