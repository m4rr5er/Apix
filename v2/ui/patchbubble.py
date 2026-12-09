# user bubble beautification + collapse scroll-restoration fix
p = '/mnt/c/projects/APIX/v2/ui/src/pages/SessionDetailPage.tsx'
t = open(p, encoding='utf8').read()

# ---- 1) scroll restoration in UserBubble -----------------------------------
old_sig = 'function UserBubble({ text, ts, actions, attachments }: { text: string; ts?: string; actions?: UserBubbleActions; attachments?: import("../atoms").BubbleAttachment[] }) {\n  const [expanded, setExpanded] = useState(false);'
assert old_sig in t, 'UserBubble signature not found'
new_sig = '''function UserBubble({ text, ts, actions, attachments }: { text: string; ts?: string; actions?: UserBubbleActions; attachments?: import("../atoms").BubbleAttachment[] }) {
  const [expanded, setExpanded] = useState(false);
  // collapse scroll-restoration: expanding a long bubble then scrolling deep
  // into it and collapsing must return the viewport where the operator was —
  // without this the shrink yanks the ground away (operator-reported defect)
  const anchorRef = useRef<HTMLDivElement>(null);
  const scrollBeforeExpand = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (!expanded && scrollBeforeExpand.current != null) {
      const scroller = anchorRef.current?.closest(".timeline");
      if (scroller) scroller.scrollTop = scrollBeforeExpand.current;
      scrollBeforeExpand.current = null;
    }
  }, [expanded]);'''
t = t.replace(old_sig, new_sig, 1)

# wire the ref + record on expand
old_anchor = '      <div className="tl-user-anchor">'
assert old_anchor in t
t = t.replace(old_anchor, '      <div className="tl-user-anchor" ref={anchorRef}>', 1)

old_btn = '''          <button className="tl-user-expand" onClick={() => setExpanded(!expanded)}>
            {expanded ? "收起" : "展开"}
          </button>'''
assert old_btn in t, 'expand button not found'
new_btn = '''          <button className="tl-user-expand" onClick={() => {
            if (!expanded) {
              const scroller = anchorRef.current?.closest(".timeline");
              scrollBeforeExpand.current = scroller ? scroller.scrollTop : null;
            }
            setExpanded(!expanded);
          }}>
            {expanded ? "收起" : "展开"}
          </button>'''
t = t.replace(old_btn, new_btn, 1)

# ensure imports exist
if 'useLayoutEffect' not in t.split('\n')[0] and 'useLayoutEffect,' not in t[:2000]:
    import re
    m = re.search(r'import \{ ([^}]+) \} from "react";', t)
    assert m, 'react import missing'
    names = [n.strip() for n in m.group(1).split(',') if n.strip()]
    for need in ('useRef', 'useLayoutEffect'):
        if need not in names:
            names.append(need)
    t = t.replace(m.group(0), 'import { ' + ', '.join(names) + ' } from "react";', 1)

open(p, 'w', encoding='utf8').write(t)
print('tsx: scroll restoration + ref wired')

# ---- 2) tokens: deep sophisticated blue ------------------------------------
tp = '/mnt/c/projects/APIX/v2/ui/src/tokens.css'
tk = open(tp, encoding='utf8').read()
old_tok = '  --bubble-user: #0a84ff;  /* apple dark-mode system blue — iMessage parity */'
assert old_tok in tk
tk = tk.replace(old_tok, '  --bubble-user: #2b5278;  /* deep slate blue — telegram-dark proven; saturated neon blue contradicts the neutral system */', 1)
open(tp, 'w', encoding='utf8').write(tk)
print('tokens: deep blue in')
