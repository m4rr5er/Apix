# ── mega2: composition estimate + window center + brand + tabs drag ──

# --- 2. composition: honest two-part estimate replaces the dormant block ---
p = '/mnt/c/projects/APIX/v2/ui/src/pages/SessionDetailPage.tsx'
t = open(p, encoding='utf8').read()

old = '''                    {stats.composition && (() => {
                      const c = stats.composition;
                      const sum = Math.max(c.system + c.tools + c.conversation, 1);'''
new = '''                    {cu && typeof cu.tokens === "number" && (() => {
                      // composition estimate — pi does not expose the breakdown,
                      // so: conversation share is estimated from visible entry
                      // text (CJK-heavy mix ≈ 0.7 tok/char) and the baseline
                      // (system prompt + tool defs + pin overhead) is what
                      // remains. labeled estimate, honest about its ceiling
                      const convChars = entries.reduce((n, e) => n + (e.text?.length ?? 0), 0);
                      const convTok = Math.round(convChars * 0.7);
                      const sysTok = Math.max(cu.tokens! - convTok, 0);
                      const c = { system: sysTok, tools: 0, conversation: convTok };
                      const sum = Math.max(c.system + c.tools + c.conversation, 1);'''
assert old in t, 'composition anchor missing'
t = t.replace(old, new, 1)

# relabel rows honestly; drop the tools row (folded into baseline)
old = '<span className="csp-row csp-sub"><span><i className="csp-dot csp-dot-sys" />系统</span><span>{formatTokens(c.system)}</span></span>'
new = '<span className="csp-row csp-sub"><span><i className="csp-dot csp-dot-sys" />系统+工具·估算</span><span>{formatTokens(c.system)}</span></span>'
assert old in t
t = t.replace(old, new, 1)
old = '''                          <span className="csp-row csp-sub"><span><i className="csp-dot csp-dot-tool" />工具</span><span>{formatTokens(c.tools)}</span></span>
'''
assert old in t
t = t.replace(old, '', 1)
old = '<span className="csp-row csp-sub"><span><i className="csp-dot csp-dot-conv" />对话</span><span>{formatTokens(c.conversation)}</span></span>'
new = '<span className="csp-row csp-sub"><span><i className="csp-dot csp-dot-conv" />对话·估算</span><span>{formatTokens(c.conversation)}</span></span>'
assert old in t
t = t.replace(old, new, 1)
open(p, 'w', encoding='utf8').write(t)
print('composition ok')

# --- 4. window center ---
p = '/mnt/c/projects/APIX/v2/src-tauri/tauri.conf.json'
t = open(p, encoding='utf8').read()
old = '"width": 1440,'
assert old in t
t = t.replace(old, '"center": true,\n        "width": 1440,', 1)
open(p, 'w', encoding='utf8').write(t)
print('center ok')

# --- 5. tabs strip: blank areas drag the window, tabs stay interactive ---
p = '/mnt/c/projects/APIX/v2/ui/src/components/SessionTabs.tsx'
t = open(p, encoding='utf8').read()
old = '<div className={`session-tabs${committing ? " is-committing" : ""}`} role="tablist">'
new = '''<div
      className={`session-tabs${committing ? " is-committing" : ""}`}
      role="tablist"
      data-tauri-drag-region
      onMouseDownCapture={(e) => {
        // drag-region is inherited by every child — guard the tabs themselves
        // or window-drag would hijack tab click/reorder. stop the event before
        // tauri's document listener can see it when it started inside a tab
        if ((e.target as HTMLElement).closest(".session-tab")) e.stopPropagation();
      }}
    >'''
assert old in t, 'tabs anchor missing'
t = t.replace(old, new, 1)
open(p, 'w', encoding='utf8').write(t)
print('tabs-drag ok')
