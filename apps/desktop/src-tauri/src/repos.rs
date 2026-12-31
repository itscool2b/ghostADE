use crate::{error::AppError, state::AppState};
use ghost_protocol::{
    git::{CommitInput, CommitPreview, CommitResult, GitWorkspace, PushPreview, PushResult},
    start::StartChoices,
    workspace::{ProjectChatCreate, RepoFolders, WorkspaceChat},
};
use tauri::State;

#[tauri::command]
#[specta::specta]
pub async fn repos_create(
    state: State<'_, AppState>,
    request: ProjectChatCreate,
    start: Option<StartChoices>,
    folders: Vec<String>,
) -> Result<WorkspaceChat, AppError> {
    Ok(state
        .sessions()?
        .repos_create(request, start.unwrap_or_default(), folders)
        .await?)
}

#[tauri::command]
#[specta::specta]
pub async fn repo_folders(
    state: State<'_, AppState>,
    chat: String,
) -> Result<RepoFolders, AppError> {
    Ok(state.sessions()?.repo_folders(&chat).await?)
}

#[tauri::command]
#[specta::specta]
pub async fn repo_select(
    state: State<'_, AppState>,
    chat: String,
    folders: Vec<String>,
) -> Result<RepoFolders, AppError> {
    Ok(state.sessions()?.repo_select(&chat, folders).await?)
}

#[tauri::command]
#[specta::specta]
pub async fn repo_inspect(
    state: State<'_, AppState>,
    chat: String,
    folder: String,
) -> Result<GitWorkspace, AppError> {
    Ok(state.sessions()?.repo_inspect(&chat, &folder).await?)
}

#[tauri::command]
#[specta::specta]
pub async fn repo_commit_preview(
    state: State<'_, AppState>,
    chat: String,
    folder: String,
    input: CommitInput,
) -> Result<CommitPreview, AppError> {
    Ok(state
        .sessions()?
        .repo_commit_preview(&chat, &folder, input)
        .await?)
}

#[tauri::command]
#[specta::specta]
pub async fn repo_commit_apply(
    state: State<'_, AppState>,
    chat: String,
    folder: String,
    token: String,
) -> Result<CommitResult, AppError> {
    Ok(state
        .sessions()?
        .repo_commit_apply(chat, folder, token)
        .await?)
}

#[tauri::command]
#[specta::specta]
pub async fn repo_push_preview(
    state: State<'_, AppState>,
    chat: String,
    folder: String,
) -> Result<PushPreview, AppError> {
    Ok(state.sessions()?.repo_push_preview(&chat, &folder).await?)
}

#[tauri::command]
#[specta::specta]
pub async fn repo_push_apply(
    state: State<'_, AppState>,
    chat: String,
    folder: String,
    token: String,
) -> Result<PushResult, AppError> {
    Ok(state
        .sessions()?
        .repo_push_apply(chat, folder, token)
        .await?)
}
