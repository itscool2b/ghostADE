//! Notices from the person's other computers ([`crate::computers`]), under the same switches as
//! this computer's own chats: the sound in the window, and the system's notification only while
//! nobody looks at Ghost. They say which computer, which agent and what kind of request, and never
//! a chat's title or text, because no page of another computer tells this one either.

use std::sync::Arc;
use std::sync::atomic::Ordering;

use tauri::{Emitter, Manager};

use super::{NOTICE_EVENT, NativeShell, Notice};
use crate::state::AppState;

/// What a system notification carries back when it is pressed: the computer, and the chat on it.
pub(super) const COMPUTER: &str = "computer_id";
pub(super) const CHAT_THERE: &str = "computer_chat";

/// A chat on another computer newly waits for the person: "On studio: Codex wants to run a
/// command". Not on the window's thread: it asks the window how it stands.
pub(crate) fn notice(app: &tauri::AppHandle, computer: &str, chat: &str, name: &str, text: &str) {
    if app
        .try_state::<AppState>()
        .is_none_or(|state| state.quit.is_quitting())
    {
        return;
    }
    let Some(shell) = app.try_state::<Arc<NativeShell>>() else {
        return;
    };
    if shell.switches.sounds.load(Ordering::Acquire) {
        let _ = app.emit(NOTICE_EVENT, Notice::Attention.sound());
    }
    #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
    {
        use tauri_plugin_notification::NotificationExt;
        if super::in_front(app) || !shell.notifications_enabled() {
            return;
        }
        let Some(profile) = app.state::<AppState>().profile() else {
            return;
        };
        if let Err(error) = app
            .notification()
            .builder()
            .id(shell.next_notification())
            .title(title(name, text))
            .body("Open the chat to answer.")
            .extra(COMPUTER, computer)
            .extra(CHAT_THERE, chat)
            .extra("profile_epoch", shell.profile_epoch.load(Ordering::Acquire))
            .extra("profile_id", profile.id)
            .show()
        {
            tracing::warn!(%error, "could not send a native notification");
        }
    }
    #[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
    let _ = (computer, chat, name, text);
}

#[cfg(any(windows, target_os = "macos", target_os = "linux"))]
fn title(name: &str, text: &str) -> String {
    format!("On {name}: {text}")
}
