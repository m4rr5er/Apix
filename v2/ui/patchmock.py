# 1:1 mock fidelity rewrite of the context popup
p = '/mnt/c/projects/APIX/v2/ui/src/pages/SessionDetailPage.tsx'
t = open(p, encoding='utf8').read()

start_marker = '<span className="csp-row csp-head csp-title">'
end_marker = '<span className="csp-row"><span>轮次</span><span>{railTurns.length}</span></span>'
si = t.index(start_marker)
ei = t.index(end_marker) + len(end_marker)

new_block = '''<span className="csp-row csp-titleline">
                      <span>上下文已用 {pct === null ? "" : `${pct < 0.1 ? (pct * 100).toFixed(1) : Math.round(pct * 100)}%`}</span>
                      <span>~{formatTokens(cu!.tokens!)} / {formatTokens(cu!.contextWindow)}</span>
                    </span>
                    {(() => {
                      // composition estimate, operator-sanctioned: conversation
                      // share from visible entry text (CJK ≈ 0.7 tok/char); the
                      // remainder is baseline, split system/tools 6:4 — pi does
                      // not expose the breakdown, every figure wears "~"
                      const convChars = entries.reduce((n, e) => n + (e.text?.length ?? 0), 0);
                      const convTok = Math.round(convChars * 0.7);
                      const base = Math.max(cu!.tokens! - convTok, 0);
                      const sysTok = Math.round(base * 0.6);
                      const toolTok = base - sysTok;
                      const sum = Math.max(base + convTok, 1);
                      return (
                        <>
                          <span className="csp-compose">
                            <span className="csp-seg csp-seg-sys" style={{ width: `${(sysTok / sum) * 100}%` }} />
                            <span className="csp-seg csp-seg-tool" style={{ width: `${(toolTok / sum) * 100}%` }} />
                            <span className="csp-seg csp-seg-conv" style={{ width: `${(convTok / sum) * 100}%` }} />
                          </span>
                          <span className="csp-row csp-sub"><span><i className="csp-dot csp-dot-sys" />系统</span><span>~{formatTokens(sysTok)}</span></span>
                          <span className="csp-row csp-sub"><span><i className="csp-dot csp-dot-tool" />工具</span><span>~{formatTokens(toolTok)}</span></span>
                          <span className="csp-row csp-sub"><span><i className="csp-dot csp-dot-conv" />对话</span><span>~{formatTokens(convTok)}</span></span>
                        </>
                      );
                    })()}
                    <span className="csp-gap" />
                    <span className="csp-row"><span>上下文占用</span><span>{pct === null ? "未知" : `${pct < 0.1 ? (pct * 100).toFixed(1) : Math.round(pct * 100)}%`} / {formatTokens(cu!.tokens!)} / {formatTokens(cu!.contextWindow)}</span></span>
                    <span className="csp-row"><span>输入/输出 tokens</span><span>{formatTokens(stats.tokens.input ?? 0)} / {formatTokens(stats.tokens.output ?? 0)}</span></span>
                    <span className="csp-row"><span>缓存读/写</span><span>读 {formatTokens(stats.tokens.cacheRead ?? 0)} / 写 {formatTokens(stats.tokens.cacheWrite ?? 0)}</span></span>
                    <span className="csp-row"><span>缓存总量</span><span>{formatTokens((stats.tokens.cacheRead ?? 0) + (stats.tokens.cacheWrite ?? 0))}</span></span>
                    {(stats.hitRateSnapshots ?? 0) > 0 && (
                      <>
                        <span className="csp-row"><span>最新命中率</span><span>{Math.round((stats.latestHitRate ?? 0) * 100)}%</span></span>
                        <span className="csp-row"><span>会话平均命中率</span><span>{Math.round((stats.avgHitRate ?? 0) * 100)}%（{stats.hitRateSnapshots} 次快照）</span></span>
                      </>
                    )}'''

t = t[:si] + new_block + t[ei:]
open(p, 'w', encoding='utf8').write(t)
print('mock rewrite ok')
