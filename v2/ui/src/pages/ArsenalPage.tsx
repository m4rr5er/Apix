// ArsenalPage — the extensions center: read-only inventory of what pi carries
// into battle. Skills are the rich surface (serif names, when-to-use guidance);
// prompts and packages are dense rows. Management write-paths stay in v1 by
// scope decision — this page answers one question well: what does pi see?
import { useEffect, useState } from "react";
import { bridge, type ArsenalScan } from "../bridge";

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / 1024).toFixed(1)} KB`;
}

export function ArsenalPage() {
  const [scan, setScan] = useState<ArsenalScan | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const result = await bridge.arsenalScan();
        if (!cancelled) setScan(result);
      } catch (e) {
        if (!cancelled) setError(String(e));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <div className="page">
      <header className="page-header">
        <h1 className="page-title">扩展中心</h1>
        <div className="page-header-actions">
          {scan && (
            <span className="page-meta">
              {scan.skills.length} 技能 · {scan.prompts.length} 提示词 · {scan.packages.length} 扩展包
            </span>
          )}
        </div>
      </header>

      {loading && (
        <div className="state-block">
          <div className="state-spinner" />
          <div className="state-title">正在盘点军火库…</div>
        </div>
      )}
      {error && (
        <div className="state-block state-error">
          <div className="state-title">扫描失败</div>
          <div className="state-detail">{error}</div>
        </div>
      )}

      {scan && (
        <div className="arsenal-scroll">
          <section className="arsenal-section">
            <h2 className="arsenal-section-title">技能</h2>
            {scan.skills.length === 0 && <div className="arsenal-empty">pi 的技能目录为空——技能是 agent 的战术手册。</div>}
            <div className="arsenal-skills">
              {scan.skills.map((skill) => (
                <div key={skill.dirName} className={`arsenal-skill${skill.enabled ? "" : " is-disabled"}`}>
                  <div className="arsenal-skill-head">
                    <span className="arsenal-skill-name">{skill.name}</span>
                    {!skill.enabled && <span className="fleet-chip tone-blocked">已禁用</span>}
                    {skill.builtin && <span className="fleet-chip tone-ok">内置</span>}
                    <span className="arsenal-skill-size fleet-mono">{formatSize(skill.sizeBytes)}</span>
                  </div>
                  {skill.description && <div className="arsenal-skill-desc">{skill.description}</div>}
                  {skill.whenToUse && (
                    <div className="arsenal-skill-when">
                      <span className="arsenal-when-label">何时启用</span>
                      {skill.whenToUse}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </section>

          <section className="arsenal-section">
            <h2 className="arsenal-section-title">提示词模板</h2>
            {scan.prompts.length === 0 && <div className="arsenal-empty">没有提示词模板。</div>}
            {scan.prompts.map((prompt) => (
              <div key={prompt.path} className="arsenal-row">
                <span className="arsenal-row-name">{prompt.name}</span>
                <span className="arsenal-row-meta fleet-mono">{formatSize(prompt.sizeBytes)}</span>
              </div>
            ))}
          </section>

          <section className="arsenal-section">
            <h2 className="arsenal-section-title">扩展包</h2>
            {scan.packages.length === 0 && <div className="arsenal-empty">没有安装 npm 扩展包。</div>}
            {scan.packages.map((spec) => (
              <div key={spec} className="arsenal-row">
                <span className="arsenal-row-name fleet-mono">{spec}</span>
              </div>
            ))}
          </section>
        </div>
      )}
    </div>
  );
}
