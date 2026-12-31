//! A bot's page: what its link may do, whether it is paused, and what it did
//! (`docs/remote-sessions.md`, "What a bot may do"). The person's own window calls these. A bot
//! and a paired phone have no message that reaches any of them.

use ghost_protocol::remote::{RemoteBotLog, RemoteBotRights, RemoteStatus};

use crate::{
    error::{AppError, AppErrorCode},
    remote::{refused, service},
};

fn gone() -> AppError {
    AppError::invalid_argument("That bot link is gone.")
}

/// What the workspace's chats or its database answered, in the same words.
fn failed(error: ghost_remote::BackendError) -> AppError {
    let code = match error.code {
        "not_found" | "invalid" => AppErrorCode::InvalidArgument,
        _ => AppErrorCode::StorageUnavailable,
    };
    AppError::new(code, error.message)
}

/// Changes what a bot's link may do, from its next step on, in a call that is running too, and
/// for the chats it already started.
#[tauri::command(async)]
#[specta::specta]
pub fn remote_set_bot_rights(
    app: tauri::AppHandle,
    id: String,
    rights: RemoteBotRights,
) -> Result<RemoteStatus, AppError> {
    let service = service(&app)?;
    if !service
        .set_bot_rights(&id, rights.into())
        .map_err(refused)?
    {
        return Err(gone());
    }
    Ok(service.status())
}

/// Pauses a bot's link or lets it go on. Without an id, every bot of the open workspace; pausing
/// them all also stops what they have running, and never what the person began.
#[tauri::command]
#[specta::specta]
pub async fn remote_pause_bots(
    app: tauri::AppHandle,
    id: Option<String>,
    paused: bool,
) -> Result<RemoteStatus, AppError> {
    let service = service(&app)?;
    if let Some(id) = &id
        && !service.status().bots.iter().any(|bot| &bot.id == id)
    {
        return Err(gone());
    }
    service.pause_bots(id.as_deref(), paused).map_err(refused)?;
    if id.is_none() && paused {
        // Paused first: nothing new of theirs starts while this looks through the chats.
        service.stop_bots().await.map_err(|error| {
            let AppError { code, message, .. } = failed(error);
            AppError::new(
                code,
                format!("Every bot is paused. What they have running goes on: {message}"),
            )
        })?;
    }
    Ok(service.status())
}

/// How many chats run something a bot sent, or have it waiting: what pausing every bot would
/// stop now.
#[tauri::command]
#[specta::specta]
pub async fn remote_bots_working(app: tauri::AppHandle) -> Result<u32, AppError> {
    let chats = service(&app)?.bots_working().await.map_err(failed)?;
    Ok(u32::try_from(chats).unwrap_or(u32::MAX))
}

/// What a bot did, newest first; `before` is the id of the oldest one already shown.
#[tauri::command]
#[specta::specta]
pub async fn remote_bot_log(
    app: tauri::AppHandle,
    id: String,
    before: Option<String>,
) -> Result<RemoteBotLog, AppError> {
    service(&app)?
        .bot_log(&id, before.as_deref())
        .await
        .map_err(failed)
}
