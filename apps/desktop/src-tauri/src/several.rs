use crate::{error::AppError, state::AppState};
use ghost_protocol::several::{SeveralAction, SeveralReport, SeveralTask};
use tauri::State;

#[tauri::command]
#[specta::specta]
pub async fn several_create(
    state: State<'_, AppState>,
    task: SeveralTask,
) -> Result<SeveralReport, AppError> {
    Ok(state.sessions()?.several_create(task).await?)
}

#[tauri::command]
#[specta::specta]
pub async fn several_action(
    state: State<'_, AppState>,
    group: String,
    action: SeveralAction,
) -> Result<SeveralReport, AppError> {
    Ok(state.sessions()?.several_action(group, action).await?)
}
