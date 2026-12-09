# forge composer: replicate the chat control row (turns indicator + model + send)
p = '/mnt/c/projects/APIX/v2/ui/src/pages/NuwaForge.tsx'
t = open(p, encoding='utf8').read()

old = '''          <div className="composer-actions">
            {working ? (
              <button className="btn btn-ghost" onClick={() => void abort()}>
                停止
              </button>
            ) : (
              <button className="composer-send" onClick={() => void send()} disabled={!draft.trim() || spawnState !== "ready"} data-tip="发送 (Enter)——Shift+Enter 换行" aria-label="发送">
                <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor"><path d="M4 12l1.41 1.41L11 7.83V20h2V7.83l5.59 5.58L20 12l-8-8-8 8z"/></svg>
              </button>
            )}
          </div>'''
assert old in t, 'actions block not found'
new = '''          {/* control row — same instrument layout as the chat composer:
              left context (turn counter of this lane), spacer, model readout,
              send at the right edge where the hand expects it */}
          <div className="composer-controls">
            <span className="composer-ctl forge-turns" data-tip="本车道已进行的铸造轮次——每个智能体独立计数">
              <MIcon name="automation" size={15} />
              <span className="composer-ctl-label">{entries.filter((e) => e.role === "user").length} 轮</span>
            </span>
            <span className="composer-controls-spacer" />
            <span className="composer-ctl composer-text-ctl forge-model-note" data-tip="铸造固定使用默认模型——女娲的人格与铸造工序绑定，不随车道切换">
              <MIcon name="model" size={18} />
              <span className="composer-ctl-label">默认模型</span>
            </span>
            {working ? (
              <button className="composer-send is-working" onClick={() => void abort()} data-tip="停止" aria-label="停止">
                <MIcon name="pause" size={14} />
              </button>
            ) : (
              <button className="composer-send" onClick={() => void send()} disabled={!draft.trim() || spawnState !== "ready"} data-tip="发送 (Enter)——Shift+Enter 换行" aria-label="发送">
                <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor"><path d="M4 12l1.41 1.41L11 7.83V20h2V7.83l5.59 5.58L20 12l-8-8-8 8z"/></svg>
              </button>
            )}
          </div>'''
t = t.replace(old, new, 1)
open(p, 'w', encoding='utf8').write(t)
print('control row in')

# CSS: quiet the readout controls (they are indicators not buttons), compact input
css = '''
/* forge control-row readouts — information wearing the control costume:
   same geometry as the chat composer's buttons, no click affordance */
.forge-turns, .forge-model-note {
  cursor: default;
  opacity: 0.75;
}
.forge-turns .composer-ctl-label, .forge-model-note .composer-ctl-label {
  font-variant-numeric: tabular-nums;
}
.forge-composer .composer-input {
  min-height: 20px;
}
/* the lane bar hugs the composer — one instrument, two registers */
.forge-lane-bar {
  margin-bottom: 6px;
}
'''
c = '/mnt/c/projects/APIX/v2/ui/src/app.css'
s = open(c, encoding='utf8').read()
open(c, 'w', encoding='utf8').write(s.rstrip() + css + '\n')
print('css in')
