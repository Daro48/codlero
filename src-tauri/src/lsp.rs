#[path = "lsp_process.rs"]
mod process;
use serde_json::{Value as V, json};
use std::{
    collections::HashMap,
    io::{BufRead, BufReader, Read, Write},
    path::PathBuf,
    sync::{
        Arc, Mutex,
        atomic::{AtomicU64, Ordering},
        mpsc,
    },
    time::Duration,
};
use tauri::{AppHandle, Emitter, State, Url};
use tokio::sync::oneshot;
type Reply = Result<V, String>;
const LIMIT: usize = 8 * 1024 * 1024;
const CLOSED: &str = "Sprachserver beendet oder überlastet.";
static NEXT: AtomicU64 = AtomicU64::new(1);

fn frame(reader: &mut impl BufRead) -> Option<V> {
    let mut length = None;
    let mut budget = 4096;
    loop {
        let mut line = String::new();
        let n = reader.by_ref().take(budget).read_line(&mut line).ok()? as u64;
        if n == 0 || n >= budget {
            return None;
        }
        budget -= n;
        if line == "\r\n" {
            break;
        }
        let (key, value) = line.split_once(':')?;
        if key.eq_ignore_ascii_case("Content-Length") {
            if length.is_some() {
                return None;
            }
            length = Some(value.trim().parse::<usize>().ok()?);
        }
    }
    let mut bytes = vec![0; length.filter(|n| *n <= LIMIT)?];
    reader.read_exact(&mut bytes).ok()?;
    let msg: V = serde_json::from_slice(&bytes).ok()?;
    (msg["jsonrpc"] == "2.0").then_some(msg)
}
fn write_frame(out: &mut impl Write, msg: &V) -> std::io::Result<()> {
    let bytes = serde_json::to_vec(msg)?;
    write!(out, "Content-Length: {}\r\n\r\n", bytes.len())?;
    out.write_all(&bytes)?;
    out.flush()
}
#[derive(Default)]
pub struct LspState {
    sessions: Mutex<HashMap<String, Arc<Session>>>,
    start: tokio::sync::Mutex<()>,
}
struct Session {
    project: String,
    language: String,
    base: String,
    process: Mutex<Option<process::Server>>,
    tx: mpsc::SyncSender<V>,
    pending: Mutex<HashMap<u32, oneshot::Sender<Reply>>>,
    docs: Mutex<HashMap<String, u64>>,
}
impl Session {
    fn send(&self, msg: V) -> Result<(), String> {
        self.tx.try_send(msg).map_err(|_| CLOSED.into())
    }
    fn notify(&self, method: &str, params: V) -> Result<(), String> {
        self.send(json!({"jsonrpc":"2.0","method":method,"params":params}))
    }
    fn cancel(&self, id: u32) {
        if self.pending.lock().unwrap().remove(&id).is_some() {
            let _ = self.notify("$/cancelRequest", json!({"id":id}));
        }
    }
    async fn call(&self, id: u32, method: &str, params: V) -> Reply {
        let (tx, rx) = oneshot::channel();
        {
            let mut pending = self.pending.lock().unwrap();
            if pending.len() >= 64 || pending.contains_key(&id) {
                return Err("Ungültige Anfrage-ID".into());
            }
            pending.insert(id, tx);
        }
        if let Err(e) = self.send(json!({"jsonrpc":"2.0","id":id,"method":method,"params":params}))
        {
            self.pending.lock().unwrap().remove(&id);
            return Err(e);
        }
        let wait = if method == "shutdown" { 500 } else { 15000 };
        match tokio::time::timeout(Duration::from_millis(wait), rx).await {
            Ok(Ok(reply)) => reply,
            Ok(Err(_)) => Err("Anfrage abgebrochen".into()),
            Err(_) => {
                self.cancel(id);
                Err("Zeitüberschreitung beim Sprachserver".into())
            }
        }
    }
    fn kill(&self) {
        self.process.lock().unwrap().take();
        self.pending.lock().unwrap().clear();
    }
    fn response(&self, msg: V) {
        if let Some(method) = msg["method"].as_str() {
            let id = &msg["id"];
            let result = match method {
                "workspace/configuration" => V::Array(
                    msg["params"]["items"]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .map(|_| V::Null)
                        .collect(),
                ),
                "window/workDoneProgress/create" | "workspace/diagnostic/refresh" => V::Null,
                _ => {
                    let _=self.send(json!({"jsonrpc":"2.0","id":id,"error":{"code":-32601,"message":"Nicht zugelassen"}}));
                    return;
                }
            };
            let _ = self.send(json!({"jsonrpc":"2.0","id":id,"result":result}));
        } else if let Some(id) = msg["id"].as_u64().and_then(|n| u32::try_from(n).ok()) {
            if let Some(tx) = self.pending.lock().unwrap().remove(&id) {
                let _ = tx.send(if msg.get("result").is_some() {
                    Ok(msg["result"].clone())
                } else {
                    Err(format!("Sprachserver: {}", msg["error"]["message"]))
                });
            }
        }
    }
    fn validate(&self, method: &str, p: &V, notify: bool) -> Result<(), String> {
        let err = "Unzulässige LSP-Anfrage";
        let doc = &p["textDocument"];
        let uri = doc["uri"].as_str().ok_or(err)?;
        let suffix = uri.strip_prefix(&self.base).ok_or(err)?;
        if !safe_path(suffix) || p.to_string().len() > LIMIT / 2 {
            return Err(err.into());
        }
        let mut docs = self.docs.lock().unwrap();
        if notify && method == "textDocument/didOpen" {
            let lang = doc["languageId"].as_str().ok_or(err)?;
            if (lang != self.language && !(lang == "javascript" && self.language == "typescript"))
                || !doc["text"].is_string()
                || docs.contains_key(uri)
                || docs.len() >= 512
            {
                return Err(err.into());
            }
            docs.insert(uri.into(), doc["version"].as_u64().ok_or(err)?);
            return Ok(());
        }
        let version = docs.get_mut(uri).ok_or(err)?;
        match (notify, method) {
            (true, "textDocument/didClose") => {
                docs.remove(uri);
            }
            (true, "textDocument/didChange") => {
                let next = doc["version"].as_u64().ok_or(err)?;
                if next <= *version || !p["contentChanges"][0]["text"].is_string() {
                    return Err(err.into());
                }
                *version = next;
            }
            (true, "textDocument/didSave") | (false, "textDocument/formatting") => {}
            (
                false,
                "textDocument/completion"
                | "textDocument/hover"
                | "textDocument/references"
                | "textDocument/definition"
                | "textDocument/rename",
            ) => {
                if !p["position"]["line"].is_u64()
                    || !p["position"]["character"].is_u64()
                    || (method == "textDocument/rename"
                        && !p["newName"].as_str().is_some_and(|s| s.len() <= 512))
                {
                    return Err(err.into());
                }
            }
            _ => return Err(err.into()),
        }
        Ok(())
    }
}
// Only per-session virtual file names constructed by the frontend, never paths from disk.
fn safe_path(s: &str) -> bool {
    !s.is_empty()
        && s.len() < 4096
        && s.split('/').all(|part| {
            !part.is_empty()
                && part != "."
                && part != ".."
                && part
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
        })
}
fn session(state: &LspState, project: &str, id: &str) -> Result<Arc<Session>, String> {
    state
        .sessions
        .lock()
        .unwrap()
        .get(id)
        .filter(|s| s.project == project)
        .cloned()
        .ok_or(CLOSED.into())
}

fn window_session(window: &tauri::WebviewWindow, state: &LspState, project: &str, id: &str) -> Result<Arc<Session>, String> {
    if !id.starts_with(&format!("{}-", window.label())) {
        return Err(CLOSED.into());
    }
    session(state, project, id)
}

pub fn close_window(state: &LspState, label: &str) {
    let prefix = format!("{label}-");
    state.sessions.lock().unwrap().retain(|id, session| {
        if id.starts_with(&prefix) {
            session.kill();
            return false;
        }
        true
    });
}

pub fn shutdown_all(state: &LspState) {
    for (_, s) in state.sessions.lock().unwrap().drain() {
        s.kill()
    }
}
impl Drop for LspState {
    fn drop(&mut self) {
        shutdown_all(self)
    }
}
fn root(app: &AppHandle, path: &str) -> Result<PathBuf, String> {
    crate::files::registered_project(app, path)
}
#[tauri::command]
pub fn lsp_detect(app: AppHandle, project_path: String) -> Reply {
    let dir = root(&app, &project_path)?;
    let mut result = json!({});
    for lang in ["typescript", "python", "rust"] {
        result[lang] = json!(process::detect(lang, &dir).is_some())
    }
    Ok(result)
}
#[tauri::command]
pub async fn lsp_start(
    window: tauri::WebviewWindow,
    app: AppHandle,
    state: State<'_, LspState>,
    project_path: String,
    language: String,
) -> Reply {
    let _guard = state.start.lock().await;
    let dir = root(&app, &project_path)?;
    let lang = if language == "javascript" {
        "typescript"
    } else {
        language.as_str()
    };
    let program = process::detect(lang, &dir).ok_or("Kein sicherer Sprachserver verfügbar")?;
    let id = format!(
        "{}-{}-{}",
        window.label(),
        std::process::id(),
        NEXT.fetch_add(1, Ordering::Relaxed)
    );
    let mut server = program.spawn(&id, &dir)?;
    let base = Url::from_directory_path(&server.dir)
        .map_err(|_| "Ungültiger Arbeitsordner")?
        .to_string();
    let mut input = server.child.stdin.take().unwrap();
    let mut output = BufReader::new(server.child.stdout.take().unwrap());
    let (tx, rx) = mpsc::sync_channel(64);
    let s = Arc::new(Session {
        project: project_path.clone(),
        language: lang.into(),
        base: base.clone(),
        tx,
        process: Mutex::new(Some(server)),
        pending: Mutex::default(),
        docs: Mutex::default(),
    });
    {
        let mut sessions = state.sessions.lock().unwrap();
        sessions.retain(|key, old| {
            if key.starts_with(&format!("{}-", window.label())) && old.language == lang {
                old.kill();
                false
            } else {
                true
            }
        });
        sessions.insert(id.clone(), s.clone());
    }
    std::thread::spawn(move || {
        while let Ok(msg) = rx.recv() {
            if write_frame(&mut input, &msg).is_err() {
                break;
            }
        }
    });
    let reader = s.clone();
    let sid = id.clone();
    std::thread::spawn(move || {
        let emit = |method: &str, params: &V| {
            let _ = app.emit_to(window.label(),
                "codlero:lsp-event",
                json!({"projectPath":project_path,"sessionId":sid,"method":method,"params":params}),
            );
        };
        while let Some(mut msg) = frame(&mut output) {
            if msg.get("id").is_some() {
                reader.response(msg)
            } else if msg["method"] == "textDocument/publishDiagnostics" {
                let Some(uri) = msg["params"]["uri"].as_str() else {
                    continue;
                };
                let Some(key) = reader
                    .docs
                    .lock()
                    .unwrap()
                    .keys()
                    .find(|open| same_document(open, uri))
                    .cloned()
                else {
                    continue;
                };
                msg["params"]["uri"] = V::String(key);
                emit("textDocument/publishDiagnostics", &msg["params"]);
            }
        }
        reader.kill();
        emit("exit", &V::Null);
    });
    let init = json!({"processId":std::process::id(),"rootUri":base,"capabilities":{
 "general":{"positionEncodings":["utf-16"]},"textDocument":{"publishDiagnostics":{"versionSupport":true},"synchronization":{"didSave":true}},
 "workspace":{"workspaceEdit":{"documentChanges":true}}},
 "initializationOptions":{"cargo":{"buildScripts":{"enable":false},"noDeps":true},"procMacro":{"enable":false},"checkOnSave":false,"linkedProjects":[],"disableAutomaticTypingAcquisition":true}});
    let result = async {
        let reply = s.call(0, "initialize", init).await?;
        let caps = &reply["capabilities"];
        if !caps.is_object() || caps["positionEncoding"].as_str().unwrap_or("utf-16") != "utf-16" {
            return Err("Inkompatibler Sprachserver".into());
        }
        s.notify("initialized", json!({}))?;
        Ok(json!({"sessionId":id,"capabilities":caps,"baseUri":base}))
    }
    .await;
    if result.is_err() {
        state.sessions.lock().unwrap().remove(&id);
        s.kill()
    }
    result
}
fn same_document(open: &str, uri: &str) -> bool {
    if open == uri {
        return true;
    }
    let drive = |s: &str| s.as_bytes().get(8).copied().filter(u8::is_ascii_alphabetic);
    open.starts_with("file:///")
        && uri.starts_with("file:///")
        && drive(open).is_some()
        && drive(open).map(|c| c.to_ascii_lowercase()) == drive(uri).map(|c| c.to_ascii_lowercase())
        && open[9..].starts_with(":/")
        && uri[9..]
            .strip_prefix(':')
            .or_else(|| uri[9..].strip_prefix("%3A"))
            .or_else(|| uri[9..].strip_prefix("%3a"))
            == Some(&open[10..])
}
#[tauri::command]
pub async fn lsp_request(
    window: tauri::WebviewWindow,
    app: AppHandle,
    state: State<'_, LspState>,
    project_path: String,
    session_id: String,
    request_id: u32,
    method: String,
    params: V,
) -> Reply {
    root(&app, &project_path)?;
    let s = window_session(&window, &state, &project_path, &session_id)?;
    if request_id == 0 || request_id == u32::MAX {
        return Err("Reservierte ID".into());
    }
    s.validate(&method, &params, false)?;
    s.call(request_id, &method, params).await
}
#[tauri::command]
pub fn lsp_notify(
    window: tauri::WebviewWindow,
    app: AppHandle,
    state: State<LspState>,
    project_path: String,
    session_id: String,
    method: String,
    params: V,
) -> Result<(), String> {
    root(&app, &project_path)?;
    let s = window_session(&window, &state, &project_path, &session_id)?;
    s.validate(&method, &params, true)?;
    s.notify(&method, params)
}
#[tauri::command]
pub fn lsp_cancel(
    window: tauri::WebviewWindow,
    state: State<LspState>,
    project_path: String,
    session_id: String,
    request_id: u32,
) -> Result<(), String> {
    if request_id != 0 && request_id != u32::MAX {
        window_session(&window, &state, &project_path, &session_id)?.cancel(request_id)
    }
    Ok(())
}
#[tauri::command]
pub async fn lsp_stop(
    window: tauri::WebviewWindow,
    state: State<'_, LspState>,
    project_path: String,
    session_id: String,
) -> Result<(), String> {
    let s = window_session(&window, &state, &project_path, &session_id)?;
    let _ = s.call(u32::MAX, "shutdown", V::Null).await;
    let _ = s.notify("exit", V::Null);
    tokio::time::sleep(Duration::from_millis(100)).await;
    s.kill();
    state.sessions.lock().unwrap().remove(&session_id);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn framing() {
        let mut buf = vec![];
        let msg = json!({"jsonrpc":"2.0","result":"Grüße 🐈"});
        write_frame(&mut buf, &msg).unwrap();
        assert_eq!(frame(&mut &buf[..]), Some(msg));
        for data in [
            "Content-Length: 99999999\r\n\r\n",
            "Content-Length: 3\r\nContent-Length: 5\r\n\r\nabc",
            "Content-Length: 4\r\n\r\n{}",
        ] {
            assert!(frame(&mut data.as_bytes()).is_none())
        }
    }
    #[test]
    fn boundaries() {
        assert!(same_document("file:///C:/x.rs", "file:///c%3A/x.rs"));
        assert!(!same_document("file:///C:/x.rs", "file:///c%3A/X.rs"));
        assert!(safe_path("src/main.rs"));
        for bad in ["../x", "file:///tmp/x", "%2e%2e/x", "C:\\a", "/x", "a//b"] {
            assert!(!safe_path(bad))
        }
        assert!(process::detect("cmd", std::path::Path::new(".")).is_none());
    }
    #[test]
    fn cancel_and_shutdown() {
        let (tx, rx) = mpsc::sync_channel(2);
        let s = Arc::new(Session {
            project: "a".into(),
            language: "rust".into(),
            base: "file:///a/".into(),
            process: Mutex::new(None),
            tx,
            pending: Mutex::default(),
            docs: Mutex::default(),
        });
        let state = LspState::default();
        state
            .sessions
            .lock()
            .unwrap()
            .insert("id".into(), s.clone());
        assert!(session(&state, "b", "id").is_err());
        let p = json!({"textDocument":{"uri":"file:///a/x.rs","languageId":"rust","version":1,"text":""}});
        assert!(s.validate("textDocument/didOpen", &p, true).is_ok());
        assert!(s.validate("workspace/executeCommand", &p, false).is_err());
        assert!(s.validate("textDocument/didChange", &p, true).is_err());
        let changed = json!({"textDocument":{"uri":"file:///a/x.rs","version":2},"contentChanges":[{"text":"x"}]});
        assert!(s.validate("textDocument/didChange", &changed, true).is_ok());
        assert!(
            s.validate("textDocument/didChange", &changed, true)
                .is_err()
        );
        assert!(s.validate("textDocument/didClose", &p, true).is_ok());
        assert!(s.validate("textDocument/didSave", &p, true).is_err());
        let (sender, mut result) = oneshot::channel();
        s.pending.lock().unwrap().insert(12, sender);
        s.cancel(12);
        assert!(result.try_recv().is_err());
        assert_eq!(rx.try_recv().unwrap()["params"]["id"], 12);
        shutdown_all(&state);
        assert!(session(&state, "a", "id").is_err());
    }
}
