# NuwaForge architecture upgrade: create/modify modes + per-agent sessions + chat-grade composer
p = '/mnt/c/projects/APIX/v2/ui/src/pages/NuwaForge.tsx'
t = open(p, encoding='utf8').read()

# ---- 1) module cache becomes per-target keyed -------------------------------
old_cache = '''// one persistent forge session per app run — creation work is continuous
let forgeSession: ScannedSession | null = null;
let forgeSpawned = false;
const forgeEntriesCache: ForgeEntry[] = [];'''
assert old_cache in t, 'cache block not found'
new_cache = '''// per-target forge sessions: 新建 has one, every modifiable agent has its own —
// the operator asked for a dedicated session file per agent, so switching the
// target never crosses the transcripts. each spawn writes a real pi session
// file on disk (titled 女娲·铸造·<target>), so the archive outlives the app run.
interface ForgeLane {
  session: ScannedSession | null;
  spawned: boolean;
  entries: ForgeEntry[];
}
const forgeLanes = new Map<string, ForgeLane>();
const laneOf = (key: string): ForgeLane => {
  let lane = forgeLanes.get(key);
  if (!lane) {
    lane = { session: null, spawned: false, entries: [] };
    forgeLanes.set(key, lane);
  }
  return lane;
};'''
t = t.replace(old_cache, new_cache, 1)

# ---- 2) component state: mode + target + lane-aware wiring ------------------
old_state = '''export function NuwaForge({ nuwa }: { nuwa: AgentProfile | undefined }) {
  const projects = useAtomValue(projectsAtom);
  const [entries, setEntries] = useState<ForgeEntry[]>(forgeEntriesCache);
  const [draft, setDraft] = useState("");
  const [working, setWorking] = useState(false);
  const [spawnState, setSpawnState] = useState<"pending" | "ready" | "error">(forgeSpawned ? "ready" : "pending");
  const endRef = useRef<HTMLDivElement>(null);

  // mirror entries into the module cache so tab switches lose nothing
  useEffect(() => {
    forgeEntriesCache.length = 0;
    forgeEntriesCache.push(...entries);
  }, [entries]);'''
assert old_state in t, 'state block not found'
new_state = '''export function NuwaForge({ nuwa, roster = [] }: { nuwa: AgentProfile | undefined; roster?: AgentProfile[] }) {
  const projects = useAtomValue(projectsAtom);
  // mode lane: 'create' forges a fresh persona; otherwise the lane key is the
  // target agent's id and the session carries her archive as spawn context
  const [laneKey, setLaneKey] = useState<string>("create");
  const lane = laneOf(laneKey);
  const [entries, setEntries] = useState<ForgeEntry[]>(lane.entries);
  const [draft, setDraft] = useState("");
  const [working, setWorking] = useState(false);
  const [spawnState, setSpawnState] = useState<"pending" | "ready" | "error">(lane.spawned ? "ready" : "pending");
  const endRef = useRef<HTMLDivElement>(null);
  const taRef = useRef<HTMLTextAreaElement>(null);

  // lane switching — swap the visible transcript to the target's own lane
  const switchLane = (key: string) => {
    if (key === laneKey) return;
    lane.entries = entries;
    const next = laneOf(key);
    setLaneKey(key);
    setEntries(next.entries);
    setSpawnState(next.spawned ? "ready" : "pending");
    setWorking(false);
  };

  // mirror entries back into the lane cache so tab switches lose nothing
  useEffect(() => {
    lane.entries = entries;
  }, [entries, lane]);'''
t = t.replace(old_state, new_state, 1)

# ---- 3) spawn effect: lane-aware, target-context injection ------------------
old_spawn = '''  useEffect(() => {
    if (forgeSpawned || !nuwa) return;
    const project = projects.find((p) => p.id === "builtin-chat") ?? projects[0];
    if (!project) return;
    let cancelled = false;
    void (async () => {
      try {
        if (!forgeSession) {
          forgeSession = {
            id: crypto.randomUUID(),
            path: "",
            cwd: project.path,
            created_ms: Date.now(),
            modified_ms: Date.now(),
            size_bytes: 0,
            has_header: false,
            custom_title: "女娲·铸造",
          };
        }
        await bridge.piSpawnSession(forgeSession.id, forgeSession.cwd, undefined, undefined, nuwa.systemPrompt);
        forgeSpawned = true;
        if (!cancelled) setSpawnState("ready");
      } catch {
        if (!cancelled) setSpawnState("error");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [nuwa, projects]);'''
assert old_spawn in t, 'spawn effect not found'
new_spawn = '''  useEffect(() => {
    if (!nuwa || lane.spawned) {
      if (lane.spawned && spawnState !== "ready") setSpawnState("ready");
      return;
    }
    const project = projects.find((p) => p.id === "builtin-chat") ?? projects[0];
    if (!project) return;
    let cancelled = false;
    const target = laneKey !== "create" ? roster.find((a) => a.id === laneKey) : undefined;
    // modify mode — the lane session opens with the target's archive in context,
    // so 女娲 knows exactly who is on the operating table before the first word
    const prompt = target
      ? `${nuwa.systemPrompt}\\n\\n【本次任务】用户要修改已有智能体「${target.name}」。其当前档案:\\n名称:${target.name}\\n简介:${target.description ?? ""}\\nSystem Prompt:\\n${target.systemPrompt}\\n请先确认修改意图再动手。`
      : nuwa.systemPrompt;
    void (async () => {
      try {
        if (!lane.session) {
          lane.session = {
            id: crypto.randomUUID(),
            path: "",
            cwd: project.path,
            created_ms: Date.now(),
            modified_ms: Date.now(),
            size_bytes: 0,
            has_header: false,
            custom_title: target ? `女娲·改·${target.name}` : "女娲·铸造",
          };
        }
        await bridge.piSpawnSession(lane.session.id, lane.session.cwd, undefined, undefined, prompt);
        lane.spawned = true;
        if (!cancelled) setSpawnState("ready");
      } catch {
        if (!cancelled) setSpawnState("error");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [nuwa, projects, laneKey]);'''
t = t.replace(old_spawn, new_spawn, 1)

# ---- 4) event stream + send: session refs become lane-aware -----------------
t = t.replace('if (!forgeSpawned || !forgeSession) return;\n    const sid = forgeSession.id;', 'if (!lane.spawned || !lane.session) return;\n    const sid = lane.session.id;', 1)
t = t.replace('if (!text || working || !forgeSession) return;', 'if (!text || working || !lane.session) return;', 1)
t = t.replace('await bridge.piPrompt(forgeSession.id, text);', 'await bridge.piPrompt(lane.session.id, text);', 1)
t = t.replace('if (!forgeSession) return;\n    try {\n      await bridge.piAbort(forgeSession.id);', 'if (!lane.session) return;\n    try {\n      await bridge.piAbort(lane.session.id);', 1)

open(p, 'w', encoding='utf8').write(t)
print('forge lanes wired')
