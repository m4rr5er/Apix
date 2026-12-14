/** Tailwind is used only by the ported fleet demo pages. Preflight stays off so
 *  it never touches the rest of the app's styles. */
export default {
  content: ["./src/**/*.{ts,tsx}"],
  corePlugins: { preflight: false },
  theme: { extend: {} },
  plugins: [],
};
