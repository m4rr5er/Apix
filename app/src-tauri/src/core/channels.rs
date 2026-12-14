//! Local adapters may deliver text events, never commands. Sending to a model requires user review.
use super::extension_files as files;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::BTreeMap,
    path::PathBuf,
    sync::{Arc, Mutex},
    time::Duration,
};
use tauri::Emitter;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
};

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Route {
    pub account: String,
    pub owner: String,
    pub enabled: bool,
    pub events: Vec<String>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Message {
    channel: String,
    event: String,
    text: String,
}
#[derive(Clone, Serialize)]
struct Delivery {
    id: String,
    channel: String,
    event: String,
    owner: String,
    text: String,
    time: u64,
}
const IDS: [&str; 9] = [
    "feishu", "wechat", "dingtalk", "telegram", "discord", "qq", "slack", "github", "webhook",
];
const EVENTS: [&str; 4] = ["direct", "mention", "task", "approval"];
type Routes = BTreeMap<String, Route>;
struct Inner {
    routes: Routes,
    inbox: Vec<Delivery>,
    url: Option<String>,
    task: Option<tauri::async_runtime::JoinHandle<()>>,
}
pub struct Channels {
    file: PathBuf,
    inner: Arc<Mutex<Inner>>,
}
impl Drop for Channels {
    fn drop(&mut self) {
        if let Ok(mut inner) = self.inner.lock() {
            if let Some(t) = inner.task.take() {
                t.abort()
            }
        }
    }
}
impl Channels {
    pub fn new(dir: &std::path::Path) -> Self {
        Self {
            file: dir.join("extension-channels.json"),
            inner: Arc::new(Mutex::new(Inner {
                routes: Routes::new(),
                inbox: vec![],
                url: None,
                task: None,
            })),
        }
    }
    pub fn load(&self, app: &tauri::AppHandle) -> Result<(), String> {
        let mut inner = self.inner.lock().map_err(|_| "Channel lock failed")?;
        let (_, data) = files::config(&self.file)?;
        inner.routes = serde_json::from_value(data).map_err(|_| "Invalid channel configuration")?;
        self.sync(&mut inner, app)
    }
    fn sync(&self, inner: &mut Inner, app: &tauri::AppHandle) -> Result<(), String> {
        if !inner.routes.values().any(|r| r.enabled) {
            if let Some(t) = inner.task.take() {
                t.abort()
            }
            inner.url = None;
            return Ok(());
        }
        if inner.task.is_some() {
            return Ok(());
        }
        let listener = std::net::TcpListener::bind("127.0.0.1:0").map_err(|e| e.to_string())?;
        listener.set_nonblocking(true).map_err(|e| e.to_string())?;
        let addr = listener.local_addr().map_err(|e| e.to_string())?;
        let path = format!("/events/{}", uuid::Uuid::new_v4());
        inner.url = Some(format!("http://{addr}{path}"));
        let shared = Arc::clone(&self.inner);
        let handle = app.clone();
        inner.task = Some(tauri::async_runtime::spawn(async move {
            let Ok(listener) = TcpListener::from_std(listener) else {
                return;
            };
            while let Ok((mut stream, _)) = listener.accept().await {
                let _ = tokio::time::timeout(Duration::from_secs(4), async {
                    let ok = match read_event(&mut stream, &path).await {
                        Some(msg) => shared
                            .lock()
                            .is_ok_and(|mut state| deliver(&mut state, msg)),
                        None => false,
                    };
                    if ok {
                        let _ = handle.emit("arsenal://channels", ());
                    }
                    let status = if ok {
                        "202 Accepted"
                    } else {
                        "400 Bad Request"
                    };
                    let response = format!(
                        "HTTP/1.1 {status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n"
                    );
                    let _ = stream.write_all(response.as_bytes()).await;
                })
                .await;
            }
        }));
        Ok(())
    }
    pub fn snapshot(&self) -> Result<Value, String> {
        let state = self.inner.lock().map_err(|_| "Channel lock failed")?;
        Ok(json!({"routes":state.routes,"inbox":state.inbox,"listening":state.url.is_some()}))
    }
    pub fn url(&self) -> Result<String, String> {
        self.inner
            .lock()
            .map_err(|_| "Channel lock failed")?
            .url
            .clone()
            .ok_or_else(|| "No active routes".into())
    }
    pub fn configure(
        &self,
        id: &str,
        route: Option<Route>,
        app: &tauri::AppHandle,
    ) -> Result<(), String> {
        if !IDS.contains(&id) {
            return Err("Unknown channel".into());
        }
        let mut inner = self.inner.lock().map_err(|_| "Channel lock failed")?;
        let mut next = inner.routes.clone();
        if let Some(r) = route {
            if r.account.trim().is_empty()
                || r.account.len() > 200
                || r.owner.is_empty()
                || r.events.is_empty()
                || r.events.len() > 4
                || r.events.iter().any(|s| !EVENTS.contains(&s.as_str()))
            {
                return Err("Invalid route".into());
            }
            next.insert(id.into(), r);
        } else {
            next.remove(id);
        }
        let (old, _) = files::config(&self.file)?;
        let prev = std::mem::replace(&mut inner.routes, next);
        if let Err(e) = self
            .sync(&mut inner, app)
            .and_then(|_| files::save_config(&self.file, old.as_deref(), &json!(inner.routes)))
        {
            inner.routes = prev;
            let _ = self.sync(&mut inner, app);
            return Err(e);
        }
        if !inner.routes.contains_key(id) {
            inner.inbox.retain(|m| m.channel != id)
        }
        Ok(())
    }
    pub fn dismiss(&self, id: &str) -> Result<(), String> {
        let mut s = self.inner.lock().map_err(|_| "Channel lock failed")?;
        s.inbox.retain(|m| m.id != id);
        Ok(())
    }
}
fn deliver(s: &mut Inner, msg: Message) -> bool {
    let Some(route) = s.routes.get(&msg.channel) else {
        return false;
    };
    if !route.enabled
        || !route.events.contains(&msg.event)
        || msg.text.trim().is_empty()
        || msg.text.len() > 8192
        || s.inbox.len() >= 100
    {
        return false;
    }
    s.inbox.insert(
        0,
        Delivery {
            id: uuid::Uuid::new_v4().to_string(),
            channel: msg.channel,
            event: msg.event,
            text: msg.text,
            owner: route.owner.clone(),
            time: super::company::store::now_ms(),
        },
    );
    true
}
/// No CORS, no browser-originated requests, no redirects, chunked transfers or arbitrary paths.
async fn read_event(stream: &mut TcpStream, path: &str) -> Option<Message> {
    let mut buf = [0u8; 16384];
    let mut n = 0;
    let pos = loop {
        let count = stream.read(buf.get_mut(n..)?).await.ok()?;
        if count == 0 {
            return None;
        }
        n += count;
        if let Some(p) = buf[..n].windows(4).position(|w| w == b"\r\n\r\n") {
            break p;
        }
        if n >= 4096 {
            return None;
        }
    };
    if pos > 4096 {
        return None;
    }
    let mut lines = std::str::from_utf8(&buf[..pos]).ok()?.split("\r\n");
    if lines.next()? != format!("POST {path} HTTP/1.1") {
        return None;
    }
    let mut len = None;
    let mut json = false;
    for line in lines {
        let (key, value) = line.split_once(':')?;
        match key.to_ascii_lowercase().as_str() {
            "origin" | "transfer-encoding" => return None,
            "content-length" => {
                if len.is_some() {
                    return None;
                }
                len = Some(value.trim().parse::<usize>().ok()?)
            }
            "content-type" => json = value.trim().split(';').next()? == "application/json",
            _ => (),
        }
    }
    let size = len?;
    if !json || size > 12288 {
        return None;
    }
    let start = pos + 4;
    let end = start + size;
    if n < end {
        stream.read_exact(buf.get_mut(n..end)?).await.ok()?;
    }
    serde_json::from_slice(buf.get(start..end)?).ok()
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn routes_are_inert_until_configured_and_filter_events() {
        let dir = tempfile::tempdir().unwrap();
        let c = Channels::new(dir.path());
        let mut s = c.inner.lock().unwrap();
        let msg = |event: &str| Message {
            channel: "feishu".into(),
            event: event.into(),
            text: "hello".into(),
        };
        assert!(!deliver(&mut s, msg("mention")));
        s.routes.insert(
            "feishu".into(),
            Route {
                account: "office".into(),
                enabled: true,
                owner: "abc".into(),
                events: vec!["mention".into()],
            },
        );
        assert!(!deliver(&mut s, msg("direct")));
        assert!(deliver(&mut s, msg("mention")));
        assert_eq!(s.inbox[0].owner, "abc");
        s.routes.get_mut("feishu").unwrap().enabled = false;
        assert!(!deliver(&mut s, msg("mention")));
    }
}
