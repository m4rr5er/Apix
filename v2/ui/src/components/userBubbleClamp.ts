// Long-user-bubble overflow decision.
//
// The bubble has always clamped to 8 RENDERED lines (`-webkit-line-clamp`), but
// the expand affordance used to be gated on the SOURCE text (`\n` count / char
// count). Those two rulers disagree exactly when it hurts: a 361-character
// prompt with 7 newlines wraps to 9-10 lines inside a 64ch bubble, so the text
// was visibly cut while the UI insisted it was short — no fade, no expand pill,
// and the operator's instruction simply vanished below the fold.
//
// The verdict must therefore come from layout, not from the string.

/**
 * Should this bubble offer the expand affordance?
 *
 * @param fullHeight    content height with the clamp released (real line count)
 * @param clampedHeight the rendered height while clamped to the 8-line box
 * @param expanded      the bubble is currently open — the pill becomes "收起"
 *                      and must survive the (now unclamped) layout
 */
export function needsExpand({ fullHeight, clampedHeight, expanded }: { fullHeight: number; clampedHeight: number; expanded: boolean }): boolean {
	// an open bubble keeps its collapse handle no matter what layout says
	if (expanded) return true;
	if (!Number.isFinite(fullHeight) || !Number.isFinite(clampedHeight)) return false;
	// unmeasured (display:none, pre-layout, zero-width) claims nothing: a
	// phantom "展开" on a one-line message is worse than a missing one
	if (clampedHeight <= 0) return false;
	// subpixel line-height rounding must not summon a pill on exact fits
	return fullHeight - clampedHeight > 1;
}
