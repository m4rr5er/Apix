# rail CSS — retire the dossier strip styles, install the vertical lane rail:
# hairline-divided flank, roundel rows, activity badges, accent-treated creation.
import io, sys

PATH = "/mnt/c/projects/APIX/v2/ui/src/app.css"
src = io.open(PATH, encoding="utf-8").read()
orig = src

def swap(old, new, tag):
    global src
    if old not in src:
        print(f"MISS: {tag}"); sys.exit(1)
    if src.count(old) != 1:
        print(f"AMBIGUOUS ({src.count(old)}): {tag}"); sys.exit(1)
    src = src.replace(old, new)
    print(f"ok: {tag}")

# 1. .forge becomes a horizontal shell — rail left, main column right
swap(
    '''.forge {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
}''',
    '''.forge {
  display: flex;
  flex-direction: row;
  flex: 1;
  min-height: 0;
}
.forge-main {
  flex: 1;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
}''',
    "forge shell",
)

# 2. retire the dossier strip — install the rail in its place
old_dossier_start = ".forge-dossier {"
start = src.find(old_dossier_start)
if start < 0:
    print("MISS: dossier block"); sys.exit(1)
end_marker = "/* stats strip — the chat composer's beneath-card signature line */"
end = src.find(end_marker)
if end < 0 or end < start:
    print("MISS: dossier end"); sys.exit(1)

rail_css = '''/* the operating-table rail — a vertical lane list in the app's own session-rail
   idiom: hairline flank, dense rows, identity roundels, activity badges.
   alignment is the elegance: every roundel shares one left edge, every badge
   pins to the same right edge */
.forge-rail {
  flex: 0 0 208px;
  display: flex;
  flex-direction: column;
  min-height: 0;
  border-right: 1px solid var(--line-subtle);
  background: var(--bg-1);
}
.forge-rail-head {
  flex: 0 0 auto;
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  padding: 14px 16px 10px;
}
.forge-rail-title {
  font-size: var(--font-size-micro);
  color: var(--fg-30);
  letter-spacing: 0.12em;
}
.forge-rail-count {
  font-size: var(--font-size-micro);
  color: var(--fg-30);
  font-variant-numeric: tabular-nums;
}
.forge-rail-list {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 0 8px 12px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.forge-rail-row {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  padding: 6px 8px;
  border: none;
  border-radius: 8px;
  background: transparent;
  cursor: pointer;
  text-align: left;
  color: var(--fg-70);
  transition: background var(--dur-fast) var(--ease), color var(--dur-fast) var(--ease);
}
.forge-rail-row:hover {
  background: var(--bg-2);
  color: var(--fg-100);
}
.forge-rail-row.is-active {
  background: var(--bg-3);
  color: var(--fg-100);
}
.forge-rail-roundel {
  flex: 0 0 auto;
  width: 28px;
  height: 28px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 8px;
  font-size: 14px;
  line-height: 1;
  color: var(--fg-100);
  border: 1px solid var(--line-subtle);
  background: linear-gradient(180deg, #242424 0%, #1c1c1c 100%);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.06);
  user-select: none;
}
html[data-theme="light"] .forge-rail-roundel {
  background: linear-gradient(180deg, #ffffff 0%, #f2f2f2 100%);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.9);
}
.forge-rail-name {
  flex: 1;
  min-width: 0;
  font-size: var(--font-size-body);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.forge-rail-badge {
  flex: 0 0 auto;
  font-size: var(--font-size-micro);
  color: var(--fg-30);
  font-variant-numeric: tabular-nums;
}
.forge-rail-row.is-active .forge-rail-badge { color: var(--fg-50); }

/* the creation lane — an action, not an entity: accent-tinted plus roundel,
   separated from the surgery lanes by a hairline */
.forge-rail-plusroundel {
  color: var(--accent);
  border-color: var(--accent-line, var(--line-subtle));
  background: var(--accent-soft, linear-gradient(180deg, #242424 0%, #1c1c1c 100%));
}
.forge-rail-create.is-active {
  background: var(--accent-soft, var(--bg-3));
}
.forge-rail-sep {
  flex: 0 0 auto;
  height: 1px;
  background: var(--line-subtle);
  margin: 6px 8px;
}

'''
src = src[:start] + rail_css + src[end:]
print("ok: rail css installed, dossier retired")

if src == orig:
    print("no change — abort"); sys.exit(1)
io.open(PATH, "w", encoding="utf-8", newline="\n").write(src)
print("rail css complete")
