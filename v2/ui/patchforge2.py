# NuwaForge part 2: mode selector UI + chat-grade composer
p = '/mnt/c/projects/APIX/v2/ui/src/pages/NuwaForge.tsx'
t = open(p, encoding='utf8').read()

# ---- mode bar + composer replacement ---------------------------------------
old_composer = '''      <div className="composer forge-composer">
        <div className="composer-card">
          <textarea
            className="composer-input"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder={spawnState === "ready" ? "描述想铸造的智能体…" : spawnState === "error" ? "工坊点火失败——pi 未就绪" : "工坊点火中…"}
            disabled={spawnState !== "ready"}
            rows={3}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
                e.preventDefault();
                void send();
              }
            }}
          />
          <div className="composer-actions">
            {working ? (
              <button className="btn btn-ghost" onClick={() => void abort()}>
                停止
              </button>
            ) : (
              <button className="composer-send" onClick={() => void send()} disabled={!draft.trim() || spawnState !== "ready"} data-tip="发送 (Ctrl+Enter)" aria-label="发送">
                <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor"><path d="M4 12l1.41 1.41L11 7.83V20h2V7.83l5.59 5.58L20 12l-8-8-8 8z"/></svg>
              </button>
            )}
          </div>
        </div>
      </div>'''
assert old_composer in t, 'composer block not found'
new_composer = '''      <div className="composer forge-composer">
        {/* the lane selector — creation vs surgery. every lane owns its session
            file, so the choice of operating table is made before the first word */}
        <div className="forge-lane-bar">
          <div className="forge-lane-seg" role="tablist">
            <button role="tab" aria-selected={laneKey === "create"} className={`forge-lane-tab${laneKey === "create" ? " is-active" : ""}`} onClick={() => switchLane("create")}>
              <MIcon name="add" size={13} /> 新建智能体
            </button>
            {roster.filter((a) => a.name !== "女娲").map((a) => (
              <button key={a.id} role="tab" aria-selected={laneKey === a.id} className={`forge-lane-tab${laneKey === a.id ? " is-active" : ""}`} data-tip={`修改「${a.name}」——专属会话，与新建互不串台`} onClick={() => switchLane(a.id)}>
                {a.icon?.trim() ? `${a.icon} ` : ""}{a.name}
              </button>
            ))}
          </div>
        </div>
        <div className="composer-card">
          <textarea
            ref={taRef}
            className="composer-input"
            value={draft}
            onChange={(e) => {
              setDraft(e.target.value);
              // auto-grow — the chat composer's contract: collapse then expand
              const el = e.target;
              el.style.height = "0px";
              el.style.height = Math.min(el.scrollHeight, 200) + "px";
            }}
            placeholder={spawnState === "ready" ? (laneKey === "create" ? "描述想铸造的智能体…" : "要改哪里？说出你的不满…") : spawnState === "error" ? "工坊点火失败——pi 未就绪" : "工坊点火中…"}
            disabled={spawnState !== "ready"}
            rows={1}
            onKeyDown={(e) => {
              // chat parity: Enter sends, Shift+Enter breaks the line
              if (e.key === "Enter" && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void send();
              }
            }}
          />
          <div className="composer-actions">
            {working ? (
              <button className="btn btn-ghost" onClick={() => void abort()}>
                停止
              </button>
            ) : (
              <button className="composer-send" onClick={() => void send()} disabled={!draft.trim() || spawnState !== "ready"} data-tip="发送 (Enter)——Shift+Enter 换行" aria-label="发送">
                <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor"><path d="M4 12l1.41 1.41L11 7.83V20h2V7.83l5.59 5.58L20 12l-8-8-8 8z"/></svg>
              </button>
            )}
          </div>
        </div>
      </div>'''
t = t.replace(old_composer, new_composer, 1)

# welcome hint chips get mode-aware copy — light touch, keep as is otherwise
open(p, 'w', encoding='utf8').write(t)
print('mode bar + composer in')

# ---- RosterPage: pass the roster into the forge -----------------------------
r = '/mnt/c/projects/APIX/v2/ui/src/pages/RosterPage.tsx'
rt = open(r, encoding='utf8').read()
old_call = '{tab === "forge" && <NuwaForge nuwa={profiles.find((p) => p.name === "女娲")} />}'
assert old_call in rt, 'forge call not found'
rt = rt.replace(old_call, '{tab === "forge" && <NuwaForge nuwa={profiles.find((p) => p.name === "女娲")} roster={profiles} />}', 1)
open(r, 'w', encoding='utf8').write(rt)
print('roster passed to forge')

# ---- CSS --------------------------------------------------------------------
css = '''
/* forge lane bar — the operating-table selector: who is being forged here.
   segmented, scrollable sideways when the archive outgrows the width */
.forge-lane-bar {
  max-width: 720px;
  margin: 0 auto var(--s2);
  display: flex;
}
.forge-lane-seg {
  display: flex;
  gap: 4px;
  overflow-x: auto;
  padding: 3px;
  border: 1px solid var(--line-subtle);
  border-radius: 999px;
  background: var(--bg-1);
  scrollbar-width: none;
}
.forge-lane-seg::-webkit-scrollbar { display: none; }
.forge-lane-tab {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: var(--font-size-micro);
  color: var(--fg-50);
  background: transparent;
  border: none;
  border-radius: 999px;
  padding: 4px 12px;
  cursor: pointer;
  white-space: nowrap;
  transition: color var(--dur-fast) var(--ease), background var(--dur-fast) var(--ease);
}
.forge-lane-tab:hover { color: var(--fg-100); }
.forge-lane-tab.is-active {
  color: var(--fg-100);
  background: var(--bg-3);
  font-weight: 560;
}
.forge-composer .composer-input {
  min-height: 22px;
  max-height: 200px;
}
'''
c = '/mnt/c/projects/APIX/v2/ui/src/app.css'
s = open(c, encoding='utf8').read()
open(c, 'w', encoding='utf8').write(s.rstrip() + css + '\n')
print('lane css in')
