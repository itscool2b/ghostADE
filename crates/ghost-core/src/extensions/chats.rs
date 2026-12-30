//! What happens in the chats, as extensions are told of it: a chat finished, asks its person, or
//! failed. And whose doing it was, so that no extension is started by what it did itself.
//!
//! Only a change from working is told, never how a chat stood when the watching began. What a chat
//! came to is looked at again a moment later ([`SETTLE`]): the next message of its queue may start,
//! or an answer may come at once, and then there is nothing to tell yet.

use std::collections::{BTreeSet, HashMap};
use std::time::Duration;

use ghost_protocol::extensions::ExtensionTrigger;
use ghost_protocol::{SessionStatus, StopReason};

/// How long a chat has to stay as it is before anybody is told.
pub(crate) const SETTLE: Duration = Duration::from_secs(2);

/// The extensions that had a part in what began.
pub(crate) type Chain = BTreeSet<String>;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Stage {
    /// Its agent works.
    Busy,
    /// It waits for its person.
    Asking,
    /// Its agent stopped working, or needs a sign-in.
    Failed,
    /// Between turns.
    Rest,
}

impl Stage {
    fn of(status: SessionStatus, needs_attention: bool) -> Stage {
        if needs_attention {
            return Stage::Asking;
        }
        match status {
            SessionStatus::Running | SessionStatus::Starting | SessionStatus::Cancelling => {
                Stage::Busy
            }
            SessionStatus::Failed | SessionStatus::AuthRequired => Stage::Failed,
            SessionStatus::Ready | SessionStatus::Stopped | SessionStatus::Stopping => Stage::Rest,
        }
    }
}

#[derive(Debug)]
struct Chat {
    stage: Stage,
    /// It worked since it was last told of.
    worked: bool,
    /// Counts its changes, so that only the last one is looked at again.
    change: u64,
    /// Why its last turn ended.
    ended: Option<StopReason>,
    chain: Chain,
}

#[derive(Debug, Default)]
pub(crate) struct Chats(HashMap<String, Chat>);

impl Chats {
    fn chat(&mut self, id: &str) -> &mut Chat {
        self.0.entry(id.to_owned()).or_insert(Chat {
            stage: Stage::Rest,
            worked: false,
            change: 0,
            ended: None,
            chain: Chain::new(),
        })
    }

    /// The chat stands so now. A number to come back with after [`SETTLE`], when there may be
    /// something to tell.
    pub(crate) fn stands(
        &mut self,
        id: &str,
        status: SessionStatus,
        needs_attention: bool,
    ) -> Option<u64> {
        let stage = Stage::of(status, needs_attention);
        let chat = self.chat(id);
        if stage == chat.stage {
            return None;
        }
        chat.stage = stage;
        chat.change += 1;
        if stage == Stage::Busy {
            chat.worked = true;
            return None;
        }
        chat.worked.then_some(chat.change)
    }

    /// A turn began: `by` whom, when extensions had a part in it. What Ghost sends by itself to
    /// carry a turn on is `more` of the same.
    pub(crate) fn began(&mut self, id: &str, by: Option<Chain>, more: bool) {
        let chat = self.chat(id);
        chat.ended = None;
        match by {
            Some(chain) => chat.chain = chain,
            None if more => {}
            None => chat.chain.clear(),
        }
    }

    pub(crate) fn ended(&mut self, id: &str, reason: StopReason) {
        self.chat(id).ended = Some(reason);
    }

    /// Who had a part in what goes on in the chat.
    pub(crate) fn chain(&self, id: &str) -> Chain {
        self.0
            .get(id)
            .map(|chat| chat.chain.clone())
            .unwrap_or_default()
    }

    /// What is to be told of the chat, if it still is as it was at `change`.
    pub(crate) fn settled(&mut self, id: &str, change: u64) -> Option<ExtensionTrigger> {
        let chat = self.0.get_mut(id).filter(|chat| chat.change == change)?;
        match chat.stage {
            Stage::Busy => None,
            // It goes on after the answer.
            Stage::Asking => Some(ExtensionTrigger::ChatAsks),
            Stage::Failed => {
                chat.worked = false;
                Some(ExtensionTrigger::ChatFailed)
            }
            Stage::Rest => {
                chat.worked = false;
                match chat.ended {
                    // The person stopped it, or Ghost did: they know.
                    Some(StopReason::Cancelled | StopReason::Interrupted) => None,
                    Some(StopReason::Error) => Some(ExtensionTrigger::ChatFailed),
                    _ => Some(ExtensionTrigger::ChatFinished),
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use SessionStatus::{AuthRequired, Failed, Ready, Running, Starting, Stopped};

    use super::*;

    /// Lets the chat stand as each of these in turn, and settle after the last.
    fn told(
        steps: &[(SessionStatus, bool)],
        ended: Option<StopReason>,
    ) -> Option<ExtensionTrigger> {
        let mut chats = Chats::default();
        chats.began("c", None, false);
        let mut change = None;
        for (status, asks) in steps {
            change = chats.stands("c", *status, *asks).or(change);
        }
        if let Some(reason) = ended {
            chats.ended("c", reason);
        }
        chats.settled("c", change?)
    }

    #[test]
    fn a_chat_that_worked_is_told_by_what_it_came_to() {
        use ExtensionTrigger::{ChatAsks, ChatFailed, ChatFinished};
        let end = Some(StopReason::EndTurn);
        for (steps, ended, expected) in [
            (
                &[(Running, false), (Ready, false)][..],
                end,
                Some(ChatFinished),
            ),
            (
                &[(Starting, false), (Running, false), (Ready, false)],
                end,
                Some(ChatFinished),
            ),
            (&[(Running, false), (Running, true)], None, Some(ChatAsks)),
            (
                &[(Running, false), (Running, true), (Ready, false)],
                end,
                Some(ChatFinished),
            ),
            (&[(Running, false), (Failed, false)], None, Some(ChatFailed)),
            (
                &[(Starting, false), (AuthRequired, false)],
                None,
                Some(ChatFailed),
            ),
            (
                &[(Running, false), (Ready, false)],
                Some(StopReason::Error),
                Some(ChatFailed),
            ),
            (
                &[(Running, false), (Ready, false)],
                Some(StopReason::MaxTokens),
                Some(ChatFinished),
            ),
            // Stopped by its person.
            (
                &[(Running, false), (Ready, false)],
                Some(StopReason::Cancelled),
                None,
            ),
            (
                &[(Running, false), (Stopped, false)],
                Some(StopReason::Interrupted),
                None,
            ),
            // Never worked while anybody looked.
            (&[(Ready, false)], None, None),
            (&[(Failed, false)], None, None),
            (&[(Ready, true)], None, None),
            // Goes on by itself: the next message of its queue.
            (
                &[(Running, false), (Ready, false), (Running, false)],
                end,
                None,
            ),
        ] {
            assert_eq!(told(steps, ended), expected, "{steps:?} {ended:?}");
        }
    }

    #[test]
    fn each_turn_is_told_once_and_each_question_once() {
        let mut chats = Chats::default();
        chats.stands("c", Running, false);
        let done = chats.stands("c", Ready, false).expect("a change");
        assert_eq!(
            chats.settled("c", done),
            Some(ExtensionTrigger::ChatFinished)
        );
        // Stopped later for being idle: nothing new happened.
        assert_eq!(chats.stands("c", Stopped, false), None);
        assert_eq!(chats.stands("c", Ready, false), None);

        chats.stands("c", Running, false);
        let first = chats.stands("c", Running, true).expect("a question");
        assert_eq!(chats.stands("c", Running, true), None, "the same question");
        assert_eq!(chats.settled("c", first), Some(ExtensionTrigger::ChatAsks));
        chats.stands("c", Running, false);
        let second = chats.stands("c", Running, true).expect("another");
        assert_eq!(chats.settled("c", first), None, "the first is answered");
        assert_eq!(chats.settled("c", second), Some(ExtensionTrigger::ChatAsks));
    }

    #[test]
    fn whose_doing_it_was_holds_until_somebody_else_begins() {
        let chain = |ids: &[&str]| ids.iter().map(|id| (*id).to_owned()).collect::<Chain>();
        let mut chats = Chats::default();
        assert_eq!(chats.chain("c"), Chain::new());
        chats.began("c", Some(chain(&["tell", "other"])), false);
        assert_eq!(chats.chain("c"), chain(&["tell", "other"]));
        chats.began("c", None, true);
        assert_eq!(chats.chain("c"), chain(&["tell", "other"]), "carried on");
        chats.began("c", None, false);
        assert_eq!(chats.chain("c"), Chain::new(), "the person writes again");
    }
}
