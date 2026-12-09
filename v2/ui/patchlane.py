# lane selector redesign: leave the composer, become the workshop's header strip —
# full-width wrapping flow, truncation extinct by construction
p = '/mnt/c/projects/APIX/v2/ui/src/pages/NuwaForge.tsx'
t = open(p, encoding='utf8').read()

# 1) remove the lane bar from the composer
old_bar = '''        {/* the lane selector — creation vs surgery. every lane owns its session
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
'''
assert old_bar in t, 'lane bar not found'
t = t.replace(old_bar, '', 1)

# 2) mount the selector at the top of the forge, as a wrapping dossier strip
old_forge_open = '''  return (
    <div className="forge">
      <div className="forge-timeline">'''
assert old_forge_open in t, 'forge root not found'
new_forge_open = '''  return (
    <div className="forge">
      {/* the operating-table selector — creation vs surgery, lifted out of the
          composer zone into the workshop's own header. wrapping flow: the archive
          can grow to fifty personas and every one stays reachable, the horizontal
         -scroll truncation the operator caught is extinct by construction */}
      <div className="forge-dossier">
        <span className="forge-dossier-label">手术台</span>
        <div className="forge-dossier-flow" role="tablist">
          <button role="tab" aria-selected={laneKey === "create"} className={`forge-lane-tab forge-lane-create${laneKey === "create" ? " is-active" : ""}`} onClick={() => switchLane("create")}>
            <MIcon name="add" size={13} /> 新建智能体
          </button>
          {roster.filter((a) => a.name !== "女娲").map((a) => (
            <button key={a.id} role="tab" aria-selected={laneKey === a.id} className={`forge-lane-tab${laneKey === a.id ? " is-active" : ""}`} data-tip={`修改「${a.name}」——专属会话，与新建互不串台`} onClick={() => switchLane(a.id)}>
              {a.icon?.trim() ? `${a.icon} ` : ""}{a.name}
            </button>
          ))}
        </div>
      </div>
      <div className="forge-timeline">'''
t = t.replace(old_forge_open, new_forge_open, 1)
open(p, 'w', encoding='utf8').write(t)
print('lane selector relocated')

# 3) composer stats strip — the chat parity anatomy: below the card, quiet line
old_controls = '''          <div className="composer-controls">
            <span className="composer-ctl forge-turns" data-tip="本车道已进行的铸造轮次——每个智能体独立计数">
              <MIcon name="automation" size={15} />
              <span className="composer-ctl-label">{entries.filter((e) => e.role === "user").length} 轮</span>
            </span>
            <span className="composer-controls-spacer" />'''
assert old_controls in t, 'controls not found'
new_controls = '''          <div className="composer-controls">
            <span className="composer-controls-spacer" />'''
t = t.replace(old_controls, new_controls, 1)

# stats strip under the card — closes the composer-card div then adds the line
old_card_close = '''        </div>
      </div>
    </div>
  );
}'''
assert old_card_close in t, 'card close not found'
new_card_close = '''        </div>
        {/* the chat composer's signature: the quiet stats strip beneath the
            card — turns of this lane, no chrome, pure information */}
        <div className="forge-stats-strip">
          <span>{entries.filter((e) => e.role === "user").length} 轮</span>
          {laneKey !== "create" && <span>{roster.find((a) => a.id === laneKey)?.name ?? ""}·修改中</span>}
        </div>
      </div>
    </div>
  );
}'''
t = t.replace(old_card_close, new_card_close, 1)
open(p, 'w', encoding='utf8').write(t)
print('stats strip in')

# 4) CSS
css = '''
/* ---- forge dossier strip: the lane selector as workshop header ---- */
.forge-dossier {
  display: flex;
  align-items: flex-start;
  gap: var(--s3);
  padding: var(--s3) var(--s5) var(--s2);
  border-bottom: 1px solid var(--line-subtle);
}
.forge-dossier-label {
  flex: 0 0 auto;
  font-size: var(--font-size-micro);
  color: var(--fg-30);
  padding-top: 5px;
  letter-spacing: 0.08em;
}
.forge-dossier-flow {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.forge-lane-tab {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: var(--font-size-micro);
  color: var(--fg-50);
  background: transparent;
  border: 1px solid var(--line-subtle);
  border-radius: 999px;
  padding: 4px 12px;
  cursor: pointer;
  white-space: nowrap;
  transition: color var(--dur-fast) var(--ease), border-color var(--dur-fast) var(--ease), background var(--dur-fast) var(--ease);
}
.forge-lane-tab:hover {
  color: var(--fg-100);
  border-color: var(--line-strong);
}
.forge-lane-tab.is-active {
  color: var(--fg-100);
  background: var(--bg-3);
  border-color: var(--line-strong);
  font-weight: 560;
}
.forge-lane-create.is-active {
  background: var(--accent-soft);
  border-color: var(--accent-line);
}
/* stats strip — the chat composer's beneath-card signature line */
.forge-stats-strip {
  max-width: 720px;
  margin: 6px auto 0;
  display: flex;
  gap: var(--s3);
  font-size: var(--font-size-micro);
  color: var(--fg-30);
  font-variant-numeric: tabular-nums;
  padding: 0 var(--s2);
}
'''
c = '/mnt/c/projects/APIX/v2/ui/src/app.css'
s = open(c, encoding='utf8').read()
open(c, 'w', encoding='utf8').write(s.rstrip() + css + '\n')
print('dossier css in')
