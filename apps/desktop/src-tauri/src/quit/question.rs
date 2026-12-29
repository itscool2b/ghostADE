//! The question in Ghost's own window, and the system's dialog where the window cannot ask.
//!
//! Rust sends the question. The page answers that it shows it, then what the person chose, both
//! under the question's token. The question comes again under the same token when its words change
//! and when the page was loaded anew, and once nobody waits for the answer any more the window is
//! told to take it off the screen.

use std::sync::{Arc, Mutex};
use std::time::Duration;

use tauri::{AppHandle, Emitter as _, EventId, Listener as _};
use tauri_plugin_dialog::{
    DialogExt as _, MessageDialogButtons, MessageDialogKind, MessageDialogResult,
};
use tokio::sync::{Notify, oneshot, watch};

use super::QuitQuestion;
use crate::sync::lock;
use crate::watchdog::on_window;
use crate::window::{MAIN_WINDOW, focus_main};

const ASK: &str = "auracode-quit-question";
const SHOWN: &str = "auracode-quit-question-shown";
const ANSWER: &str = "auracode-quit-answer";
const DONE: &str = "auracode-quit-question-done";
/// The page can show a question from now on: it was just loaded.
const READY: &str = "auracode-quit-question-ready";

/// How long the page has to show the question before the system's dialog asks instead. The person
/// then takes as long as they like to choose.
pub(super) const SHOWN_WITHIN: Duration = Duration::from_secs(3);

/// Asks in the window, which comes forward for it, or in a dialog of the system.
pub(super) async fn ask(app: &AppHandle, mut question: watch::Receiver<QuitQuestion>) -> bool {
    // Posted, not called: a window that does not answer must not hold this up as well.
    let window = app.clone();
    let _ = on_window(app, "window_forward", move || focus_main(&window));
    let mut asked = Asked::new(app);
    // The page's two answers: that it shows the question, and what the person chose.
    let shown = asked.once(SHOWN, |_| ());
    let answer = asked.once(ANSWER, |said| said["quit"].as_bool() == Some(true));
    let loaded = asked.whenever(READY);
    let sent = asked.send(&question.borrow_and_update());
    let follow = async {
        loop {
            tokio::select! {
                changed = question.changed() => if changed.is_err() {
                    return std::future::pending().await;
                },
                () = loaded.notified() => {}
            }
            asked.send(&question.borrow_and_update());
        }
    };
    let in_window = tokio::select! {
        answer = answered(sent, shown, answer, SHOWN_WITHIN) => answer,
        never = follow => never,
    };
    if let Some(goes) = in_window {
        return goes;
    }
    drop(asked);
    tracing::warn!("the window did not show the question in time; asking in a system dialog");
    let question = question.borrow().clone();
    in_a_dialog(app, question).await
}

/// One question on its way to the window. Dropping it takes the question off the screen.
struct Asked<'a> {
    app: &'a AppHandle,
    token: String,
    listeners: Vec<EventId>,
}

impl Asked<'_> {
    fn new(app: &AppHandle) -> Asked<'_> {
        Asked {
            app,
            token: ghost_core::ids::new_id(),
            listeners: Vec::new(),
        }
    }

    /// What `read` makes of the page's first `event` about this question.
    fn once<T: Send + 'static>(
        &mut self,
        event: &str,
        read: impl Fn(&serde_json::Value) -> T + Send + 'static,
    ) -> oneshot::Receiver<T> {
        let (tx, rx) = oneshot::channel();
        let tx = Mutex::new(Some(tx));
        let token = self.token.clone();
        let listener = self.app.listen(event, move |event| {
            if let Some(said) = answer_to(&token, event.payload())
                && let Some(tx) = lock(&tx).take()
            {
                let _ = tx.send(read(&said));
            }
        });
        self.listeners.push(listener);
        rx
    }

    /// A sign for every `event`, whatever it says.
    fn whenever(&mut self, event: &str) -> Arc<Notify> {
        let sign = Arc::new(Notify::new());
        let told = Arc::clone(&sign);
        self.listeners
            .push(self.app.listen(event, move |_| told.notify_one()));
        sign
    }

    fn send(&self, question: &QuitQuestion) -> bool {
        self.app
            .emit_to(
                MAIN_WINDOW,
                ASK,
                serde_json::json!({
                    "token": self.token,
                    "title": question.title,
                    "message": question.message,
                    "quit": question.go,
                    "keep": question.keep,
                }),
            )
            .is_ok()
    }
}

impl Drop for Asked<'_> {
    fn drop(&mut self) {
        for listener in self.listeners.drain(..) {
            self.app.unlisten(listener);
        }
        let _ = self.app.emit_to(MAIN_WINDOW, DONE, &self.token);
    }
}

/// What the page says in `payload`, when it answers the question with `token`.
pub(super) fn answer_to(token: &str, payload: &str) -> Option<serde_json::Value> {
    serde_json::from_str::<serde_json::Value>(payload)
        .ok()
        .filter(|said| said["token"].as_str() == Some(token))
}

/// The window's answer: `None` when the question was not sent, or the page did not show it within
/// `within` (not loaded, hung), so the system's dialog asks; otherwise the choice, waited for as
/// long as it takes. A page that goes away without a choice keeps Ghost open.
pub(super) async fn answered(
    sent: bool,
    shown: oneshot::Receiver<()>,
    answer: oneshot::Receiver<bool>,
    within: Duration,
) -> Option<bool> {
    if !sent {
        return None;
    }
    match tokio::time::timeout(within, shown).await {
        Ok(Ok(())) => Some(answer.await.unwrap_or(false)),
        Ok(Err(_)) | Err(_) => None,
    }
}

/// The system's dialog. Keep comes first and is the default, so Enter, Escape and closing it all
/// keep Ghost open.
async fn in_a_dialog(app: &AppHandle, question: QuitQuestion) -> bool {
    let (tx, rx) = oneshot::channel();
    let go = question.go;
    app.dialog()
        .message(question.message)
        .title(question.title)
        .kind(MessageDialogKind::Warning)
        .buttons(match go {
            Some(go) => MessageDialogButtons::OkCancelCustom(question.keep.into(), go.into()),
            None => MessageDialogButtons::OkCustom(question.keep.into()),
        })
        .show_with_result(move |result| {
            // Nobody waits any more once Ghost went on by itself.
            let _ = tx.send(goes_on(&result, go));
        });
    rx.await.unwrap_or_else(|_| {
        // The dialog never answered: keeping Ghost open loses nothing.
        tracing::warn!("the question was not answered; keeping Ghost open");
        false
    })
}

/// Only the button that goes on goes on.
pub(super) fn goes_on(result: &MessageDialogResult, go: Option<&str>) -> bool {
    matches!(result, MessageDialogResult::Custom(label) if Some(label.as_str()) == go)
}
