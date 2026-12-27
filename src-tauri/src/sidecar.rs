//! Startet den Node-Hilfsprozess und spricht mit ihm über JSON-Zeilen.

use std::{
    path::{Path, PathBuf},
    process::Stdio,
    sync::{
        Arc,
        atomic::{AtomicU64, Ordering},
    },
    time::Duration,
};

use serde_json::{Value, json};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    process::{Child, ChildStdin, ChildStdout, Command},
    sync::Mutex,
    time::timeout,
};

const ONE_SHOT_TIMEOUT: Duration = Duration::from_secs(30);

pub type EventSink = Arc<dyn Fn(Value) + Send + Sync>;

struct Connection {
    id: u64,
    stdin: ChildStdin,
}

pub struct Sidecar {
    script: PathBuf,
    sink: EventSink,
    connection: Arc<Mutex<Option<Connection>>>,
    next_id: AtomicU64,
}

impl Sidecar {
    pub fn new(script: PathBuf, sink: EventSink) -> Self {
        Self {
            script,
            sink,
            connection: Arc::default(),
            next_id: AtomicU64::new(1),
        }
    }

    /// Schickt einen Befehl und startet den Hilfsprozess, falls er noch nicht läuft.
    pub async fn send(&self, message: &Value) -> Result<(), String> {
        let mut guard = self.connection.lock().await;
        if guard.is_none() {
            *guard = Some(self.start()?);
        }
        Self::write(&mut guard, message).await
    }

    /// Wie `send`, startet aber nichts. Läuft kein Hilfsprozess, gibt es nichts zu tun.
    pub async fn send_if_running(&self, message: &Value) -> Result<(), String> {
        let mut guard = self.connection.lock().await;
        if guard.is_none() {
            return Ok(());
        }
        Self::write(&mut guard, message).await
    }

    async fn write(guard: &mut Option<Connection>, message: &Value) -> Result<(), String> {
        let Some(connection) = guard.as_mut() else {
            return Err("Der Hilfsprozess läuft nicht.".into());
        };
        if let Err(err) = write_line(&mut connection.stdin, message).await {
            *guard = None;
            return Err(format!("Der Hilfsprozess ist nicht erreichbar: {err}"));
        }
        Ok(())
    }

    fn start(&self) -> Result<Connection, String> {
        let (mut child, stdin, stdout) = spawn_node(&self.script)?;
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let sink = self.sink.clone();
        let connection = self.connection.clone();

        tokio::spawn(async move {
            let mut lines = BufReader::new(stdout).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                // Zeilen, die kein Ereignis sind, gehören nicht zum Protokoll.
                if let Ok(event) = serde_json::from_str::<Value>(&line)
                    && event["type"].is_string()
                {
                    sink(event);
                }
            }
            let _ = child.kill().await;

            let mut guard = connection.lock().await;
            if guard.as_ref().is_some_and(|current| current.id == id) {
                *guard = None;
            }
            drop(guard);
            sink(json!({ "type": "exited" }));
        });

        Ok(Connection { id, stdin })
    }
}

/// Startet ein Skript für genau eine Anfrage und liefert dessen erste Antwortzeile.
pub async fn ask_once(script: &Path, request: &Value) -> Result<Value, String> {
    let (_child, mut stdin, stdout) = spawn_node(script)?;
    write_line(&mut stdin, request)
        .await
        .map_err(|err| format!("Der Hilfsprozess ist nicht erreichbar: {err}"))?;
    drop(stdin);

    let mut lines = BufReader::new(stdout).lines();
    let line = timeout(ONE_SHOT_TIMEOUT, lines.next_line())
        .await
        .map_err(|_| "Cursor antwortet nicht. Bitte versuche es noch einmal.".to_string())?
        .map_err(|err| err.to_string())?
        .ok_or("Der Hilfsprozess wurde ohne Antwort beendet. Wurde `npm install` ausgeführt?")?;
    serde_json::from_str(&line).map_err(|err| format!("Unverständliche Antwort: {err}"))
}

async fn write_line(stdin: &mut ChildStdin, message: &Value) -> std::io::Result<()> {
    let mut line = message.to_string();
    line.push('\n');
    stdin.write_all(line.as_bytes()).await?;
    stdin.flush().await
}

fn spawn_node(script: &Path) -> Result<(Child, ChildStdin, ChildStdout), String> {
    let mut command = Command::new("node");
    command
        .arg(script)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(if cfg!(debug_assertions) {
            Stdio::inherit()
        } else {
            Stdio::null()
        })
        .kill_on_drop(true);

    #[cfg(windows)]
    command.creation_flags(crate::CREATE_NO_WINDOW);

    let mut child = command.spawn().map_err(|err| {
        if err.kind() == std::io::ErrorKind::NotFound {
            "Node.js wurde nicht gefunden. Bitte installiere Node.js 22.13 oder neuer.".to_string()
        } else {
            format!("Der Hilfsprozess startet nicht: {err}")
        }
    })?;
    let stdin = child.stdin.take().ok_or("stdin fehlt")?;
    let stdout = child.stdout.take().ok_or("stdout fehlt")?;
    Ok((child, stdin, stdout))
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::sync::mpsc::{UnboundedReceiver, unbounded_channel};

    fn script(name: &str, source: &str) -> PathBuf {
        let path = std::env::temp_dir().join(format!("codlero-{}-{name}.mjs", std::process::id()));
        std::fs::write(&path, source).unwrap();
        path
    }

    fn sidecar(path: PathBuf) -> (Sidecar, UnboundedReceiver<Value>) {
        let (tx, rx) = unbounded_channel();
        let sink: EventSink = Arc::new(move |event| {
            let _ = tx.send(event);
        });
        (Sidecar::new(path, sink), rx)
    }

    async fn next(rx: &mut UnboundedReceiver<Value>) -> Value {
        timeout(Duration::from_secs(10), rx.recv())
            .await
            .expect("kein Ereignis erhalten")
            .unwrap()
    }

    const ECHO: &str = r#"
        import { createInterface } from "node:readline";
        createInterface({ input: process.stdin }).on("line", (line) => {
            const message = JSON.parse(line);
            if (message.type === "crash") process.exit(1);
            console.log("kein JSON");
            console.log(JSON.stringify({ type: "echo", text: message.text }));
        });
    "#;

    #[tokio::test]
    async fn leitet_ereignisse_weiter_und_ignoriert_anderes() {
        let (sidecar, mut rx) = sidecar(script("echo", ECHO));
        sidecar
            .send(&json!({ "type": "send", "text": "Grüße\nzweite Zeile" }))
            .await
            .unwrap();
        assert_eq!(
            next(&mut rx).await,
            json!({ "type": "echo", "text": "Grüße\nzweite Zeile" })
        );
    }

    #[tokio::test]
    async fn startet_nach_einem_absturz_neu() {
        let (sidecar, mut rx) = sidecar(script("crash", ECHO));
        sidecar.send(&json!({ "type": "crash" })).await.unwrap();
        assert_eq!(next(&mut rx).await["type"], "exited");

        sidecar
            .send(&json!({ "type": "send", "text": "wieder da" }))
            .await
            .unwrap();
        assert_eq!(next(&mut rx).await["text"], "wieder da");
    }

    #[tokio::test]
    async fn abbrechen_startet_keinen_prozess() {
        let (sidecar, mut rx) = sidecar(script("idle", ECHO));
        sidecar
            .send_if_running(&json!({ "type": "cancel" }))
            .await
            .unwrap();
        assert!(rx.try_recv().is_err());
        assert!(sidecar.connection.lock().await.is_none());
    }

    #[tokio::test]
    async fn einzelanfrage_liefert_die_antwort() {
        let path = script("once", ECHO);
        let path_json = script("once-json", r#"console.log(JSON.stringify({ ok: true }));"#);
        assert!(ask_once(&path, &json!({ "text": "x" })).await.is_err());
        assert_eq!(
            ask_once(&path_json, &json!({})).await.unwrap(),
            json!({ "ok": true })
        );
    }
}
