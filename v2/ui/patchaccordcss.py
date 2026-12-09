# accordion cascade styles — appended overrides win by cascade order
css = '''
/* accordion model picker — one window of constant width; providers unfold
   their models inline below the row. positional drift is extinct by
   construction: nothing ever changes width or anchor, expansion is vertical
   and scroll-contained */
.composer-cascade {
  width: 264px;
  min-width: 0;
  max-width: 264px;
  padding: 4px;
}
.accord-scroll {
  overflow-y: auto;
  max-height: 292px;
  display: flex;
  flex-direction: column;
  gap: 1px;
}
.accord-group {
  display: flex;
  flex-direction: column;
}
.accord-head {
  display: flex;
  align-items: center;
  gap: 6px;
  background: none;
  border: none;
  border-radius: 8px;
  padding: 8px 9px;
  cursor: pointer;
  color: var(--fg-70);
  font-size: var(--fs-micro);
  text-align: left;
  transition: background 140ms var(--ease), color 140ms var(--ease);
}
.accord-head:hover {
  background: rgba(255, 255, 255, 0.05);
  color: var(--fg-100);
}
html[data-theme="light"] .accord-head:hover {
  background: rgba(0, 0, 0, 0.045);
}
.accord-head.active {
  color: var(--fg-100);
}
.accord-caret {
  color: var(--fg-30);
  flex-shrink: 0;
  transition: transform 200ms var(--ease);
}
.accord-group.is-open .accord-caret {
  transform: rotate(90deg);
  color: var(--fg-50);
}
.accord-name {
  flex: 1;
  font-weight: 550;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.accord-count {
  font-size: 9px;
  color: var(--fg-30);
  background: rgba(255, 255, 255, 0.06);
  border-radius: 8px;
  padding: 1px 6px;
  font-variant-numeric: tabular-nums;
}
html[data-theme="light"] .accord-count {
  background: rgba(0, 0, 0, 0.06);
}
/* grid-rows trick: 0fr → 1fr animates height without measuring JS-side */
.accord-body {
  display: grid;
  grid-template-rows: 0fr;
  transition: grid-template-rows 220ms var(--ease);
}
.accord-group.is-open .accord-body {
  grid-template-rows: 1fr;
}
.accord-inner {
  overflow: hidden;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 1px;
}
.accord-model {
  display: flex;
  align-items: center;
  gap: 6px;
  background: none;
  border: none;
  border-radius: 8px;
  padding: 7px 9px 7px 24px;
  cursor: pointer;
  color: var(--fg-70);
  font-size: var(--fs-micro);
  text-align: left;
  transition: background 140ms var(--ease), color 140ms var(--ease);
}
.accord-model:hover {
  background: rgba(255, 255, 255, 0.05);
  color: var(--fg-100);
}
html[data-theme="light"] .accord-model:hover {
  background: rgba(0, 0, 0, 0.045);
}
.accord-model.active {
  color: var(--fg-100);
}
.accord-model.active .accord-model-name {
  color: var(--accent);
  font-weight: 600;
}
.accord-model-name {
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.accord-model-meta {
  font-size: 9.5px;
  color: var(--fg-30);
  font-variant-numeric: tabular-nums;
  flex-shrink: 0;
}
'''
p = '/mnt/c/projects/APIX/v2/ui/src/app.css'
t = open(p, encoding='utf8').read()
open(p, 'w', encoding='utf8').write(t.rstrip() + '\n' + css)
print('accordion css ok')
