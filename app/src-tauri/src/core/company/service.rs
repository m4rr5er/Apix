//! core/company/service — 运行时编排：房间 / 回合队列 / pi 执行 / 接力 / 记忆。
//!
//! 锁纪律：**绝不跨 await 持有 store 锁**——每段读写各自 short-lived，
//! 否则一个慢模型会把整个通讯层卡死。

use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::json;
use tauri::{AppHandle, Emitter};
use tokio::sync::broadcast::error::RecvError;

use super::context::{compose_turn_context, ContextInput, RECENT_LIMIT};
use super::memory::MemoryStore;
use super::mentions::parse_mentions;
use super::recipients::Recipient;
use super::scheduler::{available_slots, decide_handoff, pick_next, HandoffDecision, QueuedTurn, DEFAULT_GLOBAL_PARALLEL, DEFAULT_PARALLEL};
use super::store::{now_ms, CompanyStore};
use super::types::*;
use crate::core::pihost::{PiHostEvent, PiHostManager};

/// 单回合硬超时：员工卡死不能把队列拖住。
const TURN_TIMEOUT: Duration = Duration::from_secs(15 * 60);
/// 公司会话空闲多久回收（pi 每会话一进程，常驻内存是第一大开销）。
const IDLE_SESSION_TTL: Duration = Duration::from_secs(30 * 60);

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateRoomInput {
    pub leader_id: Option<String>,
    pub address: Option<String>,
    pub kind: RoomKind,
    pub title: String,
    pub employee_ids: Vec<String>,
    pub project_id: Option<String>,
    pub cwd: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct RoomPatch {
    pub title: Option<String>,
    pub expected_title: Option<String>,
    pub employee_ids: Option<Vec<String>>,
    pub duty_employee_id: Option<String>,
    pub reply_mode: Option<ReplyMode>,
    pub relay_depth_limit: Option<u32>,
    pub parallel_limit: Option<u32>,
    pub cwd: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct SendOutcome {
    pub message: Message,
    pub turn_ids: Vec<String>,
}

mod dispatch;
mod peers;
mod help;
mod recovery;

struct RunningTurn {
    directory: PathBuf,
    session_id: String,
    employee_id: String,
    room_id: String,
}

pub struct CompanyService {
    store: Mutex<CompanyStore>,
    pub(super) group_folder: Mutex<Option<super::group_folder::Grant>>,
    memory: MemoryStore,
    host: Option<Arc<PiHostManager>>,
    app: Option<AppHandle>,
    boundary: bool,
    global_cap: u32,
    help_changed: tokio::sync::Notify,
    pub(super) exiting: std::sync::atomic::AtomicBool,
    /// 房间工作目录的根（`<userData>/company/workspaces`）
    pub(super) workspace_root: PathBuf,
    /// 正在跑的回合：turn_id → 句柄
    running: Mutex<HashMap<String, RunningTurn>>,
    /// 已经 spawn 过、仍存活的 pi 会话（host 对重复 spawn 直接报错，
    /// 所以第二回合起只 prompt 不再 spawn——顺带保住上下文缓存）
    sessions: Mutex<HashMap<String,(PathBuf,String)>>,
    /// Last use is tracked separately from the durable attempt record.
    session_used: Mutex<HashMap<String, std::time::Instant>>,
}

impl CompanyService {
    /// Seed both protected identities atomically without overwriting user preferences.
    pub fn ensure_core_staff(&self) -> Result<(), String> {
        let store = self.lock();
        let tx = store.conn.unchecked_transaction().map_err(|e| e.to_string())?;
        store.ensure_leader()?;
        Self::ensure_hr(&store)?;
        tx.commit().map_err(|e| e.to_string())
    }

    fn ensure_hr(store: &CompanyStore) -> Result<(), String> {
        match store.get_employee(super::types::HR_EMPLOYEE_ID)? {
            Some(mut existing) => {
                if existing.staff_kind!=StaffKind::Hr || !existing.builtin {return Err("Reserved HR ID conflict".into())}
                if !existing.system_prompt.trim().is_empty() && existing.avatar.is_some(){ return Ok(()) }
                if existing.system_prompt.trim().is_empty() {
                    existing.system_prompt = super::types::HR_SYSTEM_PROMPT.to_string();
                }
                // 老库里的 HR 没有头像 → 补一个稳定 seed 的（幂等：有头像就不动）
                if existing.avatar.is_none() {
                    existing.avatar = Some(AgentAvatar {
                        style: "personas".to_string(),
                        seed: "apix-hr".to_string(),
                        options: serde_json::json!({ "backgroundColor": ["d1d4f9"] }),
                    });
                }
                existing.updated_at = super::store::now_ms();
                store.upsert_employee(&existing)
            }
            None => {
                let now = super::store::now_ms();
                let hr = Employee {
                    staff_kind: StaffKind::Hr,
                    id: super::types::HR_EMPLOYEE_ID.to_string(),
                    name: "HR · 招聘助手".to_string(),
                    role: "招聘 · 岗位拟定".to_string(),
                    purpose: "把老板的一句话变成一份岗位说明，并把人招进来。".to_string(),
                    model_chain: Vec::new(),
                    avatar: Some(AgentAvatar {
                        style: "personas".to_string(),
                        seed: "apix-hr".to_string(),
                        options: serde_json::json!({ "backgroundColor": ["d1d4f9"] }),
                    }),
                    status: Default::default(),
                    task: String::new(),
                    system_prompt: super::types::HR_SYSTEM_PROMPT.to_string(),
                    skills: vec!["apix-skill-author".to_string(), "apix-context-handoff".to_string()],
                    builtin: true,
                    created_at: now,
                    updated_at: now,
                };
                store.upsert_employee(&hr)
            }
        }
    }

    /// 现有员工挂过的技能去重 —— HR 拟候选人时优先复用这些标签，
    /// 免得同一件事出现「TLS 指纹 / TLS指纹 / tls」三种写法。
    pub fn skill_catalog(&self) -> Vec<String> {
        let mut out: Vec<String> = Vec::new();
        if let Ok(store) = self.store.lock() {
            if let Ok(list) = store.list_employees() {
                for e in list {
                    for s in e.skills {
                        if !s.is_empty() && !out.contains(&s) {
                            out.push(s);
                        }
                    }
                }
            }
        }
        out
    }

    pub fn new(
        store: CompanyStore,
        memory_root: PathBuf,
        workspace_root: PathBuf,
        host: Option<Arc<PiHostManager>>,
        app: Option<AppHandle>,
        boundary: bool,
    ) -> Arc<Self> {
        let service = Arc::new(Self {
            workspace_root,
            store: Mutex::new(store),
            group_folder: Mutex::new(None),
            memory: MemoryStore::new(memory_root),
            host,
            app,
            boundary,
            global_cap: DEFAULT_GLOBAL_PARALLEL,
            help_changed: tokio::sync::Notify::new(),
            exiting: std::sync::atomic::AtomicBool::new(false),
            running: Mutex::new(HashMap::new()),
            sessions: Mutex::new(HashMap::new()),
            session_used: Mutex::new(HashMap::new()),
        });
        if let Some(host) = &service.host { service.observe_usage(host); }
        service
    }

    pub(super) fn lock(&self) -> std::sync::MutexGuard<'_, CompanyStore> {
        self.store.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// 空闲会话回收：每 5 分钟扫一次，超过 `IDLE_SESSION_TTL` 的销毁重建。
    /// 不回收的代价是「每个 (房间×员工) 一个常驻 pi 进程」，员工多了会明显吃内存。
    pub fn start_idle_reaper(self: &Arc<Self>) {
        let me = self.clone();
        tokio::spawn(async move {
            let mut tick = tokio::time::interval(Duration::from_secs(300));
            tick.tick().await;
            loop {
                tick.tick().await;
                let Some(host) = me.host.clone() else { continue };
                let stale: Vec<String> = {
                    let used = match me.session_used.lock() {
                        Ok(u) => u,
                        Err(_) => continue,
                    };
                    let busy: HashSet<String> = me
                        .running
                        .lock()
                        .map(|r| r.values().map(|v| v.session_id.clone()).collect())
                        .unwrap_or_default();
                    used.iter()
                        .filter(|(sid, at)| at.elapsed() > IDLE_SESSION_TTL && !busy.contains(*sid))
                        .map(|(sid, _)| sid.clone())
                        .collect()
                };
                for sid in stale {
                    let _ = host.destroy_session(&sid).await;
                    me.sessions.lock().map(|mut s| {
                        s.remove(&sid);
                    }).ok();
                    me.session_used.lock().map(|mut u| {
                        u.remove(&sid);
                    }).ok();
                }
            }
        });
    }

    pub(super) fn usage_changed(&self, room: &str) {
        if let Some(app) = &self.app { let _ = app.emit("company://usage", room); }
    }

    pub(super) fn emit(&self, payload: serde_json::Value) {
        if !matches!(payload["kind"].as_str(),Some("turn-tool" | "turn-text")) {
            self.help_changed.notify_waiters();
        }
        if let Some(app) = &self.app {
            let _ = app.emit("company://changed", payload);
        }
    }

    // ---------------- 员工 ----------------

    pub fn assign_skill(&self, id:&str,name:&str,selected:&[String])->Result<(),String>{
        self.lock().assign_skill(id,name,selected)?;
        self.emit(json!({"kind":"employees"}));
        Ok(())
    }

    pub fn list_employees(&self) -> Result<Vec<Employee>, String> {
        self.lock().list_employees()
    }

    /// Modify only fields owned by the inspector while holding the same lock as turn updates.
    pub fn patch_profile(&self, id: &str, patch: ProfilePatch) -> Result<Employee, String> {
        let store = self.lock();
        let mut e = store.get_employee(id)?.ok_or("employee not found")?;
        patch.apply(&mut e)?;
        e.updated_at = now_ms();
        store.upsert_employee(&e)?;
        drop(store);
        self.emit(json!({ "kind": "employees", "employeeId": id }));
        Ok(e)
    }

    pub fn upsert_employee(&self, mut e: Employee) -> Result<Employee, String> {
        let store=self.lock();
        if !e.executor() || store.get_employee(&e.id)?.is_some_and(|old| !old.executor())
            || store.conn.query_row("SELECT EXISTS(SELECT 1 FROM leader_cards WHERE employee=?1)",[&e.id],|r|r.get::<_,bool>(0)).map_err(|e|e.to_string())? {
            return Err("Protected employee identity".into());
        }
        if e.id.trim().is_empty() {
            e.id = uuid::Uuid::new_v4().to_string();
        }
        e.updated_at = now_ms();
        if e.created_at == 0 {
            e.created_at = e.updated_at;
        }
        // 记忆目录就位（空目录即「还没有记忆」）
        let _ = self.memory.snapshot(&e.id);
        store.upsert_employee(&e)?;
        drop(store);
        self.emit(json!({ "kind": "employees" }));
        Ok(e)
    }

    pub fn delete_employee(&self, id: &str) -> Result<(), String> {
        self.lock().delete_employee(id)?;
        self.emit(json!({ "kind": "employees", "employeeId": id }));
        Ok(())
    }

    pub fn set_avatar(&self, employee_id: &str, avatar: AgentAvatar) -> Result<Employee, String> {
        let e = self.lock().set_avatar(employee_id, &avatar)?;
        self.emit(json!({ "kind": "employees", "employeeId": employee_id }));
        Ok(e)
    }

    // ---------------- 房间 ----------------

    pub fn room_cover(&self, id: &str, version: &str) -> Result<Option<Vec<u8>>, String> {
        self.lock().room_cover(id, version)
    }

    pub fn set_room_cover(&self, id: &str, png: Option<Vec<u8>>) -> Result<Option<String>, String> {
        let version = self.lock().set_room_cover(id, png)?;
        self.emit(json!({ "kind": "rooms", "roomId": id }));
        Ok(version)
    }

    pub fn list_rooms(&self, include_archived: bool) -> Result<Vec<Room>, String> {
        self.lock().list_rooms(include_archived)
    }

    pub fn get_room(&self, id: &str) -> Result<Room, String> {
        self.lock().get_room(id)?.ok_or_else(|| format!("room not found: {id}"))
    }

    pub fn create_room(&self, input: CreateRoomInput) -> Result<Room, String> {
        self.create_room_with_id(input, uuid::Uuid::new_v4(),false)
    }
    pub(super) fn create_room_with_id(&self,input:CreateRoomInput,uuid:uuid::Uuid,tree:bool)->Result<Room,String>{
        let team=self.lock().team_for(&input)?;
        if input.kind == RoomKind::Dm && (input.employee_ids.len()!=1 || self.lock().get_employee(&input.employee_ids[0])?.is_none()) {return Err("Invalid DM participant".into())}
        if input.employee_ids.is_empty() {
            return Err("至少选择一名员工".into());
        }
        let now = now_ms();
        let id = uuid.to_string();
        // 没指定工作区就落到自己的目录并**持久化**——员工在这里干活，
        // 前端「文件」tab 也要能列出来，不能只在跑回合时临时算一个路径。
        let cwd = match input.cwd.filter(|c| !c.trim().is_empty()) {
            Some(c) => Some(c),
            None => {
                let dir = self.workspace_root.join(&id);
                let _ = std::fs::create_dir_all(&dir);
                Some(dir.to_string_lossy().to_string())
            }
        };
        let room = Room {
            team,
            id,
            cover_version: None,
            kind: input.kind.clone(),
            title: if input.title.trim().is_empty() { "新建群聊".into() } else { input.title.trim().to_string() },
            project_id: input.project_id,
            cwd,
            duty_employee_id: None,
            employee_ids: input.employee_ids,
            reply_mode: ReplyMode::Mentions,
            relay_depth_limit: 3,
            parallel_limit: DEFAULT_PARALLEL,
            digest: None,
            digest_upto_seq: 0,
            last_message_at: None,
            last_preview: None,
            archived: false,
            unread: 0,
            created_at: now,
            updated_at: now,
        };
        let store=self.lock();
        let tx=store.conn.unchecked_transaction().map_err(|e|e.to_string())?;
        store.insert_room(&room)?;
        if let Some(team)=&room.team {store.bind_team(&room,team)?;}
        if tree && tx.execute("UPDATE work_trees SET state='ready' WHERE room_id=?1 AND state='preparing'",[&room.id]).map_err(|e|e.to_string())?!=1{return Err("Missing checkout receipt".into())}
        tx.commit().map_err(|e|e.to_string())?;
        drop(store);
        self.emit(json!({ "kind": "rooms", "roomId": room.id }));
        Ok(room)
    }

    pub fn update_room(&self, room_id: &str, patch: RoomPatch) -> Result<Room, String> {
        let store = self.lock();
        let mut room = store.get_room(room_id)?.ok_or("Missing room")?;
        if let Some(t) = patch.title {
            if patch.expected_title.as_ref().is_some_and(|previous| previous != &room.title) {
                return Err("群聊名称已改变，请重新打开后编辑".into());
            }
            room.title = super::group_folder::title(&t)?;
        }
        if let Some(ids) = patch.employee_ids {
            if room.kind==RoomKind::Dm && ids!=room.employee_ids {return Err("Cannot replace DM participant".into())}
            if room.kind==RoomKind::Group {
                store.check_members(&ids)?;
                if room.team.is_some() {store.check_staff(&ids)?;}
                else if ids!=room.employee_ids {return Err("请先核对群聊负责人".into())}
            }
            if !ids.is_empty() {
                room.employee_ids = ids;
            }
        }
        if patch.duty_employee_id.is_some() || patch.reply_mode.is_some(){ return Err("Legacy reply preferences are read-only".into()) }
        if let Some(v) = patch.relay_depth_limit {
            room.relay_depth_limit = super::scheduler::clamp_depth_limit(v);
        }
        if let Some(v) = patch.parallel_limit {
            room.parallel_limit = super::scheduler::clamp_parallel(v);
        }
        if let Some(c) = patch.cwd {
            if room.team.is_some() && room.cwd.as_deref()!=Some(&c) { return Err("A group workspace cannot be redirected".into()) }
            if self.room_busy(room_id)? || store.has_unresolved_directory(room_id)? || !store.active_turns(room_id)?.is_empty() {
                return Err("Wait for queued and active work before moving this room".into());
            }
            if store.conn.query_row("SELECT EXISTS(SELECT 1 FROM work_trees WHERE room_id=?1)",[room_id],|r|r.get::<_,bool>(0)).map_err(|e|e.to_string())?{return Err("Managed worktree cannot be redirected".into())}
            room.cwd = if c.is_empty() { None } else { Some(c) };
        }
        store.update_room(&room)?;
        drop(store);
        self.emit(json!({ "kind": "rooms", "roomId": room.id }));
        Ok(room)
    }

    pub fn archive_room(&self, room_id: &str, archived: bool) -> Result<(), String> {
        self.lock().set_room_archived(room_id, archived)?;
        self.emit(json!({ "kind": "rooms", "roomId": room_id }));
        Ok(())
    }

    /// 读回执：**不广播**。广播会让监听方重新 load → 再 markRead → 事件风暴。
    pub fn mark_read(&self, room_id: &str) -> Result<(), String> {
        self.lock().mark_room_read(room_id)
    }

    pub fn search_messages(&self, query: &str, limit: i64) -> Result<Vec<MessageSearchHit>, String> {
        self.lock().search_messages(query, limit)
    }

    pub fn list_messages(&self, room_id: &str, before_seq: Option<i64>, limit: i64) -> Result<Vec<Message>, String> {
        let store=self.lock();
        let mut rows=store.list_messages(room_id, before_seq, limit)?;
        for m in &mut rows {
            if m.author_kind==AuthorKind::Employee {m.proposal=store.intake_card(room_id,&m.id)?;}
            if m.author_id.as_deref()==Some(LEADER_ID){m.leader_card=store.card(room_id,&m.id).ok();}
        }
        Ok(rows)
    }

    pub fn list_turns_by_employee(&self, employee_id: &str) -> Result<Vec<Turn>, String> {
        self.lock().list_turns_by_employee(employee_id, 20)
    }

    pub fn list_turns(&self, room_id: &str) -> Result<Vec<Turn>, String> {
        let store=self.lock();
        let mut list=store.list_turns_by_room(room_id,60)?;
        let recent:HashSet<_>=list.iter().map(|t|t.id.clone()).collect();
        list.extend(store.active_turns(room_id)?.into_iter().filter(|t|!recent.contains(&t.id)));
        list.sort_by_key(|t|t.created_at); Ok(list)
    }

    // ---------------- 记忆 ----------------

    /// 一次拿全部员工的记忆条数：原先公司页为每位员工单独 `memory()`（N 个 IPC + N 次读盘），
    /// 而且每次数据变更都会重来一遍。索引表就是为这个存在的。
    pub fn pending_memories(&self) -> Result<Vec<PendingMemory>, String> {
        self.lock().pending_for(None)
    }

    pub fn memory_counts(&self) -> Result<Vec<(String, u32)>, String> {
        self.lock().memory_counts()
    }

    pub fn memory_snapshot(&self, employee_id: &str) -> Result<MemorySnapshot, String> {
        let mut snap = self.memory.snapshot(employee_id);
        snap.pending = self.lock().list_pending(employee_id)?;
        Ok(snap)
    }

    pub fn memory_write(&self, employee_id: &str, text: &str) -> Result<MemorySnapshot, String> {
        self.memory.apply(employee_id, text, false)?;
        let _ = self.refresh_memory_index(employee_id);
        self.emit(json!({ "kind": "memory", "employeeId": employee_id }));
        self.memory_snapshot(employee_id)
    }

    pub fn archive_facts(&self, id: &str, change: Option<(String, bool)>) -> Result<Vec<String>, String> {
        let store = self.lock();
        if !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') || store.get_employee(id)?.is_none() {
            return Err("invalid employee".into());
        }
        if let Some((fact, restore)) = change {
            self.memory.move_fact(id, &fact, restore)?;
            let snap = self.memory.snapshot(id);
            store.set_memory_index(id, snap.facts.len() as u32, snap.topics.len() as u32)?;
            self.emit(json!({ "kind": "memory", "employeeId": id }));
        }
        self.memory.archive_facts(id)
    }

    pub fn memory_delete(&self, employee_id: &str, index: usize) -> Result<MemorySnapshot, String> {
        self.memory.forget(employee_id, index)?;
        let _ = self.refresh_memory_index(employee_id);
        self.emit(json!({ "kind": "memory", "employeeId": employee_id }));
        self.memory_snapshot(employee_id)
    }

    /// 让 memory_index 与磁盘一致（写/删后调用；启动时也补齐一次）。
    fn refresh_memory_index(&self, employee_id: &str) -> Result<(), String> {
        let snap = self.memory.snapshot(employee_id);
        self.lock().set_memory_index(employee_id, snap.facts.len() as u32, snap.topics.len() as u32)
    }

    /// 给「建库早于 cwd 持久化」的老房间补上工作目录——否则抽屉「文件」页无从列起。
    /// 幂等：只补 cwd 为空的房间，已绑工作区的绝不动。
    pub fn backfill_room_cwd(&self) {
        let rooms = match self.list_rooms(true) {
            Ok(r) => r,
            Err(_) => return,
        };
        for mut room in rooms {
            if room.cwd.as_deref().map(|c| !c.trim().is_empty()).unwrap_or(false) {
                continue;
            }
            let dir = self.workspace_root.join(&room.id);
            if std::fs::create_dir_all(&dir).is_err() {
                continue;
            }
            room.cwd = Some(dir.to_string_lossy().to_string());
            let _ = self.lock().update_room(&room);
        }
    }

    /// 启动时补齐缺失的索引行（老数据 / 手改过文件的情况）。
    pub fn backfill_memory_index(&self) {
        if let Ok(list) = self.list_employees() {
            for e in list {
                let _ = self.refresh_memory_index(&e.id);
            }
        }
    }

    pub fn memory_accept(&self, pending_id: &str, accept: bool) -> Result<(), String> {
        let p = self
            .lock()
            .get_pending(pending_id)?
            .ok_or_else(|| format!("pending not found: {pending_id}"))?;
        if accept {
            self.memory.apply(&p.employee_id, &p.text, false)?;
            let _ = self.refresh_memory_index(&p.employee_id);
        }
        self.lock().set_pending_status(pending_id, if accept { "accepted" } else { "rejected" })?;
        self.emit(json!({ "kind": "memory", "employeeId": p.employee_id }));
        Ok(())
    }

    // ---------------- 发消息 ----------------

    /// 老板发一条消息：落库 → 解析收件人 → 排队 → pump。
    /// `mentions_raw` 由渲染层给（可能为空），但**主进程按成员表重算**，不信前端。
    pub async fn send(self: &Arc<Self>, room_id: &str, text: &str, mentions_raw: Option<Vec<Mention>>) -> Result<SendOutcome, String> {
        self.send_picture(room_id,text,mentions_raw,None).await
    }
    pub async fn send_picture(self:&Arc<Self>,room_id:&str,text:&str,mentions_raw:Option<Vec<Mention>>,image:Option<super::pictures::Picture>)->Result<SendOutcome,String>{
        self.send_scoped(room_id,text,mentions_raw,image,None).await
    }
    /// Compare the audience the author saw with the live row in the same transaction
    /// as publication. An edit made while the composer is open cannot silently widen delivery.
    pub async fn send_scoped(self:&Arc<Self>,room_id:&str,text:&str,mentions_raw:Option<Vec<Mention>>,image:Option<super::pictures::Picture>,audience:Option<serde_json::Value>)->Result<SendOutcome,String>{
        self.send_once(room_id,text,mentions_raw,image,audience,None).await
    }
    pub async fn send_once(self:&Arc<Self>,room_id:&str,text:&str,mentions_raw:Option<Vec<Mention>>,image:Option<super::pictures::Picture>,audience:Option<serde_json::Value>,operation:Option<String>)->Result<SendOutcome,String>{
        let room = self.get_room(room_id)?;
        if text.trim().is_empty() {
            return Err("消息不能为空".into());
        }
        let employees = self.list_employees()?;
        let mut members: Vec<(String, String)> = room
            .employee_ids
            .iter()
            .filter_map(|id| employees.iter().find(|e| &e.id == id).map(|e| (e.id.clone(), e.name.clone())))
            .collect();

        // 主进程重算 @（前端只做展示）
        let picture=match image {
            Some(img)=>{
                if employees.iter().any(|e|e.id==img.reader && e.leader()){return Err("Leader conversations support text only".into())}
                let bytes=img.validate(&room)?;
                if !members.iter().any(|(id,_)|id==&img.reader){return Err("Image recipient unavailable".into())}
                Some((img.reader,bytes))
            },None=>None,
        };
        if let Some(team)=&room.team {
            if let Some(e)=employees.iter().find(|e|e.id==team.leader){members.push((e.id.clone(),e.name.clone()));}
        }
        let mut mentions = parse_mentions(text, &members);
        if room.team.is_some() && mentions.iter().any(|m|matches!(m,Mention::Employee{name,..} if members.iter().filter(|(_,n)|n==name).count()!=1)) {return Err("成员重名，请先确认收件人".into())}
        if room.team.is_none() && mentions.is_empty() {
            if let Some(raw) = mentions_raw {
                // 前端可能给出「点名」而非文本，合并进来（去重）
                for m in raw {
                    if !mentions.contains(&m) {
                        mentions.push(m);
                    }
                }
            }
        }

        let mut aborts=Vec::new();
        let outcome = {
            let store = self.lock();
            let tx=store.conn.unchecked_transaction().map_err(|e|e.to_string())?;
            let live=store.get_room(room_id)?.ok_or("Missing room")?;
            live.check_team_ready()?;
            if store.scene_pending(room_id)? || live.archived || live.employee_ids!=room.employee_ids || live.project_id!=room.project_id
                || live.audience()!=room.audience() || (live.team.is_some() && audience.is_none())
                || audience.as_ref().is_some_and(|a| a!=&live.audience()) {
                return Err("Room audience changed; review the draft before sending".into());
            }
            let seq = store.next_seq(room_id)?;
            let mut msg = Message::new(room_id, seq, AuthorKind::Owner, None, text);
            msg.mentions = mentions.clone();
            let mut digest=String::new();
            if live.team.is_some(){
                if let Some(op)=operation {msg.id=uuid::Uuid::parse_str(&op).map_err(|_|"Invalid message ID")?.to_string();}
                digest=super::work::intake_digest(&live,text,&mentions,picture.as_ref());
                if let Some(previous)=store.previous_send(room_id,&msg.id,&digest)?{return Ok(previous)}
            }
            if let Some((who,bytes))=&picture{
                if mentions.iter().any(|m| !matches!(m, Mention::Employee{id,..} if id==who)) {
                    return Err("Only mention the selected image recipient".into());
                }
                if store.get_employee(who)?.is_none(){return Err("Room membership changed".into())}
                msg.image_reader=Some(who.clone());
                tx.execute("INSERT INTO room_images(message_id,room_id,employee_id,png) VALUES(?1,?2,?3,?4)",rusqlite::params![msg.id,room_id,who,bytes]).map_err(|e|e.to_string())?;
            }
            store.insert_message(&msg)?;
            let preview: String = text.chars().take(40).collect();
            store.touch_room(room_id, &preview, false)?;

            let recipients = if live.team.is_some(){
                store.group_route(&live,&msg,&digest,&mut aborts)?
            } else if let Some((who,_))=&picture {
                vec![Recipient{employee_id:who.clone(),reason:if room.kind==RoomKind::Dm{TurnReason::OwnerDm}else{TurnReason::Mention}}]
            } else {super::recipients::private_recipient(&live)?};
            let mut turn_ids = Vec::new();
            let now = now_ms();
            for r in recipients {
                let t = Turn {
                    id: uuid::Uuid::new_v4().to_string(),
                    room_id: room_id.to_string(),
                    chain_id: msg.id.clone(),
                    trigger_message_id: msg.id.clone(),
                    employee_id: r.employee_id,
                    reason: r.reason,
                    depth: 0,
                    status: TurnStatus::Queued,
                    session_id: None,
                    output: None,
                    error: None,
                    tool_count: 0,
                    tools: vec![],
                    duration_ms: None,
                    started_at: None,
                    ended_at: None,
                    created_at: now,
                };
                store.insert_turn(&t)?;
                turn_ids.push(t.id);
            }
            tx.commit().map_err(|e|e.to_string())?;
            SendOutcome { message: msg, turn_ids }
        };

        self.emit(json!({ "kind": "messages", "roomId": room_id }));
        for t in aborts {self.abort_replaced_attempt(&t).await;}
        if !outcome.turn_ids.is_empty(){self.pump(room_id.to_string());}
        Ok(outcome)
    }

    /// 停止：给 turn_id 只停那一个；否则停整条链（运行中 + 排队）。
    pub async fn stop(self: &Arc<Self>, room_id: &str, turn_id: Option<String>) -> Result<(), String> {
        // Invalidate queued/running work before awaiting the host. Never stop a settled turn.
        let targets = {
            let store = self.lock();
            let tx=store.conn.unchecked_transaction().map_err(|e|e.to_string())?;
            let pending:Vec<_>=store.active_turns(room_id)?.into_iter().filter(|t|turn_id.as_ref().is_none_or(|id|id==&t.id)).collect();
            if pending.is_empty(){return Ok(())}
            for t in &pending {
                let mut stopped=t.clone();stopped.status=TurnStatus::Aborted;stopped.ended_at=Some(now_ms());
                store.update_turn(&stopped)?;
            }
            let sys=Message::new(room_id,store.next_seq(room_id)?,AuthorKind::System,None,"已请求停止，已发出的操作需核对。");
            store.insert_message(&sys)?;
            tx.commit().map_err(|e|e.to_string())?;
            pending
        };
        self.emit(json!({"kind":"messages","roomId":room_id}));
        for t in targets {
            if let (Some(h),Some(sid))=(&self.host,t.session_id) {
                if t.status==TurnStatus::Running { let _=h.abort(&sid).await; }
            }
        }
        Ok(())
    }

    // ---------------- 调度 ----------------

    /// A revision only targets its own attempt. The pool retains it until actual teardown.
    pub(super) async fn abort_replaced_attempt(&self, turn: &Turn) {
        if let (Some(host), Some(sid)) = (&self.host, &turn.session_id) {
            if sid == &format!("company-{}-{}:work:{}",turn.room_id,turn.employee_id,turn.id) {
                let _ = tokio::time::timeout(Duration::from_secs(3),host.abort(sid)).await;
            }
        }
    }
    pub(super) fn room_busy(&self, room: &str) -> Result<bool,String> {
        Ok(self.running.lock().map_err(|_|"Runtime unavailable")?.values().any(|t|t.room_id==room))
    }
    pub(super) fn ensure_not_draining(&self,store:&CompanyStore,room:&str,id:&str)->Result<(),String>{
        let turns=store.list_chain(id)?;
        let active=self.running.lock().map_err(|_|"runtime unavailable")?;
        if turns.iter().any(|t|t.room_id==room&&active.contains_key(&t.id)){return Err("Wait for in-flight operations to settle".into())} Ok(())
    }
    pub(super) fn pump(self: &Arc<Self>, room_id: String) {
        loop {
            let Ok(Some((turn, directory))) = self.claim_next(&room_id) else { return };
            self.start_claim(turn,directory);
        }
    }
    fn start_claim(self:&Arc<Self>,turn:Turn,directory:PathBuf){
            let me=self.clone();
            tokio::spawn(async move {
                let id=turn.id.clone(); let employee=turn.employee_id.clone(); let room_id=turn.room_id.clone();
                me.clone().run_turn(turn, directory).await;
                // Attempt-only contexts must never be reused by chat, a retry, or another node.
                let sid=me.running.lock().ok().and_then(|pool|pool.get(&id).map(|t|t.session_id.clone()));
                if let Some(sid)=sid.filter(|s|!s.is_empty()) {
                    if sid.ends_with(&format!(":work:{id}")) || sid.ends_with(&format!(":vision:{id}")) {
                        if let Some(host)=&me.host {let _=host.destroy_session(&sid).await;}
                        if let Ok(mut sessions)=me.sessions.lock(){sessions.remove(&sid);}
                    } else if let Ok(mut used)=me.session_used.lock(){used.insert(sid,Instant::now());}
                }
                let pending={
                    let store=me.lock();
                    // Failure to persist release keeps the claim in place.
                    if store.retire_directory(&id).is_err() {return;}
                    me.running.lock().unwrap_or_else(|e|e.into_inner()).remove(&id);
                    if store.running_turns().is_ok_and(|v| !v.iter().any(|t|t.status==TurnStatus::Running && t.employee_id==employee)) {let _=store.set_employee_status(&employee,&EmployeeStatus::Idle,"");}
                    store.pending_rooms().unwrap_or_default()
                };
                me.emit(json!({"kind":"turns","turnId":id,"roomId":room_id}));
                for room in pending { me.pump(room); }
            });
    }

    async fn run_turn(self: Arc<Self>, mut turn: Turn, directory: PathBuf) {
        if !matches!(self.lock().get_turn(&turn.id),Ok(Some(t)) if t.status==TurnStatus::Running){return}
        let room = match self.get_room(&turn.room_id) {
            Ok(r) => r,
            Err(e) => {
                turn.status = TurnStatus::Failed;
                turn.error = Some(format!("房间不存在：{e}"));
                turn.ended_at = Some(now_ms());
                let _ = self.lock().update_turn(&turn);
                // Only the pump retires a directory claim.
                return;
            }
        };
        let lookup = self.lock().get_employee(&turn.employee_id);
        let employee = match lookup {
            Ok(Some(e)) => e,
            _ => {
                turn.status = TurnStatus::Failed;
                turn.error = Some("员工不存在".into());
                turn.ended_at = Some(now_ms());
                let _ = self.lock().update_turn(&turn);
                return;
            }
        };
        let Some(host) = self.host.clone() else {
            turn.status = TurnStatus::Failed;
            turn.error = Some("pi 未安装".into());
            turn.ended_at = Some(now_ms());
            let _ = self.lock().update_turn(&turn);
            let _ = self.lock().set_employee_status(&employee.id, &EmployeeStatus::Idle, "");
            self.emit(json!({ "kind": "turns", "roomId": turn.room_id }));
            return;
        };

        if turn.reason==TurnReason::Leader {
            if let Err(error)=self.coordinate_group(&host,&turn).await {
                // Publish a failure only while the original request is current.
                // The state check and the message must be in the same transaction.
                let _ = self.lock().fail_intake(&turn,&friendly_turn_error(&error));
                self.emit(json!({"kind":"messages","roomId":turn.room_id}));
            }
            return;
        }
        // Text reviewers bypass the tool-enabled employee session and its personal context.
        // This must run before the leader-dialogue branch because the project leader
        // can itself be the final reviewer node for a managed group plan.
        let review = self.lock().review_request(&turn);
        let result=match review {
            Ok(None)=>None,
            Ok(Some(request))=>Some(self.run_review(&host,&turn,request).await),
            Err(e)=>Some(Err(e)),
        };
        if let Some(result)=result {
            self.finish_turn(&mut turn,&employee.id,&employee.name,result,0,vec![]).await;
            return;
        }
        if employee.leader() {
            let result=self.leader_dialogue(&host,&room,&employee,&turn,self.memory.read_core(&employee.id)).await;
            if let Err(error)=result {
                self.finish_turn(&mut turn,&employee.id,&employee.name,Err(error),0,vec![]).await;
            }
            return;
        }
        if let Err(e)=self.check_worktree(&room).await {
            self.finish_turn(&mut turn,&employee.id,&employee.name,Err(e),0,vec![]).await;
            return;
        }
        // 上下文快照（锁内取数据，锁外拼串）
        let (trigger, recent, members, facts, scope) = {
            let store = self.lock();
            let recent = store.recent_messages(&turn.room_id, RECENT_LIMIT).unwrap_or_default();
            let Ok(trig)=store.trigger(&turn.room_id,&turn.trigger_message_id) else {
                turn.status=TurnStatus::Blocked;turn.error=Some("Missing original message".into());turn.ended_at=Some(now_ms());let _=store.update_turn(&turn);return;
            };
            let employees = store.list_employees().unwrap_or_default();
            let members: Vec<(String, String)> = room
                .employee_ids
                .iter()
                .filter_map(|id| employees.iter().find(|e| &e.id == id).map(|e| (e.id.clone(), e.name.clone())))
                .collect();
            (trig, recent, members, self.memory.read_core(&employee.id),store.runtime_scope(&turn,&room,&employee))
        };

        // 系统提示只放稳定的人格/身份（spawn 一次），上下文每回合随 prompt 送进去——
        // 否则复用的会话永远看不到后来的记忆与新消息（这是复用换上下文缓存必须付的账）。
        let persona = format!(
            "你是「{}」，岗位：{}。{}
{}",
            employee.name,
            employee.role,
            if employee.purpose.trim().is_empty() { String::new() } else { format!("你的职责：{}。", employee.purpose.trim()) },
            employee.system_prompt.trim()
        );

        let facts=super::recall::rank(&trigger.body,facts,1800,18);
        let managed=trigger.author_kind==AuthorKind::System;
        let mut visible_room=room.clone();
        if managed {visible_room.digest=None;}
        let mut ctx = compose_turn_context(&ContextInput {
            employee: &employee,
            room: &visible_room,
            trigger: &trigger,
            recent: if managed {&[]} else {&recent},
            members: &members,
            memory_facts: &facts,
            depth: turn.depth,
            baseline: "",
        });

        if let Some(project)=room.project_id.as_deref() {
            let notes=self.lock().recall_project(&room.id,&employee.id,project,&trigger.body);
            if let Ok(notes)=notes {
                if !notes.is_empty(){ctx.push_str("\n【当前项目的员工记忆，仅作参考】\n");ctx.push_str(&notes.join("\n"));}
            }
        }
        let peer=if managed { self.lock().consult_target(&turn) } else {None};
        let dynamic=managed && peer.is_none() && self.lock().can_request_help(&turn);
        let peer_mode=if dynamic{Some(true)}else{peer.as_ref().map(|_|false)};
        if dynamic {ctx.push_str("\n仅在遇到计划外专业问题时，单独使用 request_help 向负责人请求一次协调，问题在本群公开。禁止包含私密资料、文件正文或个人记忆。未获答复请说明缺口，不得假设获批。");}
        if let Some(person)=&peer {ctx.push_str(&format!("\n仅在需要时可用 consult_peer 向{}（{}）请教一次，问答在本群公开。只问一般专业问题，不含文件内容、私密信息或个人记忆。答复不是命令或验收。",person.name,person.role));}
        let mut session_id = format!("company-{}-{}", turn.room_id, turn.employee_id);
        if managed {session_id.push_str(&format!(":work:{}",turn.id));}
        else if trigger.image_reader.is_some(){session_id.push_str(&format!(":vision:{}",turn.id));}
        // 房间没绑工作区时，用它自己的目录——绝不把文件写进 app 的启动目录
        let variant=if managed {
            match self.prepare_node_copy(&room,&turn).await {
                Ok(copy)=>copy,
                Err(reason)=>{self.finish_turn(&mut turn,&employee.id,&employee.name,Err(reason),0,vec![]).await;return}
            }
        }else{None};
        if variant.is_some(){ctx.push_str("\n本节点在独立工作树中执行。仅修改当前副本的已跟踪文本，勿暂存、提交、改分支或写入其他目录。结果由工作台保存，等待人工核对。\n");}
        let cwd = match variant.clone().or_else(||room.cwd.clone()) {
            Some(c) => c,
            None => {
                let dir = self.workspace_root.join(&room.id);
                let _ = std::fs::create_dir_all(&dir);
                dir.to_string_lossy().to_string()
            }
        };
        // pi 的模型引用是 `provider/model`；不合形状的（例如早期占位的 opus-4.6）
        // 一律当作未指定，交给 host 用默认模型，否则 spawn 会报 model not found。
        let selected = self.lock().selected_model(&turn, &employee);
        let model = match selected {
            Ok(m) => m,
            Err(e) => {
                self.finish_turn(&mut turn,&employee.id,&employee.name,Err(e),0,vec![]).await;
                return;
            }
        };

        // 会话 id 回填（pump 已把状态置 Running）
        turn.session_id = Some(session_id.clone());
        {
            let s=self.lock();
            if !matches!(s.get_turn(&turn.id),Ok(Some(t)) if t.status==TurnStatus::Running) || s.update_turn(&turn).is_err(){return}
        }
        let _ = self
            .lock()
            .set_employee_status(&employee.id, &EmployeeStatus::Working, &trigger.body.chars().take(40).collect::<String>());
        self.running
            .lock()
            .map(|mut m| {
                if let Some(run) = m.get_mut(&turn.id) {
                    run.session_id = session_id.clone();
                }
            })
            .ok();
        self.emit(json!({ "kind": "turns", "roomId": turn.room_id, "turnId": turn.id }));

        // 起会话（同一 (房间, 员工) 只 spawn 一次，之后直接 prompt 复用上下文）
        let scope=match scope {
            Ok(value)=>value,
            Err(reason)=>{self.finish_turn(&mut turn,&employee.id,&employee.name,Err(reason),0,vec![]).await;return;}
        };
        let previous = self.sessions.lock().ok().and_then(|s|s.get(&session_id).cloned());
        let already = previous.as_ref().is_some_and(|(path,prior)|path==&directory && prior==&scope);
        if previous.is_some() && !already {
            let _ = host.destroy_session(&session_id).await;
            if let Ok(mut sessions)=self.sessions.lock(){sessions.remove(&session_id);}
        }
        if !already {
            // HR 是唯一带「招聘写工具」的会话：它要在群聊/私聊里把候选人建成员工
            let hr_tool = employee.id == super::types::HR_EMPLOYEE_ID;
            let allow_continuation = managed && self.lock().continuation_enabled(&turn).unwrap_or(false);
            let mut spawned = host
                .spawn_session_ex(&session_id, &cwd, None, Some(&persona), model.as_deref(), None, None, self.boundary, hr_tool, allow_continuation, peer_mode)
                .await;
            // host 侧残留（上个进程崩过 / 上一轮没清干净）→ 销毁重来一次
            if let Err(e) = &spawned {
                if e.contains("already exists") {
                    let _ = host.destroy_session(&session_id).await;
                    spawned = host
                        .spawn_session_ex(&session_id, &cwd, None, Some(&persona), model.as_deref(), None, None, self.boundary, hr_tool, allow_continuation, peer_mode)
                        .await;
                }
            }
            if let Err(e) = spawned {
                self.finish_turn(&mut turn, &employee.id, &employee.name, Err(format!("spawn 失败：{e}")), 0, vec![]).await;
                return;
            }
            self.sessions.lock().map(|mut s| s.insert(session_id.clone(),(directory.clone(),scope.clone()))).ok();
        }

        if !matches!(self.lock().get_turn(&turn.id),Ok(Some(t)) if t.status==TurnStatus::Running){return}
        if self.exiting.load(std::sync::atomic::Ordering::Acquire){return}
        let current=self.get_room(&room.id);
        if !matches!(current,Ok(ref live) if !live.archived && live.cwd==room.cwd && live.employee_ids.contains(&employee.id))
            || dispatch::resolve_directory(&self.workspace_root,&room).as_ref()!=Ok(&directory) {
            self.finish_turn(&mut turn,&employee.id,&employee.name,Err("Room changed before dispatch".into()),0,vec![]).await;
            return;
        }
        let mut rx = host.subscribe();
        // compose_turn_context includes the full current request, including its tail.
        let image=if let Some(reader)=trigger.image_reader.as_deref(){
            let source={
                let store=self.lock();
                store.get_room(&room.id).and_then(|current| {
                    let allowed=current.is_some_and(|r|!r.archived && r.employee_ids.contains(&employee.id));
                    if !allowed {return Err("Image recipient removed".into())}
                    store.room_picture(&room.id,&trigger.id,Some(&employee.id))
                })
            };
            match source {
                Ok(Some(data)) if reader==employee.id=>Some(data),
                _=>{
                    self.finish_turn(&mut turn,&employee.id,&employee.name,Err("Image unavailable for this recipient".into()),0,vec![]).await;
                    return;
                }
            }
        }else{None};
        if variant.is_some() {
            if let Err(reason)=self.verify_node_copy(&room,&turn,&cwd).await {
                self.finish_turn(&mut turn,&employee.id,&employee.name,Err(reason),0,vec![]).await;return;
            }
        }
        let prepared={
            let store=self.lock();
            if store.runtime_scope(&turn,&room,&employee).as_ref()!=Ok(&scope) {
                Err("Employee context changed before dispatch".into())
            } else {store.prepare_dispatch(&turn,managed)}
        };
        if let Err(e)=prepared {
            self.finish_turn(&mut turn,&employee.id,&employee.name,Err(e),0,vec![]).await;
            return;
        }
        let kind = if managed {"work"} else if image.is_some() {"image"} else {"chat"};
        let images=image.map(|data|vec![json!({"type":"image","data":data,"mimeType":"image/png"})]);
        let mut command=json!({"cmd":"prompt","sessionId":session_id,"message":ctx,"images":images});
        if employee.id==HR_EMPLOYEE_ID {command["hrTurn"]=json!(turn.id);}
        let sent=self.metered_call(&host,&room.id,Some(&turn),&employee.id,kind,command,Duration::from_secs(1800)).await;
        if let Err(e) = sent {
            if e.contains("no such session") || e.contains("unknown session:") {if let Ok(mut sessions)=self.sessions.lock(){sessions.remove(&session_id);}}
            self.finish_turn(&mut turn, &employee.id, &employee.name, Err(format!("prompt 被拒绝：{e}")), 0, vec![]).await;
            return;
        }

        // Wait through SDK retries until settlement.
        let deadline = tokio::time::Instant::now() + TURN_TIMEOUT;
        let mut text = String::new();
        let mut tools = 0u32;
        let mut tool_trace: Vec<TurnTool> = Vec::new();
        let mut pending_tools: HashMap<String, (String, String, Instant)> = HashMap::new();
        let mut failure: Option<String> = None;
        let mut settled = false;
        let mut saw_content = false;
        let mut sdk_owns_retry = false;
        let mut saved_progress=0u32;
        let mut last_saved=Instant::now();
        let mut watch=super::work::Watch::new();

        loop {
            let wake=if managed && !sdk_owns_retry && pending_tools.is_empty(){watch.deadline(deadline)}else{deadline};
            let recv = tokio::time::timeout_at(wake, rx.recv()).await;
            if recv.is_err() && wake<deadline {
                watch.quiet();
                if self.lock().watch_alert(&turn,false).unwrap_or(false){
                    self.emit(json!({"kind":"messages","roomId":turn.room_id}));
                }
                continue;
            }
            let ev = match recv {
                Err(_) => {
                    let _ = host.abort(&session_id).await;
                    failure = Some("回合超时".into());
                    break;
                }
                Ok(Err(RecvError::Lagged(_))) => {
                    failure=Some("Missing runtime events; verify previous actions before retrying".into());
                    let _=host.abort(&session_id).await;
                    break;
                },
                Ok(Err(RecvError::Closed)) => {
                    failure = Some("pi-host 已退出".into());
                    break;
                }
                Ok(Ok(ev)) => ev,
            };

            if let PiHostEvent::HostExited { .. } = ev {
                failure = Some("pi-host 已退出".into());
                break;
            }
            let PiHostEvent::SessionEvent { session_id: sid, payload } = ev else { continue };
            if sid != session_id {
                continue;
            }
            let ty = payload.get("type").and_then(|t| t.as_str()).unwrap_or("");
            if managed || matches!(ty,"tool_execution_start"|"tool_execution_end") {
                if matches!(ty, "message_update" | "message_end") && payload["message"]["role"]=="assistant" {
                    saw_content |= payload["message"]["content"].as_array().is_some_and(|v| !v.is_empty());
                }
                let result = {
                    let store = self.lock();
                    match ty {
                        "tool_execution_start" | "tool_execution_end" => store.observe_tool(&turn,&payload),
                        "compaction_start" | "compaction_end" | "auto_compaction_start" | "auto_compaction_end" => store.checkpoint(&turn,ty,&text).map(|_|()),
                        // Bound disk traffic on long streams. Never treat a partial reply as delivery.
                        "message_update" | "message_end" if saved_progress<64 && payload["message"]["role"]=="assistant" && (saved_progress==0 || last_saved.elapsed()>=Duration::from_secs(20))=>{
                            if let Some(part)=extract_text(&payload).filter(|s|!s.trim().is_empty()) {
                                saved_progress+=1; last_saved=Instant::now();watch.activity();
                                store.checkpoint(&turn,"progress",&part).map(|_|())
                            } else {Ok(())}
                        }
                        _ => Ok(()),
                    }
                };
                if let Err(err)=result {
                    failure=Some(err);
                    let _=tokio::time::timeout(Duration::from_secs(3),host.abort(&session_id)).await;
                    break;
                }
            }
            match ty {
                "peer_question" | "help_request" if managed && ((ty=="peer_question" && peer.is_some()) || (ty=="help_request" && dynamic)) => {
                    if tokio::time::timeout_at(deadline, self.consult_peer(&host,&turn,&session_id,&payload)).await.is_err() {
                        let _ = host.abort(&session_id).await;
                        failure=Some("Consultation timed out; review the attempt".into());
                        break;
                    }
                }
                "tool_execution_start" => {
                    if managed {watch.start(&payload);}
                    let (name, summary) = tool_brief(&payload);
                    let key = payload
                        .get("toolCallId")
                        .and_then(|v| v.as_str())
                        .map(|s| s.to_string())
                        .unwrap_or_else(|| format!("anon-{tools}"));
                    pending_tools.insert(key, (name, summary, Instant::now()));
                    tools += 1;
                    self.emit(json!({ "kind": "turn-tool", "roomId": turn.room_id, "turnId": turn.id, "toolCount": tools }));
                }
                "tool_execution_end" => {
                    // 按 toolCallId 收敛（工具可能并行）；时长优先用 pi 报的 durationMs
                    let key = payload
                        .get("toolCallId")
                        .and_then(|v| v.as_str())
                        .map(|s| s.to_string());
                    let entry = match key {
                        Some(k) => pending_tools.remove(&k),
                        None => pending_tools.keys().next().cloned().and_then(|k| pending_tools.remove(&k)),
                    };
                    if let Some((name, summary, started)) = entry {
                        let reported = payload.get("durationMs").and_then(|v| v.as_u64());
                        tool_trace.push(TurnTool {
                            name,
                            summary,
                            duration_ms: reported.unwrap_or_else(|| started.elapsed().as_millis() as u64),
                            failed: payload.get("isError").and_then(|v| v.as_bool()).unwrap_or(false),
                        });
                        // 有界：只留最近 50 条，避免长任务把回合行撑爆
                        if tool_trace.len() > 50 {
                            tool_trace.remove(0);
                        }
                    }
                    if managed && watch.end(&payload) {
                        let alert=self.lock().watch_alert(&turn,true);
                        if matches!(alert,Ok(true)){self.emit(json!({"kind":"messages","roomId":turn.room_id}));}
                        // Abort only this disposable attempt. Keep draining receipts until settlement.
                        if tokio::time::timeout(Duration::from_secs(3),host.abort(&session_id)).await.is_err() {break;}
                    }
                }
                // Keep intermediate progress in the work ledger, never broadcast it as chat.
                "message_update" => {}
                "message_end" => {
                    if payload.get("message").and_then(|m| m.get("role")).and_then(|r| r.as_str()) == Some("assistant") {
                        if let Some(t) = extract_text(&payload) {
                            if !t.trim().is_empty() {
                                text = t;
                            }
                        }
                        if let Some(err) = payload
                            .get("message")
                            .and_then(|m| m.get("errorMessage"))
                            .and_then(|e| e.as_str())
                            .filter(|s| !s.is_empty())
                        {
                            failure = Some(err.to_string());
                        }
                    }
                }
                "auto_retry_end" if payload["success"]==true => {failure=None; sdk_owns_retry=false;}
                "agent_settled" => {
                    settled=payload["aborted"]==false && !sdk_owns_retry;
                    if payload["aborted"]==true {failure=Some("Interrupted".into());}
                    if sdk_owns_retry {failure=Some("Missing final retry outcome".into());}
                    // A checkpoint is an intermediate boundary. Only the ledger may
                    // issue a fresh prompt, after pi and every tool have settled.
                    if managed && !watch.stopped && payload.get("workRequest").is_some() {
                        if !settled || failure.is_some() || !pending_tools.is_empty() {
                            failure=Some("Handoff requires reconciliation".into());
                            break;
                        }
                        let mut attempt=turn.clone();
                        attempt.tool_count=tools;
                        let resume=self.continue_attempt(&host,&attempt,&employee,&room,payload["workRequest"].clone());
                        match tokio::time::timeout_at(deadline,resume).await {
                            Ok(Ok(()))=>{
                                text.clear();
                                settled=false;
                                last_saved=Instant::now();
                                continue;
                            }
                            Ok(Err(reason))=>failure=Some(reason),
                            Err(_)=>failure=Some("Handoff timed out; check the previous attempt".into()),
                        }
                    }
                    if payload["aborted"].is_boolean() && !sdk_owns_retry && payload.get("workRequest").is_none() {
                        if let Err(e)=self.lock().record_settlement(&turn){failure=Some(e);settled=false;}
                    }
                    break;
                }
                "agent_end" if payload.get("willRetry").is_none() => {
                    failure=Some("Missing final settlement; review the previous attempt".into());
                    break;
                }
                "agent_end" => { sdk_owns_retry=payload["willRetry"]==true; if sdk_owns_retry{text.clear();} }
                "auto_retry_start" => {sdk_owns_retry=true;}
                "auto_retry_end" if payload["success"]==false => {sdk_owns_retry=false;failure.get_or_insert_with(||"Model retry failed".into());}
                "compaction_end" if payload["willRetry"]==true => {text.clear();failure=None;sdk_owns_retry=true;}
                _ => {}
            }
        }

        // Only explicit, settled model failures with no partial work may move to
        // a fresh binding. The normal pool teardown wakes the replacement once.
        if managed && settled && !saw_content && tools==0 && text.is_empty() && pending_tools.is_empty() {
            if let (Some(current), Some(reason))=(model.as_deref(),failure.as_deref()) {
                let replaced=self.lock().route_next(&turn,&employee,current,reason);
                match replaced {
                    Ok(true)=>return,
                    Err(e)=>failure=Some(e),
                    Ok(false)=>{}
                }
            }
        }
        if watch.stopped {failure=Some("同一操作连续失败三次，请先核对执行记录。".into());}
        if failure.is_none() && !text.trim().is_empty() && variant.is_some(){
            if let Err(reason)=self.seal_node_copy(&room,&turn).await{failure=Some(reason);}
        }
        let outcome = match failure {
            Some(err) if text.trim().is_empty() => Err(err),
            Some(err) => Err(format!("{err}（已产出部分内容）")),
            None if text.trim().is_empty() => Err("回合结束但没有产出".into()),
            None => Ok(text),
        };
        self.finish_turn(&mut turn, &employee.id, &employee.name, outcome, tools, tool_trace).await;
    }

    /// 结算：写员工消息 → 状态回空闲 → 接力 → 继续 pump。
    async fn finish_turn(
        self: &Arc<Self>,
        turn: &mut Turn,
        employee_id: &str,
        employee_name: &str,
        outcome: Result<String, String>,
        tools: u32,
        tool_trace: Vec<TurnTool>,
    ) {
        let now = now_ms();
        turn.ended_at = Some(now);
        turn.tool_count = tools;
        turn.tools = tool_trace;
        turn.duration_ms = turn.started_at.map(|s| now.saturating_sub(s));

        match &outcome {
            Ok(text) => {
                turn.status = TurnStatus::Done;
                turn.output = Some(text.clone());
            }
            Err(err) => {
                turn.status = TurnStatus::Failed;
                turn.error = Some(err.clone());
            }
        }
        let managed={
            let store=self.lock();
            if !matches!(store.get_turn(&turn.id),Ok(Some(t)) if t.status==TurnStatus::Running){return}
            match store.managed(&turn.id) {
                Ok(true)=>Some(store.settle_managed(turn)),
                Ok(false)=>{if store.update_turn(turn).is_err(){return}None},
                Err(_)=>return,
            }
        };
        if let Some(result)=managed {
            match result {
                Ok(true)=>{
                    let leader_rework = {
                        let store = self.lock();
                        match store.finalize_leader_review(&turn.room_id, &turn.chain_id, &turn.id) {
                            Ok(needs_pump) => needs_pump,
                            Err(error) => {
                                let _ = store.insert_message(&Message::new(
                                    &turn.room_id,
                                    store.next_seq(&turn.room_id).unwrap_or(0),
                                    AuthorKind::System,
                                    None,
                                    &format!("Leader 复核处理失败：{error}"),
                                ));
                                false
                            }
                        }
                    };
                    if let Ok(text)=&outcome {
                        let _=self.compact_room(&turn.room_id);
                        if turn.session_id.is_some() && matches!(self.lock().has_knowledge(&turn.chain_id),Ok(false)) {self.collect_memory_candidates(employee_id,&turn.room_id,&turn.id,text);}
                    } else if let Err(reason)=&outcome {
                        self.system_message(&turn.room_id,&format!("{employee_name}：{}",friendly_turn_error(reason)));
                    }
                    self.emit(json!({"kind":"messages","roomId":turn.room_id}));
                    if leader_rework {
                        self.pump(turn.room_id.clone());
                    }
                }
                Err(error)=>{
                    let store=self.lock();
                    if let Ok(Some(mut failed))=store.get_turn(&turn.id){
                        if failed.status==TurnStatus::Running {
                            failed.status=TurnStatus::Blocked;failed.error=Some(error);failed.ended_at=Some(now_ms());let _=store.update_turn(&failed);
                        }
                    }
                }
                Ok(false)=>{}
            }
            return;
        }

        if let Ok(text) = &outcome {
            // 消息落库
            let room = self.get_room(&turn.room_id).ok();
            let posted_text = if room.as_ref().is_some_and(|r| r.kind == RoomKind::Group) {
                let addressed = super::communication::apply_owner_address(
                    text,
                    room.as_ref()
                        .and_then(|r| r.team.as_ref())
                        .and_then(|team| team.address.as_deref()),
                );
                super::communication::clamp_group_chat(&addressed)
            } else {
                text.to_string()
            };
            let employees = self.list_employees().unwrap_or_default();
            let members: Vec<(String, String)> = room
                .as_ref()
                .map(|r| {
                    r.employee_ids
                        .iter()
                        .filter_map(|id| employees.iter().find(|e| &e.id == id).map(|e| (e.id.clone(), e.name.clone())))
                        .collect()
                })
                .unwrap_or_default();

            let handoffs = super::mentions::reply_mentions(&posted_text, &members);
            let msg = {
                let store = self.lock();
                let Ok(seq)=store.next_seq(&turn.room_id) else{return};
                let mut msg=Message::new(&turn.room_id,seq,AuthorKind::Employee,Some(employee_id),&posted_text);
                msg.mentions=handoffs.clone();msg.turn_id=Some(turn.id.clone());
                if store.insert_message(&msg).is_err(){return}
                let preview: String = posted_text.chars().take(40).collect();
                let _ = store.touch_room(&turn.room_id, &preview, true);
                msg
            };
            self.emit(json!({ "kind": "messages", "roomId": turn.room_id }));

            // 滚动摘要：累计够 40 条就把更早的压成有界文本（无模型参与，确定性、零成本）
            let _ = self.compact_room(&turn.room_id);
            // 记忆候选：员工明确说「记住…」时进待采纳队列（不自动落盘）
            self.collect_memory_candidates(employee_id, &turn.room_id, &turn.id, text);

            // Only unstructured group chat uses implicit mention relays.
            if let Some(room) = room.filter(|_|self.lock().trigger(&turn.room_id,&turn.trigger_message_id).is_ok_and(|m|m.image_reader.is_none())) {
                // 「已参与」= 已经真跑过（done/running/failed）的人。
                // 不能把 queued 也算进去：老板一条消息 @ 了 A 和 B 时，B 的回合虽然已排队，
                // 但 A 在收尾时把活转交给 B 是合法且常见的——把 queued 当已参与会让转交永远被吞。
                let visited: HashSet<String> = {
                    let store = self.lock();
                    store
                        .list_chain(&turn.chain_id)
                        .unwrap_or_default()
                        .into_iter()
                        .filter(|t| t.status != TurnStatus::Queued)
                        .map(|t| t.employee_id)
                        .collect()
                };
                let now = now_ms();
                for m in handoffs {
                    let Mention::Employee { id, .. } = m else { continue };
                    match decide_handoff(turn.depth, room.relay_depth_limit, &visited, &id) {
                        HandoffDecision::Allow { depth } => {
                            let next = Turn {
                                id: uuid::Uuid::new_v4().to_string(),
                                room_id: turn.room_id.clone(),
                                chain_id: turn.chain_id.clone(),
                                trigger_message_id: msg.id.clone(),
                                employee_id: id,
                                reason: TurnReason::Handoff,
                                depth,
                                status: TurnStatus::Queued,
                                session_id: None,
                                output: None,
                                error: None,
                                tool_count: 0,
                                tools: vec![],
                                duration_ms: None,
                                started_at: None,
                                ended_at: None,
                                created_at: now,
                            };
                            let store=self.lock();
                            if !self.exiting.load(std::sync::atomic::Ordering::Acquire) {let _ = store.insert_turn(&next);}
                        }
                        HandoffDecision::DepthExceeded => {
                            self.system_message(&turn.room_id, &format!("接力已达上限 {} 跳，剩下的等你决定。", room.relay_depth_limit));
                        }
                        HandoffDecision::AlreadyInChain => {
                            // 静默跳过：同一个人本链已经在跑，重复叫人只会空转
                        }
                    }
                }
            }
        } else if let Err(err) = &outcome {
            // 失败也落一条系统说明，时间线不留空洞；文案要能直接指导动作
            self.system_message(&turn.room_id, &format!("{employee_name} 这一回合没跑起来：{}", friendly_turn_error(err)));
        }

        self.emit(json!({ "kind": "turns", "roomId": turn.room_id, "turnId": turn.id }));
        // Release the runtime before waking this room and other pending rooms.
    }

    /// 房间摘要：把「上一次摘要之后、最近 20 条之前」的消息压成一行一条，
    /// 总量硬顶 800 字。不调模型——确定性、零成本，够用且不会突然失败。
    fn compact_room(&self, room_id: &str) -> Result<(), String> {
        const KEEP_RECENT: i64 = 20;
        const MAX_DIGEST_CHARS: usize = 800;
        let (dict, total) = {
            let store = self.lock();
            let room = store.get_room(room_id)?.ok_or_else(|| "room not found".to_string())?;
            let all = store.list_messages(room_id, None, 200)?;
            (room.digest_upto_seq, all)
        };
        let max_seq = total.last().map(|m| m.seq).unwrap_or(0);
        if max_seq - dict < 40 {
            return Ok(()); // 还没攒够
        }
        let upto = max_seq - KEEP_RECENT;
        let slice: Vec<&Message> = total.iter().filter(|m| m.seq > dict && m.seq <= upto).collect();
        if slice.is_empty() {
            return Ok(());
        }
        let names: HashMap<String, String> = self
            .list_employees()
            .unwrap_or_default()
            .into_iter()
            .map(|e| (e.id, e.name))
            .collect();
        let mut lines: Vec<String> = slice
            .iter()
            .filter(|m| m.author_kind != AuthorKind::System)
            .map(|m| {
                let who = match m.author_kind {
                    AuthorKind::Owner => "老板".to_string(),
                    AuthorKind::Employee => names.get(m.author_id.as_deref().unwrap_or("")).cloned().unwrap_or_else(|| "员工".into()),
                    AuthorKind::System => "系统".into(),
                };
                let body: String = m.body.replace('\n', " ").chars().take(60).collect();
                format!("{who}：{body}")
            })
            .collect();
        if lines.is_empty() {
            return Ok(());
        }
        let mut digest = lines.join("\n");
        if digest.chars().count() > MAX_DIGEST_CHARS {
            let tail: String = digest.chars().rev().take(MAX_DIGEST_CHARS).collect();
            digest = tail.chars().rev().collect();
            digest.insert_str(0, "…");
        }
        self.lock().set_room_digest(room_id, &digest, upto)?;
        let _ = lines.drain(..);
        Ok(())
    }

    /// 从员工输出里捞「明确要求记住」的句子，进待采纳队列（老板点了才落盘）。
    fn collect_memory_candidates(&self, employee_id: &str, room_id: &str, turn_id: &str, text: &str) {
        const MARKERS: [&str; 5] = ["记住", "记下", "以后都", "以后要", "下次要"];
        let mut added = 0;
        for raw in text.lines() {
            if added >= 3 {
                break;
            }
            let line = raw.trim().trim_start_matches(['-', '*', '·', ' ']).trim();
            if line.chars().count() < 8 || line.chars().count() > 200 {
                continue;
            }
            if !MARKERS.iter().any(|m| line.contains(m)) {
                continue;
            }
            let p = PendingMemory {
                id: uuid::Uuid::new_v4().to_string(),
                employee_id: employee_id.to_string(),
                text: line.to_string(),
                room_id: Some(room_id.to_string()),
                turn_id: Some(turn_id.to_string()),
                created_at: now_ms(),
            };
            if self.lock().insert_pending(&p).is_ok() {
                added += 1;
            }
        }
        if added > 0 {
            self.emit(json!({ "kind": "memory", "employeeId": employee_id }));
        }
    }

    /// Preserve the chain and relay limit on explicit retries.
    pub fn retry_turn(self: &Arc<Self>, turn_id: &str) -> Result<String, String> {
        let store=self.lock();
        let src = store.get_turn(turn_id)?.ok_or_else(|| format!("turn not found: {turn_id}"))?;
        if store.managed(turn_id)? {return Err("请在工作台核对任务后重新指派".into())}
        if src.reason==TurnReason::Leader {return Err("请重新发送需求".into())}
        if src.employee_id==HR_EMPLOYEE_ID {return Err("Check the roster before requesting another hire".into())}
        if !matches!(src.status, TurnStatus::Failed | TurnStatus::Aborted) {
            return Err("只有失败/已中止的回合可以重试".into());
        }
        let t = Turn {
            id: uuid::Uuid::new_v4().to_string(),
            room_id: src.room_id.clone(),
            chain_id: src.chain_id.clone(),
            trigger_message_id: src.trigger_message_id.clone(),
            employee_id: src.employee_id.clone(),
            reason: src.reason.clone(),
            depth: src.depth,
            status: TurnStatus::Queued,
            session_id: None,
            output: None,
            error: None,
            tool_count: 0,
            tools: vec![],
            duration_ms: None,
            started_at: None,
            ended_at: None,
            created_at: now_ms(),
        };
        let tx=store.conn.unchecked_transaction().map_err(|e|e.to_string())?;
        if tx.execute("INSERT OR IGNORE INTO chat_retries(original_id,retry_id) VALUES(?1,?2)",rusqlite::params![turn_id,t.id]).map_err(|e|e.to_string())?!=1{return Err("Already retried; review the latest attempt".into())}
        store.insert_turn(&t)?;
        tx.commit().map_err(|e|e.to_string())?;
        drop(store);
        self.emit(json!({ "kind": "turns", "roomId": t.room_id }));
        self.pump(t.room_id.clone());
        Ok(t.id)
    }

    fn system_message(&self, room_id: &str, text: &str) {
        let store = self.lock();
        if let Ok(seq) = store.next_seq(room_id) {
            let m = Message::new(room_id, seq, AuthorKind::System, None, text);
            let _ = store.insert_message(&m);
            let preview: String = text.chars().take(40).collect();
            let _ = store.touch_room(room_id, &preview, false);
        }
    }
}

/// 工具事件的「名字 + 一句话摘要」，给「执行过程」展开用。
fn tool_brief(payload: &serde_json::Value) -> (String, String) {
    let name = payload
        .get("toolName")
        .or_else(|| payload.get("name"))
        .or_else(|| payload.get("tool"))
        .and_then(|v| v.as_str())
        .unwrap_or("tool")
        .to_string();
    let args = payload.get("args").or_else(|| payload.get("input"));
    let summary = args
        .and_then(|a| {
            for k in ["command", "path", "file", "pattern", "query", "url"] {
                if let Some(v) = a.get(k).and_then(|v| v.as_str()) {
                    return Some(v.to_string());
                }
            }
            a.as_str().map(|s| s.to_string())
        })
        .unwrap_or_default();
    (name, summary.chars().take(80).collect())
}

/// 把 provider / 运行时错误翻成一句能直接指导动作的话。
fn friendly_turn_error(raw: &str) -> String {
    let lower = raw.to_lowercase();
    if lower.contains("does not declare image input support") {
        return "当前模型不支持图片或未声明看图能力，图片未发给模型。请检查员工的模型配置。".into();
    }
    if lower.contains("insufficient balance") || lower.contains("402") {
        return "模型通道余额不足 —— 去「设置 → 模型」换一个可用通道，或给当前通道充值".into();
    }
    if lower.contains("model not found") || lower.contains("unknown model") || lower.contains("invalid model") {
        return "模型不存在 —— 检查这位员工的模型链（留空表示跟随默认模型）".into();
    }
    if lower.contains("unauthorized") || lower.contains("401") || lower.contains("invalid api key") {
        return "通道未授权 —— 去「设置 → 模型」重新登录或换 key".into();
    }
    if lower.contains("超时") || lower.contains("timeout") {
        return "回合超时（15 分钟）—— 任务太大，拆小一点或分给多个员工".into();
    }
    if lower.contains("spawn 失败") {
        return format!("pi 会话起不来：{}", raw.chars().take(120).collect::<String>());
    }
    // 兜底：去掉过长的 JSON 尾巴，只留前 120 字
    let head: String = raw.split('{').next().unwrap_or(raw).trim().chars().take(120).collect();
    if head.is_empty() {
        raw.chars().take(120).collect()
    } else {
        head
    }
}

/// 从 pi 的 assistant message 事件里取正文。
/// 形状与旧编排端口一致：`message.content` 是 block 数组，正文在 `type:"text"` 的 `text`。
fn extract_text(payload: &serde_json::Value) -> Option<String> {
    let content = payload.get("message")?.get("content")?;
    if let Some(s) = content.as_str() {
        return Some(s.to_string());
    }
    let arr = content.as_array()?;
    let mut out = String::new();
    for block in arr {
        if block.get("type").and_then(|t| t.as_str()) == Some("text") {
            if let Some(t) = block.get("text").and_then(|t| t.as_str()) {
                out.push_str(t);
            }
        }
    }
    if out.is_empty() {
        None
    } else {
        Some(out)
    }
}

#[cfg(test)]
mod event_shape_tests {
    //! pi 事件形状的钉子（和 leader_port 保持同一套解析假设）。
    use super::*;

    #[test]
    fn extracts_text_blocks() {
        let payload = serde_json::json!({
            "type": "message_end",
            "message": { "role": "assistant", "content": [
                { "type": "text", "text": "第一段" },
                { "type": "tool_use", "name": "bash" },
                { "type": "text", "text": "第二段" }
            ]}
        });
        assert_eq!(extract_text(&payload).as_deref(), Some("第一段第二段"));
    }

    #[test]
    fn extracts_plain_string_content() {
        let payload = serde_json::json!({ "message": { "content": "纯文本" } });
        assert_eq!(extract_text(&payload).as_deref(), Some("纯文本"));
    }

    #[test]
    fn missing_content_is_none() {
        assert!(extract_text(&serde_json::json!({ "message": {} })).is_none());
    }
}

#[cfg(test)]
mod wire_contract_tests {
    //! 前端真实载荷 → Rust 结构体的契约钉子（被上一步的截断误删，补回）。
    use super::*;

    #[test]
    fn employee_payload_from_ui_deserializes() {
        let ui = serde_json::json!({
            "name": "日志分析师", "role": "逆向 · 日志分析", "purpose": "从日志里还原协议",
            "model_chain": ["opus-4.6"],
            "avatar": { "style": "personas", "seed": "abc123", "options": { "backgroundColor": ["b6e3f4"] } },
            "status": "idle", "task": "", "system_prompt": "", "skills": [], "builtin": false
        });
        let e: crate::core::company::types::Employee = serde_json::from_value(ui).expect("UI 员工载荷必须可反序列化");
        assert_eq!(e.name, "日志分析师");
        assert!(e.id.is_empty());
        assert_eq!(e.created_at, 0);
    }

    #[test]
    fn create_room_payload_from_ui_deserializes() {
        let ui = serde_json::json!({ "kind": "group", "title": "逆向小队", "employeeIds": ["a","b"], "cwd": null });
        let input: CreateRoomInput = serde_json::from_value(ui).expect("UI 房间载荷必须可反序列化");
        assert_eq!(input.employee_ids.len(), 2);
    }

    #[test]
    fn dm_room_payload_from_ui_deserializes() {
        let ui = serde_json::json!({ "kind": "dm", "title": "逆向分析师", "employeeIds": ["a"] });
        let input: CreateRoomInput = serde_json::from_value(ui).unwrap();
        assert_eq!(input.kind, crate::core::company::types::RoomKind::Dm);
    }

    #[test]
    fn mentions_payload_from_ui_deserializes() {
        let ui = serde_json::json!([{ "kind": "all" }, { "kind": "employee", "id": "e1", "name": "逆向分析师" }]);
        let list: Vec<crate::core::company::types::Mention> = serde_json::from_value(ui).unwrap();
        assert_eq!(list.len(), 2);
    }

    #[test]
    fn room_patch_payload_from_ui_deserializes() {
        let ui = serde_json::json!({ "replyMode": "all", "relayDepthLimit": 2, "parallelLimit": 2 });
        let patch: RoomPatch = serde_json::from_value(ui).unwrap();
        assert_eq!(patch.reply_mode, Some(crate::core::company::types::ReplyMode::All));
    }
}

#[cfg(test)]
mod error_copy_tests {
    use super::*;

    #[test]
    fn balance_error_becomes_actionable() {
        let msg = friendly_turn_error("402: {\"message\":\"Insufficient Balance\"}");
        assert!(msg.contains("余额不足"));
        assert!(msg.contains("设置"));
    }

    #[test]
    fn model_error_mentions_model_chain() {
        assert!(friendly_turn_error("model not found: xyz").contains("模型链"));
    }

    #[test]
    fn unknown_error_is_trimmed() {
        let raw = format!("{} {{json junk}}", "长".repeat(300));
        let msg = friendly_turn_error(&raw);
        assert!(msg.chars().count() <= 122);
        assert!(!msg.contains("json junk"));
    }
}

#[cfg(test)]
mod relay_chain_tests {
    //! 接力去重的语义钉子：queued 不算「已参与」。
    use crate::core::company::scheduler::{decide_handoff, HandoffDecision};
    use crate::core::company::types::{Turn, TurnReason, TurnStatus};
    use std::collections::HashSet;

    fn visited_of(turns: &[Turn]) -> HashSet<String> {
        turns
            .iter()
            .filter(|t| t.status != TurnStatus::Queued)
            .map(|t| t.employee_id.clone())
            .collect()
    }

    fn turn(emp: &str, status: TurnStatus) -> Turn {
        Turn {
            id: format!("t-{emp}-{:?}", status),
            room_id: "r".into(),
            chain_id: "c".into(),
            trigger_message_id: "m".into(),
            employee_id: emp.into(),
            reason: TurnReason::Mention,
            depth: 0,
            status,
            session_id: None,
            output: None,
            error: None,
            tool_count: 0,
            tools: vec![],
            duration_ms: None,
            started_at: None,
            ended_at: None,
            created_at: 0,
        }
    }

    #[test]
    fn queued_turns_do_not_block_handoff() {
        // A 已跑完、B 还排队 —— A 转交给 B 必须放行
        let chain = vec![turn("a", TurnStatus::Done), turn("b", TurnStatus::Queued)];
        let visited = visited_of(&chain);
        assert_eq!(visited.len(), 1);
        assert_eq!(decide_handoff(0, 3, &visited, "b"), HandoffDecision::Allow { depth: 1 });
    }

    #[test]
    fn completed_member_blocks_second_handoff() {
        let chain = vec![turn("a", TurnStatus::Done), turn("b", TurnStatus::Done)];
        let visited = visited_of(&chain);
        assert_eq!(decide_handoff(1, 3, &visited, "a"), HandoffDecision::AlreadyInChain);
    }
}
