//! Öffnet das Projekt, das im Terminal mit `codlero .` genannt wurde.

use std::{
    path::Path,
    sync::{Mutex, MutexGuard, PoisonError},
};

use tauri::{AppHandle, Emitter, Manager};

const OPEN_EVENT: &str = "open-project";

/// Der Ordner, den die Oberfläche noch abholen muss.
struct Waiting(Mutex<Option<String>>);

impl Waiting {
    fn folder(&self) -> MutexGuard<'_, Option<String>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

/// Muss vor allen anderen Plugins stehen, damit ein zweiter Aufruf sofort an die laufende App geht.
pub fn register(builder: tauri::Builder<tauri::Wry>) -> tauri::Builder<tauri::Wry> {
    let args: Vec<_> = std::env::args_os()
        .map(|arg| arg.to_string_lossy().into_owned())
        .collect();
    let cwd = std::env::current_dir().unwrap_or_default();
    let builder = builder.manage(Waiting(Mutex::new(requested_folder(&args, &cwd))));

    // Beim Entwickeln soll die App neben der fertigen Desktop-App starten können.
    if cfg!(debug_assertions) {
        return builder;
    }
    builder.plugin(tauri_plugin_single_instance::init(|app, args, cwd| {
        called_again(app, &args, Path::new(&cwd));
    }))
}

/// Läuft in der schon offenen App, wenn `codlero` noch einmal aufgerufen wird.
fn called_again(app: &AppHandle, args: &[String], cwd: &Path) {
    if let Some(window) = app.get_webview_window("main") {
        // Klappt das nicht, öffnet sich das Projekt trotzdem, nur eben im Hintergrund.
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
    let Some(folder) = requested_folder(args, cwd) else {
        return;
    };
    *app.state::<Waiting>().folder() = Some(folder);
    if let Err(err) = app.emit(OPEN_EVENT, ()) {
        eprintln!("Ereignis ging verloren: {err}");
    }
}

/// Liefert den genannten Ordner genau einmal. Ob er erlaubt ist, prüft danach `inspect_project`.
#[tauri::command]
pub fn take_project_to_open(app: AppHandle) -> Option<String> {
    app.state::<Waiting>().folder().take()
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
