//! pi-host sidecar lifecycle manager + multiplexed protocol client.
//!
//! Contract: docs/architecture/repository.md §3
//! - spawns host.mjs on demand, NDJSON over stdio with session routing
//! - command/response correlation by id; session events broadcast to subscribers
//! - idle timeout auto-shutdown; crash detection marks all sessions dead

pub mod locate;
use std::collections::HashMap;
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::Arc;
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin, Command};
use tokio::sync::{broadcast, oneshot, Mutex};

/// Events emitted by the host or the manager itself.
#[derive(Debug, Clone)]
pub enum PiHostEvent {
    /// A pi AgentSessionEvent forwarded from the host, keyed by our sessionId.
    SessionEvent { session_id: String, payload: Value },
    /// Security gate asks the operator to approve a tool call. Resolution returns
    /// through security_answer → host command → the extension's pending promise.
    SecurityAsk {
        session_id: String,
        ask_id: String,
        tool: String,
        detail: String,
        level: String,
    },
    /// A pending ask expired unanswered (host-side timeout, fail-closed).
    SecurityAskExpired { session_id: String, ask_id: String },
    /// Host process exited (expected or crash). `clean` true if shutdown was commanded.
    HostExited { clean: bool },
    /// Host lifecycle/log noise.
    Log { level: String, message: String },
}

#[derive(Debug)]
pub struct HostStatus {
    pub rss_mb: u64,
    pub heap_mb: u64,
    pub sessions: usize,
    pub session_ids: Vec<String>,
}

struct HostInner {
    generation: uuid::Uuid,
    child: Child,
    stdin: ChildStdin,
    pending: HashMap<String, oneshot::Sender<Value>>,
    approvals: HashMap<String, String>,
    last_activity: Instant,
}

pub struct PiHostConfig {
    /// Path to host.mjs
    pub host_script: PathBuf,
    /// Path to node executable
    pub node_exe: PathBuf,
    /// Value for Apix_PI_SDK_PATH injected into the host env
    pub pi_sdk_path: String,
    /// Idle timeout: host is shut down when no sessions exist for this long
    pub idle_timeout: Duration,
    /// HR 招聘工具的端点配置（`hr-endpoint.json`）。host 子进程经
    /// `APIX_HR_CONFIG` 拿到它；扩展读不到就不注册工具。
    pub hr_config_path: Option<PathBuf>,
}

type UsageSink = Arc<dyn Fn(Value) + Send + Sync>;

#[derive(Default, serde::Deserialize)]
#[serde(rename_all="camelCase")]
pub(crate) struct HostActivity {
    pub busy_session_ids: Vec<String>,
    pub operations: Vec<String>,
    pub approvals: Vec<String>,
}

pub struct PiHostManager {
    admission: tokio::sync::RwLock<()>,
    closed: std::sync::atomic::AtomicBool,
    usage_sink: Arc<std::sync::OnceLock<UsageSink>>,
    chat_sink: Arc<std::sync::OnceLock<UsageSink>>,
    config: PiHostConfig,
    policy: Option<PathBuf>,
    inner: Arc<Mutex<Option<HostInner>>>,
    event_tx: broadcast::Sender<PiHostEvent>,
    next_id: Arc<Mutex<u64>>,
}

impl PiHostManager {
    #[cfg(test)]
    pub fn new(config: PiHostConfig) -> Arc<Self> {
        Self::with_policy(config, None)
    }
    pub fn with_policy(config: PiHostConfig, policy: Option<PathBuf>) -> Arc<Self> {
        // capacity for token-level streaming bursts: qoder streams hundreds of message_update
// events per second across all sessions on this one bus; 512 was empirically insufficient
// (leader receivers lagged fatally during long plan generation — 2026-11-29 incident)
let (event_tx, _) = broadcast::channel(8192);
        Arc::new(Self {
            config,
            policy,
            usage_sink: Default::default(),
            chat_sink: Default::default(),
            admission: Default::default(),
            closed: Default::default(),
            inner: Arc::new(Mutex::new(None)),
            event_tx,
            next_id: Arc::new(Mutex::new(0)),
        })
    }

    pub(crate) fn on_chat_receipt(&self, sink: impl Fn(Value) + Send + Sync + 'static) {
        let _=self.chat_sink.set(Arc::new(sink));
    }
    pub(crate) fn on_company_usage(&self, sink: impl Fn(Value) + Send + Sync + 'static) {
        let _ = self.usage_sink.set(Arc::new(sink));
    }

    pub fn subscribe(&self) -> broadcast::Receiver<PiHostEvent> {
        self.event_tx.subscribe()
    }

    fn alloc_id(next: &Arc<Mutex<u64>>) -> String {
        // Caller holds no lock; small critical section.
        // Format keeps ids short and ordered.
        loop {
            if let Ok(mut guard) = next.try_lock() {
                *guard += 1;
                return format!("c{}", *guard);
            }
            std::thread::yield_now();
        }
    }

    /// Ensure the host process is running; spawn on demand.
    async fn ensure_host(&self) -> Result<(), String> {
        let mut guard = self.inner.lock().await;
        if let Some(inner) = guard.as_mut() {
            inner.last_activity = Instant::now();
            return Ok(());
        }

        let mut command = Command::new(&self.config.node_exe);
        command
            .arg("--expose-gc")
            // v1 importer reuse: the conversion engines run as TypeScript verbatim —
            // strip-only mode chokes on parameter properties, full transform handles them
            .arg("--experimental-transform-types")
            .arg(&self.config.host_script)
            .env("Apix_PI_SDK_PATH", &self.config.pi_sdk_path);
        if let Some(path) = &self.policy {
            command.env("Apix_SECURITY_CONFIG", path);
        }
        if let Some(cfg) = &self.config.hr_config_path {
            command.env("APIX_HR_CONFIG", cfg);
        }
        command
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);

        // node.exe is a console-subsystem binary — without CREATE_NO_WINDOW Windows
        // allocates a visible console window for it whenever the parent has none.
        #[cfg(windows)]
        {
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            command.creation_flags(CREATE_NO_WINDOW);
        }

        let mut child = command
            .spawn()
            .map_err(|e| format!("spawn pi-host failed: {e}"))?;

        let stdin = child.stdin.take().ok_or("pi-host stdin missing")?;
        let stdout = child.stdout.take().ok_or("pi-host stdout missing")?;
        let stderr = child.stderr.take().ok_or("pi-host stderr missing")?;

        let generation=uuid::Uuid::new_v4();
        let inner = HostInner {
            generation,
            child,
            stdin,
            pending: HashMap::new(),
            approvals: HashMap::new(),
            last_activity: Instant::now(),
        };
        *guard = Some(inner);

        // stdout reader: route responses to pending, forward events.
        let inner_arc = self.inner.clone();
        let event_tx = self.event_tx.clone();
        let usage_sink = self.usage_sink.clone();
        let chat_sink = self.chat_sink.clone();
        tokio::spawn(async move {
            let mut lines = BufReader::new(stdout).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                if line.trim().is_empty() {
                    continue;
                }
                let msg: Value = match serde_json::from_str(&line) {
                    Ok(v) => v,
                    Err(_) => continue,
                };
                if let Some(event) = msg.get("event").and_then(|e| e.as_str()) {
                    match event {
                        // Account before the matching reply or settlement. Never broadcast
                        // an internal receipt to the renderer or the session event bus.
                        "chat_receipt" => {
                            if let Some(sink)=chat_sink.get().cloned().filter(|_|line.len()<=256){
                                let _=tokio::task::spawn_blocking(move||sink(msg)).await;
                            }
                        }
                        "company_usage" => {
                            if let Some(sink) = usage_sink.get().cloned().filter(|_| line.len() <= 1024) {
                                let receipt = msg["receipt"].clone();
                                let _ = tokio::task::spawn_blocking(move || sink(receipt)).await;
                            }
                        }
                        "session_event" => {
                            let session_id = msg
                                .get("sessionId")
                                .and_then(|s| s.as_str())
                                .unwrap_or("")
                                .to_string();
                            let payload = msg.get("payload").cloned().unwrap_or(Value::Null);
                            let _ = event_tx.send(PiHostEvent::SessionEvent { session_id, payload });
                        }
                        "security_ask" => {
                            let get = |k: &str| msg.get(k).and_then(|v| v.as_str()).unwrap_or("").to_string();
                            // Bind the opaque UI handle to the emitting child and session.
                            let mut guard = inner_arc.lock().await;
                            let Some(child) = guard.as_mut().filter(|h| h.generation == generation) else { continue };
                            child.approvals.insert(get("askId"), get("sessionId"));
                            let _ = event_tx.send(PiHostEvent::SecurityAsk {
                                session_id: get("sessionId"),
                                ask_id: get("askId"),
                                tool: get("tool"),
                                detail: get("detail"),
                                level: get("level"),
                            });
                        }
                        "security_ask_expired" => {
                            let get = |k: &str| msg.get(k).and_then(|v| v.as_str()).unwrap_or("").to_string();
                            let mut guard = inner_arc.lock().await;
                            let Some(child) = guard.as_mut().filter(|h| h.generation == generation) else { continue };
                            child.approvals.remove(&get("askId"));
                            let _ = event_tx.send(PiHostEvent::SecurityAskExpired {
                                session_id: get("sessionId"),
                                ask_id: get("askId"),
                            });
                        }
                        "host_log" => {
                            let level = msg
                                .get("level")
                                .and_then(|s| s.as_str())
                                .unwrap_or("info")
                                .to_string();
                            let message = msg
                                .get("message")
                                .and_then(|s| s.as_str())
                                .unwrap_or("")
                                .to_string();
                            let _ = event_tx.send(PiHostEvent::Log { level, message });
                        }
                        _ => {}
                    }
                    continue;
                }
                if let Some(id) = msg.get("id").and_then(|i| i.as_str()) {
                    let mut guard = inner_arc.lock().await;
                    if let Some(inner) = guard.as_mut() {
                        if let Some(tx) = inner.pending.remove(id) {
                            let _ = tx.send(msg);
                        }
                    }
                }
            }
            // A retired child's delayed EOF must not retire its successor.
            let mut guard = inner_arc.lock().await;
            if guard.as_ref().is_none_or(|current|current.generation!=generation){return;}
            if let Some(mut inner) = guard.take() {
                // Freeze old sends before another host can take ownership.
                if let Some(sink)=chat_sink.get().cloned(){
                    let _=tokio::task::spawn_blocking(move||sink(json!({"hostLost":true}))).await;
                }
                let pending: Vec<oneshot::Sender<Value>> = inner.pending.drain().map(|(_, tx)| tx).collect();
                drop(guard);
                for tx in pending {
                    let _ = tx.send(json!({"ok": false, "error": "host process died"}));
                }
                let _ = event_tx.send(PiHostEvent::HostExited { clean: false });
            }
        });

        // stderr reader: fold into logs. In debug builds also mirror to a file —
        // the host dying silently in-app cost a full diagnostic round-trip;
        // this file is the forensic record (dev only, no secrets: pi writes
        // operational errors here, not user content).
        let event_tx2 = self.event_tx.clone();
        tokio::spawn(async move {
            let mut lines = BufReader::new(stderr).lines();
            #[cfg(debug_assertions)]
            let mut log_file = {
                let path = std::env::temp_dir().join("apix-pihost-stderr.log");
                std::fs::OpenOptions::new().create(true).append(true).open(path).ok()
            };
            while let Ok(Some(line)) = lines.next_line().await {
                #[cfg(debug_assertions)]
                if let Some(f) = log_file.as_mut() {
                    use std::io::Write;
                    let _ = writeln!(f, "{line}");
                }
                let _ = event_tx2.send(PiHostEvent::Log {
                    level: "stderr".into(),
                    message: line.chars().take(200).collect(),
                });
            }
        });

        Ok(())
    }

    /// Send a command and await the correlated response.
    pub async fn call(&self, cmd: Value) -> Result<Value, String> {
        self.call_with_timeout(cmd, Duration::from_secs(1800)).await
    }

    /// Timeout-parameterized variant — prompt ack retries need a much shorter
    /// ceiling than the generous 30-min default (see ipc.rs pi_prompt).
    pub async fn call_with_timeout(&self, cmd: Value, ceiling: Duration) -> Result<Value, String> {
        self.exchange(cmd, ceiling, true).await
    }

    // Hold admission through the write only. A long model response must not block inspection.
    async fn exchange(&self,cmd:Value,ceiling:Duration,start:bool)->Result<Value,String>{
        self.send_checked(ceiling, start, |_| Some(cmd)).await
    }

    // Form the decision after acquiring the child, so an old ask can never be
    // carried across a restart or wait behind another write after validation.
    async fn send_checked(
        &self,
        ceiling: Duration,
        start: bool,
        prepare: impl FnOnce(&mut HostInner) -> Option<Value>,
    ) -> Result<Value, String> {
        let permit = if start {
            let permit = self.admission.read().await;
            if self.closed.load(std::sync::atomic::Ordering::Acquire) {return Err("Exit in progress".into());}
            self.ensure_host().await?;
            Some(permit)
        }else{None};
        let id = Self::alloc_id(&self.next_id);
        let (tx, rx) = oneshot::channel();
        {
            let mut guard = self.inner.lock().await;
            let inner = guard.as_mut().ok_or("host unavailable")?;
            let Some(mut payload) = prepare(inner) else {
                return Ok(json!({"answered":false}));
            };
            payload["id"] = json!(id);
            inner.last_activity = Instant::now();
            inner.pending.insert(id.clone(), tx);
            let line = serde_json::to_string(&payload).map_err(|e| e.to_string())? + "\n";
            inner
                .stdin
                .write_all(line.as_bytes())
                .await
                .map_err(|e| format!("write to pi-host failed: {e}"))?;
        }

        drop(permit);
        // default 30-minute ceiling: agentic tool calls legitimately run for many
        // minutes (a 120.6s user command tripped the old 120s limit mid-turn).
        // Host death is detected through the crash channel independently — this
        // timeout only guards against a live-but-deadlocked host, so generosity
        // costs nothing. Short-ceiling callers (prompt ack) pass their own.
        let response = tokio::time::timeout(ceiling, rx)
            .await
            .map_err(|_| "pi-host response timeout".to_string())?
            .map_err(|_| "pi-host response channel dropped".to_string())?;

        if response.get("ok").and_then(|v| v.as_bool()) == Some(true) {
            Ok(response.get("data").cloned().unwrap_or(Value::Null))
        } else {
            Err(response
                .get("error")
                .and_then(|e| e.as_str())
                .unwrap_or("unknown pi-host error")
                .to_string())
        }
    }

    /// Convenience wrappers.
    pub async fn spawn_session(&self, session_id: &str, cwd: &str, session_file: Option<&str>) -> Result<Value, String> {
        self.spawn_session_full(session_id, cwd, session_file, None, None, None, None, true).await
    }

    /// Full spawn surface: per-session system prompt injection + model slot + tool allowlist
    /// (编排运行时). `tools` empty array = toolless text completion (leader doctrine:
    /// "你没有任何工具"); None = pi default tool set.
    pub async fn spawn_session_full(
        &self,
        session_id: &str,
        cwd: &str,
        session_file: Option<&str>,
        system_prompt: Option<&str>,
        model: Option<&str>,
        tools: Option<Vec<String>>,
        thinking_level: Option<&str>,
        boundary: bool,
    ) -> Result<Value, String> {
        self.spawn_session_ex(session_id, cwd, session_file, system_prompt, model, tools, thinking_level, boundary, false, false, None)
            .await
    }

    /// 同上，外加「是否带 HR 招聘工具」——只有 HR 会话为 true。
    #[allow(clippy::too_many_arguments)]
    pub async fn spawn_session_ex(
        &self,
        session_id: &str,
        cwd: &str,
        session_file: Option<&str>,
        system_prompt: Option<&str>,
        model: Option<&str>,
        tools: Option<Vec<String>>,
        thinking_level: Option<&str>,
        boundary: bool,
        hr_tool: bool,
        allow_continuation: bool,
        peer_consult: Option<bool>,
    ) -> Result<Value, String> {
        let mut cmd = json!({"cmd": "spawn_session", "sessionId": session_id, "cwd": cwd, "boundary": boundary});
        if let Some(file) = session_file {
            cmd["sessionFile"] = json!(file);
        }
        if let Some(prompt) = system_prompt {
            cmd["systemPrompt"] = json!(prompt);
        }
        if let Some(m) = model {
            cmd["model"] = json!(m);
        }
        if let Some(tl) = thinking_level {
            cmd["thinkingLevel"] = json!(tl);
        }
        if let Some(t) = tools {
            cmd["tools"] = json!(t);
        }
        if let Some(dynamic)=peer_consult {cmd["peerConsult"]=if dynamic {json!("request")} else {json!(true)};}
        if allow_continuation {cmd["workHandoff"]=json!(true);}
        if hr_tool {
            cmd["hrTool"] = json!(true);
        }
        self.call(cmd).await
    }

    pub async fn prompt(&self, session_id: &str, message: &str) -> Result<Value, String> {
        self.call(json!({"cmd": "prompt", "sessionId": session_id, "message": message})).await
    }

    /// Prompt with image attachments — paste/drop flows. Images are base64 data
    /// with mime types; host assembles pi's multi-part content array.
    pub async fn prompt_with_images(&self, session_id: &str, message: &str, images: Vec<Value>) -> Result<Value, String> {
        self.call(json!({"cmd": "prompt", "sessionId": session_id, "message": message, "images": images})).await
    }

    /// Interrupt the in-flight turn of a session.
    pub async fn abort(&self, session_id: &str) -> Result<Value, String> {
        self.call(json!({"cmd": "abort", "sessionId": session_id})).await
    }

    /// Mid-turn insertion. The host degrades atomically to a normal prompt when
    /// the turn has already ended (see host.mjs case "steer"), so both outcomes
    /// share the prompt's ack-fast timing — the 25s ceiling only guards a wedged
    /// host, exactly as in pi_prompt.
    pub async fn steer(&self, session_id: &str, message: &str, images: Vec<Value>, operation:&str) -> Result<Value, String> {
        let mut cmd = json!({"cmd": "steer", "sessionId": session_id, "message": message,"operation":operation});
        if !images.is_empty() {
            cmd["images"] = json!(images);
        }
        self.call_with_timeout(cmd, Duration::from_secs(25)).await
    }

    /// Export the session branch to a standalone HTML file — pi renders its own
    /// timeline faithfully, far beyond what a reimplementation could match.
    pub async fn export_html(&self, session_id: &str) -> Result<Value, String> {
        self.call(json!({"cmd": "export_html", "sessionId": session_id})).await
    }

    pub async fn import_scan(&self, source: &str, project_path: &str) -> Result<Value, String> {
        self.call(json!({"cmd": "import_scan", "source": source, "projectPath": project_path})).await
    }

    pub async fn import_run(&self, source: &str, project_path: &str, source_paths: Vec<String>) -> Result<Value, String> {
        self.call(json!({"cmd": "import_run", "source": source, "projectPath": project_path, "sourcePaths": source_paths})).await
    }

    /// Resolve a pending security ask — the operator's decision returns to the
    /// gate extension's awaiting promise inside the host.
    pub async fn security_answer(
        &self,
        ask_id: &str,
        allowed: bool,
        current: impl FnOnce(&str) -> bool,
    ) -> Result<Value, String> {
        // A stale click can only deny the old call. Never start a host to answer it.
        if self.inner.lock().await.is_none() {
            return Ok(json!({"answered":false}));
        }
        self.send_checked(Duration::from_secs(3), false, |child| {
            let session = child.approvals.remove(ask_id)?;
            let expired = allowed && !current(&session);
            Some(json!({"cmd":"security_answer", "askId":ask_id, "allowed":allowed && !expired, "expired":expired}))
        }).await
    }

    /// Session statistics: token usage, cost, message counts, context usage.
    pub async fn get_stats(&self, session_id: &str) -> Result<Value, String> {
        self.call(json!({"cmd": "get_stats", "sessionId": session_id})).await
    }

    /// Hot-switch the model of a live session (runtime-set-model parity).
    /// Resolution happens host-side through pi's own resolveCliModel.
    pub async fn set_model(&self, session_id: &str, model: &str, thinking_level: Option<&str>) -> Result<Value, String> {
        let mut cmd = json!({"cmd": "set_model", "sessionId": session_id, "model": model});
        if let Some(tl) = thinking_level {
            cmd["thinkingLevel"] = json!(tl);
        }
        self.call(cmd).await
    }

    pub async fn destroy_session(&self, session_id: &str) -> Result<Value, String> {
        self.call(json!({"cmd": "destroy_session", "sessionId": session_id})).await
    }

    /// Query the existing child through its existing stdio protocol, without activating idle hosts.
    pub(crate) async fn exit_activity(&self) -> Result<HostActivity,String>{
        if self.inner.lock().await.is_none(){return Ok(HostActivity::default())}
        let data=self.exchange(json!({"cmd":"host_status"}),Duration::from_secs(2),false).await?;
        serde_json::from_value(data).map_err(|e|e.to_string())
    }
    pub async fn busy_sessions(&self) -> Result<Vec<String>,String>{
        Ok(self.exit_activity().await?.busy_session_ids)
    }
    pub(crate) fn freeze_submissions(&self)->Result<tokio::sync::RwLockWriteGuard<'_,()>,String>{
        self.admission.try_write().map_err(|_|"Submission in progress".into())
    }
    pub(crate) fn close_submissions(&self){
        self.closed.store(true,std::sync::atomic::Ordering::Release);
    }

    pub async fn host_status(&self) -> Result<HostStatus, String> {
        let data = self.call(json!({"cmd": "host_status"})).await?;
        Ok(HostStatus {
            rss_mb: data.get("rssMB").and_then(|v| v.as_u64()).unwrap_or(0),
            heap_mb: data.get("heapMB").and_then(|v| v.as_u64()).unwrap_or(0),
            sessions: data.get("sessions").and_then(|v| v.as_u64()).unwrap_or(0) as usize,
            session_ids: data
                .get("sessionIds")
                .and_then(|v| v.as_array())
                .map(|a| a.iter().filter_map(|s| s.as_str().map(String::from)).collect())
                .unwrap_or_default(),
        })
    }

    /// Shutdown the host process if running. Clean exit notification.
    pub async fn shutdown(&self) {
        if self.inner.lock().await.is_none() {
            return;
        }
        let _ = self.exchange(json!({"cmd":"shutdown"}), Duration::from_secs(2),false).await;
        let mut guard = self.inner.lock().await;
        if let Some(mut inner) = guard.take() {
            let clean = matches!(tokio::time::timeout(Duration::from_secs(2),inner.child.wait()).await,Ok(Ok(status)) if status.success());
            let _ = self.event_tx.send(PiHostEvent::HostExited { clean });
        }
    }

    /// Idle reaper: when no sessions remain for `idle_timeout`, shut the host down.
    /// Intended to be spawned once by the caller.
    pub async fn run_idle_reaper(self: &Arc<Self>) {
        let tick = Duration::from_secs(30);
        loop {
            tokio::time::sleep(tick).await;
            let expired = {
                let guard = self.inner.lock().await;
                match guard.as_ref() {
                    Some(inner) => {
                        // Reap only when no sessions are registered at all.
                        // host_status round-trip would be noisy; use last_activity
                        // as a cheap proxy and confirm with a status call below.
                        inner.last_activity.elapsed() >= self.config.idle_timeout
                    }
                    None => false,
                }
            };
            if expired {
                let Ok(_permit)=self.freeze_submissions() else {continue};
                if let Ok(status) = self.exchange(json!({"cmd":"host_status"}),Duration::from_secs(2),false).await {
                    if status["sessions"]==0 && status["busySessionIds"].as_array().is_some_and(Vec::is_empty) {
                        self.shutdown().await;
                    } else {
                        // Activity happens through sessions; refresh activity marker.
                        let mut guard = self.inner.lock().await;
                        if let Some(inner) = guard.as_mut() {
                            inner.last_activity = Instant::now();
                        }
                    }
                }
            }
        }
    }
}
