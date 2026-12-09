# remove the obsolete split-cards container nuke — the accordion needs its surface back
p = '/mnt/c/projects/APIX/v2/ui/src/app.css'
t = open(p, encoding='utf8').read()

nuke = '''.composer-cascade {
  background: transparent !important;
  border: none !important;
  box-shadow: none !important;
  backdrop-filter: none !important;
  -webkit-backdrop-filter: none !important;
  padding: 0;
  overflow: visible;
  width: auto;
  min-width: 0;
  max-width: none;
}'''
assert nuke in t, 'nuke block not found verbatim'
t = t.replace(nuke, '''/* the split-cards container nuke is extinct — the accordion popup carries
   the unified surface again (see the bottom-of-file overrides) */''')

open(p, 'w', encoding='utf8').write(t)
print('nuke removed')
