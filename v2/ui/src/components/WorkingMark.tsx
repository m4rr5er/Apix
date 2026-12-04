/// WorkingMark — the "AI at work" indicator: a quarter arc orbiting at
/// constant linear speed over a faint track. Linear, not eased, because
/// easing reads as stutter; constant rotation reads as reliable machinery.
/// (the first edition centered the brand A inside the orbit — it read as
/// the Avengers logo and was retired on sight.) Theme-adaptive stroke:
/// brand blue on light, white on dark.
///
/// Deliberately not: no gif (uncontrolled framerate, haloed edges), no lottie
/// (dependency mass), no morphing (a working indicator should be perceived by
/// peripheral vision, never watched).
export function WorkingMark({ size = 14 }: { size?: number }) {
  return (
    <svg className="working-mark" width={size} height={size} viewBox="0 0 48 48" aria-hidden="true">
      {/* orbital track — barely-there full circle the bright arc travels */}
      <circle className="working-mark-track" cx="24" cy="24" r="19" fill="none" />
      {/* the orbiting quarter arc — pathLength normalization keeps the dash
          arithmetic legible regardless of the true circumference */}
      <circle className="working-mark-orbit" cx="24" cy="24" r="19" fill="none" pathLength={100} strokeDasharray="26 74" />

    </svg>
  );
}
