# forge composer final parity pass: real usage stats accumulation + exact anatomy
p = '/mnt/c/projects/APIX/v2/ui/src/pages/NuwaForge.tsx'
t = open(p, encoding='utf8').read()

# ---- 1) usage accumulation: lane stats state --------------------------------
old_state = '  const endRef = useRef<HTMLDivElement>(null);\n  const taRef = useRef<HTMLTextAreaElement>(null);'
assert old_state in t
new_state = '''  const endRef = useRef<HTMLDivElement>(null);
  const taRef = useRef<HTMLTextAreaElement>(null);
  // lane usage — accumulated from the lane session's own event stream, same
  // source the chat composer's stats strip reads. per-lane keyed like entries.
  const [usage, setUsage] = useState<{ input: number; output: number; cacheRead: number }>({ input: 0, output: 0, cacheRead: 0 });
  const usageRef = useRef(usage);
  usageRef.current = usage;'''
t = t.replace(old_state, new_state, 1)

# reset usage when switching lanes (per-lane accumulation kept simple: visible lane only)
old_switch = '''    setLaneKey(key);
    setEntries(next.entries);
    setSpawnState(next.spawned ? "ready" : "pending");
    setWorking(false);'''
assert old_switch in t
new_switch = '''    setLaneKey(key);
    setEntries(next.entries);
    setSpawnState(next.spawned ? "ready" : "pending");
    setWorking(false);
    setUsage(next.usage ?? { input: 0, output: 0, cacheRead: 0 });'''
t = t.replace(old_switch, new_switch, 1)

# lane interface gains usage
t = t.replace('''interface ForgeLane {
  session: ScannedSession | null;
  spawned: boolean;
  entries: ForgeEntry[];
}''', '''interface ForgeLane {
  session: ScannedSession | null;
  spawned: boolean;
  entries: ForgeEntry[];
  usage?: { input: number; output: number; cacheRead: number };
}''', 1)

# mirror usage back into the lane cache alongside entries
t = t.replace('''  useEffect(() => {
    lane.entries = entries;
  }, [entries, lane]);''', '''  useEffect(() => {
    lane.entries = entries;
    lane.usage = usage;
  }, [entries, usage, lane]);''', 1)

# ---- 2) harvest usage from turn_end / message_end payloads ------------------
old_turnend = '''      } else if (type === "turn_end") {
        setWorking(false);'''
assert old_turnend in t
new_turnend = '''      } else if (type === "turn_end") {
        setWorking(false);
        // usage harvest — the lane's real meter, same as the chat stats strip.
        // pi reports per-message usage on the assistant message; tolerate the
        // shapes the stream actually carries.
        const umsg = p.message as Record<string, unknown> | undefined;
        const u = (umsg?.usage ?? p.usage) as Record<string, unknown> | undefined;
        if (u) {
          const num = (k: string) => (typeof u[k] === "number" ? (u[k] as number) : 0);
          setUsage((prev) => ({
            input: prev.input + num("input") + num("inputTokens") + num("input_tokens"),
            output: prev.output + num("output") + num("outputTokens") + num("output_tokens"),
            cacheRead: prev.cacheRead + num("cacheRead") + num("cacheReadTokens") + num("cache_read_input_tokens"),
          }));
        }'''
t = t.replace(old_turnend, new_turnend, 1)

# ---- 3) replace forge stats strip with the exact chat anatomy ---------------
old_strip = '''        <div className="forge-stats-strip">
          <span>{entries.filter((e) => e.role === "user").length} 轮</span>
          {laneKey !== "create" && <span>{roster.find((a) => a.id === laneKey)?.name ?? ""}·修改中</span>}
        </div>'''
assert old_strip in t
new_strip = '''        {(entries.some((e) => e.role === "user") || usage.input > 0) && (
          <div className="composer-stats fleet-mono forge-stats-real">
            <span>{entries.filter((e) => e.role === "user").length} 轮</span>
            {usage.input + usage.cacheRead > 0 && (
              <>
                <span className="composer-stats-sep">|</span>
                <span>缓存命中 {Math.round((usage.cacheRead / Math.max(usage.input + usage.cacheRead, 1)) * 100)}%</span>
              </>
            )}
            {usage.input + usage.output > 0 && (
              <>
                <span className="composer-stats-sep">|</span>
                <span>输入 {usage.input >= 1000 ? (usage.input / 1000).toFixed(1) + "K" : usage.input} tok · 输出 {usage.output >= 1000 ? (usage.output / 1000).toFixed(1) + "K" : usage.output} tok</span>
              </>
            )}
            {laneKey !== "create" && (
              <>
                <span className="composer-stats-sep">|</span>
                <span>{roster.find((a) => a.id === laneKey)?.name ?? ""}·修改中</span>
              </>
            )}
          </div>
        )}'''
t = t.replace(old_strip, new_strip, 1)

# ---- 4) placeholder exact-match with the chat composer ----------------------
t = t.replace('placeholder={spawnState === "ready" ? (laneKey === "create" ? "描述想铸造的智能体…" : "要改哪里？说出你的不满…") : spawnState === "error" ? "工坊点火失败——pi 未就绪" : "工坊点火中…"}',
  'placeholder={spawnState === "ready" ? "输入消息，Enter 发送，Shift+Enter 换行" : spawnState === "error" ? "工坊点火失败——pi 未就绪" : "工坊点火中…"}', 1)

# rows=2 like the chat composer
t = t.replace('rows={1}', 'rows={2}', 1)

open(p, 'w', encoding='utf8').write(t)
print('forge parity pass in')
