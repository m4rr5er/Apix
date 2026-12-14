// Splash — the ignition moment: the white Apix wordmark materializes on the
// dark stage, holds a breath for recognition, then brand blue sweeps through
// the letterforms left-to-right like ink taking — the dimensional depth (navy
// outline) arrives WITH the fill because both layers are the complete artwork.
// Settle, dissolve, shell is already waiting beneath.
//
// Technique: both SVGs share identical geometry (verified byte-structure), so
// the blue copy stacks exactly on the white copy. The sweep is a wide gradient
// mask sliding across the blue layer — soft-edged, continuous, transform-free
// choreography on a one-shot 1.3s stage. No decoration without meaning: every
// beat marks a state (arrival / recognition / ignition / handoff).
import { useEffect } from "react";
import { useAtom } from "jotai";
import { splashPhaseAtom } from "../atoms";
import blueSvg from "../assets/apix-blue.svg?raw";
import whiteSvg from "../assets/apix-white.svg?raw";

export function Splash() {
  const [phase, setPhase] = useAtom(splashPhaseAtom);

  useEffect(() => {
    if (phase === "done") return;
    const timers: ReturnType<typeof setTimeout>[] = [];
    if (phase === "enter") {
      // entrance plays out in CSS; the phase machine only schedules the handoff
      timers.push(setTimeout(() => setPhase("brand"), 300));
    } else if (phase === "brand") {
      // white hold + blue sweep + settle = the brand beat, then dissolve
      timers.push(setTimeout(() => setPhase("exit"), 1080));
    } else if (phase === "exit") {
      timers.push(setTimeout(() => setPhase("done"), 300));
    }
    return () => timers.forEach(clearTimeout);
  }, [phase, setPhase]);

  if (phase === "done") return null;

  return (
    <div className={`splash splash-${phase}`} role="presentation" aria-label="Apix">
      <div className="splash-logo">
        {/* white layer beneath — the arrival state, visible until the sweep covers it */}
        <div className="splash-layer splash-layer-white" dangerouslySetInnerHTML={{ __html: whiteSvg }} />
        {/* blue layer on top — revealed by the gradient mask sweep */}
        <div className="splash-layer splash-layer-blue" dangerouslySetInnerHTML={{ __html: blueSvg }} />
      </div>
      <div className="splash-aurora" aria-hidden="true" />
    </div>
  );
}
