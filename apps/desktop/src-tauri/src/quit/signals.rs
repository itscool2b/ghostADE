//! Signals (Unix): SIGTERM, SIGINT and SIGHUP close Ghost as Quit does. A second one kills every
//! agent and exits at once, with 128 plus its number.

use tauri::Manager as _;

use super::Quit;
use super::host::EXIT_STORE_DEADLINE;
use crate::sessions::ChatRuntime;
use crate::state::AppState;

/// What a signal acts on. The app's is [`AppSignals`]; tests record calls.
pub trait SignalHost: Send + Sync + 'static {
    /// The first signal: the quit flow, through an exit request.
    fn request_exit(&self);
    /// A later one: kill every agent now...
    fn kill_now(&self);
    /// ...close the store within a second...
    fn close_store_now(&self);
    /// ...and end the process with `code`.
    fn exit_now(&self, code: i32);
}

/// What one signal does: the first begins to quit, any later one ends Ghost at once. Keeping Ghost
/// open at the flow's question starts the count over. Returns the exit code of a hard exit.
pub fn on_signal(quit: &Quit, host: &impl SignalHost, number: i32) -> Option<i32> {
    if quit.count_signal() == 1 {
        tracing::info!(signal = number, "quitting on a signal");
        host.request_exit();
        return None;
    }
    let code = 128 + number;
    tracing::warn!(
        signal = number,
        code,
        "another signal while quitting; exiting at once"
    );
    host.kill_now();
    host.close_store_now();
    host.exit_now(code);
    Some(code)
}

/// SIGHUP, SIGINT and SIGTERM: the same numbers on every Unix.
#[cfg(unix)]
pub const SIGHUP: i32 = 1;
#[cfg(unix)]
pub const SIGINT: i32 = 2;
#[cfg(unix)]
pub const SIGTERM: i32 = 15;

/// SIGTERM, SIGINT and SIGHUP, listened for from creation on: a Ctrl+C under `pnpm dev` or a
/// logout runs the quit flow.
#[cfg(unix)]
pub struct SignalListener {
    term: tokio::signal::unix::Signal,
    int: tokio::signal::unix::Signal,
    hup: tokio::signal::unix::Signal,
}

#[cfg(unix)]
impl SignalListener {
    /// Installs the handlers; needs a Tokio context (call it inside `rt.spawn` or `rt.enter`).
    pub fn new() -> std::io::Result<SignalListener> {
        use tokio::signal::unix::{SignalKind, signal};
        Ok(SignalListener {
            term: signal(SignalKind::terminate())?,
            int: signal(SignalKind::interrupt())?,
            hup: signal(SignalKind::hangup())?,
        })
    }

    /// Handles signals until a hard exit (which a real host never returns from).
    pub async fn run(mut self, quit: std::sync::Arc<Quit>, host: impl SignalHost) {
        loop {
            let number = tokio::select! {
                Some(()) = self.term.recv() => SIGTERM,
                Some(()) = self.int.recv() => SIGINT,
                Some(()) = self.hup.recv() => SIGHUP,
                else => return,
            };
            if on_signal(&quit, &host, number).is_some() {
                return;
            }
        }
    }
}

/// The app's signal host.
pub struct AppSignals {
    pub app: tauri::AppHandle,
}

impl AppSignals {
    fn with_chats(&self, act: impl FnOnce(&AppState, &ChatRuntime)) {
        if let Some(state) = self.app.try_state::<AppState>()
            && let Some(chats) = state.chats()
        {
            act(&state, &chats);
        }
    }
}

impl SignalHost for AppSignals {
    fn request_exit(&self) {
        self.app.exit(0);
    }

    fn kill_now(&self) {
        self.with_chats(|_, chats| chats.manager.kill_all_now());
    }

    fn close_store_now(&self) {
        self.with_chats(|state, chats| {
            if !state.quit.store_closed() && !chats.store.shutdown_blocking(EXIT_STORE_DEADLINE) {
                tracing::warn!("the chat store could not save everything before Ghost exited");
            }
        });
    }

    fn exit_now(&self, code: i32) {
        std::process::exit(code);
    }
}
