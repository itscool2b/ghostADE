//! Composer IPC is a thin binding over the Rust context service.
use crate::{
    error::{AppError, AppErrorCode},
    state::AppState,
};

#[tauri::command]
#[specta::specta]
pub async fn composer_draft(
    state: State<'_, AppState>,
    chat_id: String,
) -> Result<ghost_protocol::composer::ComposerDraft, AppError> {
    Ok(state.sessions()?.composer_draft(&chat_id).await?)
}

#[tauri::command]
#[specta::specta]
pub async fn composer_save_draft(
    state: State<'_, AppState>,
    chat_id: String,
    input: ComposerInput,
) -> Result<(), AppError> {
    Ok(state
        .sessions()?
        .composer_save_draft(&chat_id, input)
        .await?)
}
use ghost_protocol::{
    composer::{ComposerAttachment, ComposerInput, FileMention},
    session::PromptAck,
};
use tauri::{AppHandle, Manager as _, State};

#[tauri::command]
#[specta::specta]
pub async fn chat_message_images(
    state: State<'_, AppState>,
    chat_id: String,
    context: ghost_protocol::composer::ChatImageContext,
) -> Result<ghost_protocol::composer::MessageMedia, AppError> {
    Ok(state
        .sessions()?
        .chat_message_images(&chat_id, context)
        .await?)
}

#[tauri::command]
#[specta::specta]
pub async fn chat_image_preview(
    state: State<'_, AppState>,
    chat_id: String,
    source: ghost_protocol::composer::ChatImageSource,
    full: bool,
) -> Result<ghost_protocol::composer::ChatImagePreview, AppError> {
    Ok(state
        .sessions()?
        .chat_image_preview(&chat_id, source, full)
        .await?)
}

#[tauri::command]
#[specta::specta]
pub async fn composer_steer(
    state: State<'_, AppState>,
    chat_id: String,
    expected_turn_id: String,
    input: ComposerInput,
) -> Result<ghost_protocol::composer::SteeringAck, AppError> {
    let sessions = state.sessions()?;
    Ok(sessions
        .composer_steer(&chat_id, expected_turn_id, input)
        .await?)
}

#[tauri::command]
#[specta::specta]
pub async fn project_file_preview(
    state: State<'_, AppState>,
    chat_id: String,
    path: String,
) -> Result<ghost_protocol::composer::ProjectFilePreview, AppError> {
    Ok(state
        .sessions()?
        .project_file_preview(&chat_id, path)
        .await?)
}

#[tauri::command]
#[specta::specta]
pub async fn composer_pick(app: AppHandle) -> Result<Vec<String>, AppError> {
    use tauri_plugin_dialog::DialogExt as _;
    let (tx, rx) = tokio::sync::oneshot::channel();
    let mut dialog = app.dialog().file().set_title("Attach files and images");
    if let Some(window) = app.get_webview_window(crate::window::MAIN_WINDOW) {
        dialog = dialog.set_parent(&window);
    }
    dialog.pick_files(move |picked| {
        let _ = tx.send(picked);
    });
    let picked = rx
        .await
        .map_err(|_| {
            AppError::new(
                AppErrorCode::DialogFailed,
                "The file picker could not be shown.",
            )
        })?
        .unwrap_or_default();
    // One extra path lets the message box explain an overflow.
    picked
        .into_iter()
        .take(9)
        .map(|file| {
            file.simplified()
                .into_path()
                .ok()
                .and_then(|path| path.into_os_string().into_string().ok())
                .ok_or_else(|| {
                    AppError::new(
                        AppErrorCode::DialogFailed,
                        "Select a local file with a readable name.",
                    )
                })
        })
        .collect()
}

#[tauri::command]
#[specta::specta]
pub async fn composer_stage(
    state: State<'_, AppState>,
    path: Option<String>,
    bytes: Option<Vec<u8>>,
    name: Option<String>,
) -> Result<ComposerAttachment, AppError> {
    Ok(state
        .sessions()?
        .composer_stage(path.map(Into::into), bytes, name)
        .await?)
}

#[tauri::command]
#[specta::specta]
pub async fn composer_finish_staged(
    state: State<'_, AppState>,
    chat_id: Option<String>,
    id: String,
) -> Result<Option<ComposerAttachment>, AppError> {
    Ok(state
        .sessions()?
        .composer_finish_staged(chat_id.as_deref(), id)
        .await?)
}

#[tauri::command]
#[specta::specta]
pub async fn composer_staged_preview(
    state: State<'_, AppState>,
    id: String,
    full: bool,
) -> Result<ghost_protocol::composer::ChatImagePreview, AppError> {
    Ok(state.sessions()?.composer_staged_preview(id, full).await?)
}

#[tauri::command]
#[specta::specta]
pub async fn composer_text(
    state: State<'_, AppState>,
    chat_id: Option<String>,
    id: String,
) -> Result<String, AppError> {
    Ok(state
        .sessions()?
        .composer_text(chat_id.as_deref(), id)
        .await?)
}

#[tauri::command]
#[specta::specta]
pub async fn composer_import(
    state: State<'_, AppState>,
    chat_id: String,
    path: String,
) -> Result<ComposerAttachment, AppError> {
    Ok(state
        .sessions()?
        .composer_import(&chat_id, path.into())
        .await?)
}

#[tauri::command]
#[specta::specta]
pub async fn composer_paste(
    state: State<'_, AppState>,
    chat_id: String,
    bytes: Vec<u8>,
    name: Option<String>,
) -> Result<ComposerAttachment, AppError> {
    Ok(state
        .sessions()?
        .composer_paste(&chat_id, bytes, name)
        .await?)
}

#[tauri::command]
#[specta::specta]
pub async fn composer_mentions(
    state: State<'_, AppState>,
    chat_id: String,
    query: String,
) -> Result<Vec<FileMention>, AppError> {
    Ok(state.sessions()?.composer_mentions(&chat_id, query).await?)
}

#[tauri::command]
#[specta::specta]
pub async fn composer_send(
    state: State<'_, AppState>,
    chat_id: String,
    input: ComposerInput,
) -> Result<PromptAck, AppError> {
    Ok(state.sessions()?.composer_send(&chat_id, input).await?)
}
