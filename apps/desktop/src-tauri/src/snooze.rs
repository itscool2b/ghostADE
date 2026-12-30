//! Setting a chat aside until later. The core decides when it comes back
//! (`ghost_core::session`, `snooze.rs`): the window names a time, or none, and only draws what
//! the chat's own state says.

use ghost_protocol::workspace::WorkspaceChat;
use tauri::State;

use crate::error::AppError;
use crate::state::AppState;

/// Sets a chat aside until `until` (milliseconds), or without one until it needs somebody.
#[tauri::command]
#[specta::specta]
pub async fn chat_snooze(
    state: State<'_, AppState>,
    chat_id: String,
    until: Option<i64>,
) -> Result<WorkspaceChat, AppError> {
    Ok(state.sessions()?.chat_snooze(&chat_id, until).await?)
}

/// Brings a chat back that was set aside.
#[tauri::command]
#[specta::specta]
pub async fn chat_wake(
    state: State<'_, AppState>,
    chat_id: String,
) -> Result<WorkspaceChat, AppError> {
    Ok(state.sessions()?.chat_wake(&chat_id).await?)
}
