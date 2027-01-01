//! Öffnet das Projekt, das im Terminal mit `codlero .` genannt wurde.

use std::{collections::HashMap, path::Path, sync::Mutex};
use tauri::{AppHandle, Manager, WebviewWindow, WebviewWindowBuilder};

#[derive(Default)]
struct Launches {
    next: u64,
    folders: HashMap<String, String>,
}

impl Launches {
    fn reserve(&mut self, folder: String) -> String {
        self.next += 1;
        let label = format!("project-{}", self.next);
        self.folders.insert(label.clone(), folder);
        label
    }

    fn take(&mut self, label: &str) -> Option<String> {
        self.folders.remove(label)
    }
}

type Waiting = Mutex<Launches>;

/// Muss vor allen anderen Plugins stehen, damit ein zweiter Aufruf sofort an die laufende App geht.
pub fn register(builder: tauri::Builder<tauri::Wry>) -> tauri::Builder<tauri::Wry> {
    let args: Vec<_> = std::env::args_os()
        .map(|arg| arg.to_string_lossy().into_owned())
        .collect();
    let cwd = std::env::current_dir().unwrap_or_default();
    let mut launches = Launches::default();
    if let Some(folder) = requested_folder(&args, &cwd) {
        launches.folders.insert("main".into(), folder);
    }
    let builder = builder.manage(Mutex::new(launches));

    // Beim Entwickeln soll die App neben der fertigen Desktop-App starten können.
    if cfg!(debug_assertions) {
        return builder;
    }
    builder.plugin(tauri_plugin_single_instance::init(|app, args, cwd| {
        // WebView2 darf beim Erstellen nicht den Windows-Nachrichtenloop blockieren.
        let handle = app.clone();
        std::thread::spawn(move || called_again(&handle, &args, Path::new(&cwd)));
    }))
}

/// Läuft in der schon offenen App, wenn `codlero` noch einmal aufgerufen wird.
fn called_again(app: &AppHandle, args: &[String], cwd: &Path) {
    if let Some(folder) = requested_folder(args, cwd) {
        let label = app.state::<Waiting>().lock().unwrap().reserve(folder);
        let mut config = app.config().app.windows[0].clone();
        config.label = label.clone();
        if let Err(err) = WebviewWindowBuilder::from_config(app, &config)
            .and_then(|builder| builder.build())
        {
            discard(app, &label);
            eprintln!("Projektfenster konnte nicht geöffnet werden: {err}");
        }
    } else if let Some(window) = app.get_webview_window("main")
        .or_else(|| app.webview_windows().into_values().next())
    {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

pub fn discard(app: &AppHandle, label: &str) {
    app.state::<Waiting>().lock().unwrap().take(label);
}

#[tauri::command]
pub fn take_project_to_open(window: WebviewWindow) -> Option<String> {
    window.state::<Waiting>().lock().unwrap().take(window.label())
}

/// Sucht den Ordner in den Argumenten eines Aufrufs. Das erste Argument ist das Programm selbst.
fn requested_folder(args: &[String], cwd: &Path) -> Option<String> {
    let folder = args
        .iter()
        .skip(1)
        // Windows liest `"C:\Mein Projekt\"` als Pfad mit einem Anführungszeichen am Ende.
        .map(|arg| if cfg!(windows) { arg.trim_end_matches('"') } else { arg })
        .find(|arg| !arg.is_empty() && !arg.starts_with('-'))?;
    let path = cwd.join(folder);
    // Fehlt der Ordner, meldet das später die Oberfläche.
    let real = path.canonicalize().unwrap_or(path);
    Some(without_prefix(&real.to_string_lossy()))
}

/// Entfernt das Präfix `\\?\`, das Windows beim Auflösen voranstellt. Viele Programme kennen es nicht.
fn without_prefix(path: &str) -> String {
    if let Some(share) = path.strip_prefix(r"\\?\UNC\") {
        return format!(r"\\{share}");
    }
    match path.strip_prefix(r"\\?\") {
        // Nur bei Laufwerken bleibt ohne das Präfix ein gültiger Pfad übrig.
        Some(rest) if rest.as_bytes().get(1) == Some(&b':') => rest.into(),
        _ => path.into(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    #[test]
    fn fenster_holen_unabhaengig_und_genau_einmal_ab() {
        let mut queue = Launches::default();
        queue.folders.insert("main".into(), "Start".into());
        let labels: Vec<_> = (0..100).map(|i| queue.reserve((i % 3).to_string())).collect();
        queue.take("main");
        queue.take(&labels[4]);
        let later = queue.reserve("Neu".into());
        for (i, label) in labels.iter().enumerate().rev() {
            assert_eq!(queue.take(label), (i != 4).then(|| (i % 3).to_string()));
            assert_eq!(queue.take(label), None);
        }
        assert_eq!(queue.take(&later).as_deref(), Some("Neu"));
    }

    fn temp(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("codlero-{}-{name}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn call(args: &[&str], cwd: &Path) -> Option<String> {
        let args: Vec<_> = ["codlero.exe"].iter().chain(args).map(|arg| arg.to_string()).collect();
        requested_folder(&args, cwd)
    }

    fn real(path: &Path) -> Option<String> {
        Some(without_prefix(path.canonicalize().unwrap().to_str().unwrap()))
    }

    #[test]
    fn findet_den_ordner_relativ_zum_aufruf() {
        let dir = temp("aufruf");
        let inner = dir.join("Größe & Übung");
        std::fs::create_dir_all(&inner).unwrap();

        assert_eq!(call(&["."], &inner), real(&inner));
        assert_eq!(call(&[".."], &inner), real(&dir));
        assert_eq!(call(&["Größe & Übung"], &dir), real(&inner));
        assert_eq!(call(&["./Größe & Übung/"], &dir), real(&inner));
        assert_eq!(call(&[inner.to_str().unwrap()], &std::env::temp_dir()), real(&inner));
        assert!(!call(&["."], &inner).unwrap().starts_with(r"\\?\"));
    }

    #[test]
    fn ueberspringt_optionen_und_kommt_ohne_ordner_aus() {
        let dir = temp("optionen");
        assert_eq!(call(&["--neu", "-v", ".", ".."], &dir), real(&dir));
        assert_eq!(call(&[], &dir), None);
        assert_eq!(call(&["--neu", ""], &dir), None);
        assert_eq!(requested_folder(&[], &dir), None);
    }

    #[test]
    fn liefert_fehlende_ordner_als_ganzen_pfad() {
        let dir = temp("fehlend");
        let missing = dir.join("gibt es nicht");
        assert_eq!(call(&["gibt es nicht"], &dir).as_deref(), missing.to_str());
    }

    #[cfg(windows)]
    #[test]
    fn verzeiht_ein_anfuehrungszeichen_am_ende() {
        let dir = temp("zeichen");
        let inner = dir.join("Mein Projekt");
        std::fs::create_dir_all(&inner).unwrap();
        assert_eq!(call(&["Mein Projekt\""], &dir), real(&inner));
    }

    #[test]
    fn entfernt_nur_das_praefix_von_windows() {
        assert_eq!(without_prefix(r"\\?\C:\Übung\a b"), r"C:\Übung\a b");
        assert_eq!(without_prefix(r"\\?\C:\"), r"C:\");
        assert_eq!(without_prefix(r"\\?\UNC\server\freigabe\projekt"), r"\\server\freigabe\projekt");
        assert_eq!(without_prefix(r"\\server\freigabe"), r"\\server\freigabe");
        assert_eq!(without_prefix(r"\\?\Volume{1}\a"), r"\\?\Volume{1}\a");
        assert_eq!(without_prefix("/home/a"), "/home/a");
    }
}
