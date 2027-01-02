use crate::files::{in_background, registered_project};
use notify::{
    Config, Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher,
    event::{ModifyKind, RenameMode},
};
use std::{
    collections::HashMap,
    path::Path,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
        mpsc,
    },
    thread,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter, Manager};

#[derive(Clone, serde::Serialize, PartialEq, Debug)]
#[serde(rename_all = "camelCase")]
struct Change {
    project_path: String,
    path: String,
    kind: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    old_path: Option<String>,
}
const EVENT: &str = "codlero:file-changed";

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn gleiches_projekt_bleibt_im_zweiten_fenster_aktiv() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        let watches = Watches::default();
        let (tx, rx) = mpsc::channel();
        watches.start("main\0p".into(), &root, |_| {}).unwrap();
        watches.start("project-1\0p".into(), &root, move |c| {
            let _ = tx.send(c);
        }).unwrap();
        watches.close_window("main");
        assert_eq!(watches.0.lock().unwrap().len(), 1);
        std::fs::write(root.join("neu"), "x").unwrap();
        let change = rx.recv_timeout(Duration::from_secs(5)).unwrap();
        assert_eq!(change.project_path, "p");
        watches.close_window("project-1");
        assert!(watches.0.lock().unwrap().is_empty());
    }

    #[test]
    fn rekursiv_und_idempotent() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        std::fs::create_dir(root.join("src")).unwrap();
        let watches = Watches::default();
        let (tx, rx) = mpsc::channel();
        watches
            .start("p".into(), &root, move |c| {
                let _ = tx.send(c);
            })
            .unwrap();
        watches
            .start("p".into(), &root, |_| panic!("doppelt"))
            .unwrap();
        std::fs::write(root.join("src/a"), "a").unwrap();
        let deadline = Instant::now() + Duration::from_secs(5);
        loop {
            let event = rx
                .recv_timeout(deadline.saturating_duration_since(Instant::now()))
                .unwrap();
            if event.path == "src/a" && event.kind == "created" {
                break;
            }
        }
        let wait_for = |kind: &str| {
            let deadline = Instant::now() + Duration::from_secs(8);
            loop {
                let event = rx
                    .recv_timeout(deadline.saturating_duration_since(Instant::now()))
                    .unwrap();
                if event.path == "src/a" && event.kind == kind {
                    break;
                }
            }
        };
        std::fs::write(root.join("src/a"), "Änderung").unwrap();
        wait_for("modified");
        std::fs::remove_file(root.join("src/a")).unwrap();
        wait_for("deleted");
        watches.stop("p").unwrap();
        watches.stop("p").unwrap();
        assert!(watches.0.lock().unwrap().is_empty());
        for i in 0..3 {
            let (tx, rx) = mpsc::channel();
            watches
                .start("p".into(), &root, move |c| {
                    let _ = tx.send(c);
                })
                .unwrap();
            let path = format!("src/neu{i}");
            std::fs::write(root.join(&path), "x").unwrap();
            let deadline = Instant::now() + Duration::from_secs(5);
            loop {
                let change = rx
                    .recv_timeout(deadline.saturating_duration_since(Instant::now()))
                    .unwrap();
                if change.path == path && change.kind == "created" {
                    break;
                }
            }
            watches.stop("p").unwrap();
            assert!(rx.into_iter().all(|c| c.kind != "created"));
        }
    }
    #[test]
    fn umbenennung_und_duplikate() {
        let mut batch = Batch::default();
        let root = Path::new("root");
        for (mode, p) in [(RenameMode::From, "a"), (RenameMode::To, "b")] {
            batch.native(
                root,
                Event::new(EventKind::Modify(ModifyKind::Name(mode))).add_path(root.join(p)),
            );
        }
        batch.push("b".into(), "moved", Some("a".into()));
        assert_eq!(batch.changes, vec![("b".into(), "moved", Some("a".into()))]);
    }
}
enum Input {
    Native(Event),
    Own(Change),
    Reset,
    Stop,
}
struct Active {
    _watch: RecommendedWatcher,
    tx: mpsc::SyncSender<Input>,
    worker: Option<thread::JoinHandle<()>>,
}
impl Drop for Active {
    fn drop(&mut self) {
        let _ = self.tx.send(Input::Stop);
        if let Some(worker) = self.worker.take() {
            let _ = worker.join();
        }
    }
}
#[derive(Default)]
pub(crate) struct Watches(Mutex<HashMap<String, Active>>);
impl Watches {
    pub(crate) fn clear(&self) {
        if let Ok(mut map) = self.0.lock() {
            map.clear()
        }
    }
    fn start(
        &self,
        key: String,
        root: &Path,
        emit: impl Fn(Change) + Send + 'static,
    ) -> Result<(), String> {
        let mut map = self.0.lock().map_err(|_| "Überwachung gesperrt")?;
        if map.contains_key(&key) {
            return Ok(());
        }
        let (tx, rx) = mpsc::sync_channel(4096);
        let sender = tx.clone();
        let overflow = Arc::new(AtomicBool::new(false));
        let reset = overflow.clone();
        let mut watcher = RecommendedWatcher::new(
            move |result: notify::Result<Event>| {
                if sender
                    .try_send(result.map(Input::Native).unwrap_or(Input::Reset))
                    .is_err()
                {
                    reset.store(true, Ordering::Relaxed)
                }
            },
            Config::default().with_follow_symlinks(false),
        )
        .map_err(|e| format!("Überwachung nicht verfügbar: {e}"))?;
        watcher
            .watch(root, RecursiveMode::Recursive)
            .map_err(|e| format!("Überwachung fehlgeschlagen: {e}"))?;
        let root = root.to_owned();
        let project = key.split_once('\0').map_or(key.as_str(), |(_, p)| p).to_owned();
        let worker = thread::Builder::new()
            .name("Projektänderungen".into())
            .spawn(move || {
                loop {
                    let first = match rx.recv_timeout(Duration::from_secs(3)) {
                        Ok(input) => input,
                        Err(mpsc::RecvTimeoutError::Disconnected) => return,
                        Err(mpsc::RecvTimeoutError::Timeout) if root.is_dir() => continue,
                        Err(mpsc::RecvTimeoutError::Timeout) => Input::Reset,
                    };
                    let deadline = Instant::now() + Duration::from_millis(100);
                    let mut batch = Batch::default();
                    let mut item = first;
                    loop {
                        match item {
                            Input::Stop => return,
                            Input::Native(e) => batch.native(&root, e),
                            Input::Own(c) => batch.push(c.path, c.kind, c.old_path),
                            Input::Reset => batch.reset = true,
                        }
                        if Instant::now() >= deadline {
                            break;
                        }
                        let Ok(next) =
                            rx.recv_timeout(deadline.saturating_duration_since(Instant::now()))
                        else {
                            break;
                        };
                        item = next;
                    }
                    if let Some(from) = batch.from.take() {
                        batch.push(from, "deleted", None)
                    }
                    if batch.reset || overflow.swap(false, Ordering::Relaxed) {
                        batch.push(String::new(), "modified", None)
                    }
                    for (path, kind, old_path) in batch.changes {
                        emit(Change {
                            project_path: project.clone(),
                            path,
                            kind,
                            old_path,
                        })
                    }
                }
            })
            .map_err(|e| format!("Überwachung nicht gestartet: {e}"))?;
        map.insert(
            key,
            Active {
                _watch: watcher,
                tx,
                worker: Some(worker),
            },
        );
        Ok(())
    }
    pub fn close_window(&self, label: &str) {
        if let Ok(mut map) = self.0.lock() {
            map.retain(|key, _| !key.starts_with(&format!("{label}\0")));
        }
    }

    fn stop(&self, key: &str) -> Result<(), String> {
        self.0
            .lock()
            .map_err(|_| "Überwachung gesperrt")?
            .remove(key);
        Ok(())
    }
}

#[derive(Default)]
struct Batch {
    from: Option<String>,
    reset: bool,
    changes: Vec<(String, &'static str, Option<String>)>,
    last: HashMap<String, usize>,
}
fn hidden(path: &str) -> bool {
    path.split('/')
        .any(|p| p.eq_ignore_ascii_case(".git") || p.starts_with(".codlero-save-"))
}
impl Batch {
    fn push(&mut self, path: String, kind: &'static str, old: Option<String>) {
        if hidden(&path) {
            if let Some(from) = old {
                self.push(from, "deleted", None)
            }
            return;
        }
        if old.as_deref().is_some_and(hidden) {
            self.push(path, "modified", None);
            return;
        }
        if let Some(&i) = self.last.get(&path) {
            let prev = &self.changes[i];
            if (prev.1 == kind && prev.2 == old) || (kind == "modified" && prev.1 != "deleted") {
                return;
            }
        }
        if let Some(from) = &old {
            self.last.remove(from);
        }
        self.last.insert(path.clone(), self.changes.len());
        self.changes.push((path, kind, old))
    }
    fn native(&mut self, root: &Path, e: Event) {
        if e.need_rescan() {
            self.reset = true
        }
        let relative = |p: &std::path::PathBuf| {
            p.strip_prefix(root)
                .ok()?
                .to_str()
                .map(|s| s.replace('\\', "/"))
        };
        let mut paths = e.paths.iter().filter_map(relative);
        let Some(path) = paths.next() else { return };
        match e.kind {
            EventKind::Access(_) => (),
            EventKind::Modify(ModifyKind::Name(RenameMode::Both)) => {
                if let Some(to) = paths.next() {
                    self.from = None;
                    self.push(to, "moved", Some(path))
                }
            }
            EventKind::Modify(ModifyKind::Name(RenameMode::From)) => {
                if let Some(prev) = self.from.replace(path) {
                    self.push(prev, "deleted", None)
                }
            }
            EventKind::Modify(ModifyKind::Name(RenameMode::To)) => {
                if let Some(from) = self.from.take() {
                    self.push(path, "moved", Some(from))
                } else {
                    self.push(path, "created", None)
                }
            }
            EventKind::Create(_) => self.push(path, "created", None),
            EventKind::Remove(_) => self.push(path, "deleted", None),
            _ => self.push(path, "modified", None),
        }
    }
}

pub(crate) fn changed(
    app: &AppHandle,
    project_path: String,
    path: String,
    kind: &'static str,
    old_path: Option<String>,
) {
    let change = Change {
        project_path,
        path,
        kind,
        old_path,
    };
    if let Ok(map) = app.state::<Watches>().0.lock() {
        for (key, watch) in map.iter() {
            let Some((label, project)) = key.split_once('\0') else { continue };
            if project == change.project_path && watch.tx.try_send(Input::Own(change.clone())).is_err() {
                let _ = app.emit_to(label, EVENT, change.clone());
            }
        }
    }
}
#[tauri::command]
pub async fn watch_project(window: tauri::WebviewWindow, app: AppHandle, project_path: String) -> Result<(), String> {
    in_background(move || {
        let root = registered_project(&app, &project_path)?;
        let handle = app.clone();
        app.state::<Watches>()
            .start(format!("{}\0{project_path}", window.label()), &root, move |change| {
                let _ = handle.emit_to(window.label(), EVENT, change);
            })
    })
    .await
}
#[tauri::command]
pub async fn unwatch_project(window: tauri::WebviewWindow, app: AppHandle, project_path: String) -> Result<(), String> {
    // Auch nach Entfernung des Projektordners muss Abmelden funktionieren.
    in_background(move || app.state::<Watches>().stop(&format!("{}\0{project_path}", window.label()))).await
}
