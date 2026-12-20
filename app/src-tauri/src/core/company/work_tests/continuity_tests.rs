//! Exercise native dispatch, real checkpoint persistence and the stdio boundary.
use super::*;
use crate::core::{
    company::CompanyService,
    pihost::{PiHostConfig, PiHostManager},
};
use std::time::Duration;

#[tokio::test]
async fn pump_seals_receipts_before_one_resume_and_publishes_only_the_final_result() {
    let dir = tempfile::tempdir().unwrap();
    let script = dir.path().join("loop.mjs");
    std::fs::write(&script,r#"
import {createInterface} from 'node:readline';
const send=obj=>console.log(JSON.stringify(obj));let phase=0,first;
createInterface({input:process.stdin}).on('line',line=>{
 const {id,cmd,sessionId,message,usageScope,call}=JSON.parse(line);
 const evt=payload=>send({event:'session_event',sessionId,payload});
 const record=(scope,kind,seq)=>send({event:'company_usage',receipt:{scope,kind,seq,failed:false,miss:0,gap:0,changed:false,tokens:[101,1,0,4],usd:null}});
 const say=text=>evt({type:'message_end',message:{role:'assistant',content:[{type:'text',text}]}});
 if(cmd==='shutdown')process.exit(0);
 if(cmd==='prompt'){
   if(phase++!==0||!usageScope)process.exit(2);first=usageScope;
   send({id,ok:true,data:{accepted:true}});record(first,'model',1);say('intermediate');
   for(const [toolName,toolCallId] of [['read','alpha'],['work_handoff','beta']]){
     evt({type:'tool_execution_start',toolName,toolCallId,args:{path:'never_forward_raw'}});
     evt({type:'tool_execution_end',toolName,toolCallId,isError:false});
   }
   evt({type:'agent_end',willRetry:false});evt({type:'agent_settled',aborted:false,workRequest:{call:'beta',progress:'outline ready',next:'finish'}});return;
 }
 if(cmd==='work_compact'){
   if(phase++!==1||call!=='beta')process.exit(3);
   evt({type:'compaction_start'});record(first,'compact',2);evt({type:'compaction_end',result:{summary:'outline'},aborted:false});
   send({id,ok:true,data:{ready:true,call}});return;
 }
 if(cmd==='work_resume'){
   if(phase++!==2||!usageScope||first===usageScope||call!=='beta'||message.includes('never_forward_raw'))process.exit(4);
   for (const word of ['read','outline ready','finish','960 px','completedToolReceipts']) if(!message.includes(word))process.exit(5);
   send({id,ok:true,data:{accepted:true}});record(usageScope,'model',3);say('final candidate');
   evt({type:'agent_end',willRetry:false});evt({type:'agent_settled',aborted:false});return;
 }
 send({id,ok:true,data:{}});
});"#).unwrap();
    let host = PiHostManager::new(PiHostConfig {
        host_script: script,
        node_exe: "node".into(),
        pi_sdk_path: String::new(),
        idle_timeout: Duration::from_secs(30),
        hr_config_path: None,
    });
    let svc = CompanyService::new(
        fixture(),
        dir.path().join("mem"),
        dir.path().join("ws"),
        Some(host.clone()),
        None,
        true,
    );
    let mut p = plan();
    p.nodes.truncate(1);
    p.allow_continuation = true;
    svc.start_plan("r", p).unwrap();
    let result = tokio::time::timeout(Duration::from_secs(7), async {
        loop {
            let board = svc.work_plans("r").unwrap().remove(0);
            if board.turns[0]
                .as_ref()
                .is_some_and(|t| !matches!(t.status, TurnStatus::Running | TurnStatus::Queued))
            {
                break board;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await;
    let _ = tokio::time::timeout(Duration::from_secs(2), host.shutdown()).await;
    let board = result.unwrap();
    let turn = board.turns[0].as_ref().unwrap();
    assert_eq!(turn.status, TurnStatus::Done, "{:?}", turn.error);
    assert_eq!(turn.tool_count, 2);
    assert_eq!(board.dispatches, 3);
    let messages = svc.list_messages("r", None, 10).unwrap();
    let replies: Vec<_> = messages
        .iter()
        .filter(|m| m.author_kind == AuthorKind::Employee)
        .map(|m| m.body.as_str())
        .collect();
    assert_eq!(replies, ["@Lead Done"]);
    assert_eq!(turn.output.as_deref(), Some("final candidate"));
    let usage = svc.company_usage("r", Some(&board.plan.id)).unwrap();
    assert_eq!(usage["missing"], 0);
    let kinds: Vec<_> = usage["groups"]
        .as_array()
        .unwrap()
        .iter()
        .map(|g| g["kind"].as_str().unwrap())
        .collect();
    assert_eq!(kinds, ["compact", "resume", "work"]);
    assert_eq!(usage["people"][0]["tokens"], 318);
}
