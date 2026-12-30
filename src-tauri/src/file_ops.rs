use crate::{
    file_watch::changed,
    files::{self, in_background, registered_project},
};
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    sync::Mutex,
};
use tauri::AppHandle;

// Auch projektweites Ersetzen läuft durch dieselbe Schreibsperre.
static WRITES: Mutex<()> = Mutex::new(());
const CONFLICT: &str = "REVISION_CONFLICT: Die Datei hat sich geändert. Bitte lade sie erneut.";
fn failed(e: std::io::Error) -> String {
    format!("Dateioperation fehlgeschlagen: {e}")
}

fn linked(meta: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x400 != 0 {
            return true;
        }
    }
    meta.is_symlink()
}

// Nur die letzte Komponente eines neuen Ziels darf fehlen.
pub(crate) fn target(project: &Path, path: &str, new: bool) -> Result<PathBuf, String> {
    files::validate(path)?;
    let root = project.canonicalize().map_err(failed)?;
    let mut dest = root.clone();
    let mut parts = path.split('/').peekable();
    while let Some(name) = parts.next() {
        dest.push(name);
        let info = fs::symlink_metadata(&dest);
        if new && parts.peek().is_none() {
            return match info {
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(dest),
                Err(e) => Err(failed(e)),
                Ok(_) => Err("Das Ziel existiert bereits.".into()),
            };
        }
        let meta = info.map_err(failed)?;
        if linked(&meta) || (!meta.is_dir() && !meta.is_file()) {
            return Err("Verknüpfungen und Spezialdateien dürfen nicht geändert werden.".into());
        }
        dest = dest.canonicalize().map_err(failed)?;
        if !dest.starts_with(&root)
            || dest == root
            || dest
                .file_name()
                .is_some_and(|s| s.eq_ignore_ascii_case(".git"))
        {
            return Err("Dieser Pfad ist geschützt.".into());
        }
    }
    Ok(dest)
}

pub(crate) fn save(
    project: &Path,
    path: &str,
    text: &str,
    expected: &str,
) -> Result<String, String> {
    let _guard = WRITES.lock().map_err(|_| "Schreibsperre nicht verfügbar")?;
    let dest = target(project, path, false).map_err(|_| CONFLICT)?;
    let current = files::read(project, path)?;
    if current.revision.as_deref() != Some(expected) {
        return Err(CONFLICT.into());
    }
    if text.contains('\0')
        || text.len() + if current.bom { 3 } else { 0 } > files::MAX_SIZE as usize
    {
        return Err("Nur UTF-8-Text bis 1 MB kann gespeichert werden.".into());
    }
    let mut bytes = Vec::new();
    if current.bom {
        bytes.extend_from_slice(b"\xef\xbb\xbf")
    }
    bytes.extend_from_slice(text.as_bytes());
    let perms = dest.metadata().map_err(failed)?.permissions();
    if perms.readonly() {
        return Err("Die Datei ist schreibgeschützt.".into());
    }
    let mut tmp = tempfile::Builder::new()
        .prefix(".codlero-save-")
        .tempfile_in(dest.parent().ok_or("Ungültiges Ziel")?)
        .map_err(failed)?;
    tmp.write_all(&bytes).map_err(failed)?;
    tmp.as_file().set_permissions(perms).map_err(failed)?;
    tmp.as_file().sync_all().map_err(failed)?;
    if target(project, path, false).map_err(|_| CONFLICT)? != dest
        || files::read(project, path)
            .map_err(|_| CONFLICT)?
            .revision
            .as_deref()
            != Some(expected)
    {
        return Err(CONFLICT.into());
    }
    tmp.persist(dest).map_err(|e| failed(e.error))?;
    Ok(files::revision(&bytes))
}

fn create(root: &Path, path: &str, dir: bool) -> Result<(), String> {
    let dest = target(root, path, true)?;
    if dir {
        fs::create_dir(dest)
    } else {
        fs::File::create_new(dest).map(drop)
    }
    .map_err(failed)
}

fn relocate(root: &Path, path: &str, new_path: &str) -> Result<(), String> {
    let src = target(root, path, false)?;
    let dest = target(root, new_path, true)?;
    if dest.starts_with(&src) {
        return Err("Ein Ordner kann nicht in sich selbst verschoben werden.".into());
    }
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        let wide = |p: &Path| p.as_os_str().encode_wide().chain([0]).collect::<Vec<_>>();
        let (from, to) = (wide(&src), wide(&dest));
        // Beide Puffer sind nullterminiert und leben bis nach dem Aufruf.
        if unsafe { windows_sys::Win32::Storage::FileSystem::MoveFileW(from.as_ptr(), to.as_ptr()) }
            == 0
        {
            return Err(failed(std::io::Error::last_os_error()));
        }
        Ok(())
    }
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    {
        use rustix::fs::{CWD, RenameFlags, renameat_with};
        renameat_with(CWD, src, CWD, dest, RenameFlags::NOREPLACE).map_err(|e| failed(e.into()))
    }
    #[cfg(not(any(windows, target_os = "linux", target_os = "macos")))]
    {
        Err("Sicheres Verschieben wird hier nicht unterstützt.".into())
    }
}
fn recycle(root: &Path, path: &str) -> Result<(), String> {
    trash::delete(target(root, path, false)?)
        .map_err(|e| format!("Verschieben in den Papierkorb fehlgeschlagen: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn erstellen_verschieben_papierkorb() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        for p in [
            "",
            "..",
            "../x",
            "a/../x",
            "C:/temp",
            "/tmp",
            "x:y",
            r"x\y",
            "foo.",
            "NUL.txt",
            ".Git/config",
            "fehlt/datei",
        ] {
            assert!(target(root, p, true).is_err(), "{p}");
            assert!(target(root, p, false).is_err(), "{p}");
        }
        create(root, "a", true).unwrap();
        create(root, "test.txt", false).unwrap();
        assert!(create(root, "test.txt", false).is_err());
        assert!(relocate(root, "a", "a/b").is_err());
        assert!(relocate(root, "test.txt", "a").is_err());
        relocate(root, "test.txt", "a/b").unwrap();
        assert!(root.join("a/b").is_file());
        recycle(root, "a/b").unwrap();
        assert!(!root.join("a/b").exists());
    }
    #[test]
    fn revision_bom_und_binaerdateien() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let file = root.join("x");
        fs::write(&file, "\u{feff}Hallo\r\n").unwrap();
        let rev = files::read(root, "x").unwrap().revision.unwrap();
        let next = save(root, "x", "Welt\r\n", &rev).unwrap();
        assert_eq!(fs::read_to_string(&file).unwrap(), "\u{feff}Welt\r\n");
        assert_eq!(files::read(root, "x").unwrap().revision.unwrap(), next);
        fs::write(&file, "Extern").unwrap();
        assert!(
            save(root, "x", "alt", &next)
                .unwrap_err()
                .starts_with("REVISION_CONFLICT:")
        );
        assert_eq!(fs::read_to_string(&file).unwrap(), "Extern");
        for bytes in [[0, 1], [255, 254]] {
            fs::write(&file, bytes).unwrap();
            assert!(files::read(root, "x").unwrap().revision.is_none());
            assert!(save(root, "x", "alt", &files::revision(&bytes)).is_err());
            assert_eq!(fs::read(&file).unwrap(), bytes);
        }
    }
    #[test]
    fn nur_ein_speichervorgang_gewinnt() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        create(root, "x", false).unwrap();
        std::thread::scope(|s| {
            let a = s.spawn(|| save(root, "x", "A", &files::revision(b"")));
            let b = s.spawn(|| save(root, "x", "B", &files::revision(b"")));
            let results = [a.join().unwrap(), b.join().unwrap()];
            let stored = fs::read(root.join("x")).unwrap();
            assert!(stored == b"A" || stored == b"B");
            let mut ok = results.iter().filter_map(|r| r.as_ref().ok());
            assert_eq!(ok.next(), Some(&files::revision(&stored)));
            assert!(ok.next().is_none());
            assert!(
                results
                    .iter()
                    .any(|r| matches!(r, Err(e) if e.starts_with("REVISION_CONFLICT:")))
            );
        });
    }
}

#[derive(serde::Serialize)]
pub struct Saved {
    revision: String,
}
#[tauri::command]
pub async fn write_file(
    app: AppHandle,
    project_path: String,
    path: String,
    text: String,
    expected_revision: String,
) -> Result<Saved, String> {
    in_background(move || {
        let revision = save(
            &registered_project(&app, &project_path)?,
            &path,
            &text,
            &expected_revision,
        )?;
        changed(&app, project_path, path, "modified", None);
        Ok(Saved { revision })
    })
    .await
}

async fn mutate(
    app: AppHandle,
    project_path: String,
    path: String,
    new_path: Option<String>,
    op: fn(&Path, &str, &str) -> Result<(), String>,
    kind: &'static str,
) -> Result<(), String> {
    in_background(move || {
        let root = registered_project(&app, &project_path)?;
        let _guard = WRITES.lock().map_err(|_| "Schreibsperre nicht verfügbar")?;
        op(&root, &path, new_path.as_deref().unwrap_or_default())?;
        match new_path {
            Some(new) => changed(&app, project_path, new, kind, Some(path)),
            None => changed(&app, project_path, path, kind, None),
        }
        Ok(())
    })
    .await
}
#[tauri::command]
pub async fn create_file(app: AppHandle, project_path: String, path: String) -> Result<(), String> {
    mutate(
        app,
        project_path,
        path,
        None,
        |r, p, _| create(r, p, false),
        "created",
    )
    .await
}
#[tauri::command]
pub async fn create_dir(app: AppHandle, project_path: String, path: String) -> Result<(), String> {
    mutate(
        app,
        project_path,
        path,
        None,
        |r, p, _| create(r, p, true),
        "created",
    )
    .await
}
#[tauri::command]
pub async fn delete_entry(
    app: AppHandle,
    project_path: String,
    path: String,
) -> Result<(), String> {
    mutate(
        app,
        project_path,
        path,
        None,
        |r, p, _| recycle(r, p),
        "deleted",
    )
    .await
}
#[tauri::command]
pub async fn move_entry(
    app: AppHandle,
    project_path: String,
    path: String,
    new_path: String,
) -> Result<(), String> {
    mutate(app, project_path, path, Some(new_path), relocate, "moved").await
}
#[tauri::command]
pub async fn reveal_entry(
    app: AppHandle,
    project_path: String,
    path: String,
) -> Result<(), String> {
    in_background(move || {
        let root = registered_project(&app, &project_path)?;
        let dest = files::resolve(&root, &path)?;
        tauri_plugin_opener::reveal_item_in_dir(dunce::simplified(&dest))
            .map_err(|e| format!("Anzeigen fehlgeschlagen: {e}"))
    })
    .await
}
