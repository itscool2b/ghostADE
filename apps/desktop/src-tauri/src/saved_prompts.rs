//! The profile's saved prompts. These commands never start a chat or submit text.
use ghost_core::chatstore::saved_prompts::{PromptCommand, SavedPrompt};
use tauri::{State, Webview};

use crate::{
    error::{AppError, AppErrorCode},
    state::AppState,
};

#[tauri::command]
#[specta::specta]
pub async fn saved_prompts(
    webview: Webview,
    state: State<'_, AppState>,
    command: PromptCommand,
) -> Result<Vec<SavedPrompt>, AppError> {
    if state.quit.is_quitting() || !state.pages.for_view(webview.label()).is_current() {
        return Err(AppError::new(
            AppErrorCode::SessionNotReady,
            "This page is no longer active.",
        ));
    }
    Ok(state.sessions()?.saved_prompts(command).await?)
}

#[tauri::command]
#[specta::specta]
pub async fn saved_prompt_export(
    webview: Webview,
    state: State<'_, AppState>,
    id: String,
) -> Result<Option<String>, AppError> {
    crate::chat_export::export_markdown(webview, state, crate::chat_export::Source::Prompt(id))
        .await
}
