// Splash — the liquid-glass logo reveal on the theme-matched canvas. The glass
// droplet refracts the Apix wordmark that matches the sidebar logo (white on
// dark, blue on light), releases it, then the whole stage dissolves into the shell.
import { useCallback, useEffect, useRef } from "react";
import { useAtom, useAtomValue } from "jotai";
import { openSessionAtom, settingsReadyAtom, splashPhaseAtom, themeAtom } from "../atoms";
import { prefetchSessionHistory } from "../pages/sessionHistoryCache";
import { LiquidGlassLogoReveal } from "./LiquidGlassLogoReveal";
import blueSvg from "../assets/apix-blue.svg?raw";
import whiteSvg from "../assets/apix-white.svg?raw";

export function Splash() {
  const [phase, setPhase] = useAtom(splashPhaseAtom);
  const theme = useAtomValue(themeAtom);
  const settingsReady = useAtomValue(settingsReadyAtom);
  const openSession = useAtomValue(openSessionAtom);
  const finishingRef = useRef(false);

  useEffect(() => {
    if (phase !== "exit") return;
    const timer = window.setTimeout(() => setPhase("done"), 300);
    return () => window.clearTimeout(timer);
  }, [phase, setPhase]);

  const finishReveal = useCallback(() => {
    if (finishingRef.current) return;
    finishingRef.current = true;
    const path = openSession?.path;
    if (!path) {
      setPhase("exit");
      return;
    }
    // Hold the final bare wordmark while the active session's history warms;
    // the animation has already finished, so this never stalls its motion.
    const timeout = new Promise<void>((resolve) => window.setTimeout(resolve, 1500));
    void Promise.race([prefetchSessionHistory(path), timeout]).then(() => setPhase("exit"));
  }, [openSession?.path, setPhase]);

  if (phase === "done") return null;

  return (
    <div className={`splash splash-${phase}`} role="presentation" aria-label="Apix">
      {phase === "enter" && settingsReady && (
        <LiquidGlassLogoReveal
          key={theme}
          mode={theme}
          svg={theme === "light" ? blueSvg : whiteSvg}
          onDone={finishReveal}
        />
      )}
    </div>
  );
}
