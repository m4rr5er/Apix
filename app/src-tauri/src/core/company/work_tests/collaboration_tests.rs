//! Real scheduler, DB and stdio transport. No SDK, external provider or user data.
use super::*;
use crate::core::{
    company::CompanyService,
    pihost::{PiHostConfig, PiHostManager},
};
use std::time::Duration;

#[tokio::test]
async fn real_pump_delivers_two_node_bound_consultations_before_each_settlement() {
    let dir = tempfile::tempdir().unwrap();
    let script = dir.path().join("peer.mjs");
    std::fs::write(&script,r#"
import {createInterface} from 'node:readline';
const send = obj=>console.log(JSON.stringify(obj));
const armed=new Set();let queries=0;
createInterface({input:process.stdin}).on('line',line=>{
 const {id,cmd,sessionId,peerConsult,model,text,answer,call,usageScope}=JSON.parse(line);
 if(cmd==='prompt'||cmd==='company_peer_reply'){
   const receipt={scope:usageScope,seq:1,kind:'model',failed:false,tokens:[5,4,1,2],usd:0.01,miss:0,gap:0,changed:false};
   send({event:'company_usage',receipt});send({event:'company_usage',receipt});
 }
 const evt=payload=>send({event:'session_event',sessionId,payload});
 if(cmd==='shutdown')process.exit(0);
 if(cmd==='company_peer_reply'){
   const q=JSON.parse(text);const expected=++queries===1?'xu':'chen';
   if(model!=='fixture/'+expected || q.name!==expected || q.question!=='Width?' || Object.keys(q).length!==3)process.exit(2);
   send({id,ok:true,data:{text:JSON.stringify({answer:'960 px'})}});return;
 }
 send({id,ok:true,data:{received:true}});
 if(cmd==='spawn_session' && peerConsult)armed.add(sessionId);
 if(cmd==='prompt'){
   if(!armed.has(sessionId))process.exit(3);
   evt({type:'tool_execution_start',toolName:'consult_peer',toolCallId:'one'});
   evt({type:'peer_question',call:'one',nonce:'50000000-0000-4000-8000-000000000001',question:'Width?'});
 }
 if(cmd==='peer_answer'){
   if(call!=='one'||answer!=='960 px')process.exit(4);
   evt({type:'tool_execution_end',toolCallId:call,isError:false});
   evt({type:'message_end',message:{role:'assistant',content:[{type:'text',text:'candidate '+queries}]}});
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
    let store = fixture();
    store.ensure_leader().unwrap();
    store
        .conn
        .execute(
            "INSERT INTO room_teams(room,leader) VALUES('r',?1)",
            [LEADER_ID],
        )
        .unwrap();
    for id in ["chen", "xu"] {
        let mut e = store.get_employee(id).unwrap().unwrap();
        e.model_chain = vec![format!("fixture/{id}")];
        store.upsert_employee(&e).unwrap();
    }
    let svc = CompanyService::new(
        store,
        dir.path().join("mem"),
        dir.path().join("ws"),
        Some(host.clone()),
        None,
        true,
    );
    let mut p = plan();
    p.execution=serde_json::from_value(json!({"consults":[{"node":0,"employee":"xu","model":"fixture/xu"},{"node":1,"employee":"chen","model":"fixture/chen"}],"dispatch_limit":4})).unwrap();
    svc.start_plan("r", p).unwrap();
    let result = tokio::time::timeout(Duration::from_secs(8), async {
        loop {
            let board = svc.work_plans("r").unwrap().remove(0);
            if board
                .turns
                .iter()
                .flatten()
                .any(|t| matches!(t.status, TurnStatus::Failed | TurnStatus::Blocked))
                || board.turns[1]
                    .as_ref()
                    .is_some_and(|t| t.status == TurnStatus::Done)
            {
                break board;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await;
    let _ = tokio::time::timeout(Duration::from_secs(2), host.shutdown()).await;
    let board = result.expect("consultation timed out");
    assert_eq!(board.dispatches, 4, "{:?}", board.turns);
    let report=svc.company_usage("r",Some(&board.plan.id)).unwrap();
    assert_eq!(report["missing"],0);
    let people=report["people"].as_array().unwrap();
    assert_eq!(people.len(),2);
    for person in people {assert_eq!(person["tokens"],24);}
    let rows=report["groups"].as_array().unwrap();
    assert_eq!(rows.len(),2);
    assert_eq!(rows[0]["kind"],"peer");
    assert_eq!(rows[1]["kind"],"work");
    for row in rows { assert_eq!(row["reports"],2); assert_eq!(row["read"],8); }
    assert_eq!(
        board.turns[1].as_ref().unwrap().output.as_deref(),
        Some("candidate 2")
    );
    assert_eq!(
        board
            .exchanges
            .iter()
            .filter(|x| x.phase == "received")
            .count(),
        2
    );
    assert_eq!(
        board
            .exchanges
            .iter()
            .filter(|x| x.kind == "transfer")
            .count(),
        1
    );
    let messages = svc.list_messages("r", None, 20).unwrap();
    let bodies: Vec<_> = messages
        .iter()
        .filter(|m| m.author_kind == AuthorKind::Employee)
        .map(|m| m.body.as_str())
        .collect();
    assert_eq!(
        bodies,
        [
            "@xu Width?",
            "@chen 960 px",
            "candidate 1",
            "@chen Width?",
            "@xu 960 px",
            "candidate 2"
        ]
    );
    assert_eq!(svc.list_turns("r").unwrap().len(), 2);
}
