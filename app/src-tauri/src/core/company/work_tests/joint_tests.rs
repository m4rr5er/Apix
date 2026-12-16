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
   if(requests!==2||input.request!=='Offline report\n960 px'||input.previousQuestion!=='Which width?')process.exit(3);
   const nodes=['Outline','Sources','Parse','Layout','Examples','Export','Preview','Check text'].map((title,i)=>({title,owner:i===7?'lin':i%2?'xu':'chen',after:[[],[0],[1],[0],[2],[2],[3,4,5],[0,1,2,3,4,5,6]][i]}));
   return reply({text:JSON.stringify({intent:'main',lines:['Please check the assignments.'],delivery:'chen',criteria:'Explain wrapping at 960 px',nodes,independentReview:true,assistance:[{node:0,employee:'xu',reason:'Width?'},{node:1,employee:'lin',reason:'Not independent'}]})});
 }
 if(cmd==='company_plan_review'){
   const input=JSON.parse(text);const passed=++reviews===2;
   if(model!=='local/lin'||input.deliveries.length!==7||input.deliveries[3].output.includes('wrapped')!==passed)process.exit(4);
   return reply({text:JSON.stringify({candidate:input.candidate,passed,reason:passed?'Wrapping documented':'Missing narrow layout'})});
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
   done(message.includes('Wrap long text')?'wrapped at 960 px':'Candidate '+work);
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
    let reply = svc.list_messages("r", None, 1).unwrap().pop().unwrap();
    assert_eq!(
        reply.author_id.as_deref(),
        Some(LEADER_ID),
        "{}",
        reply.body
    );
    reply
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
    assert_eq!(ask(&svc, "Offline report").await.body, "Which width?");
    let reply = ask(&svc, "960 px").await;
    assert_eq!(reply.address.as_deref(), Some("Sam"));
    let card = reply.proposal.expect("expected group proposal");
    assert!(svc.work_plans("r").unwrap().is_empty());
    let mut p: Plan = serde_json::from_value(card["plan"].clone()).unwrap();
    assert!(p.independent_review);
    assert_eq!(p.nodes.len(), 8);
    assert_eq!(card["assistance"].as_array().unwrap().len(), 1);
    assert!(p.execution.consults.is_empty());
    assert_eq!(p.execution.rework_limit, 0);
    let token = card["scope"].as_str().unwrap();
    let id = p.id.clone();
    p.execution=serde_json::from_value(json!({"consults":[{"node":0,"employee":"xu","model":"local/xu"}],"dispatch_limit":12,"rework_limit":1})).unwrap();
    let mut downgrade: Plan = serde_json::from_value(card["plan"].clone()).unwrap();
    downgrade.independent_review = false;
    assert!(svc.start_reviewed("r", downgrade, token).is_err());
    svc.start_reviewed("r", p, token).unwrap();
    assert!(svc
        .start_reviewed(
            "r",
            serde_json::from_value(card["plan"].clone()).unwrap(),
            token
        )
        .is_err());
    idle(&svc).await;
    let board = || svc.work_plans("r").unwrap().remove(0);
    let first = board();
    assert_eq!(first.review_passed, Some(false), "{:?}", first.turns);
    assert_eq!(first.dispatches, 9);
    assert!(first.delivery.is_none());
    assert!(first.exchanges.iter().any(|e| e.kind == "consult"));
    assert!(svc.submit_delivery("r", &id, 1, "stale").is_err());
    let layout = &first.turns[3].as_ref().unwrap().id;
    svc.rework_step("r", &id, 1, 3, layout, "Wrap long text")
        .unwrap();
    idle(&svc).await;
    let second = board();
    assert_eq!(second.rev, 2);
    assert_eq!(second.review_passed, Some(true));
    assert_eq!(second.dispatches, 12);
    assert_eq!(second.reworks, 1);
    for (i, t) in second.turns.iter().enumerate() {
        assert_eq!(
            t.as_ref().unwrap().id != first.turns[i].as_ref().unwrap().id,
            [3, 6, 7].contains(&i)
        );
    }
    let packet = second.delivery.unwrap();
    assert_eq!(packet["phase"], "ready");
    let digest = packet["digest"].as_str().unwrap();
    let rejected = &packet["rejected"][0];
    assert_eq!(rejected["rev"], 1);
    assert_eq!(rejected["reason"], "Missing narrow layout");
    assert_eq!(rejected["node"], 3);
    assert_eq!(rejected["changed"], json!([3, 6, 7]));
    assert_eq!(rejected["correction"], "Wrap long text");
    let sign = |rev| svc.accept_plan("r", &id, rev, "Reviewed offline text", Some(digest));
    assert!(sign(2).is_err());
    let count = svc.list_messages("r", None, 100).unwrap().len();
    for _ in 0..2 {
        svc.submit_delivery("r", &id, 2, digest).unwrap();
    }
    let messages = svc.list_messages("r", None, 100).unwrap();
    assert_eq!(messages.len(), count + 1);
    assert_eq!(
        messages
            .iter()
            .filter(|m| m.author_kind == AuthorKind::Owner)
            .count(),
        2
    );
    assert_eq!(
        messages
            .iter()
            .filter(|m| m.body.contains("| Narrow | 960 |"))
            .count(),
        1
    );
    let report = messages.last().unwrap();
    assert_eq!(report.author_id.as_deref(), Some(LEADER_ID));
    assert!(report.body.contains("未验证实际环境"));
    assert!(!report.body.contains('\n'));
    assert_eq!(report.body.matches('。').count(), 1, "delivery summary must stay one conversational bubble");
    // A restart between submission and sign-off must not grant or replay approval.
    let pending = dir.path().join("pending.db");
    svc.lock()
        .conn
        .execute("VACUUM INTO ?1", [pending.to_str().unwrap()])
        .unwrap();
    {
        let store = CompanyStore::open(&pending).unwrap();
        store.quarantine_interrupted().unwrap();
        let offline = CompanyService::new(
            store,
            dir.path().join("mem"),
            dir.path().join("ws"),
            None,
            None,
            true,
        );
        let before = offline.work_plans("r").unwrap().remove(0);
        assert_eq!(before.state, "active");
        assert!(before.acceptance.is_none());
        let submitted = before.delivery.unwrap();
        assert_eq!(submitted["phase"], "submitted");
        assert_eq!(submitted["digest"], digest);
        let usage = offline.company_usage("r", Some(&id)).unwrap();
        for (rev, proof, hash) in [(1, "old", digest), (2, "wrong", "stale"), (2, "  ", digest)] {
            assert!(offline
                .accept_plan("r", &id, rev, proof, Some(hash))
                .is_err());
        }
        offline.submit_delivery("r", &id, 2, digest).unwrap();
        assert_eq!(
            offline.list_messages("r", None, 100).unwrap().len(),
            messages.len()
        );
        assert!(offline.work_plans("r").unwrap()[0].acceptance.is_none());
        offline
            .accept_plan("r", &id, 2, "Checked after restart", Some(digest))
            .unwrap();
        assert_eq!(offline.company_usage("r", Some(&id)).unwrap(), usage);
    }
    let signed = CompanyStore::open(&pending).unwrap();
    signed.quarantine_interrupted().unwrap();
    let after = signed.plans("r").unwrap().remove(0);
    assert_eq!(after.acceptance.unwrap().evidence, "Checked after restart");
    let signed_packet = after.delivery.unwrap();
    assert_eq!(signed_packet["phase"], "accepted");
    assert_eq!(signed_packet["digest"], digest);
    assert_eq!(signed_packet["rejected"][0], *rejected);
    assert!(signed.dispatchable("r").unwrap().is_empty());
    assert!(sign(1).is_err());
    sign(2).unwrap();
    assert!(sign(2).is_err());
    assert_eq!(board().state, "accepted");
    assert_eq!(board().delivery.unwrap()["rejected"][0], *rejected);
    // Reopen the accepted revision. Recovery cannot reissue the rejected one.
    let copy = dir.path().join("reopened.db");
    svc.lock()
        .conn
        .execute("VACUUM INTO ?1", [copy.to_str().unwrap()])
        .unwrap();
    let restored = CompanyStore::open(&copy).unwrap();
    restored.quarantine_interrupted().unwrap();
    let reopened = || restored.plans("r").unwrap().remove(0).delivery.unwrap();
    assert_eq!(reopened()["digest"], digest);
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
    assert_eq!(total, 12);
    assert_eq!(std::fs::read_dir(root).unwrap().count(), 0);
    host.shutdown().await;
}
