//! Schedules (docs/automations.md), as the window reaches them. Every command here is the person
//! acting in the window, so the access they may give a schedule is all there is
//! (`Autonomy::FullAuto`): the core holds everything else. Writes keep the active-profile lease
//! until the writer has answered.
use crate::{error::AppError, state::AppState};
use ghost_protocol::Autonomy;
use ghost_protocol::schedules::*;
use tauri::{Emitter, Manager, State};

/// Sent with a [`SchedulesChanged`] after every change to a schedule or to how a run of one stands,
/// so an open Automations page reads again.
pub const SCHEDULES_CHANGED: &str = "ghost-schedules-changed";

/// Forwards the active profile's schedules to the window, and tells the person when Ghost switched
/// one off. Call once a runtime is published; the task ends with its store.
pub(crate) fn forward_changes(app: &tauri::AppHandle) {
    let Some(chats) = app.try_state::<AppState>().and_then(|state| state.chats()) else {
        return;
    };
    let mut changes = chats.manager.schedule_changes();
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        use tokio::sync::broadcast::error::RecvError;
        loop {
            let changed = match changes.recv().await {
                Ok(changed) => changed,
                // Changes were missed. The page reads the whole list again either way, and a row
                // says that Ghost switched it off until the person has seen it.
                Err(RecvError::Lagged(_)) => SchedulesChanged::default(),
                Err(RecvError::Closed) => break,
            };
            if let Some(stopped) = &changed.stopped {
                crate::native_shell::tell(
                    &app,
                    &format!("Ghost switched off “{}”", stopped.name),
                    &stopped.text,
                    stopped.chat_id.as_deref(),
                );
            }
            let _ = app.emit(SCHEDULES_CHANGED, changed);
        }
    });
}

#[tauri::command]
#[specta::specta]
pub async fn schedules(state: State<'_, AppState>) -> Result<ScheduleList, AppError> {
    Ok(state.sessions()?.schedules().await?)
}

/// When a schedule would start next and what its place offers, while it is being written. `id`: the
/// one being changed.
#[tauri::command]
#[specta::specta]
pub async fn schedule_preview(
    state: State<'_, AppState>,
    id: Option<String>,
    when: ScheduleWhen,
    folder_id: Option<String>,
    agent_id: Option<String>,
) -> Result<SchedulePreview, AppError> {
    Ok(state
        .sessions()?
        .schedule_preview(
            id.as_deref(),
            &when,
            folder_id.as_deref(),
            agent_id.as_deref(),
        )
        .await?)
}

/// Makes a schedule, or changes the one `input.id` names. Answers its id.
#[tauri::command]
#[specta::specta]
pub async fn schedule_save(
    state: State<'_, AppState>,
    input: ScheduleInput,
) -> Result<String, AppError> {
    Ok(state
        .sessions()?
        .schedule_save(input, Autonomy::FullAuto)
        .await?)
}

#[tauri::command]
#[specta::specta]
pub async fn schedule_enable(
    state: State<'_, AppState>,
    id: String,
    enabled: bool,
) -> Result<(), AppError> {
    Ok(state
        .sessions()?
        .schedule_enable(&id, enabled, Autonomy::FullAuto)
        .await?)
}

/// Starts a run now. Answers the chat it works in.
#[tauri::command]
#[specta::specta]
pub async fn schedule_run(state: State<'_, AppState>, id: String) -> Result<String, AppError> {
    Ok(state
        .sessions()?
        .schedule_run(&id, Autonomy::FullAuto)
        .await?)
}

#[tauri::command]
#[specta::specta]
pub async fn schedule_delete(state: State<'_, AppState>, id: String) -> Result<(), AppError> {
    Ok(state.sessions()?.schedule_delete(&id).await?)
}

/// The person has seen that Ghost switched schedules off: the one `id` names, or every one.
#[tauri::command]
#[specta::specta]
pub async fn schedules_seen(
    state: State<'_, AppState>,
    id: Option<String>,
) -> Result<(), AppError> {
    Ok(state.sessions()?.schedules_seen(id.as_deref()).await?)
}
