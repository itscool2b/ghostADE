//! What this computer keeps of its bot links beside `remote.json`: what each of them did, the
//! numbers its calls carried, and the chats whose access it is answerable for.
//!
//! `remote.json` is written whole, and waited for, at every change, so nothing that grows belongs
//! in it. This grows. The app keeps it in the workspace's own database, on this computer only; it
//! goes with the link. Nothing here ever holds what a message said, a key or an address.

use crate::backend::{BackendError, BoxFuture};

/// How long what a link did is kept.
pub const ACTS_KEPT_MS: i64 = 90 * 24 * 60 * 60 * 1000;
/// How many lines of it each link keeps; the oldest goes first.
pub const ACTS_KEPT: usize = 5_000;
/// How many lines one page of it holds.
pub const ACTS_PAGE: usize = 50;
/// How long doing the same again is still the same line.
pub const ACTS_FOLD_MS: i64 = 10 * 60 * 1000;
/// How long a number a call carried is remembered.
pub const ONCE_KEPT_MS: i64 = 24 * 60 * 60 * 1000;

/// One thing a link did, or tried to, for its log.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Act {
    /// The link.
    pub bot: String,
    pub at: i64,
    pub tool: String,
    /// What it did, in words of Ghost's own ([`crate::bot::log`]).
    pub what: String,
    /// The chat it named. Kept only when the workspace has such a chat, so nothing else a bot
    /// gives as one is written down.
    pub chat: Option<String>,
    pub ok: bool,
    /// Why it did not work, in words of Ghost's own.
    pub detail: Option<String>,
}

/// A page of a link's log, newest first.
pub type Page = ghost_protocol::remote::RemoteBotLog;

/// A call that carries a number of its bot's own.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Numbered {
    pub bot: String,
    pub number: String,
    /// What the call asks for, as a hash of its tool and arguments: the same number with
    /// something else in it is a mistake, not a repeat.
    pub asks: String,
    pub at: i64,
}

/// The first answer to a call, as it is given again.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FirstAnswer {
    pub text: String,
    pub error: bool,
    pub chat: Option<String>,
}

/// What is known of a number a call carries.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Known {
    /// Nothing until now: it is written down, and the call goes ahead.
    New,
    /// The same call was answered with this.
    Answered(FirstAnswer),
    /// The same call was begun and its answer is not known: Ghost closed in the middle of it.
    Begun,
    /// The number belongs to another call.
    Taken,
}

/// The workspace's books. Reading waits for the database; writing never keeps a call waiting, and
/// never fails one.
pub trait Books: Send + Sync + 'static {
    /// Writes down what a link did. The same thing again within [`ACTS_FOLD_MS`] of the last line
    /// adds to that line.
    fn note(&self, act: Act);
    /// A link's log, newest first: the page before the line `before`, or the newest.
    fn acts<'a>(
        &'a self,
        bot: &'a str,
        before: Option<i64>,
    ) -> BoxFuture<'a, Result<Page, BackendError>>;
    /// Looks a call's number up and, when it is new, writes it down before the call goes ahead.
    fn number(&self, call: Numbered) -> BoxFuture<'_, Result<Known, BackendError>>;
    /// The answer to the call that carried `number`; without one, nothing came of the call, and
    /// the number may be used again.
    fn answered(&self, bot: &str, number: &str, answer: Option<FirstAnswer>);
    /// `chat` is this link's doing: it made the chat, or let it do more without asking.
    fn made(&self, bot: &str, chat: &str, at: i64);
    /// The chats that are this link's doing.
    fn made_by<'a>(&'a self, bot: &'a str) -> BoxFuture<'a, Result<Vec<String>, BackendError>>;
    /// Everything of a link that was removed goes.
    fn forget(&self, bot: &str);
    /// Everything of links other than `bots` goes, and what is older than it is kept.
    fn tidy(&self, bots: Vec<String>, now: i64);
}
