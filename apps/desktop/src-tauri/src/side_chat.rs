//! Only the desktop can list or continue a private side conversation.
use crate::{error::AppError, state::AppState};
use ghost_protocol::side_chat::{SideAnswer, SideAsk, SideAsker, SideChats, SideExchange};
use tauri::State;

#[tauri::command]
#[specta::specta]
pub async fn side_chats(state: State<'_, AppState>, about: String) -> Result<SideChats, AppError> {
    Ok(state.sessions()?.side_chats(&about).await?)
}

#[tauri::command]
#[specta::specta]
pub async fn side_models(
    state: State<'_, AppState>,
    agent_id: String,
) -> Result<SideAsker, AppError> {
    Ok(state.sessions()?.side_models(&agent_id).await?)
}

#[tauri::command]
#[specta::specta]
pub async fn side_history(
    state: State<'_, AppState>,
    about: String,
    id: String,
) -> Result<Vec<SideExchange>, AppError> {
    Ok(state.sessions()?.side_history(&about, &id).await?)
}

#[tauri::command]
#[specta::specta]
pub async fn side_ask(state: State<'_, AppState>, ask: SideAsk) -> Result<SideAnswer, AppError> {
    Ok(state.sessions()?.ask_about(ask).await?)
}

#[tauri::command]
#[specta::specta]
pub async fn side_stop(state: State<'_, AppState>, about: String) -> Result<(), AppError> {
    state.sessions()?.side_stop(&about);
    Ok(())
}
