# graft3 — complete the composer control row: ThinkingControl + prompt enhance,
# upgrade the model pool to carry thinking levels / price / context metadata.
import io, sys

PATH = "/mnt/c/projects/APIX/v2/ui/src/pages/NuwaForge.tsx"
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

# 1. imports — ThinkingControl + composerThinkingLevels
swap(
    'import { MIcon } from "../components/MIcon";',
    'import { MIcon } from "../components/MIcon";\n'
    'import { ThinkingControl } from "../components/ThinkingControl";\n'
    'import { composerThinkingLevels } from "../components/settings/lib/thinkingLevels";',
    "imports",
)

# 2. PoolEntry gains the thinking/price/context metadata — same shape as the chat
swap(
    'interface PoolEntry { key: string; provider: string; id: string }',
    'interface PoolEntry { key: string; provider: string; id: string; levels: string[]; priceFactor?: number; contextWindow?: number }',
    "PoolEntry shape",
)

# 3. openMenu union gains "thinking"
swap(
    'useState<null | "plus" | "mode" | "phrases" | "model">(null)',
    'useState<null | "plus" | "mode" | "phrases" | "model" | "thinking">(null)',
    "openMenu union",
)

# 4. thinking + enhance state next to displayModel
swap(
    '''  const [displayModel, setDisplayModel] = useState<string>(() => {
    try { return localStorage.getItem("apix.model") ?? ""; } catch { return ""; }
  });
''',
    '''  const [displayModel, setDisplayModel] = useState<string>(() => {
    try { return localStorage.getItem("apix.model") ?? ""; } catch { return ""; }
  });
  const [thinkingPref, setThinkingPref] = useState<string>(() => {
    try { return localStorage.getItem("apix.thinking") ?? ""; } catch { return ""; }
  });
  const [enhancing, setEnhancing] = useState(false);
''',
    "thinking/enhance state",
)

# 5. pool build — carry levels through composerThinkingLevels + provider overrides,
#    plus priceFactor/contextWindow for the row meta, exactly like the chat
swap(
    '''      const push = (provider: string, m: { id: string }) => {
        const key = `${provider}/${m.id}`;
        if (hidden.has(key) || out.some((e) => e.key === key)) return;
        out.push({ key, provider, id: m.id });
      };
      if (snap.qoder.configured) for (const m of snap.qoder.models) push("qoder", m);
      for (const pr of snap.providers) {
        for (const m of pr.models) push(pr.name, m);
      }''',
    '''      const push = (provider: string, m: { id: string; priceFactor?: number; contextWindow?: number }, override?: Record<string, unknown>) => {
        const key = `${provider}/${m.id}`;
        if (hidden.has(key) || out.some((e) => e.key === key)) return;
        out.push({ key, provider, id: m.id, levels: composerThinkingLevels(m as never, override),
          priceFactor: m.priceFactor, contextWindow: m.contextWindow });
      };
      if (snap.qoder.configured) for (const m of snap.qoder.models) push("qoder", m);
      for (const pr of snap.providers) {
        for (const m of pr.models) push(pr.name, m, pr.modelOverrides?.[m.id]);
      }''',
    "pool build upgrade",
)

# 6. applyModel — hot-switch with the thinking level attached; add applyThinking
swap(
    '''  const applyModel = useCallback((key: string) => {
    setDisplayModel(key);
    try { localStorage.setItem("apix.model", key); } catch { /* non-fatal */ }
    if (lane.spawned && lane.session) {
      void bridge.piSetModel(lane.session.id, key).catch(() => {});
    }
  }, [lane]);
''',
    '''  const applyModel = useCallback((key: string) => {
    setDisplayModel(key);
    try { localStorage.setItem("apix.model", key); } catch { /* non-fatal */ }
    const allowed = poolEntries.find((m) => m.key === key)?.levels ?? [];
    const level = allowed.includes(thinkingPref) ? thinkingPref : allowed[0];
    if (lane.spawned && lane.session) {
      void bridge.piSetModel(lane.session.id, key, level).catch(() => {});
    }
  }, [lane, poolEntries, thinkingPref]);

  // thinking intensity — operator preference independent of the model choice,
  // hot-applied to the live lane by re-asserting the model with the level.
  const applyThinking = useCallback((level: string) => {
    setThinkingPref(level);
    try { localStorage.setItem("apix.thinking", level); } catch { /* non-fatal */ }
    if (lane.spawned && lane.session && displayModel) {
      void bridge.piSetModel(lane.session.id, displayModel, level).catch(() => {});
    }
  }, [lane, displayModel]);

  // prompt enhance — one-shot completion through pi-host; the rough draft
  // leaves, a sharper one returns. Failure surfaces as a lane error entry,
  // the original draft is never destroyed.
  const runEnhance = useCallback(async () => {
    const text = draft.trim();
    if (!text || enhancing) return;
    setEnhancing(true);
    try {
      const res = await bridge.piEnhance(text, displayModel || undefined);
      if (res?.text?.trim()) setDraft(res.text.trim());
      else if (res?.error) setEntries((prev) => [...prev, { key: nextKey(), role: "error", text: `优化失败：${res.error}` }]);
    } catch (e) {
      setEntries((prev) => [...prev, { key: nextKey(), role: "error", text: `优化失败：${String(e).slice(0, 80)}` }]);
    } finally {
      setEnhancing(false);
    }
  }, [draft, enhancing, displayModel]);
''',
    "applyModel/applyThinking/runEnhance",
)

# 7. accord rows — restore the price/context meta span for full visual parity
swap(
    '''                                      <span className="accord-model-name">{e.id}</span>
                                    </button>''',
    '''                                      <span className="accord-model-name">{e.id}</span>
                                      {(e.priceFactor != null || e.contextWindow) && (
                                        <span className="accord-model-meta">
                                          {e.priceFactor != null ? `${e.priceFactor}×` : ""}
                                          {e.priceFactor != null && e.contextWindow ? " · " : ""}
                                          {e.contextWindow ? (e.contextWindow >= 1000000 ? `${e.contextWindow / 1000000}M`.replace(/\\.0?M$/, "M") : `${Math.round(e.contextWindow / 1000)}K`) : ""}
                                        </span>
                                      )}
                                    </button>''',
    "accord row meta",
)

# 8. ThinkingControl after the model-tools cluster, before the send button —
#    same seat as the chat composer; then the enhance button right before send
swap(
    '''            </div>
            </div>
            {working ? (''',
    '''            </div>
            {(() => {
              const currentModel = poolEntries.find((e) => e.key === displayModel);
              const levels = currentModel?.levels ?? [];
              const selectedLevel = levels.includes(thinkingPref) ? thinkingPref : levels[0];
              if (!selectedLevel || (levels.length === 1 && selectedLevel === "off")) return null;
              return (
                <ThinkingControl key={displayModel} levels={levels} selected={selectedLevel}
                  open={openMenu === "thinking"} onToggle={() => setOpenMenu(openMenu === "thinking" ? null : "thinking")}
                  onCommit={applyThinking} />
              );
            })()}
            </div>

            {/* prompt enhance — the rough draft leaves, a sharper one returns */}
            <button
              className={`composer-ctl composer-enhance composer-ctl-icononly${enhancing ? " is-busy" : ""}`}
              disabled={!draft.trim() || enhancing}
              data-tip={enhancing ? "优化中…" : "提示词优化——把粗糙的草稿改写成更清晰的指令"}
              onClick={() => void runEnhance()}
            >
              <svg className={`composer-ctl-icon${enhancing ? " composer-enhance-spin" : ""}`} width="18" height="18" viewBox="0 -960 960 960" fill="currentColor"><path d="m375-120 13-82h93l89-556H439l-33 200h-85l46-282h518l-46 282h-85l32-200H655l-89 556h93l-13 82H375ZM154-700l10-60h129l-10 60H154Zm-26 165 10-60h129l-10 60H128ZM75-205l10-60h229l-9 60H75Zm27-165 10-60h229l-10 60H102Z"/></svg>
            </button>
            {working ? (''',
    "ThinkingControl + enhance JSX",
)

if src == orig:
    print("no change — abort"); sys.exit(1)
io.open(PATH, "w", encoding="utf-8", newline="\n").write(src)
print("graft3 complete — control row now matches the chat composer")
