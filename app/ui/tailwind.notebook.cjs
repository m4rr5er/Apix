/** Isolate the lazy editor's utilities, including ProseMirror descendants. */
module.exports = {
	content: ["./src/notebook/**/*.{ts,tsx}", "./src/pages/DocsPage.tsx", "./src/components/ui-shadcn/*.tsx"],
	important: "#notebook",
	corePlugins: { preflight: false },
	theme: {
		extend: {
			colors: {
				paper: "var(--bg-2)",
				rail: "var(--bg-1)",
				muted: "var(--bg-3)",
				pop: "var(--bg-popover)",
				ink: "var(--fg-100)",
				secondary: "var(--fg-70)",
				dim: "var(--fg-50)",
				accent: "var(--accent)",
				inverse: "var(--on-accent)",
				edge: "var(--line)",
				danger: "var(--err)",
				mark: "var(--info)",
				selected: "var(--note-selection)",
				gold: "var(--warn)",
			},
			borderRadius: { md: "var(--radius-md)", lg: "var(--radius-lg)" },
			fontSize: {
				control: "var(--font-size-control)",
				caption: "var(--font-size-caption)",
				body: "var(--font-size-body)",
				heading: "var(--font-size-heading)",
			},
		},
	},
};
