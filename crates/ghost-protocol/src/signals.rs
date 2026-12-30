//! What a linked bot should hear, as its box keeps it until it has heard it (docs/remote-sessions.md,
//! "What a bot hears by itself"). The rules are in `ghost-remote`; the store only keeps rows. Neither
//! crosses to the window.

use std::collections::BTreeMap;

use crate::Millis;

/// One thing a link should hear.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Signal {
    /// Grows with every signal of the workspace and never comes back: whoever reads what is new
    /// says the last one they had.
    pub id: i64,
    /// The link.
    pub bot: String,
    /// Which event it is. A link has one signal for one event, however many places see it happen.
    pub mark: String,
    /// What happened, as one word (`finished`, `asking`, `brief`, ...).
    pub event: String,
    pub at: Millis,
    /// The chat it is about, when it is about one.
    pub chat: Option<String>,
    /// The row of the chat's history that settled it: whoever has seen that row knows it.
    pub seq: Option<i64>,
    pub title: String,
    /// What the bot is told of it alone, and the one line it is among others.
    pub words: String,
    pub line: String,
    /// For one that stands for many: how many of each word it stands for.
    pub counts: BTreeMap<String, u32>,
    /// How often it was sent.
    pub tries: u32,
    /// When it is sent (again). None: it waits for the bot to look.
    pub next_at: Option<Millis>,
    pub taken: Option<SignalTaken>,
}

/// A signal is over.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SignalTaken {
    pub at: Millis,
    /// `told`: its address took it. `looked`: the bot read it itself. `over`: it was not true any
    /// more, or not the link's to hear. `folded`: another one stands for it.
    pub how: String,
}

/// A signal to put in a link's box.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct NewSignal {
    pub bot: String,
    pub mark: String,
    pub event: String,
    pub at: Millis,
    pub chat: Option<String>,
    pub seq: Option<i64>,
    pub title: String,
    pub words: String,
    pub line: String,
    pub counts: BTreeMap<String, u32>,
    pub next_at: Option<Millis>,
}

/// Up to which row of a chat's history a link knows how the chat stands: it was told, or read it
/// itself. The row counts, not the clock.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Knows {
    pub bot: String,
    pub chat: String,
    pub seq: i64,
    /// The chat's newest row when it was looked at. Nothing after it: nothing to look at.
    pub seen: i64,
}

/// What becomes of a signal that waits.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SignalChange {
    Taken {
        id: i64,
        at: Millis,
        how: &'static str,
    },
    /// It was sent and not taken.
    Tried {
        id: i64,
        tries: u32,
        next_at: Option<Millis>,
    },
}

/// What the store of the boxes is asked. Each happens whole or not at all.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Command {
    /// Puts signals in, each once: one whose mark its link has already is left out, and so is one
    /// about a row its link knows. What links know of chats goes with it, after it, and only ever
    /// grows. Answers what was new.
    Put {
        signals: Vec<NewSignal>,
        knows: Vec<Knows>,
    },
    /// What a link knows from here on, whatever it knew: it begins to follow a chat.
    Begin {
        knows: Knows,
    },
    /// What the link has not taken, oldest first.
    Waiting {
        bot: String,
    },
    /// Latest retained signal number for just this link.
    Cursor {
        bot: String,
    },
    /// The first `most` signals of the link after number `after`, taken or not.
    Since {
        bot: String,
        after: i64,
        most: usize,
    },
    /// Changes signals of the link that still wait.
    Change {
        bot: String,
        changes: Vec<SignalChange>,
    },
    /// Puts `one` in the place of the link's signals `ids`.
    Fold {
        ids: Vec<i64>,
        one: NewSignal,
    },
    /// How far the link knows its chats.
    Known {
        bot: String,
    },
    /// Of the chats the link knows, those with rows after the last they were looked at with.
    Unseen {
        bot: String,
    },
    /// How many signals there are about a chat whose marks begin with `mark`, of any link.
    Count {
        chat: String,
        mark: String,
    },
    Forget {
        bot: String,
    },
    /// Everything of links other than `bots` goes, and what was taken before `before`.
    Tidy {
        bots: Vec<String>,
        before: i64,
    },
}

#[derive(Debug, PartialEq, Eq)]
pub enum Reply {
    Done,
    Signals(Vec<Signal>),
    Known(Vec<Knows>),
    Chats(Vec<String>),
    Count(u32),
    Cursor(i64),
}

impl Command {
    /// Whether it changes nothing.
    pub fn read_only(&self) -> bool {
        matches!(
            self,
            Self::Waiting { .. }
                | Self::Since { .. }
                | Self::Cursor { .. }
                | Self::Known { .. }
                | Self::Unseen { .. }
                | Self::Count { .. }
        )
    }

    /// About how much it writes.
    pub fn bytes(&self) -> usize {
        let size = |signal: &NewSignal| {
            256 + signal.mark.len() + signal.title.len() + signal.words.len() + signal.line.len()
        };
        1024 + match self {
            Self::Put { signals, knows } => {
                signals.iter().map(size).sum::<usize>() + knows.len() * 128
            }
            Self::Change { changes, .. } => changes.len() * 32,
            Self::Fold { ids, one } => ids.len() * 8 + size(one),
            Self::Tidy { bots, .. } => bots.iter().map(String::len).sum(),
            _ => 0,
        }
    }
}
