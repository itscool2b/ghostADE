//! The page of pull requests and issues, and chats that begin with one (docs/pull-requests.md).
//! The core asks GitHub and Linear and decides everything; the window shows what is known and is
//! told when more is.
//!
//! What only waits for GitHub or Linear lets go of the profile first, so an answer that is slow to
//! come never holds up a switch to another profile.
use crate::project_env_commands::current;
use crate::{
    error::{AppError, AppErrorCode},
    state::AppState,
};
use ghost_core::session::SessionManager;
use ghost_protocol::git::{WorktreeChatInput, WorktreeChatPreview, WorktreeChatResult};
use ghost_protocol::pulls::{
    IssueChatStart, IssuePick, IssueSearch, IssueText, IssuesPage, PullsChanged, PullsPage,
    PullsTab,
};
use tauri::{Emitter, Manager, State, Webview};

/// Sent with a [`PullsChanged`] whenever more is known than before, so an open page reads again.
pub const PULLS_CHANGED: &str = "ghost-pulls-changed";

/// Forwards the active profile's changes to the window. Call once a runtime is published; the
/// task ends with its service.
pub(crate) fn forward_changes(app: &tauri::AppHandle) {
    let Some(mut changes) = app
        .try_state::<AppState>()
        .and_then(|state| state.chats())
        .and_then(|chats| chats.manager.pulls_changes())
    else {
        return;
    };
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        use tokio::sync::broadcast::error::RecvError;
        loop {
            match changes.recv().await {
                Ok(changed) => {
                    let _ = app.emit(PULLS_CHANGED, changed);
                }
                // Some were missed: both halves read again.
                Err(RecvError::Lagged(_)) => {
                    for tab in [PullsTab::Pulls, PullsTab::Issues] {
                        let _ = app.emit(PULLS_CHANGED, PullsChanged { tab });
                    }
                }
                Err(RecvError::Closed) => break,
            }
        }
    });
}

/// The open profile's chats without keeping the profile.
fn manager(state: &AppState) -> Result<SessionManager, AppError> {
    Ok(SessionManager::clone(&*state.sessions()?))
}

/// The pull requests as they were last heard of. Asks nobody.
#[tauri::command]
#[specta::specta]
pub async fn pulls_page(state: State<'_, AppState>) -> Result<PullsPage, AppError> {
    Ok(state.sessions()?.pulls_page().await?)
}

/// The issues as they were last heard of. Asks nobody.
#[tauri::command]
#[specta::specta]
pub async fn issues_page(state: State<'_, AppState>) -> Result<IssuesPage, AppError> {
    Ok(state.sessions()?.issues_page().await?)
}

/// Begins to ask again and returns at once; `project_id` asks about one project only, `by_hand`
/// says that the person pressed the button.
#[tauri::command]
#[specta::specta]
pub async fn pulls_refresh(
    state: State<'_, AppState>,
    tab: PullsTab,
    project_id: Option<String>,
    by_hand: bool,
) -> Result<(), AppError> {
    Ok(state
        .sessions()?
        .pulls_refresh(tab, project_id, by_hand)
        .await?)
}

/// Stops asking. What was learned stays.
#[tauri::command]
#[specta::specta]
pub async fn pulls_stop(state: State<'_, AppState>, tab: PullsTab) -> Result<(), AppError> {
    Ok(state.sessions()?.pulls_stop(tab).await?)
}

/// Open issues that hold these words, or the one a number, a key or an address names.
#[tauri::command]
#[specta::specta]
pub async fn issues_search(
    state: State<'_, AppState>,
    words: String,
    project_id: Option<String>,
) -> Result<IssueSearch, AppError> {
    Ok(manager(&state)?.issues_search(&words, project_id).await?)
}

/// What an agent would be given of an issue or a pull request, for the person to read first.
#[tauri::command]
#[specta::specta]
pub async fn issue_read(
    state: State<'_, AppState>,
    pick: IssuePick,
) -> Result<IssueText, AppError> {
    Ok(manager(&state)?.issue_read(&pick).await?)
}

/// Where a chat on an issue of GitHub's or on a pull request would start.
#[tauri::command]
#[specta::specta]
pub async fn issue_chat_start(
    state: State<'_, AppState>,
    pick: IssuePick,
    project_id: Option<String>,
) -> Result<IssueChatStart, AppError> {
    Ok(manager(&state)?.issue_chat_start(&pick, project_id).await?)
}

/// Reviews a new chat's worktree for an issue or a pull request; `issue_chat_apply` makes it.
#[tauri::command]
#[specta::specta]
pub async fn issue_chat_preview(
    state: State<'_, AppState>,
    input: WorktreeChatInput,
    pick: IssuePick,
) -> Result<WorktreeChatPreview, AppError> {
    Ok(state.sessions()?.issue_chat_preview(input, &pick).await?)
}

/// Makes the chat of a review that was made for this issue or pull request, and for no other.
#[tauri::command]
#[specta::specta]
pub async fn issue_chat_apply(
    state: State<'_, AppState>,
    token: String,
    pick: IssuePick,
    start: Option<ghost_protocol::start::StartChoices>,
) -> Result<WorktreeChatResult, AppError> {
    Ok(state
        .sessions()?
        .issue_chat_apply_with(&token, &pick, start.unwrap_or_default())
        .await?)
}

/// Tries the person's key for Linear and keeps it in secure storage when Linear takes it. The key
/// is never given back, and no error carries it.
#[tauri::command]
#[specta::specta]
pub async fn linear_connect(
    webview: Webview,
    state: State<'_, AppState>,
    key: String,
) -> Result<(), AppError> {
    current(&webview, &state)?;
    let manager = manager(&state)?;
    // Goes on if the page closes, so a key that was kept is always listed.
    tokio::spawn(async move { Ok(manager.linear_connect(key).await?) })
        .await
        .map_err(|_| {
            AppError::new(
                AppErrorCode::Internal,
                "The key could not be checked to the end. Try again.",
            )
        })?
}

/// Takes the key out of secure storage, and what Linear said of its issues with it.
#[tauri::command]
#[specta::specta]
pub async fn linear_disconnect(
    webview: Webview,
    state: State<'_, AppState>,
) -> Result<(), AppError> {
    current(&webview, &state)?;
    Ok(state.sessions()?.linear_disconnect().await?)
}

/// Which team's issues are listed; without one, those assigned to the person.
#[tauri::command]
#[specta::specta]
pub async fn linear_team(state: State<'_, AppState>, team: Option<String>) -> Result<(), AppError> {
    Ok(manager(&state)?.linear_team(team).await?)
}

/// Lists fifty more of Linear's issues.
#[tauri::command]
#[specta::specta]
pub async fn linear_more(state: State<'_, AppState>) -> Result<(), AppError> {
    Ok(manager(&state)?.linear_more().await?)
}
