//! core/fleet/plan — plan card validation + DAG topology, direct port of fleetPlan.ts.
//! Pure functions, no IO — the structural gate Leader's LLM proposals must pass
//! before reaching human review / the ledger (docs/fleet-plan.md §5).

use std::collections::{HashMap, HashSet};

use super::types::{FleetDagNode, FleetPlanCard, FleetSubtaskKind};

#[derive(Debug, Clone, PartialEq)]
pub struct PlanIssue {
    pub node_id: Option<String>,
    pub code: String,
    pub message: String,
}

impl PlanIssue {
    fn global(code: &str, message: impl Into<String>) -> Self {
        Self { node_id: None, code: code.into(), message: message.into() }
    }
    fn node(node_id: &str, code: &str, message: impl Into<String>) -> Self {
        Self { node_id: Some(node_id.into()), code: code.into(), message: message.into() }
    }
}

/// Team scoping (§1): task.agent_ids mixes role/entity ids (TeamPicker uses role keys,
/// historical data either). None/empty = full roster. If scoping leaves nobody
/// (e.g. all members removed from roster) fall back to full roster —
/// better everyone available than a task deadlocked by dangling roster.
/// Dispatch feeding and plan structural validation MUST use the same scoping,
/// or the Leader sees one roster while validation accepts another.
pub fn scope_agents_for_task<'a, T: ScopeableAgent>(agents: &'a [T], agent_ids: Option<&[String]>) -> Vec<&'a T> {
    let Some(ids) = agent_ids else {
        return agents.iter().collect();
    };
    if ids.is_empty() {
        return agents.iter().collect();
    }
    let scoped: Vec<&T> = agents
        .iter()
        .filter(|a| ids.iter().any(|i| i == a.scope_role()) || a.scope_id().map(|id| ids.iter().any(|i| i == id)).unwrap_or(false))
        .collect();
    if scoped.is_empty() {
        agents.iter().collect()
    } else {
        scoped
    }
}

pub trait ScopeableAgent {
    fn scope_role(&self) -> &str;
    fn scope_id(&self) -> Option<&str>;
}

fn validate_node_id(id: &str) -> bool {
    // /^[a-z0-9][a-z0-9_-]{0,63}$/
    let bytes = id.as_bytes();
    if bytes.is_empty() || bytes.len() > 64 {
        return false;
    }
    if !bytes[0].is_ascii_lowercase() && !bytes[0].is_ascii_digit() {
        return false;
    }
    bytes.iter().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || *b == b'-' || *b == b'_')
}

/// Workspace-relative path whitelist: no absolute paths, no escaping `..`, no leading backslash.
fn validate_artifact_path(p: &str) -> bool {
    if p.trim().is_empty() {
        return false;
    }
    if p.starts_with('/') || p.starts_with("\\\\") {
        return false;
    }
    // /^[a-zA-Z]:[\\/]/ — Windows drive-absolute
    let bytes = p.as_bytes();
    if bytes.len() >= 3 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' && (bytes[2] == b'/' || bytes[2] == b'\\') {
        return false;
    }
    !p.split(['/', '\\']).any(|seg| seg == "..")
}

pub fn validate_plan_card(plan: &FleetPlanCard, known_roles: Option<&HashSet<String>>) -> Vec<PlanIssue> {
    let mut issues = Vec::new();
    let nodes = &plan.nodes;
    if nodes.is_empty() {
        issues.push(PlanIssue::global("empty-dag", "计划必须至少包含一个子任务节点"));
    }

    if plan.understanding.goal.trim().is_empty() {
        issues.push(PlanIssue::global("no-goal", "任务理解缺少 goal"));
    }
    if plan.consent.network_egress == super::types::NetworkEgress::Proxy
        && plan.consent.proxy_url.as_deref().map(|p| p.trim().is_empty()).unwrap_or(true)
    {
        issues.push(PlanIssue::global("proxy-missing", "出站选择代理时必须填 proxyUrl"));
    }

    let mut ids: HashSet<&str> = HashSet::new();
    for n in nodes {
        if !validate_node_id(&n.id) {
            issues.push(PlanIssue::node(&n.id, "bad-node-id", format!("节点 id 非法：{}（小写字母数字开头，可含 -_）", n.id)));
            continue;
        }
        if ids.contains(n.id.as_str()) {
            issues.push(PlanIssue::node(&n.id, "dup-node-id", format!("节点 id 重复：{}", n.id)));
        }
        ids.insert(&n.id);
    }

    for n in nodes {
        match n.kind {
            FleetSubtaskKind::Agent => {
                if n.role.trim().is_empty() {
                    issues.push(PlanIssue::node(&n.id, "no-role", format!("节点 {} 缺少角色", n.id)));
                } else if let Some(roles) = known_roles {
                    if !roles.contains(&n.role) {
                        issues.push(PlanIssue::node(&n.id, "unknown-role", format!("节点 {} 的角色 {} 不在本任务编制内", n.id, n.role)));
                    }
                }
                if let Some(scope) = &n.write_scope {
                for path in scope {
                    if path.contains("..") || path.starts_with('/') || path.starts_with('\\') {
                        issues.push(PlanIssue::node(&n.id, "bad-write-scope", format!("节点 {} 的写入范围越界：{path}", n.id)));
                    }
                }
            }
            if n.brief.trim().is_empty() {
                    issues.push(PlanIssue::node(&n.id, "no-brief", format!("节点 {} 缺少派工 brief", n.id)));
                }
            }
            FleetSubtaskKind::Check => {
                if n.check_command.as_deref().map(|c| c.trim().is_empty()).unwrap_or(true) {
                    issues.push(PlanIssue::node(&n.id, "no-check-command", format!("check 节点 {} 缺少 checkCommand", n.id)));
                }
                // check nodes are pure mechanical executors: no experts dispatched, no files written —
                // the verification script they consume must be produced by upstream agent nodes.
                // Declaring artifacts on a check node = dismantling accident (T0 evidence: brief says
                // "write a check.js" but nobody executes it — first round guaranteed to burn a full rework).
                if n.expected_artifacts.as_ref().map(|a| !a.is_empty()).unwrap_or(false) {
                    issues.push(PlanIssue::node(
                        &n.id,
                        "check-node-artifacts",
                        format!("check 节点 {} 不得声明产物——它是纯执行器不写文件；把校验脚本的产出挪到上游 agent 节点的 expectedArtifacts", n.id),
                    ));
                }
            }
        }
        for dep in &n.deps {
            if !ids.contains(dep.as_str()) {
                issues.push(PlanIssue::node(&n.id, "missing-dep", format!("节点 {} 依赖不存在的节点 {}", n.id, dep)));
            }
            if dep == &n.id {
                issues.push(PlanIssue::node(&n.id, "self-dep", format!("节点 {} 不能依赖自己", n.id)));
            }
        }
        if let Some(t) = n.timeout_minutes {
            if !(1..=480).contains(&t) {
                issues.push(PlanIssue::node(&n.id, "bad-timeout", format!("节点 {} 的 timeoutMinutes 必须是 1-480 的数字", n.id)));
            }
        }
        if let Some(artifacts) = &n.expected_artifacts {
            for p in artifacts {
                if !validate_artifact_path(p) {
                    issues.push(PlanIssue::node(&n.id, "bad-artifact-path", format!("节点 {} 产物路径越界/非法：{}", n.id, p)));
                }
            }
        }
    }

    if has_cycle(nodes) {
        issues.push(PlanIssue::global("cycle", "依赖关系存在环"));
    }
    issues
}

/// Kahn's algorithm: true if a cycle exists.
pub fn has_cycle(nodes: &[FleetDagNode]) -> bool {
    let all_ids: HashSet<&str> = nodes.iter().map(|n| n.id.as_str()).collect();
    let mut indeg: HashMap<&str, usize> = HashMap::new();
    for n in nodes {
        indeg.insert(&n.id, n.deps.iter().filter(|d| all_ids.contains(d.as_str())).count());
    }
    let mut queue: Vec<&str> = nodes.iter().filter(|n| indeg.get(n.id.as_str()) == Some(&0)).map(|n| n.id.as_str()).collect();
    let mut seen = 0;
    while let Some(cur) = queue.pop() {
        seen += 1;
        for n in nodes {
            if !n.deps.iter().any(|d| d == cur) {
                continue;
            }
            let d = indeg.get(n.id.as_str()).copied().unwrap_or(0).saturating_sub(1);
            indeg.insert(&n.id, d);
            if d == 0 {
                queue.push(&n.id);
            }
        }
    }
    seen != nodes.len()
}

/// Topological layering (kanban columns and dispatch order share the same measure):
/// each layer's nodes have all deps in shallower layers.
pub fn topo_layers(nodes: &[FleetDagNode]) -> Vec<Vec<FleetDagNode>> {
    let by_id: HashMap<&str, &FleetDagNode> = nodes.iter().map(|n| (n.id.as_str(), n)).collect();
    let mut depth: HashMap<String, usize> = HashMap::new();

    fn visit(
        id: &str,
        by_id: &HashMap<&str, &FleetDagNode>,
        depth: &mut HashMap<String, usize>,
        guard: &mut HashSet<String>,
    ) -> usize {
        if let Some(d) = depth.get(id) {
            return *d;
        }
        if guard.contains(id) {
            return 0;
        }
        guard.insert(id.to_string());
        let d = match by_id.get(id) {
            Some(n) if !n.deps.is_empty() => n.deps.iter().map(|dep| visit(dep, by_id, depth, guard) + 1).max().unwrap_or(0),
            _ => 0,
        };
        depth.insert(id.to_string(), d);
        d
    }

    for n in nodes {
        visit(&n.id, &by_id, &mut depth, &mut HashSet::new());
    }
    let max_depth = depth.values().copied().max().unwrap_or(0);
    let mut layers: Vec<Vec<FleetDagNode>> = vec![Vec::new(); max_depth + 1];
    for n in nodes {
        let d = depth.get(&n.id).copied().unwrap_or(0);
        layers[d].push(n.clone());
    }
    layers.into_iter().filter(|l| !l.is_empty()).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::core::fleet::types::*;

    fn node(id: &str, kind: FleetSubtaskKind, deps: &[&str]) -> FleetDagNode {
        FleetDagNode {
            id: id.into(),
            kind,
            role: if kind == FleetSubtaskKind::Agent { "coder".into() } else { "check".into() },
            title: format!("t-{id}"),
            brief: "brief".into(),
            deps: deps.iter().map(|d| d.to_string()).collect(),
            expected_artifacts: None,
            timeout_minutes: None,
            check_command: if kind == FleetSubtaskKind::Check { Some("node check.js".into()) } else { None },
            model_chain_override: None,
            write_scope: None,
        }
    }

    fn plan(nodes: Vec<FleetDagNode>) -> FleetPlanCard {
        FleetPlanCard {
            understanding: FleetTaskUnderstanding { goal: "g".into(), deliverables: vec![], boundary: "b".into() },
            consent: FleetConsent { network_egress: NetworkEgress::Local, proxy_url: None, allowed_high_risk: vec![] },
            budget: FleetBudget::default(),
            nodes,
        }
    }

    #[test]
    fn valid_plan_passes() {
        let p = plan(vec![node("a", FleetSubtaskKind::Agent, &[]), node("b", FleetSubtaskKind::Agent, &["a"])]);
        assert!(validate_plan_card(&p, None).is_empty());
    }

    #[test]
    fn empty_dag_rejected() {
        let issues = validate_plan_card(&plan(vec![]), None);
        assert!(issues.iter().any(|i| i.code == "empty-dag"));
    }

    #[test]
    fn cycle_detected() {
        let p = plan(vec![node("a", FleetSubtaskKind::Agent, &["b"]), node("b", FleetSubtaskKind::Agent, &["a"])]);
        assert!(has_cycle(&p.nodes));
        let issues = validate_plan_card(&p, None);
        assert!(issues.iter().any(|i| i.code == "cycle"));
    }

    #[test]
    fn check_node_artifacts_rejected() {
        let mut c = node("c", FleetSubtaskKind::Check, &["a"]);
        c.expected_artifacts = Some(vec!["out.txt".into()]);
        let p = plan(vec![node("a", FleetSubtaskKind::Agent, &[]), c]);
        let issues = validate_plan_card(&p, None);
        assert!(issues.iter().any(|i| i.code == "check-node-artifacts"));
    }

    #[test]
    fn unknown_role_rejected_when_scoped() {
        let mut a = node("a", FleetSubtaskKind::Agent, &[]);
        a.role = "ghost".into();
        let roles: HashSet<String> = ["coder".to_string()].into_iter().collect();
        let issues = validate_plan_card(&plan(vec![a]), Some(&roles));
        assert!(issues.iter().any(|i| i.code == "unknown-role"));
    }

    #[test]
    fn artifact_path_whitelist() {
        assert!(validate_artifact_path("capture/out.json"));
        assert!(validate_artifact_path("a\\b\\c.txt"));
        assert!(!validate_artifact_path("../escape"));
        assert!(!validate_artifact_path("C:/abs/path"));
        assert!(!validate_artifact_path("/abs/path"));
        assert!(!validate_artifact_path(""));
    }

    #[test]
    fn topo_layers_correct() {
        let nodes = vec![
            node("a", FleetSubtaskKind::Agent, &[]),
            node("b", FleetSubtaskKind::Agent, &[]),
            node("c", FleetSubtaskKind::Agent, &["a", "b"]),
            node("d", FleetSubtaskKind::Agent, &["c"]),
        ];
        let layers = topo_layers(&nodes);
        assert_eq!(layers.len(), 3);
        assert_eq!(layers[0].len(), 2);
        assert_eq!(layers[1][0].id, "c");
        assert_eq!(layers[2][0].id, "d");
    }

    #[test]
    fn node_id_validation() {
        assert!(validate_node_id("abc"));
        assert!(validate_node_id("a-b_c1"));
        assert!(!validate_node_id(""));
        assert!(!validate_node_id("Abc"));
        assert!(!validate_node_id("-abc"));
    }

    struct TestAgent {
        role: String,
        id: String,
    }
    impl ScopeableAgent for TestAgent {
        fn scope_role(&self) -> &str {
            &self.role
        }
        fn scope_id(&self) -> Option<&str> {
            Some(&self.id)
        }
    }

    #[test]
    fn scoping_falls_back_to_full_roster_when_empty() {
        let agents = vec![
            TestAgent { role: "coder".into(), id: "a1".into() },
            TestAgent { role: "scout".into(), id: "a2".into() },
        ];
        // No constraint → everyone.
        assert_eq!(scope_agents_for_task(&agents, None).len(), 2);
        // Matching scope narrows.
        assert_eq!(scope_agents_for_task(&agents, Some(&["coder".to_string()])).len(), 1);
        // Dangling scope → fallback to full roster rather than deadlock.
        assert_eq!(scope_agents_for_task(&agents, Some(&["ghost".to_string()])).len(), 2);
    }
}
