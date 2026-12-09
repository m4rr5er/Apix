# ── final batch: drag revert + history icon + popup redesign ──

# 1a. REVERT the session-tabs drag experiment — it broke even the proven areas
p = '/mnt/c/projects/APIX/v2/ui/src/components/SessionTabs.tsx'
t = open(p, encoding='utf8').read()
old = '''<div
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
new = '<div className={`session-tabs${committing ? " is-committing" : ""}`} role="tablist">'
assert old in t, 'revert anchor missing'
t = t.replace(old, new, 1)
open(p, 'w', encoding='utf8').write(t)
print('drag reverted')

# 1b. additive-only drag tail: a dedicated filler AFTER the tabs, never overlapping them
import re
# find the closing of the tabs map inside .session-tabs — insert the tail right after it.
# safest anchor: the tablist renders `{tabs.map(` then rows; insert before the strip's closing menu portal marker is fragile.
# instead: append the tail div as the last child by locating the strip's first-level close.
# pragmatic: anchor on the strip opening line and insert tail right after the map end marker that follows it.
m = re.search(r'(<div className=\{`session-tabs\$\{committing \? " is-committing" : ""\}`\} role="tablist">)', t)
assert m, 'strip open not found'
# find the end of the tabs map expression after the opening: look for the first '\n      })}\n' following it
start = m.end()
tail_anchor = t.index('\n      ))}\n', start) + len('\n      ))}\n')
t = t[:tail_anchor] + '      <div className="tabs-drag-tail" data-tauri-drag-region aria-hidden="true" />\n' + t[tail_anchor:]
open(p, 'w', encoding='utf8').write(t)
print('drag tail added')

# 2. history icon into the material map
p = '/mnt/c/projects/APIX/v2/ui/src/components/materialIcons.ts'
t = open(p, encoding='utf8').read()
if 'history:' not in t:
    # insert after the opening brace of the map
    t = t.replace('export const MATERIAL_ICONS: Record<string, string> = {',
      'export const MATERIAL_ICONS: Record<string, string> = {\n  history: "M480-120q-138 0-240.5-91.5T122-440h82q14 104 92.5 172T480-200q117 0 198.5-81.5T760-480q0-117-81.5-198.5T480-760q-69 0-129 32t-101 88h110v80H120v-240h80v94q51-64 124.5-99T480-840q75 0 140.5 28.5t114 77q48.5 48.5 77 114T840-480q0 75-28.5 140.5t-77 114q-48.5 48.5-114 77T480-120Zm112-192L440-464v-216h80v184l128 128-56 56Z",', 1)
    open(p, 'w', encoding='utf8').write(t)
    print('history icon added')
else:
    print('history already there')
