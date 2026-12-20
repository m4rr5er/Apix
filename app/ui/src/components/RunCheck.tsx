export type RunState = "queued" | "running" | "done" | "error";

/** Port of the demo RunCheck: spinner -> ring -> drawn check/cross. */
export function RunCheck({ state = "queued", size = 15 }: { state?: RunState; size?: number }) {
  const s = state === "queued" ? "queued" : state;
  const d = s === "error" ? "M8.75 8.75 L15.25 15.25 M15.25 8.75 L8.75 15.25" : "M8.75 12.25 L10.75 15.25 L16.5 8.75";
  return (
    <svg
      className="rc"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      data-state={s}
      aria-hidden="true"
    >
      <circle className="rc-circle" cx="12" cy="12" r="9" stroke="currentColor" pathLength={100} />
      <path key={`${s}-${d}`} className="rc-mark" pathLength={100} d={d} stroke="currentColor" />
    </svg>
  );
}
