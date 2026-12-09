# graft part 2: the control row JSX — four real organs replace the readout costume
p = '/mnt/c/projects/APIX/v2/ui/src/pages/NuwaForge.tsx'
t = open(p, encoding='utf8').read()

old_row = '''          <div className="composer-controls">
            <span className="composer-controls-spacer" />
            <span className="composer-ctl composer-text-ctl forge-model-note" data-tip="铸造固定使用默认模型——女娲的人格与铸造工序绑定，不随车道切换">
              <MIcon name="model" size={18} />
              <span className="composer-ctl-label">默认模型</span>
            </span>'''
assert old_row in t, 'control row anchor missing'

new_row = '''          <div className="composer-controls">
            {/* plus — skills insert at caret; the agents section is dropped by
                design: the lane itself is the persona context here */}
            <div className="composer-picker">
              <button
                className="composer-ctl composer-ctl-icononly"
                data-tip="添加——技能"
                onClick={() => setOpenMenu(openMenu === "plus" ? null : "plus")}
              >
                <MIcon name="add_heavy" size={20} />
              </button>
              {openMenu === "plus" && (
                <div className="composer-menu composer-menu-up">
                  {arsenalSkills.length === 0 && <div className="composer-menu-empty">暂无技能</div>}
                  <div className="composer-menu-scroll">
                    {arsenalSkills.map((s) => (
                      <button key={s.name} className="composer-menu-item" data-tip={s.description || s.name}
                        onClick={() => { insertAtCaret("/" + s.name + " "); setOpenMenu(null); }}>
                        <span className="composer-menu-item-label">/{s.name}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* security mode — global gate, same bridge as the chat */}
            <div className="composer-picker">
              <button
                className="composer-ctl composer-ctl-icononly"
                data-tip={"安全模式：" + (secLevels.find((l) => l.id === secLevel)?.name ?? secLevel) + "——点击切换"}
                onClick={() => setOpenMenu(openMenu === "mode" ? null : "mode")}
              >
                <MIcon name={secLevel === "strict" ? "shield_locked" : secLevel === "off" ? "remove_moderator" : "verified_user"} size={18} />
              </button>
              {openMenu === "mode" && (
                <div className="composer-menu composer-menu-up">
                  {[...secLevels].sort((a, b) => ({ strict: 0, standard: 1, off: 2 }[a.id] ?? 9) - ({ strict: 0, standard: 1, off: 2 }[b.id] ?? 9)).map((l) => (
                    <button key={l.id} className={`composer-menu-item${secLevel === l.id ? " active" : ""}`}
                      onClick={() => {
                        setSecLevel(l.id);
                        void bridge.securitySetLevel(l.id).catch(() => {});
                        setOpenMenu(null);
                      }}>
                      <span className="composer-menu-item-label sec-item-label"><MIcon name={l.id === "strict" ? "shield_locked" : l.id === "off" ? "remove_moderator" : "verified_user"} size={15} />{l.name}</span>
                      <span className="composer-menu-item-detail">{l.description}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* quick phrases — same localStorage shelf as the chat, insert at caret */}
            <div className="composer-picker">
              <button
                className="composer-ctl composer-ctl-icononly"
                data-tip="常用语——点击插入到光标处"
                onClick={() => setOpenMenu(openMenu === "phrases" ? null : "phrases")}
              >
                <MIcon name="docs_add_on" size={18} />
              </button>
              {openMenu === "phrases" && (
                <div className="composer-menu composer-menu-up">
                  <div className="composer-menu-title">常用语——点击插入到光标处</div>
                  {phrases.length === 0 && <div className="composer-menu-empty">还没有常用语——在下方添加</div>}
                  <div className="composer-menu-scroll">
                    {phrases.map((ph, i) => (
                      <div key={i} className="composer-menu-item phrase-row">
                        <button className="phrase-insert" data-tip={ph}
                          onClick={() => { insertAtCaret(ph); setOpenMenu(null); }}>
                          <span className="composer-menu-item-label phrase-label">{ph}</span>
                        </button>
                        {phraseConfirmIdx === i ? (
                          <span className="phrase-confirm">
                            <button className="phrase-confirm-yes" data-tip="确认删除"
                              onClick={() => { persistPhrases(phrases.filter((_, j) => j !== i)); setPhraseConfirmIdx(null); }}>删</button>
                            <button className="phrase-confirm-no" data-tip="取消"
                              onClick={() => setPhraseConfirmIdx(null)}>留</button>
                          </span>
                        ) : (
                          <button className="phrase-delete" data-tip="删除"
                            onClick={() => setPhraseConfirmIdx(i)}>×</button>
                        )}
                      </div>
                    ))}
                  </div>
                  <div className="phrase-add">
                    <input
                      className="composer-menu-input"
                      placeholder="输入新的常用语，Enter 保存"
                      value={phraseDraft}
                      onChange={(e) => setPhraseDraft(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && phraseDraft.trim()) {
                          persistPhrases([...phrases, phraseDraft.trim()]);
                          setPhraseDraft("");
                        }
                      }}
                    />
                  </div>
                </div>
              )}
            </div>

            <span className="composer-controls-spacer" />

            {/* model cascade — accordion, hot-switches the live lane session */}
            <div className="composer-model-tools">
            <div className="composer-picker model-trigger">
              <button
                className="composer-ctl composer-text-ctl"
                aria-expanded={openMenu === "model"}
                data-tip="选择模型——车道会话立即热切换"
                onClick={() => {
                  const next = openMenu === "model" ? null : "model";
                  setOpenMenu(next);
                  if (next === "model") {
                    setCascadeProvider(null);
                    refreshModelPool();
                  }
                }}
              >
                <MIcon name="model" size={18} />
                <span className="composer-ctl-label">{displayModel ? prettyModelKey(displayModel) : "默认模型"}</span>
              </button>
              {openMenu === "model" && (
                <div className="composer-menu composer-cascade">
                  {(() => {
                    const groups: { provider: string; entries: { key: string; provider: string; id: string }[] }[] = [];
                    for (const e of poolEntries) {
                      let g = groups.find((x) => x.provider === e.provider);
                      if (!g) {
                        g = { provider: e.provider, entries: [] };
                        groups.push(g);
                      }
                      g.entries.push(e);
                    }
                    if (groups.length === 0) {
                      return (
                        <div className="composer-menu-empty">
                          {modelPoolLoaded ? "模型池为空——先去 设置 → 模型 配置供应商" : "加载中…"}
                        </div>
                      );
                    }
                    return (
                      <div className="accord-scroll">
                        {groups.map((g) => {
                          const open = cascadeProvider === g.provider;
                          return (
                            <div key={g.provider} className={`accord-group${open ? " is-open" : ""}`}>
                              <button
                                className={`accord-head${open ? " active" : ""}`}
                                onClick={() => setCascadeProvider(open ? null : g.provider)}
                              >
                                <svg className="accord-caret" width="12" height="12" viewBox="0 -960 960 960" fill="currentColor"><path d="M504-480 348-636q-11-11-11-28t11-28q11-11 28-11t28 11l184 184q6 6 8.5 13t2.5 15q0 8-2.5 15t-8.5 13L404-268q-11 11-28 11t-28-11q-11-11-11-28t11-28l156-156Z"/></svg>
                                <span className="accord-name">{prettyProvider(g.provider)}</span>
                                <span className="accord-count">{g.entries.length}</span>
                              </button>
                              <div className="accord-body">
                                <div className="accord-inner">
                                  {g.entries.map((e) => (
                                    <button
                                      key={e.key}
                                      className={`accord-model${e.key === displayModel ? " active" : ""}`}
                                      data-tip={prettyModelKey(e.key)}
                                      onClick={() => {
                                        applyModel(e.key);
                                        setOpenMenu(null);
                                      }}
                                    >
                                      <span className="accord-model-name">{e.id}</span>
                                    </button>
                                  ))}
                                </div>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    );
                  })()}
                </div>
              )}
            </div>
            </div>'''
t = t.replace(old_row, new_row, 1)
open(p, 'w', encoding='utf8').write(t)
print('control row grafted')
