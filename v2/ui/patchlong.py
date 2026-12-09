p = '/mnt/c/projects/APIX/v2/ui/src/pages/SessionDetailPage.tsx'
t = open(p, encoding='utf8').read()
old = '        <div className={`tl-user-bubble${expanded ? " is-expanded" : ""}`}>'
assert old in t, 'bubble class line not found'
t = t.replace(old, '        <div className={`tl-user-bubble${expanded ? " is-expanded" : ""}${long ? " is-long" : ""}`}>', 1)
open(p, 'w', encoding='utf8').write(t)
print('is-long wired')

c = '/mnt/c/projects/APIX/v2/ui/src/app.css'
css = open(c, encoding='utf8').read()
oldf = '.tl-user-bubble:not(.is-expanded)::after {'
assert oldf in css, 'fade rule not found'
css = css.replace(oldf, '.tl-user-bubble.is-long:not(.is-expanded)::after {', 1)
css += '\n/* clamped bubbles get bottom room so the pill never sits on glyphs */\n.tl-user-bubble.is-long:not(.is-expanded) {\n  padding-bottom: calc(var(--s2) + 18px);\n}\n'
open(c, 'w', encoding='utf8').write(css)
print('fade scoped + bottom room')
