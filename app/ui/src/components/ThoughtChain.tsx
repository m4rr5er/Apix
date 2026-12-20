import { useState } from "react";
import type { TimelineEntry } from "../atoms";
import { MIcon } from "./MIcon";
import { useT } from "../i18n";
import {
  activeTodoPath,
  effectiveTodoStatus,
  readAbandonedPlans,
  readTodoPlan,
  splitTodoLabel,
  type TodoPlanItem,
  type TodoStatus,
} from "../pages/todoPlan";

type StepStatus = "done" | "active" | "pending";

type ChainNode = {
  item: TodoPlanItem;
  children: ChainNode[];
};

function buildTree(items: TodoPlanItem[]): ChainNode[] {
  const nodes = new Map<number, ChainNode>();
  for (const item of items) nodes.set(item.id, { item, children: [] });
  const roots: ChainNode[] = [];
  for (const item of items) {
    const node = nodes.get(item.id);
    if (!node) continue;
    const parent = item.parentId !== undefined ? nodes.get(item.parentId) : undefined;
    if (parent) parent.children.push(node);
    else roots.push(node);
  }
  return roots;
}

function statusOf(status: TodoStatus, working: boolean): StepStatus {
  if (status === "completed") return "done";
  // An unfinished step is only "active" while the agent is actually running.
  // After a final reply/abort, an in_progress row must stop spinning and read
  // as pending instead of looking forever stuck.
  return working && status === "in_progress" ? "active" : "pending";
}

function flattenDescendants(nodes: ChainNode[], depth = 0): { node: ChainNode; depth: number }[] {
  const out: { node: ChainNode; depth: number }[] = [];
  for (const node of nodes) {
    out.push({ node, depth });
    out.push(...flattenDescendants(node.children, depth + 1));
  }
  return out;
}

function StatusIcon({ status }: { status: StepStatus }) {
  if (status === "done") {
    return (
      <span className="apix-oc-status is-done" aria-hidden="true">
        <MIcon name="check" size={12} />
      </span>
    );
  }
  if (status === "active") {
    return (
      <span className="apix-oc-status is-active" aria-hidden="true">
        <span className="apix-oc-spinner" />
      </span>
    );
  }
  return (
    <span className="apix-oc-status is-pending" aria-hidden="true">
      <span className="apix-oc-pending-mark" />
    </span>
  );
}

function ChainItem({
  text,
  status,
  depth,
  index,
}: {
  text: string;
  status: StepStatus | "detail";
  depth: number;
  index: number;
}) {
  return (
    <div
      className="apix-oc-item"
      data-status={status}
      style={{ animationDelay: `${Math.min(index, 8) * 18}ms`, paddingLeft: depth * 12 }}
    >
      <span className="apix-oc-item-dot" aria-hidden="true">
        {status === "done" && <MIcon name="check" size={10} />}
      </span>
      <span className="apix-oc-item-text">{text}</span>
    </div>
  );
}

/**
 * OdysseyUI-inspired step row: status icon on the left rail, collapsible
 * trigger on the right, and the plan's detail / child items inside.
 * Hierarchy is preserved by flattening descendants into indented bullet items.
 */
function ChainStep({ node, items, working }: { node: ChainNode; items: TodoPlanItem[]; working: boolean }) {
  const t = useT();
  const [open, setOpen] = useState(true);
  const status = statusOf(effectiveTodoStatus(node.item, items), working);
  const parts = splitTodoLabel(node.item.text);
  const descendants = flattenDescendants(node.children);
  const hasContent = Boolean(parts.detail) || descendants.length > 0;
  let itemIndex = 0;

  return (
    <div className="apix-oc-step" data-status={status}>
      <div className="apix-oc-rail" aria-hidden="true">
        <StatusIcon status={status} />
        <span className="apix-oc-line" />
      </div>
      <div className="apix-oc-main">
        <button
          type="button"
          className="apix-oc-trigger"
          aria-expanded={hasContent ? open : undefined}
          onClick={() => {
            if (hasContent) setOpen((value) => !value);
          }}
        >
          <span className={`apix-oc-title${status === "active" ? " is-shimmer" : ""}`}>{parts.title}</span>
          {status === "active" && <span className="apix-oc-badge">{t("进行中")}</span>}
          {hasContent && (
            <span className={`apix-oc-chevron${open ? " is-open" : ""}`} aria-hidden="true">
              <MIcon name="expand_more" size={14} />
            </span>
          )}
        </button>
        {hasContent && (
          <div className={`apix-oc-content${open ? " is-open" : ""}`}>
            <div className="apix-oc-content-inner">
              <div className="apix-oc-items">
                {parts.detail && (
                  <ChainItem text={parts.detail} status="detail" depth={0} index={itemIndex++} />
                )}
                {descendants.map(({ node: child, depth }) => (
                  <ChainItem
                    key={`plan-${node.item.id}-${child.item.id}`}
                    text={child.item.text}
                    status={statusOf(effectiveTodoStatus(child.item, items), working)}
                    depth={depth}
                    index={itemIndex++}
                  />
                ))}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * Right-sidebar 思考链 — the CURRENT task's hierarchical plan only.
 *
 * The model creates the chain at the start of a new task with `todo
 * action=replace` (items support depth 0 top-level subtasks, depth 1 child
 * subtasks and deeper grandchildren). History turns never drive this panel:
 * it always follows the latest user turn of the open session, so scrolling
 * old messages cannot swap in an old chain.
 */
export function ThoughtChainPanel({
  entries,
  working,
  open,
}: {
  entries: TimelineEntry[];
  working: boolean;
  open: boolean;
}) {
  const t = useT();
  let lastUser = -1;
  for (let i = entries.length - 1; i >= 0; i--) {
    if (entries[i].role === "user") {
      lastUser = i;
      break;
    }
  }
  const turnEntries = lastUser >= 0 ? entries.slice(lastUser + 1) : [];
  const turnHasTodo = turnEntries.some((e) => e.role === "tool" && e.tool?.name === "todo");
  const plan = lastUser >= 0 && turnHasTodo ? readTodoPlan(entries, entries.length).items : [];
  const tree = buildTree(plan);
  const allDone =
    tree.length > 0 && tree.every((node) => effectiveTodoStatus(node.item, plan) === "completed");
  const status = plan.length === 0 ? t("待运行") : allDone ? t("已完成") : t("待完成");
  const abandoned = lastUser >= 0 ? readAbandonedPlans(entries, entries.length, lastUser + 1) : [];
  const abandonedPlan = abandoned.at(-1);
  const activePath = activeTodoPath(plan);
  const activeLabel =
    activePath === undefined
      ? undefined
      : activePath.active.id === activePath.root.id
        ? activePath.root.text
        : `${activePath.root.text} / ${activePath.active.text}`;

  return (
    <aside
      className={`apix-chainbar${open ? "" : " is-collapsed"}`}
      aria-label={t("思考链")}
      aria-hidden={!open}
      data-working={working ? "true" : "false"}
      data-chain-state={plan.length === 0 ? "idle" : allDone ? "done" : "pending"}
    >
      <div className="apix-chainbar-head">
        <div className="apix-chainbar-heading">
          <div className="apix-chainbar-title-row">
            <span className="apix-chainbar-icon" aria-hidden="true">
              <MIcon name="checklist" size={14} />
            </span>
            <span className="apix-chainbar-title">{t("思考链")}</span>
          </div>
          <span
            className={`apix-chainbar-sub${working && activeLabel ? " is-active-task" : ""}`}
            title={working ? activeLabel : undefined}
          >
            {working && activeLabel
              ? `${t("正在做")} · ${activeLabel}`
              : plan.length > 0
                ? `${tree.length} ${t("个步骤")}`
                : t("当前任务")}
          </span>
        </div>
        {!working && <span className="apix-chainbar-status">{status}</span>}
      </div>
      <div className="apix-chainbar-body">
        {plan.length === 0 ? (
          <div className="apix-chain-empty">
            <span className="apix-chain-empty-mark" aria-hidden="true">
              <MIcon name={working ? "account_tree" : "checklist"} size={18} />
            </span>
            <span className="apix-chain-empty-title">{working ? t("正在生成思考链路…") : t("暂无思考链")}</span>
            <span className="apix-chain-empty-sub">
              {working ? t("模型正在拆分当前任务") : t("当前任务没有生成思考链路")}
            </span>
          </div>
        ) : (
          <div className="apix-oc">
            {abandonedPlan && (
              <div className="apix-oc-reroute">
                <div className="apix-oc-reroute-head">
                  <MIcon name="undo" size={13} />
                  <span>{t("已调整路线")}</span>
                </div>
                {abandonedPlan.map((item) => (
                  <div
                    key={`abandoned-${item.id}`}
                    className="apix-oc-reroute-item"
                    style={{ paddingLeft: (item.depth ?? 0) * 12 }}
                  >
                    {item.text}
                  </div>
                ))}
              </div>
            )}
            {tree.map((node) => (
              <ChainStep key={`plan-${node.item.id}`} node={node} items={plan} working={working} />
            ))}
          </div>
        )}
      </div>
    </aside>
  );
}
