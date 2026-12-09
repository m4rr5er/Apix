# typography alignment: accordion rows move from fs-micro (11.5px) to the
# trigger label's 14px line — one type scale across trigger and menu
css = '''
/* accordion typography aligned to the trigger label (14px MiSans) — the menu
   is the same object as its trigger, the type scale must say so */
.accord-head,
.accord-model {
  font-size: 14px;
  line-height: 1.45;
}
.accord-head {
  padding: 9px 10px;
}
.accord-model {
  padding: 8px 10px 8px 26px;
}
.accord-name {
  font-weight: 600;
}
.accord-model-meta {
  font-size: 11px;
}
.accord-count {
  font-size: 10px;
}
.accord-caret {
  width: 14px;
  height: 14px;
}
/* wider rows at the larger type — keep the constant-width invariant honest */
.composer-cascade {
  width: 288px;
  max-width: 288px;
}
'''
p = '/mnt/c/projects/APIX/v2/ui/src/app.css'
t = open(p, encoding='utf8').read()
open(p, 'w', encoding='utf8').write(t.rstrip() + '\n' + css)
print('css polish ok')
