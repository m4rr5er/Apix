# bubble chrome beautification: gradient fade truncation affordance + rebuilt expand pill
css = '''
/* ---- user bubble beautification (operator directive) ----
   deep slate surface needs a definition border, not shadow; the collapsed
   clamp earns a gradient fade so truncation reads as intentional; the expand
   control becomes a proper pill instead of a floating text fragment */
.tl-user-bubble {
  border: 1px solid rgba(255, 255, 255, 0.07);
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.25);
}
.tl-user-bubble:hover {
  filter: brightness(1.06);
}
html[data-theme="light"] .tl-user-bubble {
  border-color: rgba(0, 0, 0, 0.06);
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.08);
}

/* truncation fade — collapsed bubbles dissolve into their own surface
   instead of guillotining the eighth line mid-glyph. sits under the pill */
.tl-user-bubble:not(.is-expanded)::after {
  content: "";
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  height: 44px;
  border-radius: 0 0 13px 13px;
  background: linear-gradient(to bottom, transparent, var(--bubble-user) 72%);
  pointer-events: none;
}

/* expand/collapse pill — legible size, real elevation, hover feedback;
   above the fade, anchored bottom-right with breathing room */
.tl-user-expand {
  position: absolute;
  right: 8px;
  bottom: 6px;
  z-index: 1;
  font-size: 11px;
  line-height: 1;
  color: rgba(255, 255, 255, 0.85);
  background: rgba(255, 255, 255, 0.12);
  border: 1px solid rgba(255, 255, 255, 0.16);
  border-radius: 999px;
  padding: 4px 10px;
  cursor: pointer;
  backdrop-filter: blur(4px);
  transition: background 140ms var(--ease), color 140ms var(--ease);
}
.tl-user-expand:hover {
  background: rgba(255, 255, 255, 0.2);
  color: #ffffff;
}
html[data-theme="light"] .tl-user-expand {
  color: rgba(255, 255, 255, 0.92);
  background: rgba(0, 0, 0, 0.14);
  border-color: rgba(255, 255, 255, 0.25);
}
html[data-theme="light"] .tl-user-expand:hover {
  background: rgba(0, 0, 0, 0.22);
}
'''
p = '/mnt/c/projects/APIX/v2/ui/src/app.css'
t = open(p, encoding='utf8').read()
open(p, 'w', encoding='utf8').write(t.rstrip() + '\n' + css)
print('bubble css beautified')
