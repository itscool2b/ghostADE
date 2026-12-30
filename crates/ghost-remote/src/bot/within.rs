//! A call that comes from inside a chat: an agent that works in one, or a program it started, uses
//! the `ghost` command or a link it came by (`docs/command.md`).
//!
//! Over its own chat such a caller has no say, whatever the link may do: it answers nothing its
//! chat asks, and does not change what its chat may do without asking. A link that holds it (the
//! command's own) also gives it no way around its chat's limits: it writes neither to itself nor
//! to a chat that may do more without asking than its own.
//!
//! The link's gate says who calls ([`super::fence::Gate`]), and the fence asks here at every step.

use std::sync::Arc;

use super::fence::refused;
use crate::backend::{Action, Backend, BackendError, Outcome};

/// Who makes a call, as far as this computer can tell.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub enum Caller {
    /// Somebody at another computer, through the relay.
    #[default]
    Elsewhere,
    /// A program on this computer that belongs to no chat: the person's own.
    Person,
    /// The agent of this chat, or a program it started.
    Chat(String),
    /// A running local extension, identified by its process tree.
    Extension(String),
    /// A program on this computer, and the system did not say whose.
    Unknown,
}

impl Caller {
    /// With what the caller says of itself: that it runs in `chat`. Only the chat's own agent has
    /// a reason to say so, and nobody gets more by it, so it is believed where the system did not
    /// find a chat itself.
    pub fn marked(self, chat: Option<String>) -> Self {
        match (self, chat) {
            (Self::Person | Self::Unknown, Some(chat)) if !chat.is_empty() => Self::Chat(chat),
            (found, _) => found,
        }
    }
}

/// The chat whose agent makes a call.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Within {
    /// The chat's id.
    pub chat: String,
    /// It does no more through this link than its own chat may.
    pub held: bool,
}

const OWN_ANSWER: &str =
    "An agent cannot answer what its own chat asks. The person answers it, in Ghost.";
const OWN_ACCESS: &str =
    "An agent cannot change what its own chat may do. The person changes it, in Ghost.";
const OWN_WORDS: &str = "An agent cannot send its own chat a message, so nothing was sent.";
const ABOVE: &str = "That chat may do more without asking than the chat this comes from, so nothing was sent. The person can write there, in Ghost.";

impl Within {
    /// Whether a call from `within` may answer what `chat` asks.
    pub(super) fn may_answer(within: Option<&Self>, chat: &str) -> Result<(), BackendError> {
        if within.is_some_and(|within| within.chat == chat) {
            Err(refused(OWN_ANSWER))
        } else {
            Ok(())
        }
    }

    /// Whether the call may do `action`: nothing that could give its own chat more room. A chat
    /// handed to another agent goes on in a new one, with an access of its own.
    pub(super) fn may_act(&self, action: &Action) -> Result<(), BackendError> {
        match action {
            Action::SetAccess { chat_id, .. } | Action::SwitchAgent { chat_id, .. }
                if *chat_id == self.chat =>
            {
                Err(refused(OWN_ACCESS))
            }
            _ => Ok(()),
        }
    }

    /// Whether the call may send `chat` a message.
    pub(super) async fn may_send(
        &self,
        app: &Arc<dyn Backend>,
        chat: &str,
    ) -> Result<(), BackendError> {
        if !self.held {
            return Ok(());
        }
        if chat == self.chat {
            return Err(refused(OWN_WORDS));
        }
        // An access nobody can say is the least on this side and the most on the other.
        let own = freedom(app, &self.chat).await.unwrap_or(0);
        let there = freedom(app, chat).await.unwrap_or(u8::MAX);
        if there > own {
            Err(refused(ABOVE))
        } else {
            Ok(())
        }
    }
}

/// How much `chat` does without asking, as a number that grows with it.
async fn freedom(app: &Arc<dyn Backend>, chat: &str) -> Option<u8> {
    let options = Action::Options {
        chat_id: chat.to_owned(),
    };
    match app.act(options).await {
        Ok(Outcome::Options(options)) => match options.access_mode.as_deref()? {
            "ask" => Some(0),
            "auto_edit" => Some(1),
            "full_auto" => Some(2),
            _ => None,
        },
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_mark_only_ever_narrows() {
        let chat = |id: &str| Caller::Chat(id.into());
        let mark = |id: &str| Some(id.to_owned());
        for (found, says, is) in [
            (Caller::Person, None, Caller::Person),
            (Caller::Person, mark("c1"), chat("c1")),
            (Caller::Unknown, mark("c1"), chat("c1")),
            (Caller::Unknown, None, Caller::Unknown),
            // An empty one says nothing.
            (Caller::Unknown, mark(""), Caller::Unknown),
            // What the system found counts, whatever the caller says it is.
            (chat("c2"), mark("c1"), chat("c2")),
            (chat("c2"), None, chat("c2")),
            (Caller::Elsewhere, mark("c1"), Caller::Elsewhere),
        ] {
            assert_eq!(found.clone().marked(says.clone()), is, "{found:?} {says:?}");
        }
    }

    #[test]
    fn a_chat_has_no_say_over_itself() {
        for held in [true, false] {
            let within = Within {
                chat: "c1".into(),
                held,
            };
            let access = |chat: &str| Action::SetAccess {
                chat_id: chat.into(),
                access: "ask".into(),
            };
            let hands_over = |chat: &str| Action::SwitchAgent {
                chat_id: chat.into(),
                agent_id: "codex".into(),
            };
            for action in [access("c1"), hands_over("c1")] {
                assert!(within.may_act(&action).is_err(), "{action:?}");
            }
            for action in [access("c2"), hands_over("c2")] {
                assert!(within.may_act(&action).is_ok(), "{action:?}");
            }
            assert!(Within::may_answer(Some(&within), "c1").is_err());
            assert!(Within::may_answer(Some(&within), "c2").is_ok());
        }
        assert!(Within::may_answer(None, "c1").is_ok());
    }
}
