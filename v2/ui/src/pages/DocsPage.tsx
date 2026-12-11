// DocsPage — the field manual: 数字员工 mental model, keyboard reference, about.
// Static content by design — the honest question this page answers is
// "what are these concepts", not "where is the marketing site".
export function DocsPage() {
  return (
    <div className="page">
      <header className="page-header">
        <h1 className="page-title">文档</h1>
      </header>

      <div className="docs-scroll">
        <section className="arsenal-section">
          <h2 className="arsenal-section-title">数字员工概念</h2>
          <div className="docs-concept">
            <div className="docs-concept-term">数字员工</div>
            <div className="docs-concept-def">
              一个带岗位与人格的 pi 会话。它有自己的模型链、全局记忆和工作目录；在群聊里被 @ 到、或在私聊里收到消息时开工，交付物落在房间工作目录。
            </div>
          </div>
          <div className="docs-concept">
            <div className="docs-concept-term">群聊与私聊</div>
            <div className="docs-concept-def">
              群聊是多人协作的房间：@某个员工指定接活，@所有人广播，没被喊到的人按房间的回复方式决定要不要接。私聊是与单个员工的一对一会话。
            </div>
          </div>
          <div className="docs-concept">
            <div className="docs-concept-term">接力</div>
            <div className="docs-concept-def">
              员工在回复里写出下一个人的 @名字，任务自动转交过去（有深度上限，防止无限传球）。老板一句话可以启动一串协作。
            </div>
          </div>
          <div className="docs-concept">
            <div className="docs-concept-term">全局记忆</div>
            <div className="docs-concept-def">
              记忆跟着员工走，不跟着会话走：群聊、私聊里学到的都会沉淀进这个员工的记忆库，换会话不用重新交代背景。
            </div>
          </div>
        </section>

        <section className="arsenal-section">
          <h2 className="arsenal-section-title">键盘</h2>
          <div className="docs-key-row">
            <span className="docs-key-combo num-mono">Enter</span>
            <span className="docs-key-desc">发送消息（默认）——可在设置中改为 Ctrl+Enter</span>
          </div>
          <div className="docs-key-row">
            <span className="docs-key-combo num-mono">Shift + Enter</span>
            <span className="docs-key-desc">换行</span>
          </div>
          <div className="docs-key-row">
            <span className="docs-key-combo num-mono">Ctrl + Enter</span>
            <span className="docs-key-desc">发送消息（当设置为 Ctrl+Enter 模式时）</span>
          </div>
        </section>

        <section className="arsenal-section">
          <h2 className="arsenal-section-title">关于</h2>
          <div className="docs-about-row">
            <span className="docs-about-label">Apix v2</span>
            <span className="docs-about-value">Tauri 重写版——会话是一等公民，数字员工协同工作</span>
          </div>
          <div className="docs-about-row">
            <span className="docs-about-label">pi</span>
            <span className="docs-about-value">agent 行为、工具调用、会话读写、模型调用由 pi 负责；Apix 负责窗口、员工配置与会话管理</span>
          </div>
        </section>
      </div>
    </div>
  );
}
