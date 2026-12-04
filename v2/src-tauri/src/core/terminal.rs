//! core/terminal — PTY terminal sessions over portable-pty (ConPTY on Windows).
//! Port of TerminalSessionManager.ts semantics, v2 scope (WSL cut per blueprint):
//! - shell candidates: pwsh/powershell/cmd + git-bash detection, dedup, PATH probing
//! - data batching: flush at 16ms or 64k chars, whichever first — terminal rendering
//!   perf depends on it (xterm.js chokes on unbatched byte streams)
//! - replay buffer: 200k-char ring so reattach/redraw shows recent history
//! - reader thread per session (portable-pty reads block); lifecycle paired cleanup

use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use portable_pty::{native_pty_system, CommandBuilder, MasterPty, PtySize};
use serde::{Deserialize, Serialize};
use tokio::sync::broadcast;

pub const TERMINAL_BATCH_MS: u64 = 16;
pub const TERMINAL_BATCH_MAX_CHARS: usize = 64_000;
pub const MAX_TERMINAL_REPLAY_BUFFER: usize = 200_000;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ShellCandidate {
    pub shell: String,
    pub command: String,
    pub args: Vec<String>,
    pub available: bool,
}

/// Windows candidate list — v2 drops WSL detection (blueprint §7). Order = preference.
pub fn shell_candidates() -> Vec<ShellCandidate> {
    let mut candidates: Vec<ShellCandidate> = vec![
        ShellCandidate { shell: "pwsh".into(), command: "pwsh.exe".into(), args: vec![], available: false },
        ShellCandidate { shell: "powershell".into(), command: "powershell.exe".into(), args: vec![], available: false },
        ShellCandidate { shell: "cmd".into(), command: "cmd.exe".into(), args: vec![], available: false },
    ];
    for path in [r"C:\Program Files\Git\bin\bash.exe", r"C:\Program Files (x86)\Git\bin\bash.exe"] {
        if Path::new(path).exists() {
            candidates.push(ShellCandidate { shell: "git-bash".into(), command: path.into(), args: vec!["--login".into(), "-i".into()], available: false });
            break;
        }
    }
    // Dedupe by command+args, then probe availability.
    let mut seen = std::collections::HashSet::new();
    candidates.retain(|c| seen.insert(format!("{}\0{}", c.command, c.args.join("\0"))));
    for c in candidates.iter_mut() {
        c.available = is_command_available(&c.command);
    }
    candidates
}

/// Bare names resolve through PATH; paths check existence directly.
/// Probing must not spawn — existence checks only (no stray shell processes).
pub fn is_command_available(command: &str) -> bool {
    if command.contains('/') || command.contains('\\') {
        return Path::new(command).exists();
    }
    let path_var = std::env::var("PATH").unwrap_or_default();
    let exts = [".exe", ".cmd", ".bat", ""];
    for dir in path_var.split(';') {
        if dir.is_empty() {
            continue;
        }
        for ext in exts {
            if Path::new(dir).join(format!("{command}{ext}")).exists() {
                return true;
            }
        }
    }
    false
}

struct SessionInner {
    writer: Box<dyn Write + Send>,
    master: Box<dyn MasterPty + Send>,
    child: Box<dyn portable_pty::Child + Send + Sync>,
    replay: String,
    killed: bool,
}

pub struct TerminalSession {
    pub id: String,
    pub shell: String,
    pub cwd: String,
    inner: Arc<Mutex<SessionInner>>,
    /// Batched output stream — consumers (IPC layer) subscribe per session.
    pub output_tx: broadcast::Sender<String>,
}

impl TerminalSession {
    /// Write user input into the PTY.
    pub fn write(&self, data: &str) -> Result<(), String> {
        let mut inner = self.inner.lock().map_err(|_| "session lock poisoned")?;
        if inner.killed {
            return Err("terminal session is closed".into());
        }
        inner.writer.write_all(data.as_bytes()).map_err(|e| format!("pty write failed: {e}"))?;
        inner.writer.flush().map_err(|e| format!("pty flush failed: {e}"))?;
        Ok(())
    }

    pub fn resize(&self, cols: u16, rows: u16) -> Result<(), String> {
        let inner = self.inner.lock().map_err(|_| "session lock poisoned")?;
        inner.master.resize(PtySize { rows, cols, pixel_width: 0, pixel_height: 0 }).map_err(|e| format!("pty resize failed: {e}"))?;
        Ok(())
    }

    /// Replay buffer snapshot — reattach/redraw source.
    pub fn replay(&self) -> String {
        self.inner.lock().map(|i| i.replay.clone()).unwrap_or_default()
    }

    /// Kill the session: child tree + reader thread exits on EOF. Idempotent.
    pub fn kill(&self) -> Result<(), String> {
        let mut inner = self.inner.lock().map_err(|_| "session lock poisoned")?;
        if inner.killed {
            return Ok(());
        }
        inner.killed = true;
        let _ = inner.child.kill();
        Ok(())
    }

    pub fn is_alive(&self) -> bool {
        self.inner.lock().map(|i| !i.killed).unwrap_or(false)
    }
}

pub struct TerminalManager {
    sessions: Mutex<HashMap<String, Arc<TerminalSession>>>,
}

impl Default for TerminalManager {
    fn default() -> Self {
        Self::new()
    }
}

impl TerminalManager {
    pub fn new() -> Self {
        Self { sessions: Mutex::new(HashMap::new()) }
    }

    /// Spawn a shell session. Reader thread pumps bytes into the batching task;
    /// batching flushes per 16ms/64k into the session's broadcast channel.
    pub fn spawn(&self, cwd: &Path, shell_command: &str, shell_args: &[String], cols: u16, rows: u16) -> Result<Arc<TerminalSession>, String> {
        let pty_system = native_pty_system();
        let pair = pty_system
            .openpty(PtySize { rows, cols, pixel_width: 0, pixel_height: 0 })
            .map_err(|e| format!("openpty failed: {e}"))?;
        let mut cmd = CommandBuilder::new(shell_command);
        for arg in shell_args {
            cmd.arg(arg);
        }
        cmd.cwd(cwd);
        let child = pair.slave.spawn_command(cmd).map_err(|e| format!("shell spawn failed: {e}"))?;
        // Slave must drop after spawn — otherwise the master never sees EOF on child exit.
        drop(pair.slave);
        let master = pair.master;
        let writer = master.take_writer().map_err(|e| format!("pty writer failed: {e}"))?;
        let mut reader = master.try_clone_reader().map_err(|e| format!("pty reader failed: {e}"))?;

        let id = uuid::Uuid::new_v4().to_string();
        let (output_tx, _) = broadcast::channel(256);
        let inner = Arc::new(Mutex::new(SessionInner { writer, master, child, replay: String::new(), killed: false }));
        let session = Arc::new(TerminalSession {
            id: id.clone(),
            shell: shell_command.into(),
            cwd: cwd.to_string_lossy().to_string(),
            inner: Arc::clone(&inner),
            output_tx: output_tx.clone(),
        });

        // Reader thread: blocking reads → raw chunks into the batching channel.
        let (raw_tx, mut raw_rx) = tokio::sync::mpsc::unbounded_channel::<String>();
        let inner_for_reader = Arc::clone(&inner);
        std::thread::spawn(move || {
            let mut buf = [0u8; 8192];
            loop {
                match reader.read(&mut buf) {
                    Ok(0) => break, // EOF — child exited
                    Ok(n) => {
                        let chunk = String::from_utf8_lossy(&buf[..n]).to_string();
                        // Replay ring: append then trim from the front (char-boundary safe).
                        if let Ok(mut guard) = inner_for_reader.lock() {
                            guard.replay.push_str(&chunk);
                            if guard.replay.len() > MAX_TERMINAL_REPLAY_BUFFER {
                                let excess = guard.replay.len() - MAX_TERMINAL_REPLAY_BUFFER;
                                let len = guard.replay.len();
                                let mut cut = excess;
                                while cut < len && !guard.replay.is_char_boundary(cut) {
                                    cut += 1;
                                }
                                guard.replay.drain(..cut.min(len));
                            }
                        }
                        if raw_tx.send(chunk).is_err() {
                            break;
                        }
                    }
                    Err(_) => break,
                }
            }
        });

        // Batching task: coalesce raw chunks — flush at 16ms idle or 64k accumulated.
        tokio::spawn(async move {
            let mut pending = String::new();
            let mut interval = tokio::time::interval(Duration::from_millis(TERMINAL_BATCH_MS));
            loop {
                tokio::select! {
                    chunk = raw_rx.recv() => {
                        match chunk {
                            Some(c) => {
                                pending.push_str(&c);
                                if pending.len() >= TERMINAL_BATCH_MAX_CHARS {
                                    let out = std::mem::take(&mut pending);
                                    let _ = output_tx.send(out);
                                }
                            }
                            None => {
                                if !pending.is_empty() {
                                    let _ = output_tx.send(std::mem::take(&mut pending));
                                }
                                break;
                            }
                        }
                    }
                    _ = interval.tick() => {
                        if !pending.is_empty() {
                            let _ = output_tx.send(std::mem::take(&mut pending));
                        }
                    }
                }
            }
        });

        self.sessions.lock().map_err(|_| "manager lock poisoned")?.insert(id, Arc::clone(&session));
        Ok(session)
    }

    pub fn get(&self, id: &str) -> Option<Arc<TerminalSession>> {
        self.sessions.lock().ok()?.get(id).cloned()
    }

    pub fn list(&self) -> Vec<Arc<TerminalSession>> {
        self.sessions.lock().map(|s| s.values().cloned().collect()).unwrap_or_default()
    }

    /// Kill + remove. Paired cleanup is mandatory — no orphan shells.
    pub fn close(&self, id: &str) -> Result<(), String> {
        let session = self.sessions.lock().map_err(|_| "manager lock poisoned")?.remove(id);
        if let Some(s) = session {
            s.kill()?;
        }
        Ok(())
    }

    /// Shutdown hygiene: kill everything — app exit must not leak shell processes.
    pub fn close_all(&self) {
        let sessions: Vec<Arc<TerminalSession>> = self.sessions.lock().map(|mut s| s.drain().map(|(_, v)| v).collect()).unwrap_or_default();
        for s in sessions {
            let _ = s.kill();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shell_candidates_include_cmd_and_probe() {
        let candidates = shell_candidates();
        assert!(candidates.iter().any(|c| c.shell == "cmd"), "cmd always in candidates");
        let cmd = candidates.iter().find(|c| c.shell == "cmd").unwrap();
        assert!(cmd.available, "cmd.exe must resolve on any Windows machine");
        // Dedupe invariant: no duplicate command+args pairs.
        let mut seen = std::collections::HashSet::new();
        for c in &candidates {
            assert!(seen.insert(format!("{}|{}", c.command, c.args.join(","))), "no duplicates");
        }
    }

    #[test]
    fn command_availability_probing() {
        assert!(is_command_available("cmd.exe") || is_command_available("cmd"), "cmd resolvable through PATH");
        assert!(!is_command_available("definitely-not-a-real-shell-xyz"), "nonsense must not resolve");
    }

    #[tokio::test]
    async fn pty_session_echoes_roundtrip() {
        let manager = TerminalManager::new();
        let cwd = std::env::temp_dir();
        let session = manager.spawn(&cwd, "cmd.exe", &[], 80, 24).expect("cmd spawn must succeed on Windows");
        let mut rx = session.output_tx.subscribe();
        // ConPTY startup handshake: the shell emits VT queries (ESC[6n cursor-position
        // request) and BLOCKS until the terminal answers. In production xterm.js owns
        // VT responses (backend pipes bytes transparently — same as v1); the test must
        // emulate the xterm role. Answer every DSR with a fixed position report.
        let handshake = async {
            let deadline = std::time::Instant::now() + Duration::from_secs(5);
            while std::time::Instant::now() < deadline {
                if let Ok(Ok(chunk)) = tokio::time::timeout(Duration::from_millis(400), rx.recv()).await {
                    if chunk.contains("\x1b[6n") {
                        let _ = session.write("\x1b[1;1R");
                    } else {
                        return true; // real shell output — handshake complete
                    }
                }
            }
            false
        };
        assert!(handshake.await, "shell must progress past the VT handshake");
        // Unique marker round-trip proves write+read wiring end-to-end.
        let marker = format!("PTYOK{}", std::time::SystemTime::now().duration_since(std::time::SystemTime::UNIX_EPOCH).unwrap().as_millis() % 100000);
        session.write(&format!("echo {marker}\r")).unwrap();
        let collect = async {
            let mut acc = String::new();
            let deadline = std::time::Instant::now() + Duration::from_secs(10);
            while std::time::Instant::now() < deadline {
                match tokio::time::timeout(Duration::from_millis(500), rx.recv()).await {
                    Ok(Ok(chunk)) => {
                        acc.push_str(&chunk);
                        if acc.contains(&marker) {
                            return true;
                        }
                    }
                    _ => {}
                }
            }
            false
        };
        let got = collect.await;
        if !got {
            println!("DIAG replay buffer content: {:?}", session.replay().chars().take(600).collect::<String>());
        }
        assert!(got, "echo marker must round-trip through the PTY");
        manager.close(&session.id).unwrap();
        assert!(!session.is_alive(), "closed session reports dead");
    }

    #[tokio::test]
    async fn close_all_kills_everything() {
        let manager = TerminalManager::new();
        let cwd = std::env::temp_dir();
        let s1 = manager.spawn(&cwd, "cmd.exe", &[], 80, 24).unwrap();
        let s2 = manager.spawn(&cwd, "cmd.exe", &[], 80, 24).unwrap();
        manager.close_all();
        assert!(!s1.is_alive() && !s2.is_alive());
        assert!(manager.list().is_empty(), "close_all drains the registry");
    }
}
