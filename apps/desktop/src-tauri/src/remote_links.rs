//! A bot's page: what its link may do, whether it is paused, and what it did
//! (`docs/remote-sessions.md`, "What a bot may do").

use ghost_protocol::remote::{RemoteBotLog, RemoteBotRights, RemoteStatus};

use crate::error::AppError;

/// Changes what a bot's link may do, from its next call on. Only the person does this, here.
#[tauri::command(async)]
#[specta::specta]
pub fn remote_set_bot_rights(
    app: tauri::AppHandle,
    id: String,
    rights: RemoteBotRights,
) -> Result<RemoteStatus, AppError> {
    let _ = (app, id, rights);
    Err(AppError::invalid_argument(
        "This copy of Ghost cannot do that yet.",
    ))
}

/// Pauses a bot's link or lets it go on; without an id, every bot of the open workspace, and what
/// their tasks are doing is stopped.
#[tauri::command(async)]
#[specta::specta]
pub fn remote_pause_bots(
    app: tauri::AppHandle,
    id: Option<String>,
    paused: bool,
) -> Result<RemoteStatus, AppError> {
    let _ = (app, id, paused);
    Err(AppError::invalid_argument(
        "This copy of Ghost cannot do that yet.",
    ))
}

/// What a bot did, newest first; `before` is the id of the oldest one already shown.
#[tauri::command]
#[specta::specta]
pub async fn remote_bot_log(id: String, before: Option<String>) -> Result<RemoteBotLog, AppError> {
    let _ = (id, before);
    Err(AppError::invalid_argument(
        "This copy of Ghost cannot do that yet.",
    ))
}
