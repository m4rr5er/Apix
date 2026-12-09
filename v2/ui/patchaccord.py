# accordion cascade redesign — models expand inline below their provider row.
# one window, constant width, zero positional drift by construction.
p = '/mnt/c/projects/APIX/v2/ui/src/pages/SessionDetailPage.tsx'
t = open(p, encoding='utf8').read()

# 1) JSX: replace the two-column cascade with accordion groups
start = '''                        <div className={`cascade-cols${activeGroup ? " is-open" : ""}`}>
                          <div className="cascade-providers">
                            {groups.map((g) => (
                              <button
                                key={g.provider}
                                className={`cascade-provider${activeGroup?.provider === g.provider ? " active" : ""}`}
                                onClick={() => setCascadeProvider(g.provider)}
                              >
                                <span className="cascade-provider-name">{g.provider}</span>
                                <span className="cascade-provider-count">{g.entries.length}</span>
                                <svg className="cascade-provider-caret" width="12" height="12" viewBox="0 -960 960 960" fill="currentColor"><path d="M504-480 348-636q-11-11-11-28t11-28q11-11 28-11t28 11l184 184q6 6 8.5 13t2.5 15q0 8-2.5 15t-8.5 13L404-268q-11 11-28 11t-28-11q-11-11-11-28t11-28l156-156Z"/></svg>
                              </button>
                            ))}
                          </div>
                          {activeGroup && (
                            <div className="cascade-models">
                              {activeGroup.entries.map((e) => (
                                <button
                                  key={e.key}
                                  className={`composer-menu-item cascade-model${e.key === displayModel ? " active" : ""}`}
                                  data-tip={e.key}
                                  onClick={() => {
                                    applyModelPref(e.key);
                                    setOpenMenu(null);
                                  }}
                                >
                                  <span className="composer-menu-item-label">{e.id}</span>
                                  {(e.priceFactor != null || e.contextWindow) && (
                                    <span className="cascade-model-meta">
                                      {e.priceFactor != null ? `${e.priceFactor}×` : ""}
                                      {e.priceFactor != null && e.contextWindow ? " · " : ""}
                                      {e.contextWindow ? (e.contextWindow >= 1000000 ? `${e.contextWindow / 1000000}M`.replace(/\\.0?M$/, "M") : `${Math.round(e.contextWindow / 1000)}K`) : ""}
                                    </span>
                                  )}
                                </button>
                              ))}
                            </div>
                          )}
                        </div>'''

new = '''                        <div className="accord-scroll">
                          {groups.map((g) => {
                            // accordion: models unfold directly beneath their provider
                            // row — the window frame never moves, the click target never
                            // jumps; the flyout column is extinct by operator decree
                            const open = cascadeProvider === g.provider;
                            return (
                              <div key={g.provider} className={`accord-group${open ? " is-open" : ""}`}>
                                <button
                                  className={`accord-head${open ? " active" : ""}`}
                                  onClick={() => setCascadeProvider(open ? null : g.provider)}
                                >
                                  <svg className="accord-caret" width="12" height="12" viewBox="0 -960 960 960" fill="currentColor"><path d="M504-480 348-636q-11-11-11-28t11-28q11-11 28-11t28 11l184 184q6 6 8.5 13t2.5 15q0 8-2.5 15t-8.5 13L404-268q-11 11-28 11t-28-11q-11-11-11-28t11-28l156-156Z"/></svg>
                                  <span className="accord-name">{g.provider}</span>
                                  <span className="accord-count">{g.entries.length}</span>
                                </button>
                                <div className="accord-body">
                                  <div className="accord-inner">
                                    {g.entries.map((e) => (
                                      <button
                                        key={e.key}
                                        className={`accord-model${e.key === displayModel ? " active" : ""}`}
                                        data-tip={e.key}
                                        onClick={() => {
                                          applyModelPref(e.key);
                                          setOpenMenu(null);
                                        }}
                                      >
                                        <span className="accord-model-name">{e.id}</span>
                                        {(e.priceFactor != null || e.contextWindow) && (
                                          <span className="accord-model-meta">
                                            {e.priceFactor != null ? `${e.priceFactor}×` : ""}
                                            {e.priceFactor != null && e.contextWindow ? " · " : ""}
                                            {e.contextWindow ? (e.contextWindow >= 1000000 ? `${e.contextWindow / 1000000}M`.replace(/\\.0?M$/, "M") : `${Math.round(e.contextWindow / 1000)}K`) : ""}
                                          </span>
                                        )}
                                      </button>
                                    ))}
                                  </div>
                                </div>
                              </div>
                            );
                          })}
                        </div>'''

assert start in t, 'cascade JSX block not found'
t = t.replace(start, new)

# activeGroup variable is now unused — drop it to keep the build warning-free
old_ag = '                      const activeGroup = cascadeProvider ? groups.find((g) => g.provider === cascadeProvider) : undefined;\n'
assert old_ag in t
t = t.replace(old_ag, '')

# 2) opening the menu pre-expands the current model's provider — instant orientation
old_open = '''                  if (next === "model") {
                    setCascadeProvider(null);
                    refreshModelPool();
                  }'''
new_open = '''                  if (next === "model") {
                    setCascadeProvider(displayModel?.includes("/") ? displayModel.split("/")[0] : null);
                    refreshModelPool();
                  }'''
assert old_open in t, 'trigger open handler not found'
t = t.replace(old_open, new_open)

open(p, 'w', encoding='utf8').write(t)
print('accordion JSX ok')
