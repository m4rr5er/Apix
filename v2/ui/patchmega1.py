p = '/mnt/c/projects/APIX/v2/ui/src/pages/SessionDetailPage.tsx'
t = open(p, encoding='utf8').read()

# ── 0a. tombstone write: delete persists across restart ──
old = '''      await bridge.piNavigateTree(session.id, anchorId);
      // plain navigation is in-memory — nothing is appended until the next
      // prompt — so the timeline trim happens client-side: entries from the
      // anchor onward leave immediately. the next send forks the tree at the
      // navigated leaf and the branch-aware scan stays correct from then on.'''
new = '''      await bridge.piNavigateTree(session.id, anchorId);
      // tombstone: navigation alone does NOT survive a restart — pi's tree is
      // append-only and a fresh spawn scans the original branch tip, so the
      // "deleted" tail resurrected (caught live: 18 turns deleted to, 21 after
      // relaunch). record the anchor; on reload the trim is re-applied and the
      // navigation re-fired so a later send forks exactly where the operator
      // left the tree. cleared the moment a new prompt actually sends.
      try { localStorage.setItem("apix-tombstone:" + session.id, anchorId); } catch { /* quota — cosmetic */ }
      // plain navigation is in-memory — nothing is appended until the next
      // prompt — so the timeline trim happens client-side: entries from the
      // anchor onward leave immediately. the next send forks the tree at the
      // navigated leaf and the branch-aware scan stays correct from then on.'''
assert old in t, 'tombstone-write anchor missing'
t = t.replace(old, new, 1)

# ── 0b. tombstone apply effect — right after the revert/delete comment block ──
old = '''  const [pendingDelete, setPendingDelete] = useState<TimelineEntry | null>(null);
  const deleteAtEntry = (entry: TimelineEntry) => setPendingDelete(entry);'''
new = '''  const [pendingDelete, setPendingDelete] = useState<TimelineEntry | null>(null);
  const deleteAtEntry = (entry: TimelineEntry) => setPendingDelete(entry);

  // tombstone re-application: once entries land from the file, re-trim at the
  // recorded anchor and re-fire the navigation so the fork point is armed
  const tombAppliedRef = useRef<string | null>(null);
  useEffect(() => {
    if (!session || entries.length === 0) return;
    if (tombAppliedRef.current === session.id) return;
    tombAppliedRef.current = session.id;
    let anchor: string | null = null;
    try { anchor = localStorage.getItem("apix-tombstone:" + session.id); } catch { /* no-op */ }
    if (!anchor) return;
    if (!entries.some((e) => e.entryId === anchor)) return;
    setEntries((prev) => {
      const i = prev.findIndex((x) => x.entryId === anchor);
      return i >= 0 ? prev.slice(0, i) : prev;
    });
    void bridge.piNavigateTree(session.id, anchor).catch(() => {});
  }, [entries, session]);'''
assert old in t, 'tombstone-apply anchor missing'
t = t.replace(old, new, 1)

# ── 0c. tombstone clear on send — locate the send function ──
import re
m = re.search(r'const send = (?:async )?\([^)]*\) => \{\n', t)
assert m, 'send fn not found'
insert_at = m.end()
t = t[:insert_at] + '    try { if (session) localStorage.removeItem("apix-tombstone:" + session.id); } catch { /* no-op */ }\n' + t[insert_at:]

# ── 3. hud chip: glyph-only, number moves into tooltip ──
old = '''                  {formatTokens(stats.tokens.total ?? 0)} tok
                </button>'''
new = '''                </button>'''
assert old in t, 'chip text anchor missing'
t = t.replace(old, new, 1)
# enrich the tooltip so the number is one hover away
old = 'data-tip="会话表盘：扫看每轮提示词，点击跳转"'
new = 'data-tip={`会话表盘 · 全程 ${formatTokens(stats.tokens?.total ?? 0)} tok — 扫看每轮提示词，点击跳转`}'
assert old in t, 'chip tip anchor missing'
t = t.replace(old, new, 1)

open(p, 'w', encoding='utf8').write(t)
print('mega1 ok')
