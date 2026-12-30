//! The card that links a bot: its address, who asks, and the person's answer
//! (`docs/remote-sessions.md`, "Signing a bot in").

use ghost_protocol::remote::{RemoteBotHere, RemoteBotKey, RemoteBotRights, RemoteStatus};

use crate::error::AppError;

/// Opens the card for one bot of Ghost's list (`kind`; empty for any other): the relay names this
/// computer under a short address for ten minutes. Opening another replaces it. The card's state
/// is `RemoteStatus::card`.
#[tauri::command(async)]
#[specta::specta]
pub fn remote_open_bot_card(app: tauri::AppHandle, kind: String) -> Result<RemoteStatus, AppError> {
    let _ = (app, kind);
    Err(AppError::invalid_argument(
        "This copy of Ghost cannot do that yet.",
    ))
}

/// Closes the card. Its address names nothing any more; a link that was approved stays.
#[tauri::command(async)]
#[specta::specta]
pub fn remote_close_bot_card(app: tauri::AppHandle) -> Result<RemoteStatus, AppError> {
    let _ = app;
    Err(AppError::invalid_argument(
        "This copy of Ghost cannot do that yet.",
    ))
}

/// The person's answer to the program that asks (`RemoteBotAsk::id`), with what its link may do.
/// Only this makes a link for a program that signs in. `replaces` is the id of an older link the
/// new one takes the place of: it is removed once the new one is made.
#[tauri::command(async)]
#[specta::specta]
pub fn remote_answer_bot_ask(
    app: tauri::AppHandle,
    ask: String,
    approve: bool,
    rights: RemoteBotRights,
    replaces: Option<String>,
) -> Result<RemoteStatus, AppError> {
    let _ = (app, ask, approve, rights, replaces);
    Err(AppError::invalid_argument(
        "This copy of Ghost cannot do that yet.",
    ))
}

/// Makes a link for a bot on this computer, which reaches Ghost through its helper: its calls
/// never leave the computer. The card then waits for its first call (`approved`, then `linked`).
#[tauri::command(async)]
#[specta::specta]
pub fn remote_link_bot_here(
    app: tauri::AppHandle,
    kind: String,
    rights: RemoteBotRights,
    replaces: Option<String>,
) -> Result<RemoteBotHere, AppError> {
    let _ = (app, kind, rights, replaces);
    Err(AppError::invalid_argument(
        "This copy of Ghost cannot do that yet.",
    ))
}

/// Makes a link for a bot that cannot sign in and returns its key, once. The card then waits for
/// its first call.
#[tauri::command(async)]
#[specta::specta]
pub fn remote_make_bot_key(
    app: tauri::AppHandle,
    kind: String,
    rights: RemoteBotRights,
    replaces: Option<String>,
) -> Result<RemoteBotKey, AppError> {
    let _ = (app, kind, rights, replaces);
    Err(AppError::invalid_argument(
        "This copy of Ghost cannot do that yet.",
    ))
}

/// Opens a bot of Ghost's list, with `message` already in its box where it takes one. The address
/// is made here from a table of our own: the window names a bot, never an address. Answers whether
/// the message went along; the window puts it on the clipboard either way.
#[tauri::command(async)]
#[specta::specta]
pub fn remote_open_bot(
    app: tauri::AppHandle,
    kind: String,
    message: String,
) -> Result<bool, AppError> {
    let _ = (app, kind, message);
    Err(AppError::invalid_argument(
        "This copy of Ghost cannot do that yet.",
    ))
}
