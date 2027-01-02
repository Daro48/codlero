use crate::{Sidecar, load_key, project_dir};
use serde_json::{Value, json};
use tauri::{AppHandle, State, WebviewWindow};

#[tauri::command]
pub async fn ai_request(
    window: WebviewWindow,
    app: AppHandle,
    sidecar: State<'_, Sidecar>,
    root: String,
    id: String,
    input: Value,
    model: Option<Value>,
) -> Result<(), String> {
    if id.len() != 32 || !id.bytes().all(|b| b.is_ascii_hexdigit())
        || !input.is_object() || input.to_string().len() > 1_600_000
        || model.as_ref().is_some_and(|m| !m.is_object() || m.to_string().len() > 4096)
    {
        return Err("Ungültige KI-Anfrage".into());
    }
    let cwd = project_dir(&app, &root)?;
    let key = match &model {
        Some(m) if m["id"] != "openai:codex" => Some(load_key()?),
        _ => None,
    };
    sidecar.send(&json!({
        "type": "aiRequest",
        "agent": format!("{}/ai-{id}", window.label()),
        "cwd": cwd, "input": input, "model": model, "apiKey": key
    })).await
}
