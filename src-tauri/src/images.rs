//! Speichert Bilder aus dem Chat, jedes in einer eigenen Datei neben den Chats.
//! In der Chat-Datei steht nur die Kennung, denn sie wird laufend neu geschrieben.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use tauri::AppHandle;

use crate::chats::check_id;

const TYPES: [&str; 4] = ["image/png", "image/jpeg", "image/webp", "image/gif"];
const MAX_SIZE: usize = 5 * 1024 * 1024;

/// So liegt ein Bild auf der Platte und so bekommt es auch der Hilfsprozess.
#[derive(Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Image {
    mime_type: String,
    /// Base64 ohne Zeilenumbrüche.
    data: String,
}

#[tauri::command]
pub async fn save_image(
    app: AppHandle,
    chat_id: String,
    id: String,
    mime_type: String,
    data: String,
) -> Result<(), String> {
    save(&crate::chats_dir(&app)?, &chat_id, &id, &Image { mime_type, data })
}

#[tauri::command]
pub async fn load_image(app: AppHandle, chat_id: String, id: String) -> Result<Image, String> {
    load(&crate::chats_dir(&app)?, &chat_id, &id)
}

fn dir(chats: &Path, chat_id: &str) -> Result<PathBuf, String> {
    Ok(chats.join("images").join(check_id(chat_id)?))
}

fn file(chats: &Path, chat_id: &str, id: &str) -> Result<PathBuf, String> {
    Ok(dir(chats, chat_id)?.join(format!("{}.json", check_id(id)?)))
}

fn check(image: &Image) -> Result<(), String> {
    if !TYPES.contains(&image.mime_type.as_str()) {
        return Err("Erlaubt sind nur Bilder als PNG, JPEG, WebP oder GIF.".into());
    }
    let content = image.data.trim_end_matches('=');
    let padding = image.data.len() - content.len();
    let valid = !content.is_empty()
        && padding <= 2
        && image.data.len().is_multiple_of(4)
        && content.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'+' || b == b'/');
    if !valid {
        return Err("Die Bilddaten sind beschädigt.".into());
    }
    if image.data.len() / 4 * 3 - padding > MAX_SIZE {
        return Err("Das Bild ist größer als 5 MB.".into());
    }
    Ok(())
}

pub fn save(chats: &Path, chat_id: &str, id: &str, image: &Image) -> Result<(), String> {
    let target = file(chats, chat_id, id)?;
    check(image)?;
    let failed = |err: std::io::Error| format!("Das Bild konnte nicht gespeichert werden: {err}");

    // Wie bei den Chats erst daneben schreiben, damit nie ein halbes Bild liegen bleibt.
    let draft = target.with_extension("tmp");
    let text = serde_json::to_string(image).map_err(|err| err.to_string())?;
    std::fs::create_dir_all(dir(chats, chat_id)?).map_err(failed)?;
    std::fs::write(&draft, text).map_err(failed)?;
    std::fs::rename(&draft, &target).map_err(failed)
}

pub fn load(chats: &Path, chat_id: &str, id: &str) -> Result<Image, String> {
    let text = std::fs::read_to_string(file(chats, chat_id, id)?)
        .map_err(|err| format!("Ein Bild konnte nicht geladen werden ({err})."))?;
    let image = serde_json::from_str(&text).map_err(|err| format!("Ein Bild ist beschädigt ({err})."))?;
    check(&image)?;
    Ok(image)
}

/// Löscht alle Bilder eines Chats.
pub fn delete_all(chats: &Path, chat_id: &str) -> Result<(), String> {
    match std::fs::remove_dir_all(dir(chats, chat_id)?) {
        Err(err) if err.kind() != std::io::ErrorKind::NotFound => {
            Err(format!("Die Bilder des Chats konnten nicht gelöscht werden: {err}"))
        }
        _ => Ok(()),
    }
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

    fn image(mime_type: &str, data: &str) -> Image {
        Image { mime_type: mime_type.into(), data: data.into() }
    }

    #[test]
    fn speichert_laedt_und_loescht_nur_die_bilder_eines_chats() {
        let dir = temp("bilder");
        let png = image("image/png", "iVBORw0KGgo=");
        save(&dir, "chat1", "b1", &png).unwrap();
        save(&dir, "chat1", "b1", &png).unwrap();
        save(&dir, "chat2", "b1", &image("image/gif", "R0lGODlh")).unwrap();
        assert_eq!(load(&dir, "chat1", "b1").unwrap(), png);
        assert!(load(&dir, "chat1", "b2").unwrap_err().contains("nicht geladen"));

        delete_all(&dir, "chat1").unwrap();
        delete_all(&dir, "chat1").unwrap();
        assert!(load(&dir, "chat1", "b1").is_err());
        assert_eq!(load(&dir, "chat2", "b1").unwrap().mime_type, "image/gif");
    }

    #[test]
    fn schreibt_das_format_fuer_den_hilfsprozess() {
        let value = serde_json::to_value(image("image/png", "iVBORw0KGgo=")).unwrap();
        assert_eq!(value, json!({ "mimeType": "image/png", "data": "iVBORw0KGgo=" }));
    }

    #[test]
    fn stoert_die_liste_der_chats_nicht() {
        let dir = temp("bilder-liste");
        crate::chats::save(&dir, &json!({ "id": "chat1", "title": "Eins" })).unwrap();
        save(&dir, "chat1", "b1", &image("image/png", "iVBORw0KGgo=")).unwrap();
        assert_eq!(crate::chats::list(&dir).len(), 1);
    }

    #[test]
    fn lehnt_falsche_kennungen_typen_und_daten_ab() {
        let dir = temp("bilder-grenzen");
        let png = image("image/png", "iVBORw0KGgo=");
        for id in ["", "../x", "a\\b", "C:", "a b"] {
            assert!(save(&dir, id, "b1", &png).is_err(), "{id}");
            assert!(save(&dir, "chat1", id, &png).is_err(), "{id}");
            assert!(load(&dir, "chat1", id).is_err(), "{id}");
            assert!(delete_all(&dir, id).is_err(), "{id}");
        }
        for mime_type in ["image/svg+xml", "text/html", ""] {
            assert!(save(&dir, "chat1", "b1", &image(mime_type, "iVBORw0KGgo=")).is_err(), "{mime_type}");
        }
        for data in ["", "====", "abc", "ab=c", "a===", "ab\n=", "ä+/a"] {
            assert!(save(&dir, "chat1", "b1", &image("image/png", data)).is_err(), "{data}");
        }
        assert!(!dir.exists());
    }

    #[test]
    fn begrenzt_die_groesse_auf_fuenf_megabyte() {
        // 5 MB sind nicht durch drei teilbar, die letzte Gruppe hat deshalb ein Füllzeichen.
        let fits = format!("{}AAA=", "A".repeat(MAX_SIZE / 3 * 4));
        assert!(check(&image("image/png", &fits)).is_ok());
        let large = format!("{}AAAA", "A".repeat(MAX_SIZE / 3 * 4));
        assert!(check(&image("image/png", &large)).unwrap_err().contains("5 MB"));
    }

    #[test]
    fn meldet_beschaedigte_dateien() {
        let dir = temp("bilder-kaputt");
        save(&dir, "chat1", "b1", &image("image/png", "iVBORw0KGgo=")).unwrap();
        std::fs::write(file(&dir, "chat1", "b1").unwrap(), "{").unwrap();
        assert!(load(&dir, "chat1", "b1").unwrap_err().contains("beschädigt"));
    }
}
