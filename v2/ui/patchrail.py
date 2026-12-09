# rail redesign — replace the wrapping chip-cloud strip with a vertical lane rail:
# identity roundels (same system as the roster), per-lane activity badges,
# creation action visually distinct from surgery lanes.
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

# 1. JSX — the dossier strip dies; a vertical rail takes the left flank.
#    structure: .forge becomes a row — rail aside + .forge-main column holding
#    the timeline and composer that used to sit directly in .forge
swap(
    '''      {/* the operating-table selector — creation vs surgery, lifted out of the
          composer zone into the workshop's own header. wrapping flow: the archive
          can grow to fifty personas and every one stays reachable, the horizontal
         -scroll truncation the operator caught is extinct by construction */}
      <div className="forge-dossier">
        <span className="forge-dossier-label">手术台</span>
        <div className="forge-dossier-flow" role="tablist">
          <button role="tab" aria-selected={laneKey === "create"} className={`forge-lane-tab forge-lane-create${laneKey === "create" ? " is-active" : ""}`} onClick={() => switchLane("create")}>
            <MIcon name="add" size={13} /> 新建智能体
          </button>
          {roster.filter((a) => a.name !== "女娲").map((a) => (
            <button key={a.id} role="tab" aria-selected={laneKey === a.id} className={`forge-lane-tab${laneKey === a.id ? " is-active" : ""}`} data-tip={`修改「${a.name}」——专属会话，与新建互不串台`} onClick={() => switchLane(a.id)}>
              {a.icon?.trim() ? `${a.icon} ` : ""}{a.name}
            </button>
          ))}
        </div>
      </div>
      <div className="forge-timeline">''',
    '''      {/* the operating-table rail — creation vs surgery as a vertical lane
          list, the app's own session-rail idiom. identity roundels mirror the
          roster cards; a mono badge counts the lane's turns once it has life.
          vertical scroll: the archive can grow forever, nothing ever truncates */}
      <aside className="forge-rail">
        <div className="forge-rail-head">
          <span className="forge-rail-title">手术台</span>
          <span className="forge-rail-count">{roster.filter((a) => a.name !== "女娲").length + 1}</span>
        </div>
        <div className="forge-rail-list" role="tablist">
          <button role="tab" aria-selected={laneKey === "create"} className={`forge-rail-row forge-rail-create${laneKey === "create" ? " is-active" : ""}`} onClick={() => switchLane("create")}>
            <span className="forge-rail-roundel forge-rail-plusroundel"><MIcon name="add" size={15} /></span>
            <span className="forge-rail-name">新建智能体</span>
            {laneOf("create").entries.some((e) => e.role === "user") && (
              <span className="forge-rail-badge fleet-mono">{laneOf("create").entries.filter((e) => e.role === "user").length}</span>
            )}
          </button>
          <div className="forge-rail-sep" />
          {roster.filter((a) => a.name !== "女娲").map((a) => {
            const turns = laneOf(a.id).entries.filter((e) => e.role === "user").length;
            return (
              <button key={a.id} role="tab" aria-selected={laneKey === a.id} className={`forge-rail-row${laneKey === a.id ? " is-active" : ""}`} data-tip={`修改「${a.name}」——专属会话，与新建互不串台`} onClick={() => switchLane(a.id)}>
                <span className="forge-rail-roundel">{a.icon?.trim() ? a.icon : a.name.trim().charAt(0)}</span>
                <span className="forge-rail-name">{a.name}</span>
                {turns > 0 && <span className="forge-rail-badge fleet-mono">{turns}</span>}
              </button>
            );
          })}
        </div>
      </aside>
      <div className="forge-main">
      <div className="forge-timeline">''',
    "rail JSX",
)

# 2. close .forge-main at the very end of the component — the composer stats
#    strip is the last block before the closing tags; find the tail structure
tail_marker = '''      </div>
    </div>
  );
}'''
if src.count(tail_marker) != 1:
    print(f"AMBIGUOUS tail ({src.count(tail_marker)})"); sys.exit(1)
src = src.replace(tail_marker, '''      </div>
      </div>
    </div>
  );
}''')
print("ok: forge-main close")

if src == orig:
    print("no change — abort"); sys.exit(1)
io.open(PATH, "w", encoding="utf-8", newline="\n").write(src)
print("rail jsx complete")
