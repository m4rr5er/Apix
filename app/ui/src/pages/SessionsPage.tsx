// SessionsPage — the session host surface, nothing more. The list page is
// dead: the sidebar tree is the session browser, and the new-session start
// surface is the home. Rendering with no session open funnels straight into
// a draft — the start surface is always one breath away, never a dead end.
import { useEffect } from "react";
import { useAtomValue, useSetAtom } from "jotai";
import { autoHomeSuppressedAtom, ensureDraftHomeAtom, openSessionAtom, projectsAtom, sessionsLoadingAtom } from "../atoms";
import { SessionDetailPage } from "./SessionDetailPage";
import brandLogoDark from "../assets/apix-white.png";
import brandLogoLight from "../assets/apix-blue.png";
import { useT } from "../i18n";

export function SessionsPage() {
  const t = useT();
  const openSession = useAtomValue(openSessionAtom);
  const projects = useAtomValue(projectsAtom);
  const sessionsLoading = useAtomValue(sessionsLoadingAtom);
  const ensureDraftHome = useSetAtom(ensureDraftHomeAtom);
  const autoHomeSuppressed = useAtomValue(autoHomeSuppressedAtom);

  useEffect(() => {
    // wait for projects before minting the draft — cwd resolution needs them.
    // re-fires when projects arrive late (app launch) or when the open session
    // closes and home must re-materialize.
    if (!openSession && projects.length > 0 && !autoHomeSuppressed) ensureDraftHome();
  }, [openSession, projects.length, ensureDraftHome, autoHomeSuppressed]);

  return (
    <>
      {openSession ? (
        <SessionDetailPage />
      ) : (
        /* the breath between close and re-materialization — sessions scan in
           progress or projects still loading; keep it quiet, the start
           surface arrives in a frame or two */
        <div className="page">
          {sessionsLoading ? (
            <div className="state-block">
              <div className="state-spinner" />
              <div className="state-title">{t("正在扫描会话…")}</div>
            </div>
          ) : (
            <div className="apix-default-home">
              <span className="apix-default-logo-stack">
                <img className="apix-default-logo brand-for-dark" src={brandLogoDark} alt="" draggable={false} />
                <img className="apix-default-logo brand-for-light" src={brandLogoLight} alt="" draggable={false} />
              </span>
              <span className="apix-default-hint">{t("点击左上角Apix logo开启新对话")}</span>
            </div>
          )}
        </div>
      )}
    </>
  );
}
