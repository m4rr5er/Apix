# roster tri-page redesign — batch one: TSX structure
p = '/mnt/c/projects/APIX/v2/ui/src/pages/RosterPage.tsx'
t = open(p, encoding='utf8').read()

# ---- ProfileCard: icon roundel + restructured head + meta footer ----------
old_card = '''    <div
      className="profile-card"
      role="button"
      tabIndex={0}
      data-tip={`以「${profile.name}」的身份开启新会话`}
      onClick={onUse}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onUse();
        }
      }}
    >
      <div className="profile-card-head">
        <span className="profile-name" data-tip={profile.name}>
          {profile.name}
        </span>
        {profile.builtin === true && <span className="profile-builtin-tag">内置</span>}
      </div>
      {profile.description && <div className="profile-desc">{profile.description}</div>}
      {usage > 0 && <div className="profile-usage">已使用 {usage} 次</div>}
    </div>'''
assert old_card in t, 'profile card markup not found'
new_card = '''    <div
      className="profile-card"
      role="button"
      tabIndex={0}
      data-tip={`以「${profile.name}」的身份开启新会话`}
      onClick={onUse}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onUse();
        }
      }}
    >
      <div className="profile-card-head">
        <span className="profile-roundel" aria-hidden>
          {profile.icon?.trim() || profile.name.trim().charAt(0) || "?"}
        </span>
        <span className="profile-titling">
          <span className="profile-name" data-tip={profile.name}>
            {profile.name}
          </span>
          <span className="profile-subline">
            {profile.builtin === true && <span className="profile-builtin-tag">内置</span>}
            {usage > 0 && <span className="profile-usage">已用 {usage} 次</span>}
          </span>
        </span>
        <span className="profile-go" aria-hidden>
          <MIcon name="chevron_right" size={14} />
        </span>
      </div>
      {profile.description && <div className="profile-desc">{profile.description}</div>}
    </div>'''
t = t.replace(old_card, new_card, 1)

# ---- MemberRow: fixed-width columns, placeholders keep grid aligned --------
old_row = '''    <div className="member-row">
      <span className="member-name" data-tip={agent.name || agent.role}>
        {agent.name || agent.role}
      </span>
      {roleHuman && agent.name && (
        <span className="member-role fleet-mono" data-tip={`调度角色：${agent.role}`}>
          {agent.role}
        </span>
      )}
      {agent.builtin && <span className="member-builtin fleet-mono">内置</span>}
      <span className="member-desc" data-tip={agent.description}>
        {agent.description}
      </span>'''
assert old_row in t, 'member row markup not found'
new_row = '''    <div className="member-row">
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
t = t.replace(old_row, new_row, 1)

open(p, 'w', encoding='utf8').write(t)
print('tsx restructured')
