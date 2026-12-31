//! The app's side of closing Ghost: its window, its chats, and everything else that runs in it.

use std::sync::Arc;
use std::time::Duration;

use ghost_core::chatstore::StoreError;
use ghost_core::cloning::Clones;
use ghost_core::journal;
use ghost_core::session::{Finishing, Leaving, ShutdownSummary, Stops};
use ghost_protocol::session::StorageStatus;
use tauri::{AppHandle, Emitter as _, Listener as _, Manager as _};
use tokio::sync::watch;
use tokio::time::timeout;

use super::{Asks, ExitRequest, Left, Quit, QuitHost, QuitQuestion, leave, question, unless_kept};
use crate::sessions::ChatRuntime;
use crate::state::AppState;
use crate::sync::lock;
use crate::updater::Updates;
use crate::window::{MAIN_WINDOW, focus_main};
use crate::{browser, computers, game, mobile, native_shell, remote};

/// How long the page has to save what was typed. The flow itself gives up a moment later.
const PAGE_SAVES_WITHIN: Duration = Duration::from_secs(2);
/// How long the terminals have to end once they were told to.
const TERMINALS_WITHIN: Duration = Duration::from_secs(8);
/// At `RunEvent::Exit`, for what no flow has done before.
pub(super) const EXIT_STORE_DEADLINE: Duration = Duration::from_secs(1);
const EXIT_REST_DEADLINE: Duration = Duration::from_secs(3);
/// Ghost's log gets this long to be on the disk before the process ends.
const JOURNAL_WITHIN: Duration = Duration::from_millis(200);
/// Everything has stopped and is saved, so an exit that does not come within this time is forced.
const EXIT_WITHIN: Duration = Duration::from_secs(10);

/// Asks in Ghost's window.
pub struct Window<'a>(pub &'a AppHandle);

impl Asks for Window<'_> {
    async fn ask(&self, question: watch::Receiver<QuitQuestion>) -> bool {
        let state = self.0.try_state::<AppState>();
        let _stands = state.as_ref().map(|state| state.quit.asking());
        question::ask(self.0, question).await
    }
}

/// What the flow closes in the running app.
pub struct AppQuitHost<'a> {
    pub app: &'a AppHandle,
    pub state: &'a AppState,
    pub chats: &'a ChatRuntime,
    /// The update that asked for it. Its panels say what the dialog says.
    pub update: Option<&'a Updates>,
}

impl Asks for AppQuitHost<'_> {
    async fn ask(&self, question: watch::Receiver<QuitQuestion>) -> bool {
        let window = Window(self.app);
        let Some(update) = self.update else {
            return window.ask(question).await;
        };
        let mut words = question.clone();
        let said = async {
            loop {
                update.waits(Some(words.borrow_and_update().message.clone()));
                if words.changed().await.is_err() {
                    return std::future::pending().await;
                }
            }
        };
        tokio::select! {
            goes = window.ask(question) => goes,
            never = said => never,
        }
    }
}

impl QuitHost for AppQuitHost<'_> {
    fn close_gate(&self) -> impl Send {
        (self.chats.manager.close_gate(), self.state.terminals.hold())
    }

    async fn save_drafts(&self) -> bool {
        // What is being said goes into its draft first.
        self.state.dictation.finish_all();
        let token = ghost_core::ids::new_id();
        let (saved, answer) = tokio::sync::oneshot::channel();
        let saved = std::sync::Mutex::new(Some(saved));
        let expected = token.clone();
        let listener = self.app.listen("auracode-drafts-flushed", move |event| {
            if let Some(said) = question::answer_to(&expected, event.payload())
                && let Some(saved) = lock(&saved).take()
            {
                let _ = saved.send(said["saved"].as_bool() == Some(true));
            }
        });
        let sent = self
            .app
            .emit_to(MAIN_WINDOW, "auracode-flush-drafts", token)
            .is_ok();
        let saved = sent
            && timeout(PAGE_SAVES_WITHIN, answer)
                .await
                .is_ok_and(|saved| saved.unwrap_or(false));
        self.app.unlisten(listener);
        saved
    }

    fn stops(&self) -> Stops {
        self.chats
            .manager
            .stops(self.state.terminals.open_projects())
    }

    async fn unfinished(&self) -> Vec<Finishing> {
        self.chats.manager.unfinished().await
    }

    fn unfinished_changes(&self) -> watch::Receiver<u64> {
        self.chats.manager.unfinished_changes()
    }

    fn storage(&self) -> StorageStatus {
        self.chats.manager.storage_status()
    }

    async fn saved(&self, within: Duration) -> bool {
        // A store that is closed already has nothing left to save.
        matches!(
            self.chats.store.flush(within).await,
            Ok(()) | Err(StoreError::Closed)
        )
    }

    fn stopping(&self, leaving: Leaving) {
        match (leaving, self.update) {
            (Leaving::Restart, Some(update)) => update.installs(),
            _ => {
                if let Some(window) = self.app.get_webview_window(MAIN_WINDOW)
                    && let Err(error) = window.hide()
                {
                    tracing::warn!(%error, "could not hide the window while closing");
                }
            }
        }
        if self.state.integrity.close() {
            tracing::info!("the integrity check is still running; it ends with the process");
        }
    }

    async fn stop_sessions(&self, deadline: Duration) -> ShutdownSummary {
        crate::terminal::end_terminal_chats(self.state, None);
        self.chats.manager.shutdown_all(deadline).await
    }

    async fn close_store(&self, deadline: Duration) -> bool {
        self.chats.store.shutdown(deadline).await
    }

    async fn stop_the_rest(&self) {
        self.state.speech.stop_all();
        self.state.terminals.stop_all();
        if let Some(clones) = self.app.try_state::<Arc<Clones>>() {
            clones.cancel_all();
        }
        let terminals = async {
            if !self.state.terminals.ended(TERMINALS_WITHIN).await {
                tracing::warn!("a terminal's processes did not end in time");
            }
        };
        tokio::join!(
            terminals,
            browser::close(self.app),
            computers::close(self.app),
            mobile::stop(self.app),
            game::stop(self.app)
        );
    }

    fn close_the_rest(&self) {
        // Last, so a phone and the tray still hear that the chats have stopped.
        crate::quick::profile_changed(self.app);
        remote::shutdown(self.app);
        if let Some(shell) = self.app.try_state::<Arc<native_shell::NativeShell>>() {
            shell.shutdown();
        }
        self.state.demos.cancel_all();
        if let Err(error) = self.chats.registry.close() {
            tracing::warn!(%error, "could not remove this instance's leftover registry file");
        }
    }
}

/// Every first exit request, whatever its code or cause, begins the flow on a task of its own; the
/// request the flow makes itself passes.
pub fn on_exit_requested(app: &AppHandle, code: Option<i32>, api: &tauri::ExitRequestApi) {
    let Some(state) = app.try_state::<AppState>() else {
        return;
    };
    if state.chats().is_none() && !state.profile_switching() {
        // Startup failed before the chats started: there is nothing to stop.
        return;
    }
    match state.quit.on_exit_requested() {
        ExitRequest::Allow => {}
        ExitRequest::Wait => {
            api.prevent_exit();
            // Whoever asks once more, in the tray perhaps, sees what Ghost waits for.
            if state.quit.asks() {
                focus_main(app);
            }
        }
        ExitRequest::StartQuit => {
            api.prevent_exit();
            // The last window closing asks without a code; that is an ordinary quit.
            let code = code.unwrap_or(0);
            let app = app.clone();
            tauri::async_runtime::spawn(async move {
                let flow = tauri::async_runtime::spawn(quit(app.clone(), code));
                if let Err(error) = flow.await {
                    // Without this the app could never exit: every later request would wait for a
                    // flow that is gone. `RunEvent::Exit` still kills and closes what is left.
                    tracing::error!(%error, "closing failed; exiting anyway");
                    end(&app, code);
                }
            });
        }
    }
}

async fn quit(app: AppHandle, code: i32) {
    let Some(state) = app.try_state::<AppState>() else {
        return;
    };
    let Some(_transition) = unless_kept(
        &Window(&app),
        Leaving::Quit,
        "Ghost is switching profiles and closes as soon as that is done.",
        state.transition.lock(),
    )
    .await
    else {
        state.quit.keep_running();
        return;
    };
    // Without chats a switch ended with no profile open: nothing is left to stop.
    if let Some(chats) = state.chats() {
        let host = AppQuitHost {
            app: &app,
            state: &state,
            chats: &chats,
            update: None,
        };
        if leave(&state.quit, &host, None).await == Left::Kept {
            return;
        }
    }
    end(&app, code);
}

/// Ends this copy, now that everything it ran has stopped. Ghost opens again when somebody asked
/// for it meanwhile.
pub fn end(app: &AppHandle, code: i32) {
    let state = app.try_state::<AppState>();
    if state.as_ref().is_some_and(|state| state.quit.opens_again()) {
        tracing::info!("Ghost was opened again while it closed");
        return super::restart(app);
    }
    if let Some(state) = state {
        state.quit.finish();
    }
    ends_for_sure(code);
    app.exit(code);
}

/// An exit goes through the window's thread. Should that one not answer any more, Ghost ends
/// without it: everything has stopped, so nothing is lost.
pub(super) fn ends_for_sure(code: i32) {
    std::thread::spawn(move || {
        std::thread::sleep(EXIT_WITHIN);
        tracing::error!("the window did not let Ghost exit; ending without it");
        journal::entry("exit_forced").write();
        journal::settle(JOURNAL_WITHIN);
        std::process::exit(code);
    });
}

/// `RunEvent::Exit`, on the window's thread. After a flow there is nothing left to do. Without one
/// (macOS can end an app without asking it) this is the last resort, and a short one.
pub fn at_exit(app: &AppHandle) {
    let state = app.try_state::<AppState>();
    if !state
        .as_ref()
        .is_some_and(|state| state.quit.everything_stopped())
    {
        journal::entry("last_resort").write();
        // The browser's pages close before the window they live in.
        browser::shutdown(app);
        computers::shutdown(app);
        // No emulator and no game outlives the app.
        let rest = async { tokio::join!(mobile::stop(app), game::stop(app)) };
        tauri::async_runtime::block_on(async {
            if timeout(EXIT_REST_DEADLINE, rest).await.is_err() {
                tracing::warn!("a device or a game did not stop in time");
            }
        });
        remote::shutdown(app);
        if let Some(clones) = app.try_state::<Arc<Clones>>() {
            clones.cancel_all();
        }
        if let Some(shell) = app.try_state::<Arc<native_shell::NativeShell>>() {
            shell.shutdown();
        }
    }
    if let Some(state) = state {
        state.at_exit();
    }
    journal::settle(JOURNAL_WITHIN);
}

/// The chats' part of the last resort: every recorded agent process is killed at once, and the
/// store closes within a second unless the flow closed it. Returns whether this closed the store.
pub fn exit_last_resort(quit: &Quit, chats: &ChatRuntime) -> bool {
    chats.manager.kill_all_now();
    if quit.store_closed() {
        return false;
    }
    if !chats.store.shutdown_blocking(EXIT_STORE_DEADLINE) {
        tracing::warn!("the chat store could not save everything before Ghost exited");
    }
    quit.mark_store_closed();
    true
}
