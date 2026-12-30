//! What goes on without the person: a chat after its usage limit (docs/agent-accounts.md). The core
//! decides when, and what calls it off.
use tauri::State;

use crate::{error::AppError, state::AppState};

/// The limit card's "Go on at 14:05": the chat goes on by itself once its usage limit is over,
/// whatever the setting says. With `on` false, its Cancel.
#[tauri::command]
#[specta::specta]
pub async fn chat_go_on_after_limit(
    state: State<'_, AppState>,
    chat_id: String,
    on: bool,
) -> Result<(), AppError> {
    Ok(state.sessions()?.go_on_after_limit(&chat_id, on).await?)
}
