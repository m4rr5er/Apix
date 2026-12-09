# forge composer internals graft: plus/skills + phrases + security shield + model cascade
# all four ride the same shallow bridges as the chat composer — lanes are real pi sessions.
p = '/mnt/c/projects/APIX/v2/ui/src/pages/NuwaForge.tsx'
t = open(p, encoding='utf8').read()

# ---- 1) imports: useCallback + shared helpers -------------------------------
old_imp = 'import { useEffect, useRef, useState } from "react";'
assert old_imp in t
t = t.replace(old_imp, 'import { useCallback, useEffect, useRef, useState } from "react";', 1)

# ---- 2) state + logic graft (insert before the component's return) ----------
anchor = '''  // lane usage — accumulated from the lane session's own event stream, same
  // source the chat composer's stats strip reads. per-lane keyed like entries.
  const [usage, setUsage] = useState<{ input: number; output: number; cacheRead: number }>({ input: 0, output: 0, cacheRead: 0 });
  const usageRef = useRef(usage);
  usageRef.current = usage;'''
assert anchor in t
graft = anchor + '''

  // ---- composer internals, grafted from the chat composer verbatim-ish ----
  interface PoolEntry { key: string; provider: string; id: string }
  const [openMenu, setOpenMenu] = useState<null | "plus" | "mode" | "phrases" | "model">(null);
  const [arsenalSkills, setArsenalSkills] = useState<{ name: string; description?: string }[]>([]);
  const [phrases, setPhrases] = useState<string[]>(() => {
    try { return JSON.parse(localStorage.getItem("apix.phrases") ?? "[]"); } catch { return []; }
  });
  const [phraseDraft, setPhraseDraft] = useState("");
  const [phraseConfirmIdx, setPhraseConfirmIdx] = useState<number | null>(null);
  const [secLevel, setSecLevel] = useState<string>("standard");
  const [secLevels, setSecLevels] = useState<{ id: string; name: string; description: string }[]>([]);
  const [poolEntries, setPoolEntries] = useState<PoolEntry[]>([]);
  const [modelPoolLoaded, setModelPoolLoaded] = useState(false);
  const [cascadeProvider, setCascadeProvider] = useState<string | null>(null);
  const [displayModel, setDisplayModel] = useState<string>(() => {
    try { return localStorage.getItem("apix.model") ?? ""; } catch { return ""; }
  });

  const persistPhrases = useCallback((next: string[]) => {
    setPhrases(next);
    localStorage.setItem("apix.phrases", JSON.stringify(next));
  }, []);

  const insertAtCaret = useCallback((text: string) => {
    const el = taRef.current;
    if (!el) { setDraft((d) => d + text); return; }
    const pos = el.selectionStart ?? draft.length;
    setDraft((d) => d.slice(0, pos) + text + d.slice(pos));
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(pos + text.length, pos + text.length);
    });
  }, [draft]);

  const refreshModelPool = useCallback(() => {
    bridge.providersList().then((snap) => {
      const hidden = new Set<string>();
      const out: PoolEntry[] = [];
      const push = (provider: string, m: { id: string }) => {
        const key = `${provider}/${m.id}`;
        if (hidden.has(key) || out.some((e) => e.key === key)) return;
        out.push({ key, provider, id: m.id });
      };
      if (snap.qoder.configured) for (const m of snap.qoder.models) push("qoder", m);
      for (const pr of snap.providers) {
        for (const m of pr.models) push(pr.name, m);
      }
      setPoolEntries(out);
      setModelPoolLoaded(true);
    }).catch(() => {});
  }, []);
  useEffect(() => { refreshModelPool(); }, [refreshModelPool]);
  useEffect(() => {
    bridge.securityGetLevel().then((r) => { setSecLevel(r.level); setSecLevels(r.levels); }).catch(() => {});
  }, []);
  // menu-open lazy loads + click-outside dismissal — same contract as the chat
  useEffect(() => {
    if (openMenu === "plus") {
      bridge.arsenalScan().then((r) => setArsenalSkills(r.skills as never)).catch(() => {});
    }
  }, [openMenu]);
  useEffect(() => {
    if (!openMenu) return;
    const onDown = (e: MouseEvent) => {
      const el = e.target as HTMLElement;
      if (el.closest(".composer-menu") || el.closest(".composer-picker")) return;
      setOpenMenu(null);
    };
    document.addEventListener("mousedown", onDown, true);
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpenMenu(null); };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown, true);
      document.removeEventListener("keydown", onKey);
    };
  }, [openMenu]);

  // model choice — persist the preference, hot-switch the live lane session.
  // piSetModel rides the same RPC as the chat; lanes are real pi sessions.
  const applyModel = useCallback((key: string) => {
    setDisplayModel(key);
    try { localStorage.setItem("apix.model", key); } catch { /* non-fatal */ }
    if (lane.spawned && lane.session) {
      void bridge.piSetModel(lane.session.id, key).catch(() => {});
    }
  }, [lane]);

  const prettyProvider = (raw: string) => {
    const map: Record<string, string> = { qoder: "Qoder", openai: "OpenAI", deepseek: "DeepSeek", anthropic: "Anthropic", google: "Google", gemini: "Gemini", groq: "Groq", mistral: "Mistral", xai: "xAI", openrouter: "OpenRouter", ollama: "Ollama", azure: "Azure", bedrock: "Bedrock", vertex: "Vertex" };
    return map[raw.toLowerCase()] ?? raw.charAt(0).toUpperCase() + raw.slice(1);
  };
  const prettyModelKey = (key: string) => {
    const slash = key.indexOf("/");
    if (slash < 0) return key;
    return prettyProvider(key.slice(0, slash)) + "/" + key.slice(slash + 1);
  };'''
t = t.replace(anchor, graft, 1)

open(p, 'w', encoding='utf8').write(t)
print('graft logic in — part 1 of 2')
