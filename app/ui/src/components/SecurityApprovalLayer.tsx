// SecurityApprovalLayer — pure render of the security ask queue atom. Listener
// registration lives at module scope in atoms.ts (StrictMode double-mount races
// killed effect-bound listeners while the raw mechanism was fine — proven live).
// Tool calls block inside pi while an ask is pending, so this surface is global:
// reachable from any page, FIFO queue, answers route back to the gate's promise.
import { useAtom, useAtomValue } from "jotai";
import { invoke } from "@tauri-apps/api/core";
import { currentRoomIdAtom, pageAtom, securityAsksAtom } from "../atoms";
import { useT } from "../i18n";

export function SecurityApprovalLayer() {
  const t = useT();
  const [queue, setQueue] = useAtom(securityAsksAtom);
  const page = useAtomValue(pageAtom);

  // 公司会话的审批在房间内已经有卡片了。当用户正停在会话页时，浮层让位，
  // 避免同一个审批弹两次；离开会话页后浮层接手，审批不会因为看不见而卡死。
  const room = useAtomValue(currentRoomIdAtom);
  const visible = queue.filter(a => !a.sessionId.startsWith("company-") ||
    (page !== "approvals" && !(page === "room" && room && a.sessionId.startsWith(`company-${room}-`))));

  const current = visible[0];
  if (!current) return null;

  const answer = (allowed: boolean) => {
    const askId = current.askId;
    setQueue((prev) => prev.filter((a) => a.askId !== askId));
    void invoke("pi_security_answer", { askId, allowed }).catch(() => {});
  };

  return (
    <div className="security-ask-overlay">
      <div className="security-ask-card">
        <div className="security-ask-head">
          <span className="security-ask-badge">{t("安全管理·")}{current.level}</span>
          <span className="security-ask-tool num-mono">{current.tool}</span>
        </div>
        <div className="security-ask-title">{t("工具调用请求确认")}</div>
        <pre className="security-ask-detail">{current.detail || t("(无详情)")}</pre>
        <div className="security-ask-actions">
          <button className="btn btn-danger" onClick={() => answer(false)}>
            {t("拒绝")}
          </button>
          <button className="btn btn-primary" onClick={() => answer(true)}>
            {t("允许执行")}
          </button>
        </div>
        {visible.length > 1 && <div className="security-ask-more num-mono">{t("还有")} {visible.length - 1} {t("个待审批")}</div>}
      </div>
    </div>
  );
}
