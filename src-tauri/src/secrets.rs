//! Legt den API-Schlüssel in der Windows-Anmeldeinformationsverwaltung ab.

use keyring::{Entry, Error};

const SERVICE: &str = "codlero";
const USER: &str = "cursor-api-key";

fn entry() -> Result<Entry, String> {
    Entry::new(SERVICE, USER).map_err(describe)
}

fn describe(err: Error) -> String {
    format!("Der Schlüsselspeicher ist nicht verfügbar: {err}")
}

pub fn load() -> Result<Option<String>, String> {
    match entry()?.get_password() {
        Ok(key) => Ok(Some(key)),
        Err(Error::NoEntry) => Ok(None),
        Err(err) => Err(describe(err)),
    }
}

pub fn store(key: &str) -> Result<(), String> {
    entry()?.set_password(key).map_err(describe)
}

pub fn delete() -> Result<(), String> {
    match entry()?.delete_credential() {
        Ok(()) | Err(Error::NoEntry) => Ok(()),
        Err(err) => Err(describe(err)),
    }
}
