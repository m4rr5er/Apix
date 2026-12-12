/** Extension-specific utilities must not change chat, employee or notebook views. */
const base = require("./tailwind.notebook.cjs");
module.exports = { ...base, important: "#extension-center", content: ["./src/extensions/**/*.{ts,tsx}", "./src/pages/ArsenalPage.tsx"] };
