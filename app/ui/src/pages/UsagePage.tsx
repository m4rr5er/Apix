// UsagePage — token accounting: where did the tokens go. Per-model rows carry
// the economic truth (provider pricing differs wildly); per-day rows show the
// burn rhythm. Data is the authoritative meter pi writes into every session file.
import { useEffect, useState } from "react";
import { useAtomValue } from "jotai";
import { bridge, type UsageReport } from "../bridge";
import { settingsAtom } from "../atoms";
import { useT } from "../i18n";

function fmtTokens(n: number): string {
  if (n >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(2)}B`;
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 10_000) return `${(n / 1000).toFixed(1)}K`;
  if (n >= 1000) return `${(n / 1000).toFixed(2)}K`;
  return String(n);
}

function fmtCost(n: number): string {
  if (n === 0) return "—";
  if (n < 0.01) return `$${n.toFixed(4)}`;
  return `$${n.toFixed(2)}`;
}

export function UsagePage() {
  const t = useT();
  const lang = useAtomValue(settingsAtom)?.language;
  const count = (n: number, one: string, many: string) => (lang === "en" ? `${n} ${n === 1 ? one : many}` : `${n} ${t("回合")}`);
  const [report, setReport] = useState<UsageReport | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);

  const load = (force: boolean) => {
    setLoading(true);
    void (async () => {
      try {
        const result = await bridge.usageScan(30, force);
        setReport(result);
      } catch (e) {
        setError(String(e));
      } finally {
        setLoading(false);
      }
    })();
  };

  useEffect(() => {
    load(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const maxDayTokens = report?.days.reduce((m, d) => Math.max(m, d.input + d.output), 1) ?? 1;

  return (
    <div className="page">
      <header className="page-header">
        <h1 className="page-title">{t("用量")}</h1>
        <div className="page-header-actions">
          {report && (
            <span className="page-meta">
              {lang === "en" ? `Last ${report.windowDays} days · ${report.sessionsScanned} ${report.sessionsScanned === 1 ? "session" : "sessions"}` : `近 ${report.windowDays} 天 · ${report.sessionsScanned} 个会话`}
            </span>
          )}
          <button className="btn" disabled={loading} onClick={() => load(true)} data-tip={t("绕过 5 分钟缓存重新计量")}>
            {loading ? t("计量中…") : t("重新计量")}
          </button>
        </div>
      </header>

      {loading && (
        <div className="state-block">
          <div className="state-spinner" />
          <div className="state-title">{t("正在核算用量…")}</div>
        </div>
      )}
      {error && (
        <div className="state-block state-error">
          <div className="state-title">{t("核算失败")}</div>
          <div className="state-detail">{error}</div>
        </div>
      )}

      {report && (
        <div className="usage-scroll">
          <div className="usage-vitals">
            <div className="usage-vital">
              <div className="usage-vital-value num-mono">{fmtTokens(report.totals.input)}</div>
              <div className="usage-vital-label">{t("输入 tokens")}</div>
            </div>
            <div className="usage-vital">
              <div className="usage-vital-value num-mono">{fmtTokens(report.totals.output)}</div>
              <div className="usage-vital-label">{t("输出 tokens")}</div>
            </div>
            <div className="usage-vital">
              <div className="usage-vital-value num-mono">{fmtTokens(report.totals.cacheRead)}</div>
              <div className="usage-vital-label">{t("缓存命中")}</div>
            </div>
            <div className="usage-vital">
              <div className="usage-vital-value num-mono">{fmtCost(report.totals.cost)}</div>
              <div className="usage-vital-label">{t("成本")}</div>
            </div>
            <div className="usage-vital">
              <div className="usage-vital-value num-mono">{report.totals.turns}</div>
              <div className="usage-vital-label">{t("计费回合")}</div>
            </div>
          </div>

          <section className="arsenal-section">
            <h2 className="arsenal-section-title">{t("按模型")}</h2>
            {report.models.length === 0 && <div className="arsenal-empty">{t("窗口期内没有计费回合。")}</div>}
            {report.models.map((row) => (
              <div key={`${row.provider}/${row.model}`} className="usage-model-row">
                <span className="usage-model-name">
                  <span className="usage-provider">{row.provider}</span>
                  <span className="usage-model-sep">/</span>
                  {row.model}
                </span>
                <span className="usage-model-tokens num-mono">
                  {fmtTokens(row.input)}↑ {fmtTokens(row.output)}↓
                </span>
                <span className="usage-model-turns num-mono">{count(row.turns, "turn", "turns")}</span>
                <span className="usage-model-cost num-mono">{fmtCost(row.cost)}</span>
              </div>
            ))}
          </section>

          <section className="arsenal-section">
            <h2 className="arsenal-section-title">{t("按日")}</h2>
            {report.days.length === 0 && <div className="arsenal-empty">{t("窗口期内没有用量。")}</div>}
            {report.days.map((day) => {
              const total = day.input + day.output;
              const pct = Math.max(2, (total / maxDayTokens) * 100);
              return (
                <div key={day.day} className="usage-day-row">
                  <span className="usage-day-label num-mono">{day.day}</span>
                  <span className="usage-day-bar-track">
                    <span className="usage-day-bar" style={{ width: `${pct}%` }} />
                  </span>
                  <span className="usage-day-tokens num-mono">{fmtTokens(total)}</span>
                  <span className="usage-day-turns num-mono">{count(day.turns, "turn", "turns")}</span>
                  <span className="usage-day-cost num-mono">{fmtCost(day.cost)}</span>
                </div>
              );
            })}
          </section>
        </div>
      )}
    </div>
  );
}
