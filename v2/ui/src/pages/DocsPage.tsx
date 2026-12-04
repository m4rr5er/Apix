// DocsPage — the field manual: fleet mental model, keyboard reference, about.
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
          <h2 className="arsenal-section-title">多智能体任务概念</h2>
          <div className="docs-concept">
            <div className="docs-concept-term">主控智能体</div>
            <div className="docs-concept-def">
              多智能体系统的核心。你提出任务后，主控智能体先与你澄清需求边界，再把任务拆解为执行规划——一张由子任务节点构成的依赖图。规划经你批准后，主控智能体调度执行智能体工作，最后根据采集到的证据验收成果。
            </div>
          </div>
          <div className="docs-concept">
            <div className="docs-concept-term">执行智能体</div>
            <div className="docs-concept-def">
              执行子任务的 pi 会话。每个执行智能体扮演一个角色，在自己的工作区里调用真实工具——读写文件、运行命令——并提交完成报告。
            </div>
          </div>
          <div className="docs-concept">
            <div className="docs-concept-term">机器验收</div>
            <div className="docs-concept-def">
              不依赖模型判断的客观检查节点：运行你认可的脚本（如 node check.js），退出码即真相。机器验收失败的节点会触发诊断——由对应专家角色分析失败原因并给出修复建议。
            </div>
          </div>
          <div className="docs-concept">
            <div className="docs-concept-term">控制台</div>
            <div className="docs-concept-def">
              任务的实时态势视图。泳道按角色组织，卡片是子任务；跨越泳道的连线是依赖关系——蓝色流动表示交接正在进行，绿色表示交付完成，琥珀色垂弧表示驳回反馈。底部事件流水是执行日志。
            </div>
          </div>
        </section>

        <section className="arsenal-section">
          <h2 className="arsenal-section-title">键盘</h2>
          <div className="docs-key-row">
            <span className="docs-key-combo fleet-mono">Enter</span>
            <span className="docs-key-desc">发送消息（默认）——可在设置中改为 Ctrl+Enter</span>
          </div>
          <div className="docs-key-row">
            <span className="docs-key-combo fleet-mono">Shift + Enter</span>
            <span className="docs-key-desc">换行</span>
          </div>
          <div className="docs-key-row">
            <span className="docs-key-combo fleet-mono">Ctrl + Enter</span>
            <span className="docs-key-desc">发送消息（当设置为 Ctrl+Enter 模式时）</span>
          </div>
        </section>

        <section className="arsenal-section">
          <h2 className="arsenal-section-title">关于</h2>
          <div className="docs-about-row">
            <span className="docs-about-label">Apix v2</span>
            <span className="docs-about-value">Tauri 重写版——会话是一等公民，多智能体协同执行</span>
          </div>
          <div className="docs-about-row">
            <span className="docs-about-label">pi</span>
            <span className="docs-about-value">agent 行为、工具调用、会话读写、模型调用由 pi 负责；Apix 负责窗口、智能体配置与任务管理</span>
          </div>
        </section>
      </div>
    </div>
  );
}
