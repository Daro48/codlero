//! Projektfreigaben, Pfadprüfung und versionierte UTF-8-Dateien.

use std::{
    fs::{self, File},
    io::{ErrorKind, Read},
    path::{Component, Path, PathBuf},
};

use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{collections::HashMap, sync::Mutex};
use tauri::{AppHandle, Manager};

#[derive(Default)]
pub(crate) struct Projects(Mutex<HashMap<String, PathBuf>>);
impl Projects {
    pub(crate) fn register(&self, path: &str) -> Result<(), String> {
        let root = Path::new(path)
            .canonicalize()
            .map_err(|e| format!("Projekt nicht erreichbar: {e}"))?;
        self.0
            .lock()
            .map_err(|_| "Projektliste gesperrt")?
            .insert(path.into(), root);
        Ok(())
    }
}
pub(crate) fn registered_project(app: &AppHandle, path: &str) -> Result<PathBuf, String> {
    let root = crate::project_dir(app, path)?
        .canonicalize()
        .map_err(|e| format!("Projekt nicht erreichbar: {e}"))?;
    if app
        .state::<Projects>()
        .0
        .lock()
        .map_err(|_| "Projektliste gesperrt")?
        .get(path)
        != Some(&root)
    {
        return Err("Bitte öffne den Projektordner erneut.".into());
    }
    Ok(root)
}
pub(crate) fn revision(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

pub(crate) const MAX_SIZE: u64 = 1024 * 1024;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DirEntry {
    pub name: String,
    /// Relativ zum Projektordner, mit `/` als Trenner.
    pub path: String,
    pub is_dir: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileContent {
    pub text: Option<String>,
    pub size: u64,
    /// Warum es keinen Text gibt.
    pub reason: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub revision: Option<String>,
    #[serde(skip)]
    pub(crate) bom: bool,
}

#[tauri::command]
pub async fn list_dir(
    app: AppHandle,
    project_path: String,
    path: String,
) -> Result<Vec<DirEntry>, String> {
    in_background(move || list(&registered_project(&app, &project_path)?, &path)).await
}

#[tauri::command]
pub async fn read_file(
    app: AppHandle,
    project_path: String,
    path: String,
) -> Result<FileContent, String> {
    in_background(move || read(&registered_project(&app, &project_path)?, &path)).await
}

/// Große Ordner und langsame Laufwerke sollen die anderen Aufgaben nicht aufhalten.
pub(crate) async fn in_background<T: Send + 'static>(
    task: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(task)
        .await
        .map_err(|err| err.to_string())?
}

/// Löst einen relativen Pfad auf und lässt nichts außerhalb des Projektordners zu, auch nicht über Verknüpfungen.
pub(crate) fn validate(path: &str) -> Result<(), String> {
    for part in path.split('/') {
        let stem = part
            .split('.')
            .next()
            .unwrap_or("")
            .trim_end()
            .to_ascii_uppercase();
        if part.is_empty()
            || part.ends_with(['.', ' '])
            || part.eq_ignore_ascii_case(".git")
            || part
                .chars()
                .any(|c| c.is_control() || "\\:*?\"<>|".contains(c))
            || matches!(
                stem.as_str(),
                "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
            )
            || ["COM", "LPT"].iter().any(|p| {
                stem.strip_prefix(p)
                    .is_some_and(|s| s.chars().count() == 1 && "0123456789¹²³".contains(s))
            })
        {
            return Err("Ungültiger Pfad oder außerhalb des Projektordners.".into());
        }
    }
    Ok(())
}
pub(crate) fn resolve(project: &Path, path: &str) -> Result<PathBuf, String> {
    if !path.is_empty() {
        validate(path)?;
    }
    let outside = || "Dieser Pfad liegt außerhalb des Projektordners.".to_string();
    let failed = |err: std::io::Error| match err.kind() {
        ErrorKind::NotFound | ErrorKind::NotADirectory => {
            "Das gibt es nicht mehr. Es wurde gelöscht oder verschoben.".into()
        }
        _ => format!("Der Pfad lässt sich nicht öffnen: {err}"),
    };

    let root = project.canonicalize().map_err(failed)?;
    let mut target = root.clone();
    for part in Path::new(path).components() {
        let Component::Normal(name) = part else {
            return Err(outside());
        };
        target.push(name);
    }
    let real = target.canonicalize().map_err(failed)?;
    if real
        .strip_prefix(&root)
        .is_ok_and(|rel| !rel.iter().any(|s| s.eq_ignore_ascii_case(".git")))
    {
        Ok(real)
    } else {
        Err(outside())
    }
}

/// Der Inhalt eines Ordners, Unterordner zuerst.
fn list(project: &Path, path: &str) -> Result<Vec<DirEntry>, String> {
    let dir = resolve(project, path)?;
    let mut entries: Vec<DirEntry> = fs::read_dir(dir)
        .map_err(|err| format!("Der Ordner lässt sich nicht lesen: {err}"))?
        .flatten()
        .filter(|entry| !entry.file_name().eq_ignore_ascii_case(".git"))
        .map(|entry| {
            let name = entry.file_name().to_string_lossy().into_owned();
            let is_dir = entry.file_type().is_ok_and(|kind| {
                kind.is_dir()
                    || (kind.is_symlink()
                        && fs::metadata(entry.path()).is_ok_and(|target| target.is_dir()))
            });
            DirEntry {
                path: if path.is_empty() {
                    name.clone()
                } else {
                    format!("{path}/{name}")
                },
                name,
                is_dir,
            }
        })
        .collect();
    entries
        .sort_by_cached_key(|entry| (!entry.is_dir, entry.name.to_lowercase(), entry.name.clone()));
    Ok(entries)
}

pub(crate) fn read(project: &Path, path: &str) -> Result<FileContent, String> {
    let failed = |err: std::io::Error| format!("Die Datei lässt sich nicht lesen: {err}");
    let file = resolve(project, path)?;
    let info = fs::metadata(&file).map_err(failed)?;
    if !info.is_file() {
        return Err("Das ist keine Datei.".into());
    }

    let without_text = |size: u64, reason: &str| FileContent {
        text: None,
        size,
        reason: Some(reason.into()),
        revision: None,
        bom: false,
    };
    // Die Datei kann beim Lesen noch wachsen, deshalb zählt am Ende die gelesene Menge.
    let mut bytes = Vec::new();
    if info.len() <= MAX_SIZE {
        let opened = File::open(&file).map_err(failed)?;
        opened
            .take(MAX_SIZE + 1)
            .read_to_end(&mut bytes)
            .map_err(failed)?;
    }
    let size = info.len().max(bytes.len() as u64);
    if size > MAX_SIZE {
        return Ok(without_text(
            size,
            "Die Datei ist größer als 1 MB und wird deshalb nicht angezeigt.",
        ));
    }
    if bytes.contains(&0) {
        return Ok(without_text(
            size,
            "Das ist eine Binärdatei, sie lässt sich nicht als Text anzeigen.",
        ));
    }

    let Ok(text) = std::str::from_utf8(&bytes) else {
        return Ok(without_text(size, "Die Datei ist nicht UTF-8-kodiert."));
    };
    Ok(FileContent {
        revision: Some(revision(&bytes)),
        bom: text.starts_with('\u{feff}'),
        text: Some(text.strip_prefix('\u{feff}').unwrap_or(text).to_string()),
        size,
        reason: None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn gespeichertes_projekt_nach_neustart() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join("test.txt"), "Hallo").unwrap();
        let saved = crate::project::inspect(dir.path(), None).unwrap().path;
        for _ in 0..2 {
            let projects = Projects::default();
            let project = crate::project::inspect(Path::new(&saved), None).unwrap();
            projects.register(&project.path).unwrap();
            let root = projects.0.lock().unwrap()[&saved].clone();
            assert_eq!(list(&root, "").unwrap()[0].path, "test.txt");
            assert_eq!(
                read(&root, "test.txt").unwrap().text.as_deref(),
                Some("Hallo")
            );
        }
    }

    fn temp(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("codlero-{}-{name}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[cfg(windows)]
    fn link_dir(target: &Path, link: &Path) {
        // Anders als symbolische Links brauchen Junctions keine besonderen Rechte.
        let done = std::process::Command::new("cmd")
            .args(["/C", "mklink", "/J"])
            .args([link, target])
            .output()
            .unwrap();
        assert!(done.status.success());
    }

    #[cfg(unix)]
    fn link_dir(target: &Path, link: &Path) {
        std::os::unix::fs::symlink(target, link).unwrap();
    }

    #[test]
    fn listet_ordner_zuerst_und_laesst_git_aus() {
        let dir = temp("dateien-liste");
        for name in [".git", "src", "Docs"] {
            fs::create_dir(dir.join(name)).unwrap();
        }
        for name in ["b.txt", "A.txt", "c.txt", ".gitignore"] {
            fs::write(dir.join(name), "").unwrap();
        }
        let entries = list(&dir, "").unwrap();
        let names: Vec<_> = entries.iter().map(|entry| entry.name.as_str()).collect();
        assert_eq!(
            names,
            ["Docs", "src", ".gitignore", "A.txt", "b.txt", "c.txt"]
        );
        assert!(entries[1].is_dir && !entries[2].is_dir);
    }

    #[test]
    fn kommt_mit_umlauten_und_unterordnern_zurecht() {
        let dir = temp("dateien-umlaute");
        fs::create_dir_all(dir.join("Übung/Größe")).unwrap();
        fs::write(dir.join("Übung/Größe/schön.txt"), "\u{feff}Grüße\r\n").unwrap();

        assert_eq!(list(&dir, "").unwrap()[0].path, "Übung");
        let entries = list(&dir, "Übung/Größe").unwrap();
        assert_eq!(entries[0].path, "Übung/Größe/schön.txt");
        assert_eq!(
            read(&dir, &entries[0].path).unwrap().text.unwrap(),
            "Grüße\r\n"
        );
    }

    #[test]
    fn verlaesst_den_projektordner_nicht() {
        let base = temp("dateien-ausbruch");
        let dir = base.join("projekt");
        let secret = base.join("geheim");
        fs::create_dir_all(dir.join("src")).unwrap();
        fs::create_dir(&secret).unwrap();
        fs::write(secret.join("a.txt"), "geheim").unwrap();
        link_dir(&secret, &dir.join("link"));
        link_dir(&dir.join("src"), &dir.join("innen"));
        assert!(crate::file_ops::target(&dir, "link", false).is_err());
        assert!(crate::file_ops::save(&dir, "link/a.txt", "x", &revision(b"geheim")).is_err());
        assert_eq!(fs::read(secret.join("a.txt")).unwrap(), b"geheim");
        for path in ["link/neu", "innen/neu"] {
            assert!(crate::file_ops::target(&dir, path, true).is_err());
        }

        let absolute = secret.join("a.txt").to_string_lossy().into_owned();
        for path in [
            "../geheim/a.txt",
            "src/../../geheim/a.txt",
            "/a.txt",
            "link/a.txt",
            &absolute,
        ] {
            assert!(
                read(&dir, path).unwrap_err().contains("außerhalb"),
                "{path}"
            );
        }
        for path in ["..", "src/..", "/", "link"] {
            assert!(
                list(&dir, path).unwrap_err().contains("außerhalb"),
                "{path}"
            );
        }
        #[cfg(windows)]
        for path in [
            "..\\geheim\\a.txt",
            "C:a.txt",
            "C:\\Windows\\win.ini",
            "\\\\localhost\\c$\\a.txt",
        ] {
            assert!(
                read(&dir, path).unwrap_err().contains("außerhalb"),
                "{path}"
            );
        }

        // Verknüpfungen innerhalb des Projekts sind in Ordnung.
        assert!(list(&dir, "innen").unwrap().is_empty());
        assert!(list(&dir, "").unwrap().iter().all(|entry| entry.is_dir));
    }

    #[test]
    fn erklaert_warum_es_keinen_text_gibt() {
        let dir = temp("dateien-grenzen");
        fs::write(dir.join("bild.png"), [0x89, b'P', 0, 1]).unwrap();
        fs::write(dir.join("gross.txt"), vec![b'a'; MAX_SIZE as usize + 1]).unwrap();
        fs::write(dir.join("passt.txt"), vec![b'a'; MAX_SIZE as usize]).unwrap();
        fs::write(dir.join("leer.txt"), "").unwrap();

        let binary = read(&dir, "bild.png").unwrap();
        assert!(binary.text.is_none() && binary.reason.unwrap().contains("Binärdatei"));
        assert_eq!(binary.size, 4);
        let large = read(&dir, "gross.txt").unwrap();
        assert!(large.text.is_none() && large.reason.unwrap().contains("1 MB"));
        assert_eq!(large.size, MAX_SIZE + 1);
        assert_eq!(
            read(&dir, "passt.txt").unwrap().text.unwrap().len() as u64,
            MAX_SIZE
        );
        assert_eq!(read(&dir, "leer.txt").unwrap().text.unwrap(), "");

        assert!(read(&dir, "fehlt.txt").unwrap_err().contains("gelöscht"));
        assert!(read(&dir, "").is_err());
        assert!(list(&dir, "leer.txt").is_err());
    }
}
