//! A20: real ingress, queue, evidence, approval and sign-off; only the stdio peer is synthetic.
use super::*;
use crate::core::{
    company::CompanyService,
    pihost::{PiHostConfig, PiHostManager},
};
use std::{sync::Arc, time::Duration};

const HOST: &str = r#"
import {createInterface} from 'node:readline';
const send=v=>console.log(JSON.stringify(v));let requests=0, reviews=0, work=0;
const sessions=new Map();
createInterface({input:process.stdin}).on('line',line=>{
 const {id,cmd,sessionId,model,usageScope,text,message,peerConsult,answer}=JSON.parse(line);
 const evt=payload=>send({event:'session_event',sessionId,payload});
 const reply=data=>send({id,ok:true,data});
 const done=text=>{evt({type:'message_end',message:{role:'assistant',content:[{type:'text',text}]}});evt({type:'agent_end',willRetry:false});evt({type:'agent_settled',aborted:false})};
 if(cmd==='shutdown')process.exit(0);
 if(usageScope)send({event:'company_usage',receipt:{scope:usageScope,seq:1,kind:'model',tokens:[42,10,0,4],usd:null,failed:false,miss:0,gap:0,changed:false}});
 if(cmd==='company_group_intake'){
   const input=JSON.parse(text);
   if(model!=='local/builtin-project-leader')process.exit(2);
   if(++requests===1)return reply({text:JSON.stringify({intent:'ask',lines:['Which width?']})});
   if(requests!==2||input.request!=='Offline report\n960 px'||input.previousQuestion!=='@Sam Which width?')process.exit(3);
   const nodes=['Outline','Sources','Parse','Layout','Examples','Export','Preview','Check text'].map((title,i)=>({title,owner:i===7?'lin':i%2?'xu':'chen',after:[[],[0],[1],[0],[2],[2],[3,4,5],[0,1,2,3,4,5,6]][i]}));
   return reply({text:JSON.stringify({intent:'main',lines:['Please check the assignments.'],delivery:'chen',criteria:'Explain wrapping at 960 px',nodes,independentReview:true,assistance:[{node:0,employee:'xu',reason:'Width?'},{node:1,employee:'lin',reason:'Not independent'}]})});
 }
 if(cmd==='company_plan_review'){
   const input=JSON.parse(text);const passed=++reviews===2;
   if(model!=='local/builtin-project-leader'||input.deliveries.length!==7||input.deliveries[3].output.includes('wrapped')!==passed)process.exit(4);
   return reply({text:JSON.stringify({candidate:input.candidate,passed,reason:passed?'Wrapping documented':'Missing narrow layout',...(passed?{}:{node:3})})});
 }
 if(cmd==='company_peer_reply'){
   if(model!=='local/xu'||JSON.parse(text).question!=='Width?')process.exit(5);
   return reply({text:JSON.stringify({answer:'960 px'})});
 }
 if(cmd==='spawn_session'){
   if(!['local/chen','local/xu'].includes(model)||sessions.has(sessionId))process.exit(6);
   sessions.set(sessionId,peerConsult);
 }
 reply({received:true});
 if(cmd==='prompt'){
   if(!sessions.has(sessionId)||++work>9)process.exit(7);
   if(sessions.get(sessionId)){
     evt({type:'tool_execution_start',toolName:'consult_peer',toolCallId:'one'});
     evt({type:'peer_question',call:'one',nonce:'50000000-0000-4000-8000-000000000001',question:'Width?'});return;
   }
   done(message.includes('Wrap long text')||message.includes('Missing narrow layout')?'wrapped at 960 px':'Candidate '+work);
 }
 if(cmd==='peer_answer'){
   if(answer!=='960 px')process.exit(8);
   evt({type:'tool_execution_end',toolCallId:'one',isError:false});done('Outline ready.\n\n| Layout | Width |\n| --- | ---: |\n| Narrow | 960 |');
 }
});"#;

async fn idle(svc: &CompanyService) {
    tokio::time::timeout(Duration::from_secs(10), async {
        loop {
            if svc.active_work().unwrap().is_empty() && !svc.room_busy("r").unwrap() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(15)).await;
        }
    })
    .await
    .expect("room did not drain");
}
async fn ask(svc: &Arc<CompanyService>, text: &str) -> Message {
    let room = svc.get_room("r").unwrap();
    let operation = uuid::Uuid::new_v4().to_string();
    let submit = || {
        svc.send_once(
            "r",
            text,
            None,
            None,
            Some(room.audience()),
            Some(operation.clone()),
        )
    };
    let first = submit().await.unwrap();
    assert_eq!(first.turn_ids, submit().await.unwrap().turn_ids);
    idle(svc).await;
    svc.list_messages("r", None, 100)
        .unwrap()
        .into_iter()
        .find(|m| {
            m.author_id.as_deref() == Some(LEADER_ID)
                && m.turn_id.as_ref().is_some_and(|id| first.turn_ids.contains(id))
        })
        .unwrap()
}

#[tokio::test]
async fn joint_report_from_clarification_to_rejected_and_revised_delivery() {
    let dir = tempfile::tempdir().unwrap();
    let script = dir.path().join("report.mjs");
    std::fs::write(&script, HOST).unwrap();
    let host = PiHostManager::new(PiHostConfig {
        host_script: script,
        node_exe: "node".into(),
        pi_sdk_path: String::new(),
        idle_timeout: Duration::from_secs(30),
        hr_config_path: None,
    });
    let s = fixture();
    s.ensure_leader().unwrap();
    for id in [LEADER_ID, "chen", "xu", "lin"] {
        let mut e = s.get_employee(id).unwrap().unwrap();
        e.model_chain = vec![format!("local/{id}")];
        s.upsert_employee(&e).unwrap();
    }
    let root = dir.path().join("project");
    std::fs::create_dir(&root).unwrap();
    let mut room = s.get_room("r").unwrap().unwrap();
    room.cwd = Some(root.to_str().unwrap().into());
    room.employee_ids.push("lin".into());
    s.update_room(&room).unwrap();
    s.conn
        .execute(
            "INSERT INTO room_teams(room,leader,address) VALUES('r',?1,'Sam')",
            [LEADER_ID],
        )
        .unwrap();
    let svc = CompanyService::new(
        s,
        dir.path().join("mem"),
        dir.path().join("ws"),
        Some(host.clone()),
        None,
        true,
    );
    assert_eq!(ask(&svc, "Offline report").await.body, "@Sam Which width?");
    let reply = ask(&svc, "960 px").await;
    assert_eq!(reply.address.as_deref(), Some("Sam"));
    assert!(reply.proposal.is_none(), "group dispatch no longer waits for a confirmation card");
    assert!(reply.body.contains("@chen") && reply.body.contains("@xu"), "BODY={}", reply.body);
    assert!(!reply.body.contains("@Sam") && !reply.body.contains("Please check"), "BODY={}", reply.body);
    assert_eq!(reply.body.split("\n\n").count(), 2, "dispatch is only one short line per assignee: {}", reply.body);
    let board = || svc.work_plans("r").unwrap().remove(0);
    let second = board();
    assert!(second.plan.independent_review);
    assert_eq!(second.plan.nodes.len(), 8);
    assert_eq!(second.plan.nodes.last().unwrap().owner, LEADER_ID);
    assert_eq!(second.plan.execution.rework_limit, 3);
    let id = second.plan.id.clone();
    assert_eq!(second.rev, 2);
    assert_eq!(second.review_passed, Some(true));
    assert_eq!(second.reworks, 1);
    assert_eq!(second.dispatches, 11);
    let messages_after = svc.list_messages("r", None, 100).unwrap();
    assert!(!messages_after.iter().any(|m| m.author_kind == AuthorKind::System && m.body.starts_with("v2 ·")));
    assert!(messages_after.iter().any(|m| m.body.contains("@Sam 任务完成，复核通过")));
    assert!(messages_after.iter().any(|m| m.body == "@xu 还需要改：Missing narrow layout"));
    assert!(
        messages_after
            .iter()
            .filter(|m| m.author_id.as_deref() == Some(LEADER_ID))
            .flat_map(|m| m.body.split("\n\n"))
            .all(|part| !part.contains('\n') && part.chars().count() <= 96),
        "leader chat must stay short"
    );
    assert_eq!(second.state, "accepted", "leader review pass auto-completes local work");
    assert_eq!(
        messages_after
            .iter()
            .filter(|m| m.author_kind == AuthorKind::Owner)
            .count(),
        2
    );
    let report = messages_after.last().unwrap();
    assert_eq!(report.author_id.as_deref(), Some(LEADER_ID));
    assert!(report.body.contains("任务完成，复核通过"));
    assert!(!report.body.contains("未验证实际环境"));
    assert!(report.body.matches('。').count() <= 1, "completion stays one short bubble");
    assert!(second
        .acceptance
        .as_ref()
        .is_some_and(|a| a.evidence.starts_with("Leader 复核通过")));
    let packet = second.delivery.unwrap();
    assert_eq!(packet["phase"], "accepted");
    let digest = packet["digest"].as_str().unwrap();
    let rejected = &packet["rejected"][0];
    assert_eq!(rejected["rev"], 1);
    assert_eq!(rejected["reason"], "Missing narrow layout");
    assert_eq!(rejected["node"], 3);
    assert_eq!(rejected["changed"], json!([3, 6, 7]));
    assert_eq!(rejected["correction"], "按复核意见返工：Missing narrow layout");
    // Reopen the accepted revision. Recovery preserves accepted evidence.
    let copy = dir.path().join("reopened.db");
    svc.lock()
        .conn
        .execute("VACUUM INTO ?1", [copy.to_str().unwrap()])
        .unwrap();
    let restored = CompanyStore::open(&copy).unwrap();
    restored.quarantine_interrupted().unwrap();
    let reopened = || restored.plans("r").unwrap().remove(0).delivery.unwrap();
    assert_eq!(reopened()["digest"], digest);
    assert_eq!(reopened()["phase"], "accepted");
    assert_eq!(reopened()["rejected"][0], *rejected);
    assert!(restored.dispatchable("r").unwrap().is_empty());
    restored
        .conn
        .execute("UPDATE rejected_revisions SET body='{}'", [])
        .unwrap();
    assert_eq!(reopened()["phase"], "invalid");
    restored
        .conn
        .execute("UPDATE room_teams SET generation=generation+1", [])
        .unwrap();
    assert_eq!(reopened()["rejected"], json!([]));
    let usage = svc.company_usage("r", Some(&id)).unwrap();
    assert_eq!(usage["missing"], 0);
    let total: u64 = usage["groups"]
        .as_array()
        .unwrap()
        .iter()
        .map(|g| g["reports"].as_u64().unwrap())
        .sum();
    assert_eq!(total, 11);
    assert_eq!(std::fs::read_dir(root).unwrap().count(), 0);
    host.shutdown().await;
}
