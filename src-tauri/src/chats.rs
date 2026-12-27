//! Speichert jeden Chat als eigene JSON-Datei. Den Inhalt bestimmt die Oberfläche.

use std::path::{Path, PathBuf};

use serde::Serialize;
use serde_json::Value;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Summary {
    id: String,
    title: String,
    project_name: String,
    updated_at: u64,
}

/// Kennungen landen in Pfaden und Branch-Namen, deshalb sind nur harmlose Zeichen erlaubt.
pub fn check_id(id: &str) -> Result<&str, String> {
    let valid = !id.is_empty()
        && id.len() <= 40
        && id.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit());
    if valid { Ok(id) } else { Err(format!("Ungültige Kennung: {id}")) }
}

fn file(dir: &Path, id: &str) -> Result<PathBuf, String> {
    Ok(dir.join(format!("{}.json", check_id(id)?)))
}

pub fn save(dir: &Path, chat: &Value) -> Result<(), String> {
    let target = file(dir, chat["id"].as_str().unwrap_or_default())?;
    let failed = |err: std::io::Error| format!("Der Chat konnte nicht gespeichert werden: {err}");

    // Erst daneben schreiben, dann ersetzen: So bleibt bei einem Absturz die alte Fassung heil.
    let draft = target.with_extension("tmp");
    std::fs::create_dir_all(dir).map_err(failed)?;
    std::fs::write(&draft, chat.to_string()).map_err(failed)?;
    std::fs::rename(&draft, &target).map_err(failed)
}

pub fn load(dir: &Path, id: &str) -> Result<Value, String> {
    let text = std::fs::read_to_string(file(dir, id)?)
        .map_err(|err| format!("Der Chat konnte nicht geladen werden: {err}"))?;
    serde_json::from_str(&text).map_err(|err| format!("Der Chat ist beschädigt: {err}"))
}

pub fn delete(dir: &Path, id: &str) -> Result<(), String> {
    match std::fs::remove_file(file(dir, id)?) {
        Err(err) if err.kind() != std::io::ErrorKind::NotFound => {
            Err(format!("Der Chat konnte nicht gelöscht werden: {err}"))
        }
        _ => Ok(()),
    }
}

/// Alle lesbaren Chats, der neueste zuerst.
pub fn list(dir: &Path) -> Vec<Summary> {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut chats: Vec<Summary> = entries
        .flatten()
        .filter(|entry| entry.path().extension().is_some_and(|ext| ext == "json"))
        .filter_map(|entry| {
            let id = entry.path().file_stem()?.to_str()?.to_string();
            let chat = load(dir, &id).ok()?;
            let text = |key: &str| chat[key].as_str().unwrap_or_default().to_string();
            Some(Summary {
                title: text("title"),
                project_name: text("projectName"),
                updated_at: chat["updatedAt"].as_u64().unwrap_or_default(),
                id,
            })
        })
        .collect();
    chats.sort_by_key(|chat| std::cmp::Reverse(chat.updated_at));
    chats
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn temp(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("codlero-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        dir
    }

    #[test]
    fn speichert_laedt_sortiert_und_loescht() {
        let dir = temp("chats");
        assert!(list(&dir).is_empty());

        let old = json!({ "id": "a1", "title": "Alt", "projectName": "p", "updatedAt": 1 });
        let new = json!({ "id": "b2", "title": "Grüße", "projectName": "p", "updatedAt": 2 });
        save(&dir, &old).unwrap();
        save(&dir, &new).unwrap();
        save(&dir, &new).unwrap();
        std::fs::write(dir.join("kaputt.json"), "{").unwrap();

        let titles: Vec<_> = list(&dir).into_iter().map(|chat| chat.title).collect();
        assert_eq!(titles, ["Grüße", "Alt"]);
        assert_eq!(load(&dir, "b2").unwrap(), new);

        delete(&dir, "b2").unwrap();
        delete(&dir, "b2").unwrap();
        assert_eq!(list(&dir).len(), 1);
    }

    #[test]
    fn laesst_keine_pfade_als_kennung_zu() {
        let dir = temp("ids");
        for id in ["", "../x", "a\\b", "C:", "Ä", "a b"] {
            assert!(save(&dir, &json!({ "id": id })).is_err(), "{id}");
            assert!(load(&dir, id).is_err(), "{id}");
            assert!(delete(&dir, id).is_err(), "{id}");
        }
    }
}
