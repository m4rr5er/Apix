//! core/fleet/check_runner — machine verification executor for check nodes.
//! Faithful port of fleetCheckRunner.ts: runs user-approved check commands in the
//! task workspace (visible on the plan card = authorized), exit 0 = pass.
//!
//! Shell selection: Leaders write check commands in Unix idiom (single quotes, &&, $VAR)
//! while Windows cmd.exe doesn't parse single quotes — `node -e '...'` shatters into
//! fragments and checks falsely fail forever (real case: `'!Number.isFinite' is not
//! recognized as an internal or external command` — workers reworking in vain over a
//! shell parsing error). Therefore Windows prefers Git bash; cmd is the fallback.

use std::process::Stdio;
use std::sync::OnceLock;
use std::time::Duration;

pub const CHECK_TIMEOUT_MS: u64 = 5 * 60 * 1000;
pub const OUTPUT_TAIL_CHARS: usize = 2000;

#[derive(Debug, Clone)]
pub struct CheckRunResult {
    pub pass: bool,
    pub output_tail: String,
    pub exit_code: Option<i32>,
    pub timed_out: bool,
}

/// Locate a usable bash (cached, None = absent).
/// `where bash` may find WSL's bash (System32\bash.exe) — that boots into the Linux side
/// where path semantics are entirely wrong; excluded.
fn resolve_bash() -> Option<&'static str> {
    static CACHED: OnceLock<Option<String>> = OnceLock::new();
    CACHED
        .get_or_init(|| {
            if cfg!(windows) {
                if let Ok(output) = std::process::Command::new("where.exe").arg("bash").output() {
                    if output.status.success() {
                        let stdout = String::from_utf8_lossy(&output.stdout);
                        if let Some(first) = stdout.lines().next().map(|l| l.trim()) {
                            if !first.is_empty() && !first.to_lowercase().contains("\\system32\\") {
                                return Some(first.to_string());
                            }
                        }
                    }
                }
                for p in [r"C:\Program Files\Git\bin\bash.exe", r"C:\Program Files (x86)\Git\bin\bash.exe"] {
                    if std::path::Path::new(p).exists() {
                        return Some(p.to_string());
                    }
                }
            }
            None
        })
        .as_deref()
}

fn tail_of(text: &str, max_chars: usize) -> String {
    let trimmed = text.trim();
    if trimmed.chars().count() <= max_chars {
        trimmed.to_string()
    } else {
        trimmed.chars().rev().take(max_chars).collect::<String>().chars().rev().collect()
    }
}

/// Run a check command in the workspace. bash presence → unix semantics; otherwise platform shell.
pub async fn run_check_command(command: &str, cwd: &str) -> CheckRunResult {
    let command = command.to_string();
    let cwd = cwd.to_string();
    // Spawn-blocking work on the blocking threadpool — keeps the async runtime unblocked.
    tokio::task::spawn_blocking(move || run_check_blocking(&command, &cwd)).await.unwrap_or_else(|e| CheckRunResult {
        pass: false,
        output_tail: format!("执行器线程异常：{e}"),
        exit_code: None,
        timed_out: false,
    })
}

fn run_check_blocking(command: &str, cwd: &str) -> CheckRunResult {
    let mut cmd = if let Some(bash) = resolve_bash() {
        let mut c = std::process::Command::new(bash);
        c.arg("-c").arg(command);
        c
    } else if cfg!(windows) {
        let mut c = std::process::Command::new("cmd.exe");
        c.arg("/c").arg(command);
        c
    } else {
        let mut c = std::process::Command::new("sh");
        c.arg("-c").arg(command);
        c
    };
    cmd.current_dir(cwd).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());

    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(e) => {
            return CheckRunResult { pass: false, output_tail: format!("spawn 失败：{e}"), exit_code: None, timed_out: false };
        }
    };

    // Read stdout+stderr concurrently into a shared buffer with tail clipping.
    let start = std::time::Instant::now();
    let timeout = Duration::from_millis(CHECK_TIMEOUT_MS);
    let mut output = String::new();
    let mut timed_out = false;

    // Simple two-thread pump: stderr on a thread, stdout on this one.
    let mut stderr_pipe = child.stderr.take();
    let stderr_handle = std::thread::spawn(move || {
        let mut buf = String::new();
        if let Some(pipe) = stderr_pipe.as_mut() {
            use std::io::Read;
            let _ = pipe.read_to_string(&mut buf);
        }
        buf
    });
    let mut stdout_pipe = child.stdout.take();
    let stdout_buf = {
        use std::io::Read;
        let mut buf = String::new();
        if let Some(pipe) = stdout_pipe.as_mut() {
            // Read in chunks so timeout polling stays possible.
            let mut chunk = [0u8; 4096];
            loop {
                if start.elapsed() > timeout {
                    timed_out = true;
                    let _ = child.kill();
                    break;
                }
                match pipe.read(&mut chunk) {
                    Ok(0) => break,
                    Ok(n) => {
                        buf.push_str(&String::from_utf8_lossy(&chunk[..n]));
                        if buf.len() > OUTPUT_TAIL_CHARS * 2 {
                            buf = tail_of(&buf, OUTPUT_TAIL_CHARS);
                        }
                    }
                    Err(_) => break,
                }
            }
        }
        buf
    };
    output.push_str(&stdout_buf);
    if let Ok(err_buf) = stderr_handle.join() {
        output.push_str(&err_buf);
    }

    if !timed_out {
        // Process may still be running if stdout closed early — wait with timeout polling.
        loop {
            match child.try_wait() {
                Ok(Some(_)) => break,
                Ok(None) => {
                    if start.elapsed() > timeout {
                        timed_out = true;
                        let _ = child.kill();
                        break;
                    }
                    std::thread::sleep(Duration::from_millis(25));
                }
                Err(_) => break,
            }
        }
    }

    let exit_code = child.wait().ok().and_then(|s| s.code());
    let tail = tail_of(&output, OUTPUT_TAIL_CHARS);
    let final_tail = if timed_out {
        format!("{tail}\n[超时 {}s 被终止]", CHECK_TIMEOUT_MS / 1000).trim().to_string()
    } else {
        tail
    };
    CheckRunResult { pass: exit_code == Some(0) && !timed_out, output_tail: final_tail, exit_code, timed_out }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tail_clipping_keeps_end() {
        let long = "x".repeat(5000);
        let tail = tail_of(&long, 100);
        assert_eq!(tail.chars().count(), 100);
    }

    #[tokio::test]
    async fn exit_zero_passes() {
        let dir = std::env::temp_dir().join(format!("apix-check-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let result = run_check_command("exit 0", dir.to_str().unwrap()).await;
        assert!(result.pass, "exit 0 must pass: {}", result.output_tail);
        assert_eq!(result.exit_code, Some(0));
    }

    #[tokio::test]
    async fn nonzero_fails_with_output_evidence() {
        let dir = std::env::temp_dir().join(format!("apix-check-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        // echo works in both bash and cmd.
        let result = run_check_command("echo evidence-marker && exit 3", dir.to_str().unwrap()).await;
        assert!(!result.pass);
        assert!(result.output_tail.contains("evidence-marker"), "output tail must carry evidence: {}", result.output_tail);
    }

    #[test]
    fn bash_resolution_excludes_wsl() {
        // On Windows with Git installed, resolve_bash should find a non-System32 bash or none.
        if let Some(bash) = resolve_bash() {
            assert!(!bash.to_lowercase().contains("\\system32\\"), "WSL bash must be excluded");
        }
    }
}
