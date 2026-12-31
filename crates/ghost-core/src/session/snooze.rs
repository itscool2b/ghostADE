//! Chats set aside until later.
//!
//! One place decides when such a chat comes back: [`back`]. The chat's own actor asks it whenever
//! something happens in the chat (`actor/snooze.rs`) and publishes the answer with the chat's state,
//! so the window, phones, bots, the tray and notifications all read the same and none of them looks
//! at a clock. What is left for this file is the calls that set a chat aside and bring it back, and
//! the one look at the clock for all of them ([`follow`]).

use std::sync::Weak;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use ghost_protocol::Millis;
use ghost_protocol::workspace::{Snooze, WorkspaceChat};
use tokio::sync::watch;

use super::actor::ChatMsg;
use super::{Inner, SessionError, SessionManager};
use crate::chatstore::organization::OrganizationCommand;
use crate::chatstore::snooze::Aside;
use crate::time::now_millis;

const HOUR: Millis = 3_600_000;

/// The longest a chat is set aside for: a year, with the day a leap year has more.
const LONGEST: Millis = 366 * 24 * HOUR;

/// How often the clock is looked at, at least, while a chat is set aside. Timers stand still while
/// the computer sleeps, and a clock can be set: waiting for the whole time at once would miss both.
const LOOK_EVERY: Duration = Duration::from_secs(30);

/// What has happened in a chat since it was set aside.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub(crate) struct Since {
    /// The person wrote into it, answered it or sent on what waited in it.
    pub(crate) person: bool,
    /// Its agent asks for something it did not ask for then.
    pub(crate) asks: bool,
    /// Its agent failed, or cannot go on without the person.
    pub(crate) failed: bool,
    /// Its agent worked, and is done: nothing runs, and nothing goes on by itself.
    pub(crate) done: bool,
}

/// Why a chat that was set aside comes back.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Back {
    Person,
    Asks,
    Failed,
    Done,
    Time,
}

/// Whether a chat that was set aside comes back now, and why.
///
/// Without a time it waits until it needs the person, which it also does when its agent is done.
/// With one it comes back at that time, and before it only when its agent cannot go on alone. A
/// clock set back to before the chat was set aside no longer says how long that was, so the chat
/// comes back rather than stay away for longer than was asked.
pub(crate) fn back(snooze: &Snooze, since: Since, now: Millis) -> Option<Back> {
    if since.person {
        return Some(Back::Person);
    }
    if since.asks {
        return Some(Back::Asks);
    }
    if since.failed {
        return Some(Back::Failed);
    }
    match snooze.until {
        None => since.done.then_some(Back::Done),
        Some(until) => {
            (now >= until || now < snooze.set_at.saturating_sub(HOUR)).then_some(Back::Time)
        }
    }
}

/// How long a chat no agent runs in is still set aside, from its row alone.
pub(crate) fn resting(aside: &Aside, now: Millis) -> Option<Snooze> {
    let since = Since {
        done: aside.worked,
        ..Since::default()
    };
    match back(&aside.snooze, since, now) {
        Some(_) => None,
        None => Some(aside.snooze),
    }
}

/// How long a chat is still set aside, by what its actor last published. The actor decides; only a
/// time that has passed is not waited for.
pub(crate) fn published(snooze: Option<Snooze>, now: Millis) -> Option<Snooze> {
    snooze.filter(|snooze| back(snooze, Since::default(), now).is_none())
}

/// What the look at the clock runs on.
#[derive(Debug, Default)]
pub(crate) struct Clock {
    /// Told when a chat was set aside, so a time sooner than the next look is not missed.
    set: watch::Sender<()>,
    started: AtomicBool,
}

impl SessionManager {
    /// Sets a chat aside until a time, or until it needs the person. It leaves every list but that
    /// of the snoozed chats, its agent goes on working, and it comes back by itself ([`back`]).
    pub async fn chat_snooze(
        &self,
        chat_id: &str,
        until: Option<Millis>,
    ) -> Result<WorkspaceChat, SessionError> {
        if let Some(until) = until {
            let ahead = until.saturating_sub(now_millis());
            if ahead <= 0 {
                return Err(refused("That time has passed. Choose a later one."));
            }
            if ahead > LONGEST {
                return Err(refused("Choose a time within a year."));
            }
        }
        let chat = self
            .organize_chat(
                chat_id,
                OrganizationCommand::SnoozeChat {
                    id: chat_id.into(),
                    until,
                },
            )
            .await?;
        self.shared().clock.set.send_replace(());
        Ok(chat)
    }

    /// Brings a chat back that was set aside, on top of the lists. One that was not keeps its
    /// place.
    pub async fn chat_wake(&self, chat_id: &str) -> Result<WorkspaceChat, SessionError> {
        self.organize_chat(
            chat_id,
            OrganizationCommand::WakeChat { id: chat_id.into() },
        )
        .await
    }

    /// Brings chats back at their time from now on, first those whose time passed while Ghost was
    /// closed. Calling it again does nothing.
    pub fn follow_snoozes(&self) {
        let clock = &self.shared().clock;
        if !clock.started.swap(true, Ordering::AcqRel) {
            let set = clock.set.subscribe();
            self.deps()
                .rt
                .spawn(follow(std::sync::Arc::downgrade(&self.inner), set));
        }
    }

    /// Has every chat whose time has come look at itself. Returns how long until the next look,
    /// `None` when nothing is set aside.
    async fn look_at_the_clock(&self) -> Option<Duration> {
        let Ok(all) = self.deps().store.set_aside().await else {
            return Some(LOOK_EVERY);
        };
        if all.is_empty() {
            return None;
        }
        let now = now_millis();
        let mut next = LOOK_EVERY;
        for (chat_id, aside) in &all {
            // A chat with an actor looks by itself whenever something happens in it. It is asked
            // all the same, so nothing that was missed keeps a chat away.
            let actor = if resting(aside, now).is_none() {
                Some(self.actor(chat_id))
            } else {
                self.existing_actor(chat_id)
            };
            if let Some(actor) = actor {
                let _ = actor.send(ChatMsg::LookAtSnooze);
            }
            if let Some(left) = aside.snooze.until.map(|until| until.saturating_sub(now))
                && let Ok(left) = u64::try_from(left)
                && left > 0
            {
                next = next.min(Duration::from_millis(left));
            }
        }
        Some(next)
    }
}

async fn follow(manager: Weak<Inner>, mut set: watch::Receiver<()>) {
    loop {
        let next = {
            let Some(inner) = manager.upgrade() else {
                return;
            };
            let manager = SessionManager { inner };
            if manager.shared().is_shutting_down() {
                return;
            }
            manager.look_at_the_clock().await
        };
        // The sender goes with the manager, which ends the wait where nothing is set aside.
        let gone = match next {
            None => set.changed().await.is_err(),
            Some(next) => tokio::select! {
                changed = set.changed() => changed.is_err(),
                () = tokio::time::sleep(next) => false,
            },
        };
        if gone {
            return;
        }
    }
}

fn refused(message: &str) -> SessionError {
    SessionError::Organization(message.into())
}

#[cfg(test)]
mod tests;
