//! core/company/scheduler — 接力与并发的硬规则（纯函数）。
//!
//! 借 AutoGen `SelectorGroupChat` 两条：`max_turns`（= 接力深度上限）与
//! `allow_repeated_speaker=False`（= 同一接力链里同一个人只能出现一次）。
//! 这两条是「公司」不会无限开会的唯一保证。

use std::collections::HashSet;

/// 深度硬顶：设置里填再大也不会超过它。
pub const HARD_DEPTH_CAP: u32 = 5;
/// 房间并发默认/上限。
pub const DEFAULT_PARALLEL: u32 = 3;
pub const MAX_PARALLEL: u32 = 6;
/// 全局并发（跨房间）：pi 每会话一进程，内存是硬约束。
pub const DEFAULT_GLOBAL_PARALLEL: u32 = 6;

#[derive(Debug, Clone, PartialEq)]
pub enum HandoffDecision {
    /// 允许，携带下一跳深度
    Allow { depth: u32 },
    /// 达到深度上限
    DepthExceeded,
    /// 本链已参与过（回头接力）
    AlreadyInChain,
}

/// 一次接力请求的裁决。
pub fn decide_handoff(depth: u32, limit: u32, visited: &HashSet<String>, target: &str) -> HandoffDecision {
    let limit = limit.clamp(1, HARD_DEPTH_CAP);
    if visited.contains(target) {
        return HandoffDecision::AlreadyInChain;
    }
    let next = depth + 1;
    if next > limit {
        return HandoffDecision::DepthExceeded;
    }
    HandoffDecision::Allow { depth: next }
}

pub fn clamp_depth_limit(v: u32) -> u32 {
    v.clamp(1, HARD_DEPTH_CAP)
}

pub fn clamp_parallel(v: u32) -> u32 {
    v.clamp(1, MAX_PARALLEL)
}

/// 现在还能起几个回合：房间额度与全局额度取小。
pub fn available_slots(room_parallel: u32, room_running: u32, global_running: u32, global_cap: u32) -> u32 {
    let room_free = clamp_parallel(room_parallel).saturating_sub(room_running);
    let global_free = global_cap.saturating_sub(global_running);
    room_free.min(global_free)
}

/// 队列出队顺序：先到先得；但**同一员工在同一房间不并发**，
/// 该员工正忙时把它的条目挪到队尾，让后面的先跑（避免一个忙人被一串请求堵死）。
pub fn pick_next(queue: &[QueuedTurn], running_employee_ids: &HashSet<String>) -> Option<usize> {
    queue
        .iter()
        .position(|q| !running_employee_ids.contains(&q.employee_id))
}

#[derive(Debug, Clone, PartialEq)]
pub struct QueuedTurn {
    pub turn_id: String,
    pub employee_id: String,
    pub depth: u32,
    pub sequence: u64,
}

#[cfg(test)]
mod tests {
    use super::*;

    fn visited(ids: &[&str]) -> HashSet<String> {
        ids.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn allows_within_limit() {
        assert_eq!(decide_handoff(0, 3, &visited(&["a"]), "b"), HandoffDecision::Allow { depth: 1 });
        assert_eq!(decide_handoff(2, 3, &visited(&["a"]), "c"), HandoffDecision::Allow { depth: 3 });
    }

    #[test]
    fn blocks_beyond_limit() {
        assert_eq!(decide_handoff(3, 3, &visited(&["a"]), "b"), HandoffDecision::DepthExceeded);
    }

    #[test]
    fn blocks_cycle_back_to_same_employee() {
        assert_eq!(decide_handoff(1, 3, &visited(&["a"]), "a"), HandoffDecision::AlreadyInChain);
    }

    #[test]
    fn limit_is_clamped_to_hard_cap() {
        assert_eq!(clamp_depth_limit(99), HARD_DEPTH_CAP);
        assert_eq!(clamp_depth_limit(0), 1);
    }

    #[test]
    fn available_slots_takes_the_tightest() {
        assert_eq!(available_slots(3, 1, 0, 6), 2);
        assert_eq!(available_slots(3, 0, 5, 6), 1);
        assert_eq!(available_slots(3, 1, 6, 6), 0);
    }

    #[test]
    fn queue_skips_busy_employee() {
        let q = vec![
            QueuedTurn { turn_id: "t1".into(), employee_id: "e1".into(), depth: 0, sequence: 1 },
            QueuedTurn { turn_id: "t2".into(), employee_id: "e2".into(), depth: 0, sequence: 2 },
        ];
        let busy = visited(&["e1"]);
        assert_eq!(pick_next(&q, &busy), Some(1));
    }

    #[test]
    fn queue_returns_none_when_all_busy() {
        let q = vec![QueuedTurn { turn_id: "t1".into(), employee_id: "e1".into(), depth: 0, sequence: 1 }];
        assert_eq!(pick_next(&q, &visited(&["e1"])), None);
    }
}
