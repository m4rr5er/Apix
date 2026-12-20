//! core/company/hr_endpoint — HR 员工名册写工具的本地端点（唯一用途）。
//!
//! 背景：HR 是一个真会话（内置员工），它通过 `hire_employee` 工具新建普通员工，
//! 或传 employeeId 修改已有普通员工。agent 不能直接写宿主数据库，所以给这一个
//! 动作开一个**单点**端点：
//!
//! - 只绑定 `127.0.0.1`，端口由系统分配（0），每次启动随机 token；
//! - 只接受 `POST` + `x-apix-hr-token` 头，只承载 `hire_employee` 建档/更新这一条路由；
//! - 修改只允许普通员工（内置 HR / Leader 只读），入参逐字段校验、按操作键去重；
//! - 配置写在 `<userData>/company/hr-endpoint.json`，由 host 子进程的
//!   `APIX_HR_CONFIG` 指向；扩展读不到配置就不注册工具（fail-safe）；
//! - 入参逐字段校验（长度 / 模型引用形状 / 技能条数），任何不合规 → 400 且不写库。
//!
//! 禁止扩展成通用宿主控制通道：这里不做文件、shell、任意 HTTP、会话/模型操作。

use std::io;
use std::path::Path;
use std::sync::Arc;

use serde_json::{json, Value};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tauri::Emitter;

use super::store::{now_ms, CompanyStore};
use super::types::Employee;

const MAX_BODY_BYTES: usize = 32 * 1024;
const TOKEN_HEADER: &str = "x-apix-hr-token";

/// 端点的两个事实：监听 url 与本轮 token。token 只落在 userData 的配置文件里。
pub struct HrEndpoint {
    url: String,
    token: String,
}

impl HrEndpoint {
    pub fn url(&self) -> &str {
        &self.url
    }

    /// 配置文件路径 —— host 子进程通过 `APIX_HR_CONFIG` 读它。
    pub fn config_path(user_data_dir: &Path) -> std::path::PathBuf {
        user_data_dir.join("company").join("hr-endpoint.json")
    }
}

/// 启动端点。失败不致命：招聘工具只是不出现（HR 会话照常能聊）。
/// `db_path` 是自己的连接：SQLite 允许多连接，招聘写库极少，用 busy timeout 兜住并发写。
pub fn start(db_path: &Path, user_data_dir: &Path, app: Option<tauri::AppHandle>) -> Result<Arc<HrEndpoint>, String> {
    let store = Arc::new(std::sync::Mutex::new(CompanyStore::open_with_busy(db_path)?));
    let listener = std::net::TcpListener::bind(("127.0.0.1", 0)).map_err(|e| format!("hr endpoint bind failed: {e}"))?;
    listener.set_nonblocking(true).map_err(|e| e.to_string())?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    let token = uuid::Uuid::new_v4().to_string();
    let endpoint = Arc::new(HrEndpoint {
        url: format!("http://127.0.0.1:{port}/hire"),
        token: token.clone(),
    });

    // 配置落盘：host 子进程按路径读；token 不进任何命令行/日志
    let dir = user_data_dir.join("company");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let cfg = json!({ "url": endpoint.url, "token": token });
    std::fs::write(HrEndpoint::config_path(user_data_dir), cfg.to_string()).map_err(|e| e.to_string())?;

    let token_for_loop = token.clone();
    tauri::async_runtime::spawn(async move {
        let listener = match TcpListener::from_std(listener) {
            Ok(l) => l,
            Err(err) => {
                eprintln!("[hr] listener adopt failed: {err}");
                return;
            }
        };
        loop {
            match listener.accept().await {
                Ok((stream, _)) => {
                    let store = Arc::clone(&store);
                    let token = token_for_loop.clone();
                    let app = app.clone();
                    tauri::async_runtime::spawn(async move {
                        if let Err(err) = serve_one(stream, &store, &token, app).await {
                            // 协议层错误只记一句，不打断端点
                            eprintln!("[hr] request failed: {err}");
                        }
                    });
                }
                Err(err) => {
                    eprintln!("[hr] accept failed: {err}");
                    tokio::time::sleep(std::time::Duration::from_millis(120)).await;
                }
            }
        }
    });

    Ok(endpoint)
}

async fn serve_one(mut stream: TcpStream, store: &std::sync::Mutex<CompanyStore>, token: &str, app: Option<tauri::AppHandle>) -> io::Result<()> {
    let mut buf = Vec::with_capacity(2048);
    let mut chunk = [0u8; 2048];
    // 读到 header 结束
    let header_end = loop {
        let n = stream.read(&mut chunk).await?;
        if n == 0 {
            return Ok(());
        }
        buf.extend_from_slice(&chunk[..n]);
        if let Some(pos) = find_header_end(&buf) {
            break pos;
        }
        if buf.len() > MAX_BODY_BYTES {
            return respond(&mut stream, 413, &json!({ "error": "body too large" })).await;
        }
    };

    let head = String::from_utf8_lossy(&buf[..header_end]).to_string();
    let mut lines = head.split("\r\n");
    let request_line = lines.next().unwrap_or("");
    let mut parts = request_line.split_whitespace();
    let method = parts.next().unwrap_or("");
    let path = parts.next().unwrap_or("");

    let mut content_length = 0usize;
    let mut header_token = String::new();
    for line in lines {
        let Some((k, v)) = line.split_once(':') else { continue };
        let key = k.trim().to_ascii_lowercase();
        let val = v.trim();
        if key == "content-length" {
            content_length = val.parse::<usize>().unwrap_or(0);
        } else if key == TOKEN_HEADER {
            header_token = val.to_string();
        }
    }
    if content_length > MAX_BODY_BYTES {
        return respond(&mut stream, 413, &json!({ "error": "body too large" })).await;
    }

    if method != "POST" || !path.starts_with("/hire") {
        return respond(&mut stream, 404, &json!({ "error": "not found" })).await;
    }
    if !constant_time_eq(header_token.as_bytes(), token.as_bytes()) {
        return respond(&mut stream, 401, &json!({ "error": "bad token" })).await;
    }

    // 读完 body
    let body_start = header_end + 4;
    let mut body = buf[body_start..].to_vec();
    while body.len() < content_length {
        let n = stream.read(&mut chunk).await?;
        if n == 0 {
            break;
        }
        body.extend_from_slice(&chunk[..n]);
        if body.len() > MAX_BODY_BYTES {
            return respond(&mut stream, 413, &json!({ "error": "body too large" })).await;
        }
    }
    body.truncate(content_length);

    let result = {
        let guard = store.lock().map_err(|_| io::Error::other("store poisoned"))?;
        hire(&guard, &body)
    };
    match result {
        Ok(employee) => {
            if let Some(app) = app {
                let _ = app.emit("company://changed", json!({ "kind": "employees", "employeeId": employee.id }));
            }
            respond(&mut stream, 200, &json!({ "employeeId": employee.id, "name": employee.name })).await
        }
        Err(err) => respond(&mut stream, 400, &json!({ "error": err })).await,
    }
}

/// Native HR approval path only. Never accept role grants from the HTTP tool.
/// The caller binds the original DM, revision and receipt in one transaction.
pub(super) fn register_confirmed_leader(store:&CompanyStore, draft:&super::organization::LeaderDraft, digest:&str)->Result<String,String>{
    use super::types::{StaffKind,HR_EMPLOYEE_ID};
    if store.conn.is_autocommit() || !store.get_employee(HR_EMPLOYEE_ID)?.is_some_and(|e|e.builtin && e.staff_kind==StaffKind::Hr){return Err("HR registration unavailable".into())}
    let id=uuid::Uuid::new_v4().to_string();
    let now=now_ms();
    store.upsert_employee(&Employee{
        id:id.clone(),staff_kind:StaffKind::ProjectLeader,name:draft.name.clone(),role:draft.role.clone(),purpose:draft.purpose.clone(),
        model_chain:draft.models.clone(),avatar:Some(super::organization::leader_avatar(&draft.name)),status:Default::default(),
        task:String::new(),system_prompt:draft.persona.clone(),skills:vec![],builtin:false,created_at:now,updated_at:now,
    })?;
    store.conn.execute("INSERT INTO hr_receipts(operation_key,fingerprint,employee_id) VALUES(?1,?2,?3)",rusqlite::params![format!("leader-card:{digest}"),digest,id]).map_err(|e|e.to_string())?;
    Ok(id)
}

/// 建档/修改：所有字段在这里收口校验，校验不过一律不写库。
/// `employeeId` 缺省 => 新建普通员工；传入 => 仅更新该普通员工（内置 HR/Leader 拒绝）。
fn hire(store: &CompanyStore, body: &[u8]) -> Result<Employee, String> {
    let v: Value = serde_json::from_slice(body).map_err(|e| format!("invalid json: {e}"))?;
    let target_id = match v.get("employeeId") {
        None | Some(Value::Null) => None,
        Some(_) => Some(field(&v, "employeeId", 128)?),
    };
    let text_opt = |key: &str, max: usize| -> Result<Option<String>, String> {
        match v.get(key) {
            None | Some(Value::Null) => Ok(None),
            Some(_) => Ok(Some(field(&v, key, max)?)),
        }
    };
    let name = text_opt("name", 40)?;
    let role = text_opt("role", 60)?;
    let purpose = text_opt("purpose", 2000)?;
    let persona_present = v.get("persona").is_some_and(|x| !x.is_null());
    let persona = optional_field(&v, "persona", 8000);
    let skills = if v.get("skills").is_some_and(|x| !x.is_null()) {
        Some(string_list(&v, "skills", 8, 24)?)
    } else {
        None
    };
    let chain = if v.get("modelChain").is_some_and(|x| !x.is_null()) {
        Some(string_list(&v, "modelChain", 4, 200)?)
    } else {
        None
    };
    for m in chain.as_deref().unwrap_or(&[]) {
        if !m.contains('/') || m.starts_with('/') || m.ends_with('/') || m.contains(char::is_whitespace) {
            return Err(format!("invalid model ref: {m}"));
        }
    }
    if target_id.is_none() {
        if name.is_none() || role.is_none() || purpose.is_none() {
            return Err("name, role and purpose are required".into());
        }
    } else if name.is_none() && role.is_none() && purpose.is_none() && !persona_present && skills.is_none() && chain.is_none() {
        return Err("no fields to update".into());
    }

    use rusqlite::{params, OptionalExtension};
    use sha2::{Sha256, Digest};
    let operation = if v.get("operationKey").is_some() { Some(field(&v, "operationKey", 512)?) } else { None };
    let tx = rusqlite::Transaction::new_unchecked(&store.conn, rusqlite::TransactionBehavior::Immediate).map_err(|e| e.to_string())?;
    let now = now_ms();
    let mut employee = if let Some(id) = &target_id {
        let mut e = store.get_employee(id)?.ok_or_else(|| "employee not found".to_string())?;
        if !e.executor() {
            return Err("Protected employee is read-only".into());
        }
        if let Some(v) = name { e.name = v; }
        if let Some(v) = role { e.role = v; }
        if let Some(v) = purpose { e.purpose = v; }
        if persona_present { e.system_prompt = persona; }
        if let Some(v) = skills { e.skills = v; }
        if let Some(v) = chain { e.model_chain = v; }
        e.updated_at = now;
        e
    } else {
        Employee {
            id: uuid::Uuid::new_v4().to_string(),
            name: name.unwrap_or_default(),
            role: role.unwrap_or_default(),
            purpose: purpose.unwrap_or_default(),
            model_chain: chain.unwrap_or_default(),
            avatar: None,
            status: Default::default(),
            task: String::new(),
            system_prompt: persona,
            skills: skills.unwrap_or_default(),
            staff_kind: Default::default(),
            builtin: false,
            created_at: now,
            updated_at: now,
        }
    };
    let normalized = if target_id.is_some() {
        serde_json::to_vec(&(&target_id, &employee.name, &employee.role, &employee.purpose, &employee.system_prompt, &employee.skills, &employee.model_chain)).map_err(|e| e.to_string())?
    } else {
        // Keep legacy create receipts byte-compatible.
        serde_json::to_vec(&(&employee.name, &employee.role, &employee.purpose, &employee.system_prompt, &employee.skills, &employee.model_chain)).map_err(|e| e.to_string())?
    };
    let fingerprint = Sha256::digest(normalized).iter().map(|b| format!("{b:02x}")).collect::<String>();
    let mut operation = operation;
    let mut authorized = true;
    if v.get("turnId").is_some() {
        let turn = field(&v, "turnId", 128)?;
        let (room, message, live): (String, String, bool) = tx.query_row(
            "SELECT t.room_id,m.id,t.status='running' AND r.archived=0 AND NOT EXISTS(SELECT 1 FROM work_settlements WHERE turn_id=t.id)
             FROM turns t JOIN rooms r ON t.room_id=r.id JOIN messages m ON m.id=t.trigger_message_id AND m.room_id=r.id
             JOIN work_dispatches d ON d.turn_id=t.id WHERE t.id=?1 AND t.employee_id='builtin-hr' AND m.author_kind='owner'
             AND EXISTS(SELECT 1 FROM json_each(r.employee_ids) WHERE value=t.employee_id)",
            [&turn], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?))).map_err(|_| "Missing HR instruction")?;
        operation = Some(json!(["hr-owner-v1", room, message]).to_string());
        authorized = live;
    }
    let update = target_id.is_some();
    if let Some(key) = &operation {
        let sql = if update {
            "SELECT fingerprint,employee_id FROM hr_update_receipts WHERE operation_key=?1"
        } else {
            "SELECT fingerprint,employee_id FROM hr_receipts WHERE operation_key=?1"
        };
        let prior: Option<(String, String)> = tx.query_row(sql, [key], |r| Ok((r.get(0)?, r.get(1)?))).optional().map_err(|e| e.to_string())?;
        if let Some((hash, id)) = prior {
            if hash != fingerprint {
                return Err("Hire invocation reused with different fields".into());
            }
            return store.get_employee(&id)?.ok_or_else(|| "Previous hire was removed; review the roster".to_string());
        }
    }
    if !authorized { return Err("Inactive HR instruction".into()); }
    store.upsert_employee(&employee)?;
    if let Some(key) = operation {
        let sql = if update {
            "INSERT INTO hr_update_receipts(operation_key,fingerprint,employee_id) VALUES(?1,?2,?3)"
        } else {
            "INSERT INTO hr_receipts(operation_key,fingerprint,employee_id) VALUES(?1,?2,?3)"
        };
        tx.execute(sql, params![key, fingerprint, employee.id]).map_err(|e| e.to_string())?;
    }
    tx.commit().map_err(|e| e.to_string())?;
    Ok(employee)
}

fn field(v: &Value, key: &str, max: usize) -> Result<String, String> {
    let s = v
        .get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| format!("{key} is required"))?;
    if s.chars().count() > max {
        return Err(format!("{key} is too long (max {max})"));
    }
    if s.contains('\u{0}') {
        return Err(format!("{key} contains control characters"));
    }
    Ok(s.to_string())
}

fn optional_field(v: &Value, key: &str, max: usize) -> String {
    v.get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .map(|s| s.chars().take(max).collect::<String>())
        .unwrap_or_default()
}

fn string_list(v: &Value, key: &str, max_items: usize, max_len: usize) -> Result<Vec<String>, String> {
    let Some(arr) = v.get(key) else { return Ok(Vec::new()) };
    let arr = arr.as_array().ok_or_else(|| format!("{key} must be an array"))?;
    if arr.len() > max_items {
        return Err(format!("{key} has too many items (max {max_items})"));
    }
    let mut out = Vec::new();
    for item in arr {
        let s = item.as_str().unwrap_or("").trim();
        if s.is_empty() {
            continue;
        }
        if s.chars().count() > max_len {
            return Err(format!("{key} item is too long (max {max_len})"));
        }
        out.push(s.to_string());
    }
    Ok(out)
}

fn find_header_end(buf: &[u8]) -> Option<usize> {
    buf.windows(4).position(|w| w == b"\r\n\r\n")
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

async fn respond(stream: &mut TcpStream, status: u16, body: &Value) -> io::Result<()> {
    let payload = body.to_string();
    let reason = match status {
        200 => "OK",
        400 => "Bad Request",
        401 => "Unauthorized",
        404 => "Not Found",
        413 => "Payload Too Large",
        _ => "Error",
    };
    let head = format!(
        "HTTP/1.1 {status} {reason}\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n",
        payload.len()
    );
    stream.write_all(head.as_bytes()).await?;
    stream.write_all(payload.as_bytes()).await?;
    stream.flush().await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn store() -> CompanyStore {
        CompanyStore::open_memory().expect("memory store")
    }

    fn body(v: Value) -> Vec<u8> {
        v.to_string().into_bytes()
    }

    #[test]
    fn hire_creates_employee_with_validated_fields() {
        let store = store();
        let emp = hire(
            &store,
            &body(json!({
                "name": "协议逆向工程师",
                "role": "逆向 · iOS 协议",
                "purpose": "还原 iOS 请求链路",
                "persona": "先给结论再给证据",
                "modelChain": ["openrouter/anthropic/claude-sonnet-4"],
                "skills": ["协议逆向", "TLS 指纹"],
            })),
        )
        .expect("hire ok");
        assert_eq!(emp.name, "协议逆向工程师");
        assert_eq!(emp.model_chain.len(), 1);
        assert_eq!(emp.skills, vec!["协议逆向".to_string(), "TLS 指纹".to_string()]);
        let listed = store.list_employees().expect("list");
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].id, emp.id);
    }

    #[test]
    fn receipt_is_atomic_and_only_reuses_the_same_hire_invocation() {
        let s=store();
        let request=|key:&str,name:&str|body(json!({"operationKey":key,"role":"design","name":name,"purpose":"ui"}));
        let first=hire(&s,&request("fixture:one","A")).unwrap();
        assert_eq!(hire(&s,&request("fixture:one","A")).unwrap().id,first.id);
        assert!(hire(&s,&request("fixture:one","B")).is_err());
        assert_ne!(hire(&s,&request("fixture:two","A")).unwrap().id,first.id);
        s.conn.execute_batch("CREATE TRIGGER reject_receipt BEFORE INSERT ON hr_receipts BEGIN SELECT RAISE(ABORT,'no space'); END").unwrap();
        assert!(hire(&s,&request("fixture:three","A")).is_err());
        assert_eq!(s.list_employees().unwrap().len(),2);
    }

    #[test]
    fn recovery_hire_uses_the_owner_message_across_calls_and_reopen() {
        let dir=tempfile::tempdir().unwrap(); let db=dir.path().join("company.db");
        let s=CompanyStore::open(&db).unwrap();
        s.conn.execute_batch("INSERT INTO rooms(id,kind,title,employee_ids,created_at,updated_at) VALUES('r','dm','test','[\"builtin-hr\"]',0,0);
        INSERT INTO messages(id,room_id,seq,author_kind,body,created_at) VALUES('msg','r',1,'owner','test',0);
        INSERT INTO turns(id,room_id,chain_id,trigger_message_id,employee_id,reason,status,created_at) VALUES('hr','r','c','msg','builtin-hr','owner-dm','running',0);
        INSERT INTO work_dispatches VALUES('hr',0);").unwrap();
        let request=|id:&str,name:&str|body(json!({"turnId":"hr","operationKey":id,"name":name,"role":"editor","purpose":"fixture"}));
        let first=hire(&s,&request("sdk1","A")).unwrap();drop(s);
        let s=CompanyStore::open(&db).unwrap();
        assert_eq!(hire(&s,&request("sdk2","A")).unwrap().id,first.id);
        assert!(hire(&s,&request("sdk3","B")).is_err());
        s.quarantine_interrupted().unwrap();
        assert_eq!(hire(&s,&request("sdk4","A")).unwrap().id,first.id);
        s.delete_employee(&first.id).unwrap();assert!(hire(&s,&request("sdk5","A")).is_err());
        assert!(s.list_employees().unwrap().is_empty());
    }
    #[test]
    fn hire_rejects_blank_name_and_bad_model_ref() {
        let store = store();
        assert!(hire(&store, &body(json!({ "name": "  ", "role": "r", "purpose": "p" }))).is_err());
        let err = hire(
            &store,
            &body(json!({ "name": "甲", "role": "r", "purpose": "p", "modelChain": ["no-provider-slash"] })),
        )
        .unwrap_err();
        assert!(err.contains("invalid model ref"), "{err}");
        assert!(store.list_employees().unwrap().is_empty(), "拒绝时不得落库");
    }

    #[test]
    fn hire_rejects_oversized_payload_fields() {
        let store = store();
        let long = "甲".repeat(41);
        assert!(hire(&store, &body(json!({ "name": long, "role": "r", "purpose": "p" }))).is_err());
        let many: Vec<String> = (0..9).map(|i| format!("s{i}")).collect();
        assert!(hire(&store, &body(json!({ "name": "甲", "role": "r", "purpose": "p", "skills": many }))).is_err());
    }

    #[test]
    fn concurrent_service_write_waits_for_immediate_hire_transaction() {
        let dir=tempfile::tempdir().unwrap();
        let db=dir.path().join("company.db");
        let main=CompanyStore::open(&db).unwrap();
        let endpoint=std::sync::Arc::new(std::sync::Mutex::new(CompanyStore::open_with_busy(&db).unwrap()));
        main.conn.execute_batch("BEGIN IMMEDIATE").unwrap();
        let worker={
            let endpoint=std::sync::Arc::clone(&endpoint);
            std::thread::spawn(move || {
                let store=endpoint.lock().unwrap();
                hire(&store,&body(json!({"operationKey":"standalone:concurrent","name":"Concurrent Hire","role":"editor","purpose":"fixture"})))
            })
        };
        std::thread::sleep(std::time::Duration::from_millis(150));
        main.conn.execute_batch("COMMIT").unwrap();
        let emp=worker.join().unwrap().expect("hire should wait for the write lock");
        assert_eq!(emp.name,"Concurrent Hire");
    }

    #[test]
    fn hire_employee_can_update_existing_ordinary_employee_but_not_builtins() {
        let store = store();
        let created = hire(&store, &body(json!({
            "operationKey": "standalone:create",
            "name": "协议逆向工程师",
            "role": "逆向",
            "purpose": "还原协议",
            "skills": ["rev-engine"],
            "modelChain": ["qoder/DeepSeek-Flash"],
        }))).unwrap();
        let updated = hire(&store, &body(json!({
            "operationKey": "standalone:update",
            "employeeId": created.id,
            "purpose": "还原协议并维护采集脚本",
            "skills": ["rev-engine", "xhs-capture"],
        }))).unwrap();
        assert_eq!(updated.id, created.id);
        assert_eq!(updated.name, "协议逆向工程师");
        assert_eq!(updated.purpose, "还原协议并维护采集脚本");
        assert_eq!(updated.skills, vec!["rev-engine".to_string(), "xhs-capture".to_string()]);
        assert_eq!(updated.model_chain, vec!["qoder/DeepSeek-Flash".to_string()]);
        // same operation key + same payload is idempotent
        let replay = hire(&store, &body(json!({
            "operationKey": "standalone:update",
            "employeeId": created.id,
            "purpose": "还原协议并维护采集脚本",
            "skills": ["rev-engine", "xhs-capture"],
        }))).unwrap();
        assert_eq!(replay.id, created.id);
        // reusing the same operation key with different fields is rejected
        assert!(hire(&store, &body(json!({
            "operationKey": "standalone:update",
            "employeeId": created.id,
            "purpose": "篡改",
        }))).is_err());
        // built-in / protected employees are read-only through HR
        let mut builtin = created.clone();
        builtin.id = "builtin-test".into();
        builtin.builtin = true;
        store.upsert_employee(&builtin).unwrap();
        assert!(hire(&store, &body(json!({
            "operationKey": "standalone:builtin",
            "employeeId": "builtin-test",
            "purpose": "篡改内置",
        }))).is_err());
        assert!(hire(&store, &body(json!({
            "operationKey": "standalone:missing",
            "employeeId": "no-such-employee",
            "purpose": "x",
        }))).is_err());
    }

    #[test]
    fn update_requires_fields_and_validates_limits() {
        let store = store();
        let created = hire(&store, &body(json!({
            "operationKey": "standalone:create2",
            "name": "甲",
            "role": "测试",
            "purpose": "测试",
        }))).unwrap();
        assert!(hire(&store, &body(json!({
            "operationKey": "standalone:empty-update",
            "employeeId": created.id,
        }))).is_err());
        assert!(hire(&store, &body(json!({
            "operationKey": "standalone:bad-skills",
            "employeeId": created.id,
            "skills": (0..9).map(|i| format!("s{i}")).collect::<Vec<_>>(),
        }))).is_err());
        assert_eq!(store.get_employee(&created.id).unwrap().unwrap().skills.len(), 0);
    }

    #[test]
    fn token_compare_is_exact() {
        assert!(constant_time_eq(b"abc", b"abc"));
        assert!(!constant_time_eq(b"abc", b"abd"));
        assert!(!constant_time_eq(b"abc", b"ab"));
    }
}
