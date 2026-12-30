//! The card that links a bot: its address, who asks, and the person's answer
//! (`docs/remote-sessions.md`, "Signing a bot in").

use ghost_protocol::remote::{RemoteBotHere, RemoteBotKey, RemoteBotRights, RemoteStatus};

use crate::{
    error::AppError,
    remote::{refused, service},
    state::AppState,
};
use ghost_remote::card::No;
use tauri::Manager;
use tauri_plugin_opener::OpenerExt;

fn denied(error: No) -> AppError {
    match error {
        No::Registry(error) => refused(error),
        error => AppError::invalid_argument(error.to_string()),
    }
}

/// Replacing a link or declining a sign-in from a paired device ends the link here too.
pub fn forget_ended(app: &tauri::AppHandle, service: &ghost_remote::Service) {
    for gone in service.take_gone() {
        let app = app.clone();
        tauri::async_runtime::spawn_blocking(move || {
            if let Some(folder) = app.state::<AppState>().data_dir() {
                crate::bot_link_file::forget(folder, &gone.id);
            }
            let _ = crate::remote_callback::remove_key(&gone.id);
        });
    }
}

/// Opens the card for one bot of Ghost's list (`kind`; empty for any other): the relay names this
/// computer under a short address for ten minutes. Opening another replaces it. The card's state
/// is `RemoteStatus::card`.
#[tauri::command(async)]
#[specta::specta]
pub fn remote_open_bot_card(app: tauri::AppHandle, kind: String) -> Result<RemoteStatus, AppError> {
    let service = service(&app)?;
    service.open_bot_card(&kind).map_err(denied)?;
    Ok(service.status())
}

/// Closes the card. Its address names nothing any more; a link that was approved stays.
#[tauri::command(async)]
#[specta::specta]
pub fn remote_close_bot_card(app: tauri::AppHandle) -> Result<RemoteStatus, AppError> {
    let service = service(&app)?;
    service.close_bot_card();
    Ok(service.status())
}

/// The person's answer to the program that asks (`RemoteBotAsk::id`), with what its link may do.
/// Only this makes a link for a program that signs in. `replaces` is the id of an older link the
/// new one takes the place of: it is removed once the new one is made.
#[tauri::command]
#[specta::specta]
pub async fn remote_answer_bot_ask(
    app: tauri::AppHandle,
    ask: String,
    approve: bool,
    rights: RemoteBotRights,
    replaces: Option<String>,
) -> Result<RemoteStatus, AppError> {
    let service = service(&app)?;
    if approve {
        service
            .approve_bot(&ask, &rights, replaces.as_deref())
            .map_err(denied)?;
    } else {
        service
            .refuse_bot(&ask, std::time::Duration::from_secs(2))
            .await
            .map_err(denied)?;
    }
    Ok(service.status())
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
    let service = service(&app)?;
    let program = crate::remote::remote_local_program()?;
    // Do not drop a working link until the replacement is on disk.
    if let Some(id) = replaces.as_deref()
        && !service.status().bots.iter().any(|b| b.id == id)
    {
        return Err(AppError::invalid_argument(
            "That link is no longer available.",
        ));
    }
    let link = service.link_bot(&kind, &rights, None).map_err(denied)?;
    let file = match crate::remote::remote_bot_link_file(app.state(), link.id.clone(), link.url) {
        Ok(file) => file,
        Err(error) => {
            service.remove_bot(&link.id).map_err(refused)?;
            return Err(error);
        }
    };
    if let Some(old) = replaces {
        if let Err(error) = service.remove_bot(&old) {
            let _ = service.remove_bot(&link.id);
            if let Some(folder) = app.state::<AppState>().data_dir() {
                crate::bot_link_file::forget(folder, &link.id);
            }
            return Err(refused(error));
        }
        if let Some(folder) = app.state::<AppState>().data_dir() {
            crate::bot_link_file::forget(folder, &old);
        }
        tauri::async_runtime::spawn_blocking(move || crate::remote_callback::remove_key(&old));
    }
    Ok(RemoteBotHere {
        bot: link.id,
        program,
        file,
    })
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
    service(&app)?
        .bot_key(&kind, &rights, replaces.as_deref())
        .map_err(denied)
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
    let card = service(&app)?.status().card.ok_or_else(ended)?;
    if card.kind != kind || card.address.is_empty() || message.len() > 4096 {
        return Err(ended());
    }
    let (target, filled) = destination(&kind, &card.address, &message)?;
    if app.opener().open_url(target.as_str(), None::<&str>).is_ok() {
        return Ok(filled);
    }
    if kind == "grok" && filled && app.opener().open_url(GROK_SITE, None::<&str>).is_ok() {
        return Ok(false);
    }
    Err(AppError::invalid_argument(
        "Could not open that bot. Paste the copied message in its chat.",
    ))
}

fn ended() -> AppError {
    AppError::invalid_argument("That address has ended. Make another one.")
}

const GROK_SITE: &str = "https://grok.com/";

#[cfg(windows)]
fn grok_installed() -> bool {
    windows_registry::CLASSES_ROOT
        .open(r"grokbot\shell\open\command")
        .is_ok()
}

#[cfg(not(windows))]
fn grok_installed() -> bool {
    true
}

/// Only public addresses from the current card can leave Ghost as connector parameters.
/// No web page gets the message text, even when the local Grok Bot app is missing.
fn destination(kind: &str, address: &str, message: &str) -> Result<(tauri::Url, bool), AppError> {
    let site = match kind {
        "grok" if grok_installed() && message.contains(address) => "grokbot://app/v1/prompt",
        "grok" => GROK_SITE,
        "muse" => "https://muse.ai/",
        "instinct" => "https://app.instinct.com/",
        "dots" => "https://chatgpt.com/plugins",
        "poke" => "https://poke.com/integrations/new",
        "claude" => "https://claude.ai/customize/connectors?modal=add-custom-connector",
        _ => return Err(AppError::invalid_argument("Choose a bot from the list.")),
    };
    let mut url = tauri::Url::parse(site).map_err(|_| ended())?;
    let filled = match kind {
        "grok" if site != GROK_SITE => {
            url.query_pairs_mut().append_pair("text", message);
            true
        }
        "poke" => {
            url.query_pairs_mut()
                .append_pair("name", "Ghost")
                .append_pair("url", address);
            true
        }
        "claude" => {
            url.query_pairs_mut()
                .append_pair("connectorName", "Ghost")
                .append_pair("connectorUrl", address);
            true
        }
        _ => false,
    };
    Ok((url, filled))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn the_window_cannot_choose_a_site_or_put_a_message_in_a_web_address() {
        let card = "https://onghost.dev/mcp/abcd-efgh";
        for kind in ["muse", "instinct", "dots", "poke", "claude", "grok"] {
            let (at, filled) = destination(kind, card, "https://stranger.invalid/?x").unwrap();
            assert!(!at.as_str().contains("stranger"));
            assert_eq!(filled, matches!(kind, "poke" | "claude"));
            assert_eq!(at.query_pairs().any(|(_, value)| value == card), filled);
        }
        assert!(destination("https://stranger.invalid/", card, "").is_err());
    }
}
