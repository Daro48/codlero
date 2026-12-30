mod chats;
mod cli;
mod file_ops;
mod file_watch;
mod files;
mod git;
mod images;
mod lsp;
mod project;
mod project_search;
mod remote;
mod secrets;
mod sidecar;
mod terminal;

use std::{
    path::{Path, PathBuf},
    sync::Arc,
};

use serde::Deserialize;
use serde_json::{Value, json};
use tauri::{AppHandle, Emitter, Manager, RunEvent, State};

use chats::check_id;
use project::Project;
use sidecar::Sidecar;
use terminal::Terminals;

const AGENT_EVENT: &str = "agent-event";
#[cfg(windows)]
pub(crate) const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// Der Hilfsprozess liegt neben `src-tauri`. Für einen Installer muss er später mitgepackt werden.
fn sidecar_script(name: &str) -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("sidecar")
        .join(name)
}

fn chats_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let base = app.path().app_data_dir().map_err(|err| err.to_string())?;
    Ok(base.join("chats"))
}

fn checked_project(app: &AppHandle, path: &str) -> Result<Project, String> {
    project::inspect(Path::new(path), app.path().home_dir().ok())
}

fn round(app: &AppHandle, project_path: &str, chat_id: &str, plan_id: &str) -> Result<git::Round, String> {
    let project = checked_project(app, project_path)?;
    let base = app.path().app_local_data_dir().map_err(|err| err.to_string())?;
    Ok(git::Round {
        project: PathBuf::from(project.path),
        root: base.join("worktrees"),
        id: format!("{}-{}", check_id(chat_id)?, check_id(plan_id)?),
    })
}

fn load_key() -> Result<String, String> {
    secrets::load()?.ok_or_else(|| "Bitte trage zuerst deinen API-Schlüssel ein.".into())
}

async fn query(op: &str, key: &str) -> Result<Value, String> {
    let request = json!({ "op": op, "apiKey": key });
    let answer = sidecar::ask_once(&sidecar_script("query.mjs"), &request).await?;
    if answer["ok"] == true {
        return Ok(answer);
    }
    Err(answer["message"]
        .as_str()
        .unwrap_or("Cursor hat nicht verständlich geantwortet.")
        .to_string())
}

// --- API-Schlüssel und Modelle ---

#[tauri::command]
fn has_api_key() -> Result<bool, String> {
    Ok(secrets::load()?.is_some())
}

/// Prüft den Schlüssel bei Cursor und speichert ihn nur, wenn er gültig ist.
#[tauri::command]
async fn save_api_key(key: String) -> Result<String, String> {
    let key = key.trim();
    if key.is_empty() {
        return Err("Bitte trage deinen API-Schlüssel ein.".into());
    }
    let answer = query("me", key).await?;
    secrets::store(key)?;
    Ok(answer["account"].as_str().unwrap_or_default().to_string())
}

#[tauri::command]
async fn delete_api_key(sidecar: State<'_, Sidecar>) -> Result<(), String> {
    secrets::delete()?;
    sidecar.send_if_running(&json!({ "type": "close", "prefix": "" })).await
}

#[tauri::command]
async fn list_models() -> Result<Value, String> {
    Ok(query("models", &load_key()?).await?["models"].take())
}

// --- Chats ---

#[tauri::command]
fn list_chats(app: AppHandle) -> Result<Vec<chats::Summary>, String> {
    Ok(chats::list(&chats_dir(&app)?))
}

#[tauri::command]
fn load_chat(app: AppHandle, id: String) -> Result<Value, String> {
    chats::load(&chats_dir(&app)?, &id)
}

#[tauri::command]
fn save_chat(app: AppHandle, chat: Value) -> Result<(), String> {
    chats::save(&chats_dir(&app)?, &chat)
}

#[tauri::command]
async fn delete_chat(app: AppHandle, sidecar: State<'_, Sidecar>, id: String) -> Result<(), String> {
    let dir = chats_dir(&app)?;
    chats::delete(&dir, &id)?;
    images::delete_all(&dir, &id)?;
    sidecar
        .send_if_running(&json!({ "type": "close", "prefix": format!("{id}:") }))
        .await
}

// --- Git und Hochladen ---

fn project_dir(app: &AppHandle, path: &str) -> Result<PathBuf, String> {
    Ok(PathBuf::from(checked_project(app, path)?.path))
}

#[tauri::command]
async fn git_overview(app: AppHandle, project_path: String) -> Result<remote::Overview, String> {
    remote::overview(&project_dir(&app, &project_path)?).await
}

#[tauri::command]
async fn git_init(app: AppHandle, project_path: String) -> Result<(), String> {
    git::init(&project_dir(&app, &project_path)?).await
}

#[tauri::command]
async fn git_commit(app: AppHandle, project_path: String, message: String) -> Result<(), String> {
    remote::commit(&project_dir(&app, &project_path)?, &message).await
}

#[tauri::command]
async fn git_set_remote(app: AppHandle, project_path: String, url: String) -> Result<(), String> {
    let url = remote::check_url(&url)?;
    remote::set_remote(&project_dir(&app, &project_path)?, url).await
}

#[tauri::command]
async fn git_push(app: AppHandle, project_path: String) -> Result<(), String> {
    remote::push(&project_dir(&app, &project_path)?).await
}

// --- Projekt und Agenten ---
#[tauri::command]
async fn inspect_project(app: AppHandle, path: String) -> Result<Project, String> {
    files::in_background(move || {
        let project = checked_project(&app, &path)?;
        app.state::<files::Projects>().register(&path)?;
        Ok(project)
    })
    .await
}

#[tauri::command]
async fn repo_state(app: AppHandle, project_path: String) -> Result<git::RepoState, String> {
    git::state(Path::new(&checked_project(&app, &project_path)?.path)).await
}

#[tauri::command]
async fn prepare_team(
    app: AppHandle,
    project_path: String,
    chat_id: String,
    plan_id: String,
    agent_ids: Vec<String>,
) -> Result<(), String> {
    for id in &agent_ids {
        check_id(id)?;
    }
    round(&app, &project_path, &chat_id, &plan_id)?.prepare(&agent_ids).await
}

#[tauri::command]
async fn finish_team(
    app: AppHandle,
    project_path: String,
    chat_id: String,
    plan_id: String,
    work: Vec<git::Work>,
) -> Result<Vec<git::Outcome>, String> {
    for item in &work {
        check_id(&item.agent_id)?;
    }
    Ok(round(&app, &project_path, &chat_id, &plan_id)?.finish(&work).await)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Worker {
    plan_id: String,
    agent_id: String,
}

/// Verweis auf ein gespeichertes Bild. Der MIME-Typ steht auch in der Bilddatei und kommt von dort.
#[derive(Deserialize)]
struct ImageRef {
    id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SendRequest {
    chat_id: String,
    project_path: String,
    text: String,
    #[serde(default)]
    images: Vec<ImageRef>,
    model: Value,
    /// Nur bei Teamarbeit gesetzt. Sonst arbeitet der erste Agent direkt im Projekt.
    worker: Option<Worker>,
    resume_id: Option<String>,
    read_only: bool,
    /// Name und Auftrag, unter denen die anderen Agenten im Projekt diesen hier sehen.
    title: String,
    task: String,
}

#[tauri::command]
async fn logout_chatgpt(sidecar: State<'_, Sidecar>) -> Result<(), String> {
    sidecar.send(&json!({ "type": "logoutChatGPT" })).await
}

#[tauri::command]
async fn login_chatgpt(sidecar: State<'_, Sidecar>) -> Result<(), String> {
    sidecar.send(&json!({ "type": "loginChatGPT" })).await
}

#[tauri::command]
async fn send_message(
    app: AppHandle,
    sidecar: State<'_, Sidecar>,
    request: SendRequest,
) -> Result<(), String> {
    let chat_id = check_id(&request.chat_id)?;
    let project = project_dir(&app, &request.project_path)?;
    let (agent, cwd) = match &request.worker {
        Some(Worker { plan_id, agent_id }) => {
            let round = round(&app, &request.project_path, chat_id, plan_id)?;
            let cwd = round.worktree(check_id(agent_id)?);
            if !cwd.is_dir() {
                return Err("Die Arbeitskopie des Agenten fehlt.".into());
            }
            (format!("{chat_id}:{plan_id}:{agent_id}"), cwd)
        }
        None => (format!("{chat_id}:lead"), project.clone()),
    };
    let chats = chats_dir(&app)?;
    let images = request
        .images
        .iter()
        .map(|image| images::load(&chats, chat_id, &image.id))
        .collect::<Result<Vec<_>, _>>()
        .map_err(|err| format!("{err} Bitte füge das Bild neu ein und schick die Nachricht noch einmal."))?;

    sidecar
        .send(&json!({
            "type": "send",
            "agent": agent,
            "cwd": cwd,
            "project": project,
            "title": request.title,
            "task": request.task,
            "apiKey": if request.model["id"] == "openai:codex" { String::new() } else { load_key()? },
            "model": request.model,
            "text": request.text,
            "images": images,
            "resumeId": request.resume_id,
            "readOnly": request.read_only,
            "once": request.worker.is_some(),
        }))
        .await
}

#[tauri::command]
async fn cancel_agent(sidecar: State<'_, Sidecar>, agent: String) -> Result<(), String> {
    sidecar.send_if_running(&json!({ "type": "cancel", "agent": agent })).await
}

/// Beantwortet eine Anfrage, auf die ein Agent wartet, etwa nach einer Erlaubnis oder dem Terminal.
#[tauri::command]
async fn answer_agent(
    sidecar: State<'_, Sidecar>,
    agent: String,
    request_id: String,
    answer: Value,
) -> Result<(), String> {
    sidecar
        .send_if_running(&json!({ "type": "answer", "agent": agent, "requestId": request_id, "answer": answer }))
        .await
}

pub fn run() {
    cli::register(tauri::Builder::default())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .manage(Terminals::default())
        .manage(files::Projects::default())
        .manage(file_watch::Watches::default())
        .manage(lsp::LspState::default())
        .setup(|app| {
            let handle = app.handle().clone();
            app.manage(Sidecar::new(
                sidecar_script("agent-host.mjs"),
                Arc::new(move |event| {
                    if let Err(err) = handle.emit(AGENT_EVENT, event) {
                        eprintln!("Ereignis ging verloren: {err}");
                    }
                }),
            ));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            has_api_key,
            save_api_key,
            delete_api_key,
            list_models,
            list_chats,
            load_chat,
            save_chat,
            delete_chat,
            images::save_image,
            images::load_image,
            git_overview,
            git_init,
            git_commit,
            git_set_remote,
            git_push,
            inspect_project,
            repo_state,
            prepare_team,
            finish_team,
            send_message,
            login_chatgpt,
            logout_chatgpt,
            cancel_agent,
            answer_agent,
            cli::take_project_to_open,
            files::list_dir,
            files::read_file,
            file_ops::create_file,
            file_ops::create_dir,
            file_ops::move_entry,
            file_ops::delete_entry,
            file_ops::write_file,
            file_ops::reveal_entry,
            file_watch::watch_project,
            file_watch::unwatch_project,
            project_search::project_search_start,
            project_search::project_search_cancel,
            project_search::project_search_replace,
            lsp::lsp_detect,
            lsp::lsp_start,
            lsp::lsp_request,
            lsp::lsp_notify,
            lsp::lsp_cancel,
            lsp::lsp_stop,
            terminal::terminal_open,
            terminal::terminal_write,
            terminal::terminal_resize,
            terminal::terminal_close,
            terminal::terminal_close_all,
        ])
        .build(tauri::generate_context!())
        .expect("error while running tauri application")
        .run(|app, event| {
            if let RunEvent::Exit = event {
                lsp::shutdown_all(&app.state::<lsp::LspState>());
                app.state::<file_watch::Watches>().clear();
                app.state::<Terminals>().close_all();
            }
        });
}
