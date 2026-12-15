//! A quiet model is not necessarily stuck. Only repeated, completed failures of
//! the same operation warrant stopping. Never persist tool arguments or outputs.
use super::*;
use std::collections::HashMap;
use tokio::time::{Duration, Instant};

const QUIET: Duration = Duration::from_secs(180);
pub(in crate::core::company) struct Watch {
    due: Option<Instant>,
    calls: HashMap<String, String>,
    last: Option<String>,
    failures: u8,
    pub stopped: bool,
}
impl Watch {
    pub fn new() -> Self {
        Self {
            due: Some(Instant::now() + QUIET),
            calls: HashMap::new(),
            last: None,
            failures: 0,
            stopped: false,
        }
    }
    pub fn deadline(&self, hard: Instant) -> Instant {
        self.due.unwrap_or(hard).min(hard)
    }
    pub fn quiet(&mut self) {
        self.due = None;
    }
    pub fn activity(&mut self) {
        if !self.stopped {
            self.due = Some(Instant::now() + QUIET);
        }
    }
    pub fn start(&mut self, event: &serde_json::Value) {
        self.quiet(); // Tool execution may include a human approval or a peer decision.
        if let (Some(id), Some(name), Some(args)) = (
            event["toolCallId"].as_str(),
            event["toolName"].as_str(),
            event.get("args").or_else(|| event.get("input")),
        ) {
            if !args.is_object() || name.is_empty() {
                return;
            }
            self.calls.insert(
                id.into(),
                ledger::fingerprint(&json!([name, args]).to_string()),
            );
        }
    }
    pub fn end(&mut self, event: &serde_json::Value) -> bool {
        let key = event["toolCallId"]
            .as_str()
            .and_then(|id| self.calls.remove(id));
        if event["isError"] != true || key.is_none() {
            self.failures = 0;
            self.last = None;
        } else {
            self.failures = if key == self.last {
                self.failures.saturating_add(1)
            } else {
                1
            };
            self.last = key;
        }
        self.activity();
        if !self.stopped && self.failures >= 3 {
            self.stopped = true;
            self.quiet();
            return true;
        }
        false
    }
}
impl CompanyStore {
    pub(in crate::core::company) fn watch_alert(
        &self,
        t: &Turn,
        stop: bool,
    ) -> Result<bool, String> {
        let tx = self.conn.unchecked_transaction().map_err(db)?;
        let p = self.plan_row(&t.room_id, &t.chain_id)?;
        if !matches!(p.state.as_str(), "active" | "paused")
            || !p.turns.iter().flatten().any(|x| {
                x.id == t.id && x.employee_id == t.employee_id && x.status == TurnStatus::Running
            })
        {
            return Ok(false);
        }
        let kind = if stop { "repeat" } else { "quiet" };
        if tx
            .execute(
                "INSERT OR IGNORE INTO work_alerts(turn_id,kind,recorded) VALUES(?1,?2,?3)",
                params![t.id, kind, now_ms()],
            )
            .map_err(db)?
            == 0
        {
            return Ok(false);
        }
        if stop && p.state == "active" {
            self.apply_control(&t.room_id, &t.chain_id, p.rev, "pause")?;
        }
        let notice = if stop {
            "同一操作连续失败三次，已暂停新派工。请核对操作后调整方案。"
        } else {
            "三分钟没有新的可见进展，任务仍在运行。请在工作台查看。"
        };
        let msg = Message::new(
            &t.room_id,
            self.next_seq(&t.room_id)?,
            AuthorKind::System,
            None,
            notice,
        );
        self.insert_message(&msg)?;
        self.touch_room(&t.room_id, notice, true)?;
        tx.commit().map_err(db)?;
        Ok(true)
    }
    pub(super) fn alerts(&self, p: &BoardPlan) -> Result<Vec<serde_json::Value>, String> {
        let mut stmt=self.conn.prepare("SELECT n.ordinal,a.kind,a.recorded FROM work_alerts a JOIN work_nodes n ON n.turn_id=a.turn_id WHERE n.plan_id=?1 ORDER BY a.recorded").map_err(db)?;
        let rows=stmt.query_map([&p.plan.id],|r|Ok(json!({"node":r.get::<_,usize>(0)?,"kind":r.get::<_,String>(1)?,"at":r.get::<_,u64>(2)?}))).map_err(db)?;
        rows.collect::<Result<_, _>>().map_err(db)
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn repeated_failures_fence_late_success_in_the_real_queue() {
        use crate::core::pihost::{PiHostConfig, PiHostManager};
        let dir = tempfile::tempdir().unwrap();
        let script = dir.path().join("watch.mjs");
        std::fs::write(
            &script,
            r#"
import {createInterface} from 'node:readline';
const send = x => console.log(JSON.stringify(x));
createInterface({input:process.stdin}).on('line',line=>{
 const {id,cmd,sessionId}=JSON.parse(line);
 const evt=payload=>send({event:'session_event',sessionId,payload});
 send({id,ok:true,data:{}});
 if(cmd==='shutdown')process.exit(0);
 if(cmd==='prompt')for(let n=0;n<3;n++){
   evt({type:'tool_execution_start',toolCallId:String(n),toolName:'read',args:{path:'report.txt'}});
   evt({type:'tool_execution_end',toolCallId:String(n),isError:true});
 }
 if(cmd==='abort'){
   evt({type:'message_end',message:{role:'assistant',content:[{type:'text',text:'late success'}]}});
   evt({type:'agent_end',willRetry:false});evt({type:'agent_settled',aborted:false});
 }
});"#,
        )
        .unwrap();
        let host = PiHostManager::new(PiHostConfig {
            host_script: script,
            node_exe: "node".into(),
            pi_sdk_path: String::new(),
            idle_timeout: Duration::from_secs(30),
            hr_config_path: None,
        });
        let svc = CompanyService::new(
            crate::core::company::work_tests::fixture(),
            dir.path().join("memory"),
            dir.path().join("ws"),
            Some(host.clone()),
            None,
            true,
        );
        let plan=serde_json::from_value(json!({"id":"guard","kind":"main","goal":"report","criteria":"offline","delivery_owner":"chen","nodes":[{"owner":"chen","title":"prepare","after":[]},{"owner":"xu","title":"check","after":[0]}]})).unwrap();
        svc.start_plan("r", plan).unwrap();
        let result = tokio::time::timeout(Duration::from_secs(6), async {
            while svc.room_busy("r").unwrap() {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await;
        let _ = tokio::time::timeout(Duration::from_secs(2), host.shutdown()).await;
        result.unwrap();
        let board = svc.work_plans("r").unwrap().remove(0);
        assert_eq!(board.state, "paused");
        assert_eq!(board.alerts.len(), 1);
        assert_eq!(board.turns[0].as_ref().unwrap().status, TurnStatus::Failed);
        assert!(board.turns[1].is_none() && board.delivery.is_none());
        assert!(!svc
            .list_messages("r", None, 20)
            .unwrap()
            .iter()
            .any(|m| m.body.contains("late success")));
    }
    #[test]
    fn repeated_failures_require_matching_inputs_and_no_intervening_success() {
        let mut w = Watch::new();
        let hard = Instant::now() + Duration::from_secs(900);
        assert!(w.deadline(hard) < hard);
        for (id, key, failed) in [
            (0, 1, true),
            (1, 2, true),
            (2, 2, true),
            (3, 2, false),
            (4, 2, true),
            (5, 2, true),
            (6, 2, true),
            (7, 2, true),
        ] {
            let call = id.to_string();
            w.start(&json!({"toolCallId":call,"toolName":"read","args":{"entry":key}}));
            assert_eq!(w.deadline(hard), hard);
            assert_eq!(w.end(&json!({"toolCallId":call,"isError":failed})), id == 6);
        }
        assert!(w.stopped);
    }
}
