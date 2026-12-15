//! End-to-end native queue and stdio tests; no real providers or user data.
use super::*;
use crate::core::{
    company::CompanyService,
    pihost::{PiHostConfig, PiHostManager},
};
use std::time::Duration;

fn setup() -> (CompanyStore, Plan) {
    let store = fixture();
    store.ensure_leader().unwrap();
    store
        .conn
        .execute(
            "INSERT INTO room_teams(room,leader) VALUES('r',?1)",
            [LEADER_ID],
        )
        .unwrap();
    for id in ["chen", "xu", LEADER_ID] {
        let mut e = store.get_employee(id).unwrap().unwrap();
        e.model_chain = vec![format!("fixture/{id}")];
        store.upsert_employee(&e).unwrap();
    }
    let mut p = plan();
    p.nodes.truncate(1);
    p.execution=serde_json::from_value(json!({"help":{"leader":LEADER_ID,"model":format!("fixture/{LEADER_ID}")},"dispatch_limit":3})).unwrap();
    (store, p)
}

#[test]
fn invalid_leader_or_insufficient_budget_cannot_enable_dynamic_calls() {
    let (s, mut p) = setup();
    p.execution.dispatch_limit = Some(2);
    assert!(s.create_plan("r", p).is_err());
    let (_, mut p) = setup();
    p.execution.help.as_mut().unwrap().model = "other/lead".into();
    assert!(s.create_plan("r", p).is_err());
    assert!(s.plans("r").unwrap().is_empty());
}

#[tokio::test]
async fn lead_recommendation_is_never_an_owner_approval() {
    for mode in [
        "accept",
        "reject",
        "cancel",
        "pause",
        "busy",
        "new_message",
        "expiry",
        "restart",
        "change",
        "decline",
        "invalid",
    ] {
        let dir = tempfile::tempdir().unwrap();
        let script = dir.path().join("help.mjs");
        std::fs::write(&script,format!("const mode='{mode}';\n")+r#"
import {createInterface} from 'node:readline';
const send = obj=>console.log(JSON.stringify(obj));
let armed=false, reviews=0, peers=0;
createInterface({input:process.stdin}).on('line',line=>{
 const {id,cmd,sessionId,peerConsult,model,text,answer,call}=JSON.parse(line);
 const evt=payload=>send({event:'session_event',sessionId,payload});
 if(cmd==='shutdown')process.exit(0);
 if(cmd==='company_help_review'){
   const q=JSON.parse(text);
   if(++reviews!==1||model!=='fixture/builtin-project-leader'||q.question!=='Width?'||q.people.length!==1||q.people[0].owner!=='xu'||Object.keys(q).length!==3)process.exit(2);
   send({id,ok:true,data:{text:JSON.stringify({employee:mode==='decline'?'':mode==='invalid'?'lin':'xu',reason:'Layout expertise.'})}});return;
 }
 if(cmd==='company_peer_reply'){
   if(++peers!==1||mode!=='accept'||model!=='fixture/xu'||JSON.parse(text).question!=='Width?')process.exit(3);
   send({id,ok:true,data:{text:JSON.stringify({answer:'960 px'})}});return;
 }
 send({id,ok:true,data:{received:true}});
 if(cmd==='spawn_session')armed=peerConsult==='request';
 if(cmd==='prompt'){
   if(!armed)process.exit(4);
   evt({type:'tool_execution_start',toolName:'request_help',toolCallId:'one'});
   evt({type:'help_request',call:'one',nonce:'50000000-0000-4000-8000-000000000001',question:'Width?'});
 }
 if(cmd==='peer_answer'){
   if(call!=='one'||(mode==='accept'?answer!=='960 px':answer!==null))process.exit(5);
   evt({type:'tool_execution_end',toolCallId:call,isError:!answer});
   evt({type:'message_end',message:{role:'assistant',content:[{type:'text',text:answer?'Used 960 px':'Unresolved'}]}});
   evt({type:'agent_end',willRetry:false});evt({type:'agent_settled',aborted:false});
 }
});"#).unwrap();
        let host = PiHostManager::new(PiHostConfig {
            host_script: script,
            node_exe: "node".into(),
            pi_sdk_path: String::new(),
            idle_timeout: Duration::from_secs(30),
            hr_config_path: None,
        });
        let (store, p) = setup();
        let svc = CompanyService::new(
            store,
            dir.path().join("mem"),
            dir.path().join("ws"),
            Some(host.clone()),
            None,
            true,
        );
        svc.start_plan("r", p).unwrap();
        let result = tokio::time::timeout(Duration::from_secs(6), async {
            let mut handled = false;
            loop {
                let board = svc.work_plans("r").unwrap().remove(0);
                if let Some(h) = board
                    .help
                    .as_ref()
                    .filter(|h| h.phase == "pending" && !handled)
                {
                    assert_eq!(board.dispatches, 2);
                    assert!(board.exchanges.is_empty());
                    assert_eq!(h.peer.as_deref(), Some("xu"));
                    assert_eq!(h.model.as_deref(), Some("fixture/xu"));
                    assert!(svc.decide_help("other", &h.request, true).is_err());
                    match mode {
                        "accept" | "reject" => {
                            svc.decide_help("r", &h.request, mode == "accept").unwrap()
                        }
                        "busy" => {
                            svc.lock()
                                .set_employee_status("xu", &EmployeeStatus::Working, "other work")
                                .unwrap();
                            assert!(svc.decide_help("r", &h.request, true).is_err());
                            svc.decide_help("r", &h.request, false).unwrap();
                        }
                        "pause" => {
                            let db = svc.lock();
                            db.control_plan("r", &board.plan.id, 1, "pause").unwrap();
                            db.control_plan("r", &board.plan.id, 1, "resume").unwrap();
                        }
                        "cancel" => svc
                            .lock()
                            .control_plan("r", &board.plan.id, 1, "cancel")
                            .unwrap(),
                        "new_message" => {
                            let db = svc.lock();
                            db.insert_message(&Message::new(
                                "r",
                                db.next_seq("r").unwrap(),
                                AuthorKind::Owner,
                                None,
                                "wait",
                            ))
                            .unwrap();
                        }
                        "change" => svc
                            .lock()
                            .conn
                            .execute_batch("UPDATE room_teams SET generation=2")
                            .unwrap(),
                        "restart" => svc.lock().quarantine_interrupted().unwrap(),
                        "expiry" => svc
                            .lock()
                            .conn
                            .execute_batch("UPDATE work_help SET expires=1")
                            .unwrap(),
                        _ => panic!("unexpected review: {mode}"),
                    }
                    assert!(svc.decide_help("r", &h.request, true).is_err());
                    svc.emit(json!({"kind":"turns","roomId":"r"}));
                    handled = true;
                }
                if !svc.room_busy("r").unwrap() {
                    break board;
                }
                tokio::time::sleep(Duration::from_millis(12)).await;
            }
        })
        .await;
        let _ = tokio::time::timeout(Duration::from_secs(2), host.shutdown()).await;
        let board = result.unwrap_or_else(|_| panic!("help flow timed out: {mode}"));
        let phase = board.help.as_ref().map(|h| h.phase.as_str());
        assert_eq!(
            phase,
            Some(match mode {
                "accept" => "received",
                "reject" | "busy" => "rejected",
                "expiry" => "expired",
                "decline" => "declined",
                _ => "interrupted",
            }),
            "{mode} {:?}",
            board.turns
        );
        assert_eq!(board.dispatches, if mode == "accept" { 3 } else { 2 });
        assert_eq!(board.exchanges.len(), usize::from(mode == "accept"));
        if mode == "accept" {
            assert_eq!(
                board.turns[0].as_ref().unwrap().output.as_deref(),
                Some("Used 960 px")
            );
        }
        assert_eq!(svc.list_turns("r").unwrap().len(), 1);
    }
}
