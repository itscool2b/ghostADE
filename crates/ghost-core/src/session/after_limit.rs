//! A chat that a usage limit stopped goes on by itself once the limit is over
//! (docs/agent-accounts.md).
//!
//! The chat's actor holds the plan: when, who said so, and how often in a row it got nowhere. It
//! writes the plan in line with its queue and decides in the moment itself whether it still holds
//! (`actor/limits.rs`). This is the clock: a first round loads every chat that waits, so its row says
//! when it goes on, and then a round every [`TICK`] asks those whose time has come, a few at a time.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Weak};
use std::time::Duration;

use ghost_protocol::{LimitWindow, Millis};
use tokio::time::MissedTickBehavior;

use super::{Inner, SessionError, SessionManager, actor::ChatMsg};
use crate::chatstore::goes_on::{Command, Reply};

/// How long after the reset an agent named Ghost goes on: its clock and this computer's differ.
pub(crate) const MARGIN: Millis = 2 * 60 * 1000;

/// The limit was still reached, and the agent names a reset that has passed: another try after this.
pub(crate) const AGAIN: Millis = 10 * 60 * 1000;

/// Ghost goes on this often in a row without getting anywhere; then the chat waits for the person.
pub(crate) const MOST_TRIES: u32 = 3;

/// A turn that the limit ends this soon got nowhere.
pub(crate) const GOT_NOWHERE: Duration = Duration::from_secs(120);

/// How often Ghost looks for chats whose time has come.
const TICK: Duration = Duration::from_secs(20);

/// Chats that go on in one round. The others go in the next ones, so that a morning after a limit
/// does not start every agent in one second.
const AT_ONCE: usize = 3;

/// More time than this between two rounds, and the computer slept: its network comes back first, and
/// the person may be there.
const SLEPT: Millis = 60 * 1000;

#[derive(Default)]
pub(crate) struct AfterLimit {
    /// "Wait and go on" (Settings > Agents): a limit that stops a chat plans the go-on by itself.
    /// Off, a plan the setting made is neither shown nor kept to; the person's own ones are.
    waits: AtomicBool,
    started: AtomicBool,
}

impl AfterLimit {
    pub(crate) fn waits(&self) -> bool {
        self.waits.load(Ordering::Acquire)
    }
}

/// What a chat's actor is asked about going on after a usage limit. It answers whether it went on.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Ask {
    /// The person: "Go on at 14:05" for this chat, or its Cancel.
    Plan(bool),
    /// Its time has come.
    Due,
    /// Ghost started, or the setting changed: the chat's row says what holds now.
    Look,
    /// The chat was put in the archive.
    CallOff,
}

/// Until when an account has no room for a chat on `model`: the last reset of the windows that are
/// used up. `None`: it has room, or nobody said when it has.
pub(crate) fn full_until(
    windows: &[LimitWindow],
    model: Option<&str>,
    now: Millis,
) -> Option<Millis> {
    windows
        .iter()
        .filter(|window| window.used_percent >= 100.0 && window.binds(model))
        .filter_map(|window| window.resets_at)
        .filter(|at| *at > now)
        .max()
}

impl SessionManager {
    /// "When a usage limit stops a chat" (Settings > Agents), its part about waiting: the chat goes
    /// on by itself once the limit is over. The person's own "Go on at 14:05" counts whatever this
    /// says.
    pub fn set_wait_for_limit_reset(&self, on: bool) {
        let state = &self.shared().after_limit;
        let was = state.waits.swap(on, Ordering::AcqRel);
        if !state.started.swap(true, Ordering::AcqRel) {
            self.deps().rt.spawn(engine(Arc::downgrade(&self.inner)));
        } else if was != on {
            let manager = self.clone();
            self.deps()
                .rt
                .spawn(async move { manager.show_waiting_chats().await });
        }
    }

    pub fn waits_for_limit_reset(&self) -> bool {
        self.shared().after_limit.waits()
    }

    /// The limit card's "Go on at 14:05" for this chat alone, or its Cancel. Refused when the chat
    /// waits for no limit any more, or when nobody said when the limit ends.
    pub async fn go_on_after_limit(&self, chat_id: &str, on: bool) -> Result<(), SessionError> {
        self.ask_goes_on(chat_id, Ask::Plan(on)).await.map(|_| ())
    }

    /// A chat put in the archive does not go on by itself, nor once it is taken out again.
    pub(super) async fn archived_chat_waits_no_more(&self, chat_id: &str) {
        let _ = self.ask_goes_on(chat_id, Ask::CallOff).await;
    }

    async fn ask_goes_on(&self, chat_id: &str, ask: Ask) -> Result<bool, SessionError> {
        self.ask(chat_id, |reply| ChatMsg::GoesOn { ask, reply })
            .await
    }

    /// The chats that wait to go on, the soonest first; none while they cannot be read.
    async fn waiting_chats(&self) -> Vec<crate::chatstore::goes_on::Waiting> {
        match self.deps().store.goes_on(Command::Waiting).await {
            Ok(Reply::Waiting(waiting)) => waiting,
            Ok(_) => Vec::new(),
            Err(error) => {
                tracing::warn!(%error, "could not read which chats wait for a usage limit");
                Vec::new()
            }
        }
    }

    /// Loads every chat that waits, so that its row in the list says when it goes on.
    async fn show_waiting_chats(&self) {
        for chat in self.waiting_chats().await {
            let ask = if chat.archived {
                Ask::CallOff
            } else {
                Ask::Look
            };
            let _ = self.ask_goes_on(&chat.chat_id, ask).await;
        }
    }

    /// Asks the chats whose time has come to go on, the ones that waited longest first.
    async fn go_on_where_due(&self) {
        let mut went = 0;
        for chat in self.waiting_chats().await {
            if chat.archived {
                let _ = self.ask_goes_on(&chat.chat_id, Ask::CallOff).await;
                continue;
            }
            let now = self.shared().now();
            if went == AT_ONCE
                || chat.at > now
                || chat.snoozed_until.is_some_and(|until| until > now)
            {
                continue;
            }
            match self.ask_goes_on(&chat.chat_id, Ask::Due).await {
                Ok(true) => went += 1,
                Ok(false) => {}
                Err(error) => {
                    tracing::warn!(chat_id = %chat.chat_id, %error, "a chat could not go on after its usage limit");
                }
            }
        }
    }
}

async fn engine(manager: Weak<Inner>) {
    let mut tick = tokio::time::interval(TICK);
    tick.set_missed_tick_behavior(MissedTickBehavior::Delay);
    let mut last: Option<Millis> = None;
    loop {
        tick.tick().await;
        let Some(inner) = manager.upgrade() else {
            return;
        };
        let manager = SessionManager { inner };
        if manager.shared().is_shutting_down() {
            return;
        }
        match last {
            // Ghost has just opened: the person sees what waits before anything goes on.
            None => manager.show_waiting_chats().await,
            Some(before) if manager.shared().now().saturating_sub(before) > SLEPT => {}
            Some(_) => manager.go_on_where_due().await,
        }
        // When the round ended, so that a long one is not taken for sleep.
        last = Some(manager.shared().now());
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use ghost_protocol::LimitKind;

    fn window(kind: LimitKind, used: f64, resets_at: Option<Millis>) -> LimitWindow {
        LimitWindow {
            label: "a window".into(),
            used_percent: used,
            resets_at,
            kind,
            model: (kind == LimitKind::Model).then(|| "Fable".into()),
            active: false,
            severity: Default::default(),
        }
    }

    #[test]
    fn an_account_is_full_until_the_last_of_its_used_up_windows_resets() {
        use LimitKind::{Model, Session, Week};
        let windows = [
            window(Session, 100.0, Some(500)),
            window(Week, 100.0, Some(9_000)),
            window(Model, 100.0, Some(12_000)),
        ];
        assert_eq!(full_until(&windows, Some("sonnet"), 100), Some(9_000));
        assert_eq!(full_until(&windows, Some("fable"), 100), Some(12_000));
        // Passed resets no longer count, and neither does a window with room or without a time.
        assert_eq!(full_until(&windows, Some("sonnet"), 9_000), None);
        let room = [window(Session, 99.0, Some(500)), window(Week, 100.0, None)];
        assert_eq!(full_until(&room, None, 100), None);
    }
}
