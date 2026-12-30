//! "Rules from your chats" on the Instructions page, as the window reaches it
//! (docs/instructions.md). The page says what it is open on and what the person pressed; what is
//! read, who sees it and what is left of the answer is the core's (`ghost_core::session`).
//!
//! What the person accepts goes into their files through the page's own review
//! (`instructions_commands`), which says here what was added. Nothing in this module writes a file.

use std::collections::HashSet;
use std::path::PathBuf;

use ghost_config::instructions::Target;
use ghost_protocol::rules::{RuleChange, RulesChanged, RulesChoice, RulesView};
use tauri::{Emitter, Manager, State};

use crate::{error::AppError, instructions_commands::state_dir, state::AppState};

/// Sent with a [`RulesChanged`] whenever the section reads otherwise than before.
pub const RULES_CHANGED: &str = "ghost-rules-changed";

/// Forwards the active profile's changes to the window. Call once a runtime is published; the task
/// ends with its manager.
pub(crate) fn forward_changes(app: &tauri::AppHandle) {
    let Some(chats) = app.try_state::<AppState>().and_then(|state| state.chats()) else {
        return;
    };
    let mut changes = chats.manager.rules_changes();
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        use tokio::sync::broadcast::error::RecvError;
        loop {
            let changed = match changes.recv().await {
                Ok(changed) => changed,
                // Some were missed. The page reads everything again whatever this says.
                Err(RecvError::Lagged(_)) => RulesChanged { revision: 0 },
                Err(RecvError::Closed) => break,
            };
            let _ = app.emit(RULES_CHANGED, changed);
        }
    });
}

/// The chats linked bots began. What was written there before a message named its sender reads as
/// the person's, and it is not.
fn bots_chats(app: &tauri::AppHandle) -> HashSet<String> {
    crate::remote::service(app)
        .map(|remote| remote.bots_chats().into_iter().collect())
        .unwrap_or_default()
}

/// The section as it stands for what the page is open on.
#[tauri::command]
#[specta::specta]
pub async fn rules_view(state: State<'_, AppState>, target: Target) -> Result<RulesView, AppError> {
    Ok(state.sessions()?.rules(&target).await?)
}

/// Looks for what the person keeps repeating. Only their press calls this. It answers once the
/// look runs.
#[tauri::command]
#[specta::specta]
pub async fn rules_look(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    target: Target,
) -> Result<(), AppError> {
    let instructions: PathBuf = state_dir(&state)?;
    let bots = bots_chats(&app);
    let manager = state.sessions()?;
    Ok(manager.rules_look(&target, instructions, bots).await?)
}

#[tauri::command]
#[specta::specta]
pub async fn rules_stop(state: State<'_, AppState>) -> Result<(), AppError> {
    state.sessions()?.rules_stop();
    Ok(())
}

/// Who reads the messages from now on.
#[tauri::command]
#[specta::specta]
pub async fn rules_choose(state: State<'_, AppState>, choice: RulesChoice) -> Result<(), AppError> {
    Ok(state.sessions()?.rules_choose(choice).await?)
}

/// The person's answer to one proposal, or what they change about it.
#[tauri::command]
#[specta::specta]
pub async fn rules_change(
    state: State<'_, AppState>,
    id: String,
    change: RuleChange,
) -> Result<(), AppError> {
    Ok(state.sessions()?.rules_change(&id, change).await?)
}

/// Forgets every look, every proposal and every answer. The instruction files stay as they are.
#[tauri::command]
#[specta::specta]
pub async fn rules_forget(state: State<'_, AppState>) -> Result<(), AppError> {
    Ok(state.sessions()?.rules_forget().await?)
}
