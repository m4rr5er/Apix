# roster tri-page redesign — batch two: CSS system
css = '''

/* ==================== roster redesign (craft pass) ==================== */

/* ---- agents tab: persona cards gain identity roundels + physical lift ---- */
.profile-card {
  gap: var(--s3);
  transition: border-color var(--dur-fast) var(--ease), background-color var(--dur-fast) var(--ease),
    transform var(--dur-fast) var(--ease), box-shadow var(--dur-fast) var(--ease);
}
.profile-card:hover {
  transform: translateY(-1px);
  box-shadow: 0 4px 14px rgba(0, 0, 0, 0.3);
}
html[data-theme="light"] .profile-card:hover {
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.08);
}
/* the roundel — recessed identity tile: emoji icon when the archive provides
   one, the name's first glyph otherwise; either way every persona has a face */
.profile-roundel {
  flex: 0 0 auto;
  width: 36px;
  height: 36px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 10px;
  font-size: 16px;
  line-height: 1;
  color: var(--fg-100);
  border: 1px solid var(--line-subtle);
  background: linear-gradient(180deg, #242424 0%, #1c1c1c 100%);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.06);
  user-select: none;
}
html[data-theme="light"] .profile-roundel {
  background: linear-gradient(180deg, #ffffff 0%, #f2f2f2 100%);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.9);
}
.profile-titling {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.profile-subline {
  display: flex;
  align-items: center;
  gap: var(--s2);
  min-height: 14px;
}
.profile-usage {
  font-size: var(--font-size-micro);
  color: var(--fg-30);
}
/* departure affordance — appears on hover at the card's top-right corner:
   the card is a door, not a plaque */
.profile-go {
  flex: 0 0 auto;
  align-self: flex-start;
  color: var(--fg-30);
  opacity: 0;
  transform: translate(-2px, 2px);
  transition: opacity var(--dur-fast) var(--ease), transform var(--dur-fast) var(--ease), color var(--dur-fast) var(--ease);
}
.profile-card:hover .profile-go {
  opacity: 1;
  transform: translate(0, 0);
  color: var(--fg-70);
}
/* two-line rhythm — three lines was a wall of gray; the clamp tightens the
   grid's vertical heartbeat */
.profile-desc {
  -webkit-line-clamp: 2;
  min-height: 0;
  line-height: 1.55;
}

/* ---- teams tab: member rows become a true table — strict columns ---- */
.member-row {
  gap: 0;
  padding: 7px var(--s4);
}
.member-name {
  flex: 0 0 148px;
  padding-right: var(--s3);
}
.member-role {
  flex: 0 0 132px;
  padding-right: var(--s3);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.member-builtin-slot {
  flex: 0 0 44px;
}
.member-desc {
  flex: 1;
  min-width: 0;
  padding-right: var(--s4);
}
.member-stats {
  flex: 0 0 64px;
  text-align: right;
}
.member-rate {
  flex: 0 0 52px;
  text-align: right;
  padding-right: var(--s2);
}
.member-actions {
  flex: 0 0 84px;
  justify-content: flex-end;
  white-space: nowrap;
}
/* team aggregate blocks — hairline dividers turn three floating numbers
   into one instrument cluster */
.team-agg {
  display: flex;
  align-items: center;
}
.team-agg-item {
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 0 var(--s3);
  border-right: 1px solid var(--line-subtle);
}
.team-agg-item:last-child {
  border-right: none;
}

/* ---- forge: presence upgrade — the empty state carries the page ---- */
.forge-welcome {
  max-width: 520px;
}
.forge-welcome-glyph {
  width: 64px;
  height: 64px;
  border-radius: 18px;
}
.forge-welcome-title {
  font-size: calc(var(--font-size-title) + 4px);
  letter-spacing: 0.08em;
}
.forge-welcome-chip {
  padding: 5px 14px;
}
/* forge composer — the workshop's anvil: subtle elevation above the canvas */
.forge-composer .composer-card {
  box-shadow: 0 2px 16px rgba(0, 0, 0, 0.25);
}
html[data-theme="light"] .forge-composer .composer-card {
  box-shadow: 0 2px 12px rgba(0, 0, 0, 0.07);
}
'''
p = '/mnt/c/projects/APIX/v2/ui/src/app.css'
t = open(p, encoding='utf8').read()
open(p, 'w', encoding='utf8').write(t.rstrip() + css + '\n')
print('css redesign in')
