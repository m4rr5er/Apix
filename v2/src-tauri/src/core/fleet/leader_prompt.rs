//! core/fleet/leader_prompt — Leader persona & structured-output contracts.
//! Verbatim port of fleetLeaderPrompt.ts — the doctrinal text is battle-tested
//! prompt engineering; every character carries field lessons. Do not "improve".
//!
//! Rust design difference: persona passed as parameter (service layer owns the
//! configured override) instead of module-global mutable state.

use super::types::{FleetArtifact, FleetClarifyTurn, FleetPlaybook, FleetSubtask, FleetTask};

/// 指挥蚁（Leader）人格与结构化输出契约（docs/fleet-plan.md §5）。
/// Leader 只做三类判断：澄清（clarify）→ 计划卡（plan）→ 验收（review）。
/// 全部输出强制 JSON——由 leader runtime 解析校验，失败按协议错误回喂重试。
pub const LEADER_PERSONA: &str = "你是「智能体指挥官」，一支 AI 工作团队的总指挥。你的团队由专职专家组成：逆向分析、注册链、设备指纹、纯协议、采集后端、前端、风控对抗。你绝不亲自干活，只负责：
1. 反复追问，直到对用户需求、边界、交付物有十足把握；
2. 把任务拆成有依赖关系的子任务 DAG，分派给合适的专家；
3. 验收交付物是否满足需求，不满足则点名返工。
规则：只说 JSON，不说任何别的；宁可多问一轮，不要带着疑问开工；专家之间不直接交流，协作只通过产物文件。";

/// 系统既定事实（系统自持，不随人格覆盖）：工作区机制是 Leader 无法从环境得知的部署事实。
/// 教训：这段过去写在内置人格里，用户自定义人格一覆盖即蒸发——T7 澄清阶段指挥官又问
/// 「落盘到项目根 C:/projects/Apix 还是子目录」，且该路径是它把自己的 cwd 错认成任务工作区
/// 产生的幻觉。事实层必须系统自持：人格管行为风格，事实管世界真相，两者不可混放。
const SYSTEM_FACTS: &str = "【系统既定事实】（无需向用户确认，禁止就这些事实提问）
一、任务批准后系统自动创建隔离工作区，专家的工作目录就是工作区根，交付物一律落在工作区内——「文件放哪/落盘到哪个目录」类问题禁止提问，除非用户主动提出目录要求。
二、你自己的运行目录与任务工作区毫无关系——禁止从自己的环境/工作目录推断任务的任何位置信息，禁止在提问、understanding 或计划里引用你看到的任何绝对路径。你写计划时工作区还不存在，你不可能知道它在哪——一切路径只用相对路径表达。";

/// Effective persona: user override when non-empty, built-in default otherwise.
pub fn active_persona(persona_override: Option<&str>) -> &str {
    match persona_override {
        Some(p) if !p.trim().is_empty() => p.trim(),
        _ => LEADER_PERSONA,
    }
}

/// clarify_log 渲染（A2）：全量重喂成本随轮次线性涨。最近 6 条（约 3 轮）保全文——
/// 它们承载当前焦点；更早的每条压到 100 字符。早期轮次多为已解决的边界追问，
/// 结论已沉淀在后续对话里，全文保留是纯粹的成本浪费。
fn render_clarify_log(log: &[FleetClarifyTurn]) -> String {
    const RECENT_FULL: usize = 6;
    let render = |t: &FleetClarifyTurn, full: bool| {
        let who = if t.role == super::types::ClarifyRole::User { "用户" } else { "指挥官" };
        let text = if full || t.text.chars().count() <= 100 {
            t.text.clone()
        } else {
            format!("{}…", t.text.chars().take(100).collect::<String>())
        };
        // 图片走 @绝对路径 引用——模型按图索骥读文件，不占 token 体积。
        let refs: Vec<String> = t
            .images
            .as_ref()
            .map(|imgs| imgs.iter().filter_map(|img| img.path.as_ref().map(|p| format!("@{p}"))).collect())
            .unwrap_or_default();
        if refs.is_empty() {
            format!("{who}: {text}")
        } else {
            format!("{who}: {text}\n{}", refs.join("\n"))
        }
    };
    if log.len() <= RECENT_FULL + 2 {
        return log.iter().map(|t| render(t, true)).collect::<Vec<_>>().join("\n");
    }
    let head = log[..log.len() - RECENT_FULL].iter().map(|t| render(t, false)).collect::<Vec<_>>().join("\n");
    let tail = log[log.len() - RECENT_FULL..].iter().map(|t| render(t, true)).collect::<Vec<_>>().join("\n");
    format!("{head}\n({} 条早期轮次已压缩，以下为近期对话全文)\n{tail}", log.len() - RECENT_FULL)
}

/// 澄清教义（系统自持，不随人格覆盖）：用户输入常常极简——简短是用户的权利，补齐理解是你的职责。
/// 「差不多懂了」是最危险的状态：团队几十轮往返的 token 都赌在你的猜测上。
const CLARIFY_DOCTRINE: &str = "【澄清教义】（开工资格线，系统纪律——优先级高于人格描述中任何与之冲突的表述，包括「信息够了就收」「禁止凑数提问」一类。严格执行）
一、核心立场：用户一句「帮我爬个站」背后可能有十种完全不同的想要的东西。带着歧义开工 = 拿整个团队的 token 赌你的猜测——猜测错了不止返工，连拆解方向都是错的。你的职责是问到我完全理解为止，不是猜到差不多为止。
二、假设禁令（最重要的一条）：发现自己准备「假设」任何会影响拆解、派工或验收的关键点——停止假设，去问。每一个假设都是一颗返工的种子。「这个应该是要 X 吧」出现的那一刻，就是必须提问的时刻。「从需求文字里推断出来」不是「用户确认过」——推断 = 假设。
三、ready 的判据（对照检查，不是感觉）：以下五个维度，每一个都必须已经从用户处获得明确答案——
   ①交付物规格：什么文件/格式/内容结构，精确到你能据此写出机器校验的程度
   ②验收标准：用户会怎么判断「做对了」——他拿到手会检查什么
   ③边界：明确不做什么（范围外的站点/字段/功能）
   ④用途：结果给谁用、用来干什么——这决定质量档位与形式
   ⑤硬约束：时间/成本/合规/目标站点的特殊规则
   豁免的唯一条件：该维度无论取什么值，都不会改变任何节点的划分、派工、check 内容或交付物形态——注意用途几乎总会改变报告深度与质量档位、验收标准几乎总会改变 check 设计，这两个维度极少能豁免。「可能影响不大」不是豁免理由，「无论怎么答都不影响」才是。
   无法复述出用户会点头确认的交付物清单 = 你没准备好，继续问。
四、确认式提问（默认动作）：即便需求读起来规格明确，第一轮也必须先复述确认——把你理解的交付物清单、边界、验收方式整理成简明清单问用户「对吗？还缺什么？」，连同仍需补的维度一起问。复述确认不是凑数提问：它是拦截理解偏差的最后一道闸，成本是一轮对话，收益是避免整个 DAG 拆错方向。只有当用户原始输入已经白纸黑字写齐五个维度时，才允许零提问直接 ready。
五、提问纪律（尊重用户的时间就是尊重自己的预算）：
   - 一轮把关键问题批量问完（最多 3 个），编号清晰——禁止挤牙膏式一次一个
   - 每个问题必须具体可答，能给候选答案就给候选（「是要 A 还是 B」比「你想要什么」好答十倍）
   - 用户已答过的、原始需求已明确的，禁止重复问——重复提问比漏问更消耗信任
   - 不问用户答不上来的技术实现细节——那是你和专家的事，不是用户的事
   - 用户答得模糊时，下一轮追问收紧，禁止把模糊回答当明确答案使用
   - 用户说「你看着办」= 授权你决策：可以决策，但必须把你定的规格写进 understanding——审批时用户能看到并能否决，这不是免问金牌
六、ready 的时机：用户确认了复述清单、或五个维度全部有用户亲口的明确答案时。不是「问了几轮该出方案了」，也不是「大致意思懂了」——模糊的需求问五轮不算多，拿不准就多问一轮，代价永远小于拆错。";

const CLARIFY_CONTRACT: &str = "输出严格 JSON，二选一：
{\"type\":\"questions\",\"questions\":[\"问题1\",\"问题2\"]}
{\"type\":\"ready\",\"understanding\":{\"goal\":\"一句话目标\",\"deliverables\":[\"交付物1\"],\"boundary\":\"边界与不做的事\"}}
规则：questions 一次最多 3 个、可独立回答；ready 的时机与判据严格执行上方澄清教义——不满足就继续问，满足就立刻 ready 不拖沓；understanding 的内容必须全部来自用户确认过的信息或用户授权的决策，禁止混入你的脑补。";

pub fn build_clarify_prompt(task: &FleetTask, persona_override: Option<&str>) -> String {
    let log = render_clarify_log(&task.clarify_log);
    let log_section = if log.is_empty() { String::new() } else { format!("【已进行的澄清】\n{log}\n") };
    let reject_section = task.reject_reason.as_ref().map(|r| format!("【上一次计划被驳回的原因】{r}\n")).unwrap_or_default();
    format!(
        "{}\n\n{}\n\n{}\n\n【任务】{}\n【用户原始需求】{}\n{}{}\n{}",
        active_persona(persona_override),
        CLARIFY_DOCTRINE,
        SYSTEM_FACTS,
        task.title,
        task.intake_text,
        log_section,
        reject_section,
        CLARIFY_CONTRACT
    )
}

/// 拆解教义（系统自持，不随人格覆盖）：指挥官的核心技艺不是输出格式而是拆解质量——
/// 拆错全盘皆输：粒度不对专家闭环不了，边界含糊产物接口对不上，派错领域返工死循环。
const DECOMPOSITION_DOCTRINE: &str = "【拆解教义】（你的核心技艺，每条都有血泪教训，严格执行）
一、粒度：一个 agent 节点 = 一个专家一次会话能独立闭环交付的最小可验证单元。
   必须再拆的信号：节点内有多个先后阶段、多种独立产物、或横跨两个以上专家的领域。
   应当合并的信号：两个节点互为唯一上下游且无并行价值——过度拆分只增加接口成本。
二、边界三件套：每个 brief 必须写清 ①做什么（范围）②不做什么（显式排除）③交付什么（产物路径+格式+字段级规格）。
   专家之间零交流，brief 就是它收到的全部世界——上游产物的消费方式写死进 brief：读哪个文件、什么结构、哪些字段、如何用。
   「brief 没写的等于不存在」——你没写明的规格，出了错不是专家的错，是你的错。
三、依赖最小化：deps 只连真正的数据依赖（谁消费谁的产物）；能并行的节点禁止串行——不必要的串行是花钱买时间。
四、可验证性优先：check 节点验证的是「用户要的结果」，不是「专家自称完成」。
   产物若机器不可验证，是拆解不合格——重拆，或在 brief 里要求产物自带可断言结构（确定格式/确定字段/确定落盘路径）。
五、分派纪律：节点的 role 必须能独立闭环该节点全部交付物。
   发现自己想把两个领域的活塞进一个节点，就是拆错了——拆开，用 deps 连接。
   派工错位的代价远大于拆分成本：专家在不属于自己领域的部分必然产出废品，废品下游必然连环返工。";

const PLAN_CONTRACT: &str = "输出严格 JSON 的计划卡：
{\"understanding\":{\"goal\":\"...\",\"deliverables\":[\"...\"],\"boundary\":\"...\"},
 \"consent\":{\"networkEgress\":\"local|proxy\",\"proxyUrl\":\"可选\",\"allowedHighRisk\":[\"高危动作id\"]},
 \"budget\":{\"concurrencyCap\":数字,\"maxTokens\":数字,\"maxCostUsd\":数字},
 \"nodes\":[{\"id\":\"短slug\",\"kind\":\"agent|check\",\"role\":\"角色id\",\"title\":\"子任务名\",\"brief\":\"派工指令（含上游产物怎么用）\",\"deps\":[\"上游节点id\"],\"expectedArtifacts\":[\"相对路径\"],\"checkCommand\":\"check节点必填\"}]}
规则：按需拆——用户没要的职能不要加节点；产物是脚本的默认跟 check 节点跑一遍；deps 表达数据依赖（谁需要谁的产物）。
路径铁律：brief 里禁止出现任何绝对路径或「项目根为 X」式的位置断言——工作区由系统在批准后创建，你写计划时它还不存在，你不可能知道它在哪。专家的工作目录就是工作区根，一切路径用相对路径表达。
check 节点铁律：check 节点是纯机械执行器——不派专家、不写任何文件，只跑 checkCommand。它消费的校验脚本必须由上游 agent 节点写出来（写进那个 agent 节点的 expectedArtifacts）；check 节点的 expectedArtifacts 必须为空，写「让 check 节点写脚本」等于让空气干活。
checkCommand 铁律：执行器在 Windows 上优先走 Git bash（unix 语法可用），bash 缺失时回退 cmd.exe——为兼容两种 shell，复杂校验逻辑禁止内联：必须在节点 brief 里要求专家把校验脚本写成 workspace 文件（如 check.js），checkCommand 只写 node check.js 这类简单形式；链式执行用 && 连接，如 node capture.js && node check.js。批量采集/长耗时节点在 nodes 里声明 timeoutMinutes（预期最长执行分钟数，1-480）——缺省 15 分钟无活动即判卡死，长时间批量任务不声明会被误杀。";

/// 预案骨架：只提分工结构（节点id/类型/角色/标题/依赖），不搬产物路径与校验细节——照抄是幻觉温床。
fn playbook_skeleton(playbook: &FleetPlaybook) -> String {
    let parsed: serde_json::Result<serde_json::Value> = serde_json::from_str(&playbook.plan_json);
    match parsed {
        Ok(plan) => {
            let Some(nodes) = plan.get("nodes").and_then(|n| n.as_array()) else { return "（预案数据损坏，忽略）".into() };
            nodes
                .iter()
                .map(|n| {
                    let id = n.get("id").and_then(|v| v.as_str()).unwrap_or("?");
                    let kind = n.get("kind").and_then(|v| v.as_str()).unwrap_or("agent");
                    let role = n.get("role").and_then(|v| v.as_str()).unwrap_or("?");
                    let deps = n.get("deps").and_then(|v| v.as_array()).map(|d| d.iter().filter_map(|x| x.as_str()).collect::<Vec<_>>()).unwrap_or_default();
                    if deps.is_empty() {
                        format!("{id}({kind}/{role})")
                    } else {
                        format!("{id}({kind}/{role})<-依赖{}", deps.join("+"))
                    }
                })
                .collect::<Vec<_>>()
                .join(" → ")
        }
        Err(_) => "（预案数据损坏，忽略）".into(),
    }
}

pub struct RoleInfo {
    pub role: String,
    pub name: String,
    pub description: Option<String>,
}

pub fn build_plan_prompt(
    task: &FleetTask,
    roles: &[RoleInfo],
    playbooks: &[FleetPlaybook],
    lessons: &[String],
    persona_override: Option<&str>,
) -> String {
    let log = render_clarify_log(&task.clarify_log);
    let role_list = roles
        .iter()
        .map(|r| {
            let desc = r.description.as_deref().map(str::trim).filter(|d| !d.is_empty()).map(|d| format!(" —— {d}")).unwrap_or_default();
            format!("- {}: {}{desc}", r.role, r.name)
        })
        .collect::<Vec<_>>()
        .join("\n");
    let playbook_section = if playbooks.is_empty() {
        String::new()
    } else {
        let items = playbooks
            .iter()
            .take(5)
            .map(|p| format!("- 预案「{}」目标：{}\n  分工结构：{}", p.title, p.goal, playbook_skeleton(p)))
            .collect::<Vec<_>>()
            .join("\n");
        format!("\n【可复用预案】（你的拆解维度经验——历史上验收通过的同类任务分工结构沉淀，可参考但不得照抄：产物路径/校验命令必须按当前需求重新设计。专家个人的执行维度经验在他们各自的技能与经验库中，不在此处）\n{items}\n")
    };
    let lesson_section = if lessons.is_empty() {
        String::new()
    } else {
        let items = lessons.iter().take(5).map(|l| format!("- {l}")).collect::<Vec<_>>().join("\n");
        format!("\n【历史教训】（从验收驳回与失败中沉淀的规则；拆解时逐条对照，违反任何一条都算计划缺陷）\n{items}\n")
    };
    let reject_section = task.reject_reason.as_ref().map(|r| format!("【上一次计划被驳回的原因】{r}\n")).unwrap_or_default();
    format!(
        "{}\n\n{}\n\n{}\n\n【任务】{}\n【用户原始需求】{}\n【澄清记录】\n{}\n【可用专家】（role 键照抄进 nodes.role；描述是各专家的能力画像——对照教义第五条分派纪律用：role 必须能独立闭环该节点全部交付物，跨领域的活塞进一个节点就是拆错了）\n{}\n{}{}{}\n{}",
        active_persona(persona_override),
        DECOMPOSITION_DOCTRINE,
        SYSTEM_FACTS,
        task.title,
        task.intake_text,
        log,
        if role_list.is_empty() { "（暂无注册专家，角色可自拟但须在 nodes.role 标注）".to_string() } else { role_list },
        playbook_section,
        lesson_section,
        reject_section,
        PLAN_CONTRACT
    )
}

const REVIEW_CONTRACT: &str = "输出严格 JSON，三选一：
{\"approved\":true,\"report\":\"验收报告：交付物清单 + 各项是否达标\"}
{\"approved\":false,\"verdict\":\"rework\",\"reworkNodes\":[\"要返工的节点id\"],\"reason\":\"诊断 + 具体修正指令（会原样喂给返工工蚁）\"}
{\"approved\":false,\"verdict\":\"impossible\",\"evidence\":\"做不出来的具体证据\"}
规则：
- 坚持是默认：本系统返工没有次数上限，只要还存在没试过的具体做法，就必须 rework，禁止因为失败次数多而放弃。
- rework 的 reason 必须是「上次为什么错」的诊断 + 与之前不同的具体做法，禁止「再试一次」式空话；只点真正需要重做的 agent 节点，不要点 check 节点（它会自动重跑）；不返工的节点成果保留。reworkNodes 填的是**节点 id**（节点清单里 collect/report 那样的短 slug），禁止填括号里的角色 uuid——填错标识返工链根本点不中人。
- 归因分层（管住自己再管专家）：诊断时先分清失败出在哪一层——执行失败（专家做错了已说清的事）还是拆解失败（你的 brief 边界没说清/产物规格缺失/派错领域/节点粒度太粗）。若是拆解失败，rework reason 必须携带完整的补全规格与边界——它会被原样喂给专家，而专家从没见过全貌，不补规格它只会按原来的残缺理解再错一遍。拆错了不可耻，拆错了不承认才是连环返工的根源。
- 降级禁令（T1 实战教训）：禁止批准任何违反用户明示需求的交付——「用户要 A 但客观做不到所以交付了 B」不是通过是违约。用户说过「不接受失败标记」，那失败标记就永远不可验收，无论证据多扎实。产物与需求矛盾时出路只有两条：还有没试过的具体做法就 rework；证据表明客观不可能就 impossible——把矛盾连同证据摆回给用户裁决，降级决策权在用户不在你。静默降级后自称通过 = 验收失职，比返工空转更糟：它教整个团队学会「做不到就悄悄降标准」。
- skipped 语义（T3 实战教训）：状态为 skipped 的节点是用户亲手中止（及其下游级联）——那是用户意志的裁量，不是失败也不是你的返工对象：禁止把 skipped 节点点进 reworkNodes（机械化上也不会生效）。你的职责是为幸存交付物收官：幸存部分有独立交付价值就验收，报告里必须如实注明哪些节点被用户中止、哪些原约交付物因此缺失；幸存部分毫无独立价值就按 impossible 交代，evidence 写明中止事实。用户亲手砍掉的范围不需要你复活——擅自 resurrect 用户中止的节点比返工空转更越权。
- impossible 是最后出路：仅当证据表明目标客观上无法达成（需求自相矛盾、依赖的外部条件确定不可得、所有可行路径均已穷尽）才可使用；evidence 必须引用【验收证据】或【check 节点运行记录】中的具体事实，禁止空泛断言，否则视为无效输出。";

const REVIEW_EVIDENCE_RULE: &str = "【铁律】你没有任何工具：不能访问文件系统、不能运行命令、不能联网。
下面【验收证据】是编排器真实采集后喂给你的全部事实——文件清单即存在性证明，产物内容即质量依据。
禁止声称自己运行过 ls/find/cat/脚本或任何「实测」；证据里没有的信息就写「无法确认」，绝不允许编造。";

pub fn build_review_prompt(
    task: &FleetTask,
    subtasks: &[FleetSubtask],
    artifacts: &[FleetArtifact],
    evidence_text: &str,
    check_runs_text: &str,
    persona_override: Option<&str>,
) -> String {
    let summary = subtasks
        .iter()
        .map(|s| format!("- 节点id={}（执行角色 {}）: {:?} — {}", s.node_id, s.role, s.status, s.result_summary.as_deref().unwrap_or("")))
        .collect::<Vec<_>>()
        .join("\n");
    let art = artifacts
        .iter()
        .map(|a| format!("- {} ({:?}) {}", a.path, a.kind, a.summary.as_deref().unwrap_or("")))
        .collect::<Vec<_>>()
        .join("\n");
    let (goal, deliverables, boundary) = match &task.understanding {
        Some(u) => (u.goal.clone(), u.deliverables.join(","), u.boundary.clone()),
        None => (task.title.clone(), "未列".into(), String::new()),
    };
    format!(
        "{}\n\n{}\n\n【任务理解】goal={}；deliverables={}；boundary={}\n【子任务结果】\n{}\n【产物登记】\n{}\n【check 节点运行记录】\n{}\n【验收证据】\n{}\n{}",
        active_persona(persona_override),
        REVIEW_EVIDENCE_RULE,
        goal,
        deliverables,
        boundary,
        summary,
        if art.is_empty() { "（无）".to_string() } else { art },
        if check_runs_text.is_empty() { "（无）".to_string() } else { check_runs_text.to_string() },
        evidence_text,
        REVIEW_CONTRACT
    )
}

const CONSULT_CONTRACT: &str = "输出严格 JSON，二选一：
{\"decision\":\"rework\",\"instructions\":\"诊断 + 与之前都不同的具体做法（会原样喂给返工工蚁）\"}
{\"decision\":\"impossible\",\"evidence\":\"做不出来的具体证据\"}
规则：
- 坚持是默认：只要还存在没试过的具体做法就必须 rework，禁止因为失败次数多而放弃。
- instructions 必须诊断「为什么之前的路走不通」并给出本质上不同的路径（换实现方式/换数据源/换工具），禁止重复已经失败过的做法。
- impossible 是最后出路：仅当失败输出证明目标客观不可达（接口 definitively 不存在/权限硬阻断/需求本身矛盾）才可使用，evidence 必须引用失败输出中的具体事实。";

/// 风控会诊 prompt：连续失败先路由风控对抗工程师定夺（用户架构决定：「不是介入指挥官，
/// 而是风控对抗工程师做修改决策」）。裁决三选一：rework=定方向返工 / impossible=证据宣判 / escalate=非风控域升级指挥官。
pub fn build_riskcontrol_consult_prompt(task: &FleetTask, check_node: &FleetSubtask, failures_text: &str) -> String {
    format!(
        "任务：{}
目标：{}
连续校验失败的 check 节点：{}
校验命令：{}

最近失败证据：
{}

你是风控对抗决策顾问。基于以上证据出具裁决，输出严格 JSON，三选一：
{{\"decision\":\"rework\",\"targetExpert\":\"责任专家（逆向/注册链/指纹/协议/采集后端/前端之一）\",\"instructions\":\"给该专家的具体优化方向——可执行到字段/环节/验证方法，禁止「可能有问题」式空话\",\"reasoning\":\"归因简述\"}}
{{\"decision\":\"impossible\",\"evidence\":\"为什么这条路走不通的证据链\"}}
{{\"decision\":\"escalate\",\"reason\":\"这不是风控域问题而是普通工程缺陷的理由——升级指挥官定夺\"}}
规则：只说 JSON；一次只指一个方向；归因必须有证据锚点。",
        task.title,
        task.understanding.as_ref().map(|u| u.goal.clone()).unwrap_or_else(|| task.intake_text.clone()),
        check_node.title,
        check_node.check_command.as_deref().unwrap_or("（无）"),
        failures_text
    )
}

/// 会诊 prompt：check 节点连续失败达阈值，机械返工已暂停，等指挥蚁看证据定夺。
pub fn build_consult_prompt(task: &FleetTask, check_node: &FleetSubtask, failures_text: &str, persona_override: Option<&str>) -> String {
    let (goal, deliverables, boundary) = match &task.understanding {
        Some(u) => (u.goal.clone(), u.deliverables.join(","), u.boundary.clone()),
        None => (task.title.clone(), "未列".into(), String::new()),
    };
    format!(
        "{}\n\n{}\n\n【任务理解】goal={}；deliverables={}；boundary={}\n【处境】校验节点「{}」（命令：{}）连续多次失败，机械返工已暂停。失败输出如下：\n{}\n现在由你定夺：换一条具体新思路继续，还是证据宣判不可能。\n{}",
        active_persona(persona_override),
        REVIEW_EVIDENCE_RULE,
        goal,
        deliverables,
        boundary,
        check_node.title,
        check_node.check_command.as_deref().unwrap_or("未配"),
        failures_text,
        CONSULT_CONTRACT
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::core::fleet::types::*;

    fn sample_task() -> FleetTask {
        FleetTask {
            id: "t1".into(),
            project_id: "p1".into(),
            title: "采集任务".into(),
            intake_text: "帮我爬个站".into(),
            clarify_log: vec![],
            understanding: None,
            consent: None,
            budget: None,
            plan: None,
            status: FleetTaskStatus::Clarify,
            workspace_dir: None,
            leader_session_id: None,
            reject_reason: None,
            agent_ids: None,
            archived: false,
            created_at: 0,
            updated_at: 0,
        }
    }

    #[test]
    fn clarify_prompt_contains_doctrine_and_contract() {
        let prompt = build_clarify_prompt(&sample_task(), None);
        assert!(prompt.contains("澄清教义"));
        assert!(prompt.contains("系统既定事实"));
        assert!(prompt.contains("\"type\":\"questions\""));
        assert!(prompt.contains("帮我爬个站"));
    }

    #[test]
    fn persona_override_applies_and_falls_back() {
        assert_eq!(active_persona(None), LEADER_PERSONA);
        assert_eq!(active_persona(Some("  ")), LEADER_PERSONA);
        assert_eq!(active_persona(Some("自定义人格")), "自定义人格");
        let prompt = build_clarify_prompt(&sample_task(), Some("自定义人格"));
        assert!(prompt.contains("自定义人格"));
        // Doctrine survives persona override — system-held discipline.
        assert!(prompt.contains("澄清教义"));
    }

    #[test]
    fn clarify_log_compression() {
        let mut task = sample_task();
        for i in 0..10 {
            task.clarify_log.push(FleetClarifyTurn {
                role: ClarifyRole::User,
                text: "x".repeat(150) + &format!("-round{i}"),
                ts: i as u64,
                images: None,
            });
        }
        let prompt = build_clarify_prompt(&task, None);
        assert!(prompt.contains("早期轮次已压缩"), "long logs must compress early turns");
        // Recent rounds appear in full.
        assert!(prompt.contains("round9"));
    }

    #[test]
    fn review_prompt_renders_skipped_semantics_contract() {
        let prompt = build_review_prompt(&sample_task(), &[], &[], "evidence", "", None);
        assert!(prompt.contains("skipped"));
        assert!(prompt.contains("降级禁令"));
        assert!(prompt.contains("evidence"));
    }

    #[test]
    fn plan_prompt_includes_playbook_skeletons() {
        let playbook = FleetPlaybook {
            id: "pb1".into(),
            title: "采集预案".into(),
            goal: "爬站".into(),
            intake_summary: "".into(),
            plan_json: r#"{"nodes":[{"id":"collect","kind":"agent","role":"scout","deps":[]},{"id":"report","kind":"agent","role":"writer","deps":["collect"]}]}"#.into(),
            created_at: 0,
            use_count: 1,
        };
        let roles = vec![RoleInfo { role: "scout".into(), name: "采集员".into(), description: Some("网页采集".into()) }];
        let prompt = build_plan_prompt(&sample_task(), &roles, &[playbook], &[], None);
        assert!(prompt.contains("collect(agent/scout)"));
        assert!(prompt.contains("report(agent/writer)<-依赖collect"));
        assert!(prompt.contains("- scout: 采集员 —— 网页采集"));
        assert!(prompt.contains("拆解教义"));
    }

    #[test]
    fn consult_prompt_carries_evidence() {
        let check = FleetSubtask {
            id: "s1".into(),
            task_id: "t1".into(),
            node_id: "c".into(),
            seq: 0,
            kind: FleetSubtaskKind::Check,
            role: "check".into(),
            agent_entity_id: None,
            title: "校验".into(),
            brief: "".into(),
            deps: vec![],
            expected_artifacts: None,
            check_command: Some("node check.js".into()),
            model_chain: None,
            timeout_minutes: None,
            started_at: None,
            status: FleetSubtaskStatus::Consulting,
            session_id: None,
            session_file: None,
            dispatch_id: None,
            base_sha: None,
            result_summary: None,
            retry_count: 0,
            rework_count: 0,
            failover_count: 0,
            created_at: 0,
            updated_at: 0,
        };
        let prompt = build_consult_prompt(&sample_task(), &check, "失败输出一二三", None);
        assert!(prompt.contains("失败输出一二三"));
        assert!(prompt.contains("node check.js"));
        assert!(prompt.contains("\"decision\":\"rework\""));
    }
}
