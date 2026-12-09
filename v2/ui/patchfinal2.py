# ── final batch 2: chip history icon + popup redesign + tail css ──
p = '/mnt/c/projects/APIX/v2/ui/src/pages/SessionDetailPage.tsx'
t = open(p, encoding='utf8').read()

# 2. chip icon: material history, bigger and bolder
old = '<svg width="11" height="11" viewBox="0 0 11 11" className="hud-dial-glyph"><circle cx="5.5" cy="5.5" r="4.4" fill="none" stroke="currentColor" strokeWidth="1.1"/><line x1="5.5" y1="5.5" x2="5.5" y2="2.4" stroke="currentColor" strokeWidth="1.1" strokeLinecap="round"/></svg>'
new = '<MIcon name="history" size={16} />'
assert old in t, 'chip glyph anchor missing'
t = t.replace(old, new, 1)

# 3. popup redesign — two-section instrument panel per the target mock.
# replace everything from the first csp-head row through the 轮次 row, keeping
# the compact button that follows
start_marker = '<span className="csp-row csp-head">\n                      <span>上下文占用</span>'
end_marker = '<span className="csp-row"><span>轮次</span><span>{stats.userMessages ?? 0}</span></span>'
si = t.index(start_marker)
ei = t.index(end_marker) + len(end_marker)

new_block = '''<span className="csp-row csp-head csp-title">
                      <span>上下文已用 {pct === null ? "" : `${pct < 0.1 ? (pct * 100).toFixed(1) : Math.round(pct * 100)}%`}</span>
                      <span>~{formatTokens(cu!.tokens!)} / {formatTokens(cu!.contextWindow)}</span>
                    </span>
                    {(() => {
                      // composition estimate — pi does not expose the breakdown:
                      // conversation share from visible entry text (CJK-heavy
                      // ≈ 0.7 tok/char), the baseline (system prompt + tools +
                      // pin overhead) is the remainder. honest estimate labels
                      const convChars = entries.reduce((n, e) => n + (e.text?.length ?? 0), 0);
                      const convTok = Math.round(convChars * 0.7);
                      const sysTok = Math.max(cu!.tokens! - convTok, 0);
                      const sum = Math.max(sysTok + convTok, 1);
                      return (
                        <>
                          <span className="csp-compose">
                            <span className="csp-seg csp-seg-sys" style={{ width: `${(sysTok / sum) * 100}%` }} />
                            <span className="csp-seg csp-seg-conv" style={{ width: `${(convTok / sum) * 100}%` }} />
                          </span>
                          <span className="csp-row csp-sub"><span><i className="csp-dot csp-dot-sys" />系统+工具</span><span>~{formatTokens(sysTok)}</span></span>
                          <span className="csp-row csp-sub"><span><i className="csp-dot csp-dot-conv" />对话</span><span>~{formatTokens(convTok)}</span></span>
                          <span className="csp-est-note">构成为估算：对话按可见文本推算，余量归系统与工具</span>
                        </>
                      );
                    })()}
                    <span className="csp-divider" />
                    <span className="csp-row"><span>输入 / 输出 tokens</span><span>{formatTokens(stats.tokens.input ?? 0)} / {formatTokens(stats.tokens.output ?? 0)}</span></span>
                    <span className="csp-row"><span>缓存读 / 写</span><span>读 {formatTokens(stats.tokens.cacheRead ?? 0)} / 写 {formatTokens(stats.tokens.cacheWrite ?? 0)}</span></span>
                    <span className="csp-row"><span>缓存总量</span><span>{formatTokens((stats.tokens.cacheRead ?? 0) + (stats.tokens.cacheWrite ?? 0))}</span></span>
                    <span className="csp-row"><span>缓存命中率</span><span>{Math.round(((stats.tokens.cacheRead ?? 0) / Math.max((stats.tokens.input ?? 0) + (stats.tokens.cacheRead ?? 0), 1)) * 100)}%</span></span>
                    {(stats.hitRateSnapshots ?? 0) > 0 && (
                      <>
                        <span className="csp-row"><span>最新命中率</span><span>{Math.round((stats.latestHitRate ?? 0) * 100)}%</span></span>
                        <span className="csp-row"><span>会话平均命中率</span><span>{Math.round((stats.avgHitRate ?? 0) * 100)}%（{stats.hitRateSnapshots} 次快照）</span></span>
                      </>
                    )}
                    <span className="csp-row"><span>轮次</span><span>{railTurns.length}</span></span>'''

t = t[:si] + new_block + t[ei:]

# drop the now-dead original composition block (it sits after the rows we replaced)
import re
dead = re.search(r'\n\s*\{cu && typeof cu\.tokens === "number" && \(\(\) => \{[\s\S]*?估算[\s\S]*?\}\)\(\)\}', t)
if dead:
    t = t[:dead.start()] + t[dead.end():]
    print('dead composition block removed')
else:
    print('WARN: dead composition block not found — check manually')

# also remove the first thin csp-bar row (superseded by the compose bar)
old_bar = '<span className="csp-bar"><span className={`csp-bar-fill${ringCls}`} style={{ width: `${Math.round((pct ?? 0) * 100)}%` }} /></span>\n                    '
if old_bar in t:
    t = t.replace(old_bar, '', 1)
    print('thin bar removed')

open(p, 'w', encoding='utf8').write(t)
print('popup redesigned')
