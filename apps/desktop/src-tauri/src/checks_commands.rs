//! The window is the only caller that may author commands or approve a changed script.
//! Other clients reach the core through their own, restricted interfaces.
use crate::{error::AppError, state::AppState};
use ghost_core::{
    session::{ChatWeight, CheckAsker, Cleared},
    store::{Fullness, Shrunk},
};
use ghost_protocol::{
    checks::{CheckInput, CheckRun, CheckState, ProjectChecks},
    until_green::{ChatUntilGreen, UntilGreen},
};
use std::sync::{
    Arc, Mutex,
    atomic::{AtomicBool, Ordering},
};
use tauri::{Emitter, Manager, State};

/// Only invalidate the window's current view. The run and its output are
/// fetched again on the active profile, never put in a global event.
pub(crate) fn forward_changes(app: &tauri::AppHandle) {
    let Some(chats) = app.try_state::<AppState>().and_then(|state| state.chats()) else {
        return;
    };
    let mut changes = chats.manager.checks_changes();
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        use tokio::sync::broadcast::error::RecvError;
        while !matches!(changes.recv().await, Err(RecvError::Closed)) {
            let _ = app.emit_to(crate::window::MAIN_WINDOW, "ghost-checks-changed", ());
        }
    });
}

#[tauri::command]
#[specta::specta]
pub async fn project_checks(
    state: State<'_, AppState>,
    project_id: String,
) -> Result<ProjectChecks, AppError> {
    Ok(state.sessions()?.project_checks(&project_id).await?)
}

#[tauri::command]
#[specta::specta]
pub async fn save_check(
    state: State<'_, AppState>,
    project_id: String,
    input: CheckInput,
) -> Result<ProjectChecks, AppError> {
    Ok(state
        .sessions()?
        .save_check(CheckAsker::Person, &project_id, input)
        .await?)
}

#[tauri::command]
#[specta::specta]
pub async fn remove_check(
    state: State<'_, AppState>,
    project_id: String,
    id: String,
) -> Result<ProjectChecks, AppError> {
    Ok(state
        .sessions()?
        .remove_check(CheckAsker::Person, &project_id, &id)
        .await?)
}

#[tauri::command]
#[specta::specta]
pub async fn order_checks(
    state: State<'_, AppState>,
    project_id: String,
    ids: Vec<String>,
) -> Result<ProjectChecks, AppError> {
    Ok(state
        .sessions()?
        .order_checks(CheckAsker::Person, &project_id, ids)
        .await?)
}

#[tauri::command]
#[specta::specta]
pub async fn set_checks_rule(
    state: State<'_, AppState>,
    project_id: String,
    send_back: u32,
) -> Result<ProjectChecks, AppError> {
    Ok(state
        .sessions()?
        .set_checks_rule(CheckAsker::Person, &project_id, send_back)
        .await?)
}

/// The sidebar needs only state and whether a person is needed. No commands or output.
#[derive(serde::Serialize, specta::Type)]
pub struct ChatCheckStatus {
    chat_id: String,
    state: CheckState,
    needs: bool,
}

#[tauri::command(async)]
#[specta::specta]
pub fn checks_standing(state: State<'_, AppState>) -> Result<Vec<ChatCheckStatus>, AppError> {
    Ok(state
        .sessions()?
        .checks_standing()
        .into_iter()
        .filter_map(|run| {
            Some(ChatCheckStatus {
                chat_id: run.chat_id?,
                state: run.state,
                needs: run.needs,
            })
        })
        .collect())
}

#[tauri::command]
#[specta::specta]
pub async fn chat_checks(
    state: State<'_, AppState>,
    chat_id: String,
) -> Result<Vec<CheckRun>, AppError> {
    Ok(state.sessions()?.chat_checks(&chat_id).await?)
}

#[tauri::command]
#[specta::specta]
pub async fn checks_output(
    state: State<'_, AppState>,
    run_id: String,
) -> Result<Vec<String>, AppError> {
    Ok(state.sessions()?.checks_output(&run_id).await?)
}

#[tauri::command]
#[specta::specta]
pub async fn checks_picture(
    state: State<'_, AppState>,
    run_id: String,
) -> Result<String, AppError> {
    use base64::{Engine, engine::general_purpose::STANDARD};
    let bytes = state.sessions()?.checks_picture(&run_id).await?;
    Ok(format!("data:image/jpeg;base64,{}", STANDARD.encode(bytes)))
}

#[tauri::command]
#[specta::specta]
pub async fn checks_seen(state: State<'_, AppState>, chat_id: String) -> Result<(), AppError> {
    Ok(state.sessions()?.checks_seen(&chat_id).await?)
}

#[tauri::command]
#[specta::specta]
pub async fn stop_checks(state: State<'_, AppState>, run_id: String) -> Result<(), AppError> {
    state.sessions()?.stop_checks(&run_id);
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub async fn run_project_checks(
    state: State<'_, AppState>,
    project_id: String,
    check: Option<String>,
    again: Option<String>,
) -> Result<CheckRun, AppError> {
    Ok(state
        .sessions()?
        .run_project_checks(
            &project_id,
            check.as_deref(),
            again.as_deref(),
            CheckAsker::Person,
        )
        .await?)
}

#[tauri::command]
#[specta::specta]
pub async fn run_chat_checks(
    state: State<'_, AppState>,
    chat_id: String,
    again: Option<String>,
) -> Result<CheckRun, AppError> {
    Ok(state
        .sessions()?
        .run_chat_checks(&chat_id, again.as_deref(), CheckAsker::Person)
        .await?)
}

#[tauri::command]
#[specta::specta]
pub async fn fix_checks(
    state: State<'_, AppState>,
    chat_id: String,
    run_id: String,
) -> Result<CheckRun, AppError> {
    Ok(state.sessions()?.fix_checks(&chat_id, &run_id).await?)
}

#[tauri::command]
#[specta::specta]
pub async fn chats_until_green(
    state: State<'_, AppState>,
) -> Result<Vec<ChatUntilGreen>, AppError> {
    Ok(state.sessions()?.chats_until_green().await?)
}

#[tauri::command]
#[specta::specta]
pub async fn keep_until_green(
    state: State<'_, AppState>,
    chat_id: String,
    on: bool,
) -> Result<Option<UntilGreen>, AppError> {
    Ok(state.sessions()?.keep_until_green(&chat_id, on).await?)
}

#[tauri::command]
#[specta::specta]
pub async fn chats_fullness(state: State<'_, AppState>) -> Result<Fullness, AppError> {
    Ok(state.sessions()?.chats_fullness().await?)
}

#[tauri::command]
#[specta::specta]
pub async fn clear_logs(state: State<'_, AppState>) -> Result<Cleared, AppError> {
    Ok(state.sessions()?.clear_logs().await)
}

#[tauri::command]
#[specta::specta]
pub async fn weigh_chats(state: State<'_, AppState>) -> Result<ChatWeight, AppError> {
    let sessions = state.sessions()?;
    let prefs = state.onboarding()?.preferences()?.general;
    let mut result = None;
    sessions
        .weigh_chats(&prefs, |weight| {
            if weight.done {
                result = Some(weight);
            }
            true
        })
        .await?;
    result.ok_or_else(|| AppError::invalid_argument("The size of the chats could not be read."))
}

static SHRINK: Mutex<Option<Arc<AtomicBool>>> = Mutex::new(None);
struct Shrink;
impl Drop for Shrink {
    fn drop(&mut self) {
        *SHRINK.lock().unwrap_or_else(|e| e.into_inner()) = None;
    }
}

#[tauri::command]
#[specta::specta]
pub async fn shrink_chats(state: State<'_, AppState>) -> Result<Shrunk, AppError> {
    let sessions = state.sessions()?;
    let stop = Arc::new(AtomicBool::new(false));
    {
        let mut current = SHRINK.lock().unwrap_or_else(|e| e.into_inner());
        if current.is_some() {
            return Err(AppError::invalid_argument("Ghost is already making room."));
        }
        *current = Some(stop.clone());
    }
    let _shrink = Shrink;
    sessions
        .shrink_chats(stop, Arc::new(|_| {}))
        .await
        .map_err(|err| AppError::invalid_argument(err.to_string()))
}

#[tauri::command(async)]
#[specta::specta]
pub fn stop_shrinking() {
    if let Some(stop) = SHRINK.lock().unwrap_or_else(|e| e.into_inner()).as_ref() {
        stop.store(true, Ordering::Release);
    }
}

#[derive(serde::Serialize, specta::Type)]
pub struct TerminalLink {
    enabled: bool,
    agents: bool,
    paused: bool,
    executable: Option<String>,
    found: Option<String>,
    path_hint: Option<String>,
    isolated: bool,
}

#[tauri::command(async)]
#[specta::specta]
pub fn terminal_link(app: tauri::AppHandle) -> Result<TerminalLink, AppError> {
    let link = crate::remote::service(&app)?.command();
    let executable = crate::command_path::executable()
        .ok()
        .filter(|p| p.is_file());
    let found = crate::command_path::found();
    Ok(TerminalLink {
        path_hint: crate::command_path::path_hint(),
        isolated: app.state::<AppState>().launch.own_data_dir,
        enabled: link.as_ref().is_some_and(|link| !link.ran_out),
        agents: link.as_ref().is_some_and(|link| link.from_chats),
        paused: link.as_ref().is_some_and(|link| link.paused),
        executable: executable.map(|p| p.display().to_string()),
        found: found.map(|p| p.display().to_string()),
    })
}

#[tauri::command(async)]
#[specta::specta]
pub fn set_terminal_link(app: tauri::AppHandle, on: bool) -> Result<TerminalLink, AppError> {
    static CHANGE: Mutex<()> = Mutex::new(());
    let _serial = crate::sync::lock(&CHANGE);
    let state = app.state::<AppState>();
    let _lease = state.sessions()?;
    let service = crate::remote::service(&app)?;
    let data = state
        .data_dir()
        .ok_or_else(|| AppError::invalid_argument("Ghost's data folder is unavailable."))?;
    if on {
        let link = service.turn_command_on().map_err(crate::remote::refused)?;
        // Only the local door accepts this kind of link. The command sends its
        // last component to the door, and never opens a network address.
        let address = format!("https://localhost/{}", link.secret());
        if crate::bot_link_file::keep(data, &link.id, &address).is_err() {
            service
                .remove_bot(&link.id)
                .map_err(crate::remote::refused)?;
            return Err(AppError::invalid_argument(
                "Ghost could not save the terminal link.",
            ));
        }
        if service.command().is_some_and(|command| command.paused) {
            service
                .pause_bots(Some(&link.id), false)
                .map_err(crate::remote::refused)?;
        }
        if let Err(error) = crate::command_path::change(true) {
            service
                .remove_bot(&link.id)
                .map_err(crate::remote::refused)?;
            crate::bot_link_file::forget(data, &link.id);
            let reason = if error.kind() == std::io::ErrorKind::AlreadyExists {
                "Another program owns this command. Ghost left it in place."
            } else {
                "Ghost could not add the terminal command. Check the installation and your permissions."
            };
            return Err(AppError::invalid_argument(reason));
        }
    } else if let Some(link) = service.command() {
        service
            .remove_bot(&link.id)
            .map_err(crate::remote::refused)?;
        crate::bot_link_file::forget(data, &link.id);
    }
    if !on {
        crate::command_path::change(false).map_err(|_| {
            AppError::invalid_argument(
                "The link is off. Ghost could not remove its command from the search path.",
            )
        })?;
    }
    terminal_link(app)
}

#[tauri::command(async)]
#[specta::specta]
pub fn terminal_agents(app: tauri::AppHandle, on: bool) -> Result<TerminalLink, AppError> {
    let _lease = app.state::<AppState>().sessions()?;
    let service = crate::remote::service(&app)?;
    if !service
        .let_chats_use_command(on)
        .map_err(crate::remote::refused)?
    {
        return Err(AppError::invalid_argument(
            "Turn on the terminal command first.",
        ));
    }
    terminal_link(app)
}
