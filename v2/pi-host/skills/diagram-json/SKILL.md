---
name: diagram-json
description: 用 diagram JSON 画框架图/架构图/流程图——Apix 前端把 diagram 围栏渲染成高质量的图。用户要求"画图/框架图/架构图/流程图/关系图"时必读。优先于 mermaid。
---

# Diagram JSON 画图纪律

Apix 前端会把 ```` ```diagram ```` 围栏里的 **JSON** 渲染成高质量框架图。这是首选格式——比 mermaid 更不容易错、渲染更漂亮。用户要图就用它，不要 ASCII 图。

## 格式契约（严格遵守，渲染器会校验）

````json
```diagram
{
  "direction": "TD",
  "groups": [
    { "id": "fe", "label": "前端层", "nodes": ["ui", "render"] },
    { "id": "host", "label": "宿主层", "nodes": ["bridge"] },
    { "id": "core", "label": "引擎层", "nodes": ["pi", "llm"] }
  ],
  "nodes": [
    { "id": "ui", "label": "Apix 前端 (React)" },
    { "id": "render", "label": "会话时间线" },
    { "id": "bridge", "label": "pi-host 桥接进程" },
    { "id": "pi", "label": "pi Agent 运行时" },
    { "id": "llm", "label": "LLM 供应商" }
  ],
  "edges": [
    { "from": "ui", "to": "bridge", "label": "JSON-RPC" },
    { "from": "bridge", "to": "ui", "label": "会话事件流" },
    { "from": "bridge", "to": "pi", "label": "命令转发" },
    { "from": "pi", "to": "llm", "label": "api 请求" }
  ]
}
```
````

## 铁律（违反必渲染失败）

1. **必须是合法 JSON**——双引号、无尾逗号、无注释。这是 JSON 不是 js 对象
2. **id 只用纯英文字母数字**，label 随便写中文/括号（JSON 字符串天然安全——这就是它优于 mermaid 的原因）
3. 每条 edge 的 from/to **必须存在于 nodes**；group 里引用的节点同理
4. 节点必须在 nodes 数组里**定义一次且仅一次**；group.nodes 只是引用
5. 渲染失败时前端显示错误原因——**那是你的 JSON 错了**，按提示修好重新输出完整围栏，不要辩解

## 设计纪律（好看的图是设计出来的）

- **direction**：层级架构用 `TD`（上到下），流水线/数据流用 `LR`（左到右）
- **分组即抽象层级**：框架图用 groups 分层（前端层/宿主层/引擎层），组名说人话
- 一个图聚焦一个抽象层级——超过 10-12 个节点拆两张，别摊大饼
- **边标签写清数据/协议**（「JSON-RPC」「事件流」「https」）——裸箭头等于没画；无关紧要的边可以不写标签
- 节点 label 用名词短语，不写句子；括号补充技术栈如 `"Apix 前端 (React)"`
- 节点可以不进任何 group（散节点），适合画外部系统/用户

## 双向通道是头等公民

渲染器会把 a到b + b到a 的往返边对**自动合并成一条双箭头通道**，两个标签并排叠放——这是画请求/回传、调用/回调关系的最佳姿势，放心写两条方向相反的边，不要合并成一条边写两个动作。
