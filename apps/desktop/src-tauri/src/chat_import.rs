//! Bringing older chats in, as the window reaches it (docs/chat-import.md). Every command is the
//! person's own press; how far it is comes by event, so whoever left the page finds it again.
use std::time::Duration;

use ghost_protocol::chat_import::*;
use tauri::{Emitter, Manager, State, Webview};

use crate::{error::AppError, state::AppState, workspace_commands::current};

/// Sent with a [`ChatImportStatus`] while there is something new to say.
pub const CHAT_IMPORT_CHANGED: &str = "ghost-chat-import-changed";

/// Between two of them: chats come in faster than anybody reads.
const PAUSE: Duration = Duration::from_millis(150);

/// Tells the window how far the active profile's import is. Call once a runtime is published; the
/// task ends with it.
pub(crate) fn forward_changes(app: &tauri::AppHandle) {
    let Some(chats) = app.try_state::<AppState>().and_then(|state| state.chats()) else {
        return;
    };
    let mut changes = chats.manager.chat_import_changes();
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        while changes.changed().await.is_ok() {
            // Not held here: the runtime would never end.
            let state = app.state::<AppState>();
            if let Ok(sessions) = state.sessions() {
                let _ = app.emit(CHAT_IMPORT_CHANGED, sessions.chat_import_status().await);
            }
            tokio::time::sleep(PAUSE).await;
        }
    });
}

#[tauri::command]
#[specta::specta]
pub async fn chat_import_status(state: State<'_, AppState>) -> Result<ChatImportStatus, AppError> {
    Ok(state.sessions()?.chat_import_status().await)
}

/// Looks for older chats in the agents' own folders.
#[tauri::command]
#[specta::specta]
pub async fn chat_import_look(state: State<'_, AppState>) -> Result<ChatImportStatus, AppError> {
    let sessions = state.sessions()?;
    sessions.chat_import_look().await?;
    Ok(sessions.chat_import_status().await)
}

/// What was found, folder by folder.
#[tauri::command]
#[specta::specta]
pub async fn chat_import_found(state: State<'_, AppState>) -> Result<ChatImportFound, AppError> {
    Ok(state.sessions()?.chat_import_found()?)
}

/// Some chats of one folder, from the `offset`th on.
#[tauri::command]
#[specta::specta]
pub async fn chat_import_chats(
    state: State<'_, AppState>,
    folder: String,
    offset: u32,
) -> Result<ChatImportPage, AppError> {
    Ok(state.sessions()?.chat_import_chats(&folder, offset)?)
}

/// Asks an agent for its chats with its own command.
#[tauri::command]
#[specta::specta]
pub async fn chat_import_ask(
    state: State<'_, AppState>,
    agent: String,
) -> Result<ChatImportStatus, AppError> {
    let sessions = state.sessions()?;
    sessions.chat_import_ask(agent).await?;
    Ok(sessions.chat_import_status().await)
}

/// Brings the chosen chats in. It goes on when the page is left.
#[tauri::command]
#[specta::specta]
pub async fn chat_import_bring(
    webview: Webview,
    state: State<'_, AppState>,
    picks: Vec<ChatImportPick>,
) -> Result<ChatImportStatus, AppError> {
    current(&webview, &state)?;
    let sessions = state.sessions()?;
    sessions.chat_import_bring(picks).await?;
    Ok(sessions.chat_import_status().await)
}

/// Ends what goes on, or forgets what was found.
#[tauri::command]
#[specta::specta]
pub async fn chat_import_stop(state: State<'_, AppState>) -> Result<ChatImportStatus, AppError> {
    let sessions = state.sessions()?;
    sessions.chat_import_stop();
    Ok(sessions.chat_import_status().await)
}

/// Takes the last visit's chats away again, but for those somebody went on with.
#[tauri::command]
#[specta::specta]
pub async fn chat_import_remove(
    webview: Webview,
    state: State<'_, AppState>,
    visit: String,
) -> Result<ChatImportRemoved, AppError> {
    current(&webview, &state)?;
    // Not leased while it goes on: another profile is not kept waiting, and ends it between two
    // chats.
    let sessions = (*state.sessions()?).clone();
    Ok(sessions.chat_import_remove(visit).await?)
}
