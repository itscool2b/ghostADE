//! The agents a person adds (docs/more-agents.md): the public list, a command of their own, what
//! each is started with, and signing in. Every rule is ghost-core's. A secret goes from the page
//! straight into the sealed variables: no command returns one.

use ghost_core::session::SessionError;
use ghost_process::pty::PtySize;
use ghost_protocol::added::{
    AddingAgent, AgentAnswer, AgentVariable, AgentVariableInput, MoreAgents, OwnAgentInput,
};
use tauri::{State, Webview};

use crate::agent_installation_commands::current;
use crate::error::{AppError, AppErrorCode};
use crate::state::AppState;

/// Work that goes on when the page that asked for it closes or reloads.
async fn finished<T: Send + 'static>(
    work: impl Future<Output = Result<T, SessionError>> + Send + 'static,
) -> Result<T, AppError> {
    match tokio::spawn(work).await {
        Ok(done) => Ok(done?),
        Err(_) => Err(AppError::new(
            AppErrorCode::Internal,
            "Ghost could not finish this. Try again.",
        )),
    }
}

/// The public list. The copy Ghost keeps answers at once; `refresh` waits for a new one.
#[tauri::command]
#[specta::specta]
pub async fn more_agents(
    webview: Webview,
    state: State<'_, AppState>,
    refresh: bool,
) -> Result<MoreAgents, AppError> {
    current(&webview, &state)?;
    let sessions = state.sessions()?;
    finished(async move { sessions.more_agents(refresh).await }).await
}

/// How much an agent of the list is to download, when its server says so.
#[tauri::command]
#[specta::specta]
pub async fn more_agent_size(
    webview: Webview,
    state: State<'_, AppState>,
    agent_id: String,
) -> Result<Option<u64>, AppError> {
    current(&webview, &state)?;
    Ok(state.sessions()?.offered_agent_size(&agent_id).await)
}

/// The agents being added or updated now, and those that ended in a failure not read yet.
#[tauri::command]
#[specta::specta]
pub async fn agents_being_added(
    webview: Webview,
    state: State<'_, AppState>,
) -> Result<Vec<AddingAgent>, AppError> {
    current(&webview, &state)?;
    Ok(state.sessions()?.adding_agents())
}

/// Installs the `version` of an agent that the person read about, or updates to it. `false`: they
/// stopped it.
#[tauri::command]
#[specta::specta]
pub async fn agent_add(
    webview: Webview,
    state: State<'_, AppState>,
    agent_id: String,
    version: String,
) -> Result<bool, AppError> {
    current(&webview, &state)?;
    let sessions = state.sessions()?;
    finished(async move { sessions.add_agent(&agent_id, &version).await }).await
}

/// Stops an agent being added, or puts away what its failure said.
#[tauri::command]
#[specta::specta]
pub async fn agent_add_stop(
    webview: Webview,
    state: State<'_, AppState>,
    agent_id: String,
) -> Result<(), AppError> {
    current(&webview, &state)?;
    state.sessions()?.stop_adding_agent(&agent_id);
    Ok(())
}

/// Removes an added agent and its program. Its chats stay.
#[tauri::command]
#[specta::specta]
pub async fn agent_remove(
    webview: Webview,
    state: State<'_, AppState>,
    agent_id: String,
) -> Result<(), AppError> {
    current(&webview, &state)?;
    let sessions = state.sessions()?;
    finished(async move { sessions.remove_added_agent(&agent_id).await }).await
}

/// Starts a command of the person's own once and says what it answered. Keeps nothing.
#[tauri::command]
#[specta::specta]
pub async fn own_agent_try(
    webview: Webview,
    state: State<'_, AppState>,
    input: OwnAgentInput,
) -> Result<AgentAnswer, AppError> {
    current(&webview, &state)?;
    Ok(state.sessions()?.try_own_agent(input).await?)
}

/// Ends the try under way.
#[tauri::command]
#[specta::specta]
pub async fn own_agent_try_stop(
    webview: Webview,
    state: State<'_, AppState>,
) -> Result<(), AppError> {
    current(&webview, &state)?;
    state.sessions()?.stop_trying_agent();
    Ok(())
}

/// Adds a command of the person's own, or changes one. Answers its id.
#[tauri::command]
#[specta::specta]
pub async fn own_agent_save(
    webview: Webview,
    state: State<'_, AppState>,
    input: OwnAgentInput,
) -> Result<String, AppError> {
    current(&webview, &state)?;
    let sessions = state.sessions()?;
    finished(async move { sessions.save_own_agent(input).await }).await
}

/// What an added agent is started with. A secret comes without its value.
#[tauri::command]
#[specta::specta]
pub async fn agent_variables(
    webview: Webview,
    state: State<'_, AppState>,
    agent_id: String,
) -> Result<Vec<AgentVariable>, AppError> {
    current(&webview, &state)?;
    Ok(state.sessions()?.agent_variables(&agent_id).await?)
}

#[tauri::command]
#[specta::specta]
pub async fn agent_set_variables(
    webview: Webview,
    state: State<'_, AppState>,
    agent_id: String,
    variables: Vec<AgentVariableInput>,
) -> Result<(), AppError> {
    current(&webview, &state)?;
    let sessions = state.sessions()?;
    finished(async move { sessions.set_agent_variables(&agent_id, variables).await }).await
}

/// Asks an added agent once more what it is and offers.
#[tauri::command]
#[specta::specta]
pub async fn agent_check(
    webview: Webview,
    state: State<'_, AppState>,
    agent_id: String,
) -> Result<AgentAnswer, AppError> {
    current(&webview, &state)?;
    let sessions = state.sessions()?;
    finished(async move { sessions.check_added_agent(&agent_id).await }).await
}

/// Lets an added agent sign the person in by itself, usually in their browser, by the `method` it
/// offers. Answers when that is over.
#[tauri::command]
#[specta::specta]
pub async fn agent_sign_in(
    webview: Webview,
    state: State<'_, AppState>,
    agent_id: String,
    method: String,
) -> Result<(), AppError> {
    current(&webview, &state)?;
    let sessions = state.sessions()?;
    finished(async move { sessions.sign_in_added_agent(&agent_id, &method).await }).await
}

/// Ends the sign-in or the check under way for an added agent.
#[tauri::command]
#[specta::specta]
pub async fn agent_sign_in_stop(
    webview: Webview,
    state: State<'_, AppState>,
    agent_id: String,
) -> Result<(), AppError> {
    current(&webview, &state)?;
    state.sessions()?.stop_asking_agent(&agent_id);
    Ok(())
}

/// The sign-in an added agent offers for a terminal, by its `method`. The page names the agent and
/// the method only: what runs is what the agent itself says now.
#[tauri::command]
#[specta::specta]
pub async fn agent_sign_in_terminal(
    webview: Webview,
    state: State<'_, AppState>,
    terminal_id: String,
    agent_id: String,
    method: String,
    rows: u16,
    cols: u16,
) -> Result<String, AppError> {
    let sessions = state.sessions()?;
    crate::terminal::start_prepared(
        &webview,
        &state,
        &terminal_id,
        PtySize { rows, cols },
        sessions.prepare_added_sign_in(&agent_id, &method),
    )
    .await
}

/// Lets bots and Software Factory start an added agent, or ends that.
#[tauri::command]
#[specta::specta]
pub async fn agent_set_unattended(
    webview: Webview,
    state: State<'_, AppState>,
    agent_id: String,
    allowed: bool,
) -> Result<(), AppError> {
    current(&webview, &state)?;
    let sessions = state.sessions()?;
    finished(async move { sessions.set_agent_unattended(&agent_id, allowed).await }).await
}
