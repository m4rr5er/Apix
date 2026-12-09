# teams row restructure: stacked identity cell closes the dead middle gap
p = '/mnt/c/projects/APIX/v2/ui/src/pages/RosterPage.tsx'
t = open(p, encoding='utf8').read()

old = '''    <div className="member-row">
      <span className="member-name" data-tip={agent.name || agent.role}>
        {agent.name || agent.role}
      </span>
      <span className="member-role fleet-mono" data-tip={roleHuman && agent.name ? `调度角色：${agent.role}` : undefined}>
        {roleHuman && agent.name ? agent.role : ""}
      </span>
      <span className="member-builtin-slot">{agent.builtin && <span className="member-builtin fleet-mono">内置</span>}</span>
      <span className="member-desc" data-tip={agent.description}>
        {agent.description}
      </span>'''
assert old in t, 'member row not found'
new = '''    <div className="member-row">
      <span className="member-identity">
        <span className="member-name-line">
          <span className="member-name" data-tip={agent.name || agent.role}>
            {agent.name || agent.role}
          </span>
          {agent.builtin && <span className="member-builtin fleet-mono">内置</span>}
        </span>
        {roleHuman && agent.name ? (
          <span className="member-role fleet-mono" data-tip={`调度角色：${agent.role}`}>
            {agent.role}
          </span>
        ) : null}
      </span>
      <span className="member-desc" data-tip={agent.description}>
        {agent.description}
      </span>'''
t = t.replace(old, new, 1)
open(p, 'w', encoding='utf8').write(t)
print('identity cell stacked')

css = '''
/* member rows v2 — identity reads as one stacked cell: name line, role
   subtitle beneath; the dead middle gap collapses, desc starts one breath
   after identity and the scan path is a straight line */
.member-identity {
  flex: 0 0 188px;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 1px;
  padding-right: var(--s4);
}
.member-name-line {
  display: flex;
  align-items: center;
  gap: var(--s2);
  min-width: 0;
}
.member-name {
  flex: 0 1 auto;
  min-width: 0;
  max-width: none;
  padding-right: 0;
}
.member-role {
  flex: none;
  width: auto;
  padding-right: 0;
  font-size: 10px;
  color: var(--fg-30);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.member-desc {
  flex: 1;
  min-width: 0;
  padding-right: var(--s4);
}
'''
c = '/mnt/c/projects/APIX/v2/ui/src/app.css'
s = open(c, encoding='utf8').read()
open(c, 'w', encoding='utf8').write(s.rstrip() + css + '\n')
print('css stacked identity in')
