import type { CSSProperties } from "react";
import { useMemo, useState, useEffect, useRef } from "react";

import CloudSky from "./CloudSky";
import CosmicBG from "./CosmicBG";
import DitherReveal from "./DitherReveal";
import GlobeStudy from "./GlobeStudy";
import MoodField from "./MoodField"
import MoonlitPetals from "./MoonlitPetals"
import { useAtomValue } from "jotai";
import { backdropEpochAtom } from "../../atoms";;
import ReflectShader from "./ReflectShader";
import { DEFAULT_BACKDROP_VARIANTS, shuffledRotation, type BackdropVariant } from "./policy";

const WORDMARK = "Apix";

export type BackdropTheme = "light" | "dark";

export type { BackdropVariant } from "./policy";

const VARIANTS = DEFAULT_BACKDROP_VARIANTS;

function gradientImage(from: string, via: string, to: string): string {
	const svg =
		`<svg xmlns="http://www.w3.org/2000/svg" width="960" height="600">` +
		`<defs>` +
		`<linearGradient id="g" x1="0" y1="0" x2="1" y2="1">` +
		`<stop offset="0" stop-color="${from}"/>` +
		`<stop offset="0.55" stop-color="${via}"/>` +
		`<stop offset="1" stop-color="${to}"/>` +
		`</linearGradient>` +
		`<radialGradient id="b" cx="0.72" cy="0.28" r="0.62">` +
		`<stop offset="0" stop-color="${to}" stop-opacity="0.85"/>` +
		`<stop offset="1" stop-color="${to}" stop-opacity="0"/>` +
		`</radialGradient>` +
		`</defs>` +
		`<rect width="960" height="600" fill="url(#g)"/>` +
		`<rect width="960" height="600" fill="url(#b)"/>` +
		`</svg>`;
	return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

interface Palette {
	globe: { background: string; baseColor: string };
	sky: { background: string; baseColor: string; accentColor: string };
	cosmic: {
		coreColor: string;
		midColor: string;
		accentColor: string;
		outerColor: string;
		brightness: number;
	};
	mood: { background: string; intenseColor: string; calmColor: string; mood: "intense" | "calm" };
	dither: { image: string; dotSize: number; revealRadius: number };
	reflect: { background: string; tint: string; brightness: number; thickness: number };
	petals: { background: string; blossomColor: string; glow: number; vignette: number; hazeColor: string; hazeOpacity: number; petalColor: string };
}

const PALETTE: Record<BackdropTheme, Palette> = {
	dark: {
		globe: { background: "#000000", baseColor: "#E2E4E9" },
		sky: { background: "#05070D", baseColor: "#16243A", accentColor: "#3E6FA8" },
		cosmic: {
			coreColor: "#5B21B6",
			midColor: "#1D4ED8",
			accentColor: "#9333EA",

			outerColor: "#0E1220",
			brightness: 30,
		},
		dither: {
			image: gradientImage("#1B1030", "#0B4A6F", "#F0883E"),
			dotSize: 5,
			revealRadius: 120,
		},
		mood: {
			background: "#05060A",
			intenseColor: "#F0883E",
			calmColor: "#2F6BFF",
			mood: "intense",
		},
		reflect: { background: "#020202", tint: "#F0883E", brightness: 100, thickness: 20 },
		petals: { background: "#132634", blossomColor: "#DDB7CB", glow: 50, vignette: 30, hazeColor: "#2F2A2C", hazeOpacity: 40, petalColor: "#EDE6EA" },
	},
	light: {
		globe: { background: "#FFFFFF", baseColor: "#1C1C1E" },

		sky: { background: "#0075FF", baseColor: "#B4D2F0", accentColor: "#FFFFFF" },
		cosmic: {
			coreColor: "#6D28D9",
			midColor: "#1D4ED8",
			accentColor: "#9333EA",
			outerColor: "#C7D2E4",
			brightness: 44,
		},
		dither: {
			image: gradientImage("#C9D9F5", "#8FB8F0", "#0466D8"),
			dotSize: 5,
			revealRadius: 120,
		},
		mood: {
			background: "#FFFFFF",
			intenseColor: "#0A84FF",
			calmColor: "#7C3AED",
			mood: "calm",
		},
		reflect: { background: "#E9EDF4", tint: "#1D4ED8", brightness: 42, thickness: 26 },
		petals: { background: "#E7EEF6", blossomColor: "#D285A8", glow: 30, vignette: 10, hazeColor: "#FFFFFF", hazeOpacity: 25, petalColor: "#F3D3DF" },
	},
};

const FILL: CSSProperties = { minWidth: 0, minHeight: 0 };

/// Shuffled rotation: the first backdrop request of an app launch shuffles
/// the full deck once (Fisher-Yates), then every new session advances the
/// pointer round-robin — the sequence is fixed for the launch, so openings
/// feel curated rather than dice-rolled, and every variant gets its turn.
let rotation: BackdropVariant[] | null = null;
let rotationIdx = 0;
const epochPicks = new Map<number, BackdropVariant>();
/// One committed pick per draft epoch. Loading-state remounts and StrictMode
/// double renders must observe the same variant instead of advancing the deck.
function roll(epoch: number): BackdropVariant {
	const cached = epochPicks.get(epoch);
	if (cached) return cached;
	if (!rotation) rotation = shuffledRotation();
	const pick = rotation[rotationIdx % rotation.length];
	rotationIdx++;
	epochPicks.set(epoch, pick);
	return pick;
}

export const BACKDROP_VARIANTS: readonly BackdropVariant[] = VARIANTS;

/// Deep palette interpolation: colors lerp through rgb space, numbers lerp,
/// anything else snaps at the end of the transition. The variant component
/// stays MOUNTED across theme switches — its animation never stops; only
/// the colors flow. (The layer-crossfade approach remounted a fresh copy
/// whose canvas restarted at t=0 — architecturally incapable of continuity.)
function hexLerp(a: string, b: string, t: number): string {
	const pa = parseInt(a.slice(1), 16);
	const pb = parseInt(b.slice(1), 16);
	const r = Math.round((pa >> 16) + ((pb >> 16) - (pa >> 16)) * t);
	const g = Math.round(((pa >> 8) & 255) + (((pb >> 8) & 255) - ((pa >> 8) & 255)) * t);
	const bl = Math.round((pa & 255) + ((pb & 255) - (pa & 255)) * t);
	return "rgb(" + r + "," + g + "," + bl + ")";
}
function deepMix(a: unknown, b: unknown, t: number): unknown {
	if (typeof a === "number" && typeof b === "number") return a + (b - a) * t;
	if (typeof a === "string" && typeof b === "string" && a[0] === "#" && b[0] === "#") return hexLerp(a, b, t);
	if (a && b && typeof a === "object" && typeof b === "object" && !Array.isArray(a)) {
		const out: Record<string, unknown> = {};
		for (const k of Object.keys(a)) out[k] = deepMix((a as never)[k], (b as never)[k], t);
		return out;
	}
	return t < 1 ? a : b;
}

export function NewChatBackdrop({ theme, variant: pinned }: { theme: BackdropTheme; variant?: BackdropVariant }) {
	const epoch = useAtomValue(backdropEpochAtom);
	const rolled = useMemo(() => roll(epoch), [epoch]);
	const variant = pinned ?? rolled;

	// continuous palette blending: on theme change the palette itself lerps
	// over 0.9s while the single variant instance keeps animating — no remount,
	// no frozen restart, motion continues straight through the transition.
	const [blend, setBlend] = useState<{ from: BackdropTheme; t: number } | null>(null);
	const prevTheme = useRef(theme);
	if (prevTheme.current !== theme) {
		setBlend({ from: prevTheme.current, t: 0 });
		prevTheme.current = theme;
	}
	const blending = blend !== null;
	useEffect(() => {
		if (!blending) return;
		let raf = 0;
		const t0 = performance.now();
		const tick = (now: number) => {
			const p = Math.min(1, (now - t0) / 900);
			if (p >= 1) {
				setBlend(null);
				return;
			}
			setBlend((b) => (b ? { ...b, t: p * p * (3 - 2 * p) } : b));
			raf = requestAnimationFrame(tick);
		};
		raf = requestAnimationFrame(tick);
		return () => cancelAnimationFrame(raf);
	}, [blending]);

	const palette: Palette = (blend ? deepMix(PALETTE[blend.from], PALETTE[theme], blend.t) : PALETTE[theme]) as Palette;
	// petals is a BAKED scene — colors live inside bitmaps, so lerping them
	// re-bakes 11000 flowers every frame (the stutter). snap its palette;
	// the transition is carried by the dip below instead.
	const petalsPalette = PALETTE[theme].petals;
	const th = theme;
	const layer = () => {
		return (
			<>
				{variant === "globe" ? <GlobeStudy phrase={WORDMARK} background={palette.globe.background} baseColor={palette.globe.baseColor} style={{ ...FILL }} /> : null}

				{variant === "sky" ? <CloudSky background={palette.sky.background} baseColor={palette.sky.baseColor} accentColor={palette.sky.accentColor} style={{ ...FILL }} /> : null}

				{variant === "cosmic" ? <CosmicBG core coreColor={palette.cosmic.coreColor} midColor={palette.cosmic.midColor} accentColor={palette.cosmic.accentColor} outerColor={palette.cosmic.outerColor} brightness={palette.cosmic.brightness} style={{ ...FILL }} /> : null}

				{variant === "dither" ? <DitherReveal image={{ src: palette.dither.image }} ditherStyle="bayer8" dotSize={palette.dither.dotSize} revealRadius={palette.dither.revealRadius} wave style={{ ...FILL }} /> : null}

				{variant === "mood" ? <MoodField background={palette.mood.background} intenseColor={palette.mood.intenseColor} calmColor={palette.mood.calmColor} mood={palette.mood.mood} speed={85} density={80} flow={th === "light" ? { contrast: 55, turbulence: 170, warp: 140 } : undefined} style={{ ...FILL }} /> : null}

				{variant === "reflect" ? <ReflectShader background={palette.reflect.background} tint={palette.reflect.tint} brightness={palette.reflect.brightness} thickness={palette.reflect.thickness} chromatic={12} bandGap={18} zoom={280} hover={90} speed={46} style={{ ...FILL }} /> : null}

				{variant === "petals" ? (
					<div style={{ position: "absolute", inset: 0, opacity: blend ? 1 - 0.82 * Math.sin(Math.PI * blend.t) : 1 }}>
					<MoonlitPetals
						background={petalsPalette.background}
					blossomColor={petalsPalette.blossomColor}
					glow={petalsPalette.glow}
					advanced={{ vignette: petalsPalette.vignette, hazeColor: petalsPalette.hazeColor, hazeOpacity: petalsPalette.hazeOpacity, petalColor: petalsPalette.petalColor }}
						style={{ ...FILL }}
					/>
					</div>
				) : null}
			</>
		);
	};

	return (
		<div className="newchat-backdrop" data-variant={variant} aria-hidden="true">
			<div className="bd-layer">{layer()}</div>
		</div>
	);
}
