//! Prüft den Ordner, in dem die Agenten arbeiten sollen.

use std::path::{Path, PathBuf};

use serde::Serialize;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Project {
    pub path: String,
    pub name: String,
    pub is_empty: bool,
}

/// Agenten ändern Dateien ohne Rückfrage. Ganze Laufwerke und der Benutzerordner sind deshalb tabu.
pub fn inspect(path: &Path, home: Option<PathBuf>) -> Result<Project, String> {
    if !path.is_absolute() || !path.is_dir() {
        return Err(format!("Diesen Ordner gibt es nicht: {}", path.display()));
    }
    let real = path.canonicalize().map_err(|err| err.to_string())?;
    let is_home = home
        .and_then(|home| home.canonicalize().ok())
        .is_some_and(|home| home.starts_with(&real));

    let (Some(name), false) = (real.file_name(), is_home) else {
        return Err("Bitte wähle einen einzelnen Projektordner, kein Laufwerk und keinen Benutzerordner.".into());
    };
    let is_empty = std::fs::read_dir(path)
        .map_err(|err| format!("Der Ordner lässt sich nicht lesen: {err}"))?
        .next()
        .is_none();

    Ok(Project {
        path: path.to_string_lossy().into_owned(),
        name: name.to_string_lossy().into_owned(),
        is_empty,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("codlero-{}-{name}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn erkennt_leere_und_gefuellte_ordner() {
        let dir = temp("projekt");
        assert!(inspect(&dir, None).unwrap().is_empty);
        std::fs::write(dir.join("a.txt"), "a").unwrap();
        assert!(!inspect(&dir, None).unwrap().is_empty);
    }

    #[test]
    fn lehnt_laufwerk_benutzerordner_und_fehlende_ordner_ab() {
        let home = temp("home");
        let root = home.ancestors().last().unwrap();
        assert!(inspect(root, None).is_err());
        assert!(inspect(&home, Some(home.clone())).is_err());
        assert!(inspect(home.parent().unwrap(), Some(home.clone())).is_err());
        assert!(inspect(&home.join("fehlt"), None).is_err());
        assert!(inspect(Path::new("relativ"), None).is_err());
    }

    #[test]
    fn nennt_den_fehlenden_ordner() {
        let missing = temp("meldung").join("uhr");
        let message = inspect(&missing, None).unwrap_err();
        assert_eq!(message, format!("Diesen Ordner gibt es nicht: {}", missing.display()));
    }
}
