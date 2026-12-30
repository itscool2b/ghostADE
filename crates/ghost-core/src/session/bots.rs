//! What the app's linked bots need of the chats (docs/remote-sessions.md): messages that say who
//! sent them, stopping what bots sent, requests only the person answers, and the books that are
//! kept of each link. Which bot may do what is decided in `ghost-remote`, before any of this.

use std::collections::BTreeSet;
use std::fmt;
use std::sync::Arc;

use futures::future::join_all;
use ghost_protocol::PromptSender;
use ghost_protocol::remote::RemoteBotLog;
use ghost_protocol::session::{PromptAck, QueuedPrompt};
use tokio::runtime::Handle;

use super::actor::{BotMsg, ChatMsg, storage_error};
use super::{SessionError, SessionManager, lock};
use crate::chatstore::ChatStore;
use crate::chatstore::bots::{Command, Reply};

pub use super::actor::{BotAsked, BotCard};
pub use crate::chatstore::bots::{BotAct, BotAnswer, BotKnown, BotNumber};

/// A linked assistant's changes are authorized against the live queue in one actor turn.
#[derive(Clone)]
pub enum BotQueue {
    List,
    Hold,
    Resume,
    Edit(String, String),
    Move(String, usize),
    Remove(String),
}

impl SessionManager {
    /// [`Self::send`] for a linked bot, in the person's name: `sender` is kept with the message.
    /// It counts as queued only when it waits for something else of the chat's, so a bot that
    /// waits for the answer knows whether one is on its way.
    pub async fn send_by(
        &self,
        chat_id: &str,
        text: String,
        sender: PromptSender,
    ) -> Result<PromptAck, SessionError> {
        if self.shared().is_shutting_down() {
            return Err(SessionError::ShuttingDown);
        }
        self.ask(chat_id, |reply| ChatMsg::Send {
            speed: Some(ghost_drivers::driver::PromptSpeed::Ordinary),
            text: text.clone(),
            parts: vec![ghost_protocol::PromptPart::Text { text: text.clone() }],
            origin: ghost_protocol::PromptOrigin::Person,
            sender: Some(sender.clone()),
            reply,
        })
        .await
    }

    /// Stops what the links `senders` sent, in `chats` or in every chat: a turn one of their
    /// messages began is interrupted, and their messages that wait are taken off the queue. Turns
    /// and messages of anybody else's go on. `count_only` changes nothing. Answers the chats it
    /// concerns.
    pub async fn stop_sent_by(
        &self,
        senders: Vec<String>,
        chats: Option<&[String]>,
        count_only: bool,
    ) -> Result<Vec<String>, SessionError> {
        if self.shared().is_shutting_down() {
            return Err(SessionError::ShuttingDown);
        }
        // A chat opened in this run says itself; one that was not can only have messages waiting.
        let mut asked: BTreeSet<String> = lock(&self.inner.actors).keys().cloned().collect();
        let waiting = Command::Waiting {
            senders: senders.clone(),
        };
        match self.deps().store.bots(waiting).await {
            Ok(Reply::Chats(waiting)) => asked.extend(waiting),
            Ok(_) => {}
            // Saving waits: what runs is stopped all the same.
            Err(error) => {
                tracing::warn!(%error, "chats where a bot's message waits could not be looked up");
            }
        }
        if let Some(chats) = chats {
            asked.retain(|chat| chats.contains(chat));
        }
        let concerned = join_all(asked.into_iter().map(|chat| {
            let senders = &senders;
            async move {
                let any = self
                    .ask(&chat, |reply| {
                        ChatMsg::Bots(BotMsg::Stop {
                            senders: senders.clone(),
                            count_only,
                            reply,
                        })
                    })
                    .await;
                // A chat that cannot be opened runs nothing.
                any.unwrap_or(false).then_some(chat)
            }
        }))
        .await;
        Ok(concerned.into_iter().flatten().collect())
    }

    /// Shows the person `card` in the chat, as a request an agent made would show. It waits
    /// whatever the chat's agent does, no access level answers it, and the agent never hears of it.
    pub async fn ask_for_bot(
        &self,
        chat_id: &str,
        card: BotCard,
    ) -> Result<BotAsked, SessionError> {
        self.ask(chat_id, |reply| {
            ChatMsg::Bots(BotMsg::Ask {
                card: card.clone(),
                reply,
            })
        })
        .await
    }

    /// Whether what needs the person in the chat is only what linked bots ask. Its agent asks
    /// nothing then: it works on, or rests.
    pub fn only_bots_ask(&self, chat_id: &str) -> bool {
        self.shared()
            .state(chat_id)
            .is_some_and(|state| state.only_bots_ask)
    }

    /// Takes back a request [`Self::ask_for_bot`] showed.
    pub async fn take_back_ask(&self, chat_id: &str, request_id: &str) -> Result<(), SessionError> {
        self.ask(chat_id, |reply| {
            ChatMsg::Bots(BotMsg::TakeBack {
                request_id: request_id.to_owned(),
                reply,
            })
        })
        .await
    }

    /// Read or edit a link's waiting work. Redact whole messages before making previews.
    pub async fn bot_queue(
        &self,
        chat_id: &str,
        sender: &PromptSender,
        change: BotQueue,
    ) -> Result<Vec<QueuedPrompt>, SessionError> {
        if self.shared().is_shutting_down() {
            return Err(SessionError::ShuttingDown);
        }
        let masker = self.chat_masker(chat_id).await?;
        self.ask(chat_id, |reply| {
            ChatMsg::Bots(BotMsg::LinkQueue {
                sender: sender.id.clone(),
                change: change.clone(),
                masker: masker.clone(),
                reply,
            })
        })
        .await
    }

    /// The messages that wait in the chat, the next one first.
    pub async fn queue(&self, chat_id: &str) -> Result<Vec<QueuedPrompt>, SessionError> {
        self.ask(chat_id, |reply| {
            ChatMsg::Bots(BotMsg::Queue { hold: false, reply })
        })
        .await
    }

    /// Holds every message that waits, until somebody sends the queue on ([`Self::resume_queue`]).
    /// Answers the queue after the change.
    pub async fn hold_queue(&self, chat_id: &str) -> Result<Vec<QueuedPrompt>, SessionError> {
        if self.shared().is_shutting_down() {
            return Err(SessionError::ShuttingDown);
        }
        self.ask(chat_id, |reply| {
            ChatMsg::Bots(BotMsg::Queue { hold: true, reply })
        })
        .await
    }

    /// Leaves a line in the chat, for whoever reads it.
    pub fn note_in_chat(&self, chat_id: &str, line: String) {
        let _ = self
            .actor(chat_id)
            .send(ChatMsg::Bots(BotMsg::Note { line }));
    }

    /// What this computer keeps of the workspace's linked bots, for as long and as much as `kept`
    /// says.
    pub fn bot_books(&self, kept: BotsKept) -> BotBooks {
        BotBooks {
            store: self.deps().store.clone(),
            rt: self.deps().rt.clone(),
            kept,
        }
    }
}

/// How much is kept of what linked bots did, and for how long.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct BotsKept {
    /// How long a line of a link's log is kept, how many lines each link keeps, and how many a
    /// page holds.
    pub acts_ms: i64,
    pub acts: usize,
    pub page: usize,
    /// How long doing the same again is still the same line.
    pub fold_ms: i64,
    /// How long the number a call carried is remembered.
    pub numbers_ms: i64,
}

/// The books of a workspace's linked bots, in its database and never anywhere else. What is
/// written here waits for nothing and fails no call; what is read sees everything written before.
#[derive(Clone)]
pub struct BotBooks {
    store: Arc<ChatStore>,
    rt: Handle,
    kept: BotsKept,
}

impl fmt::Debug for BotBooks {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("BotBooks")
            .field("kept", &self.kept)
            .finish_non_exhaustive()
    }
}

impl BotBooks {
    /// Bring the bot's inbox up to date in the same workspace as its activity log.
    pub async fn signals(
        &self,
        command: ghost_protocol::signals::Command,
    ) -> Result<ghost_protocol::signals::Reply, SessionError> {
        self.store
            .signals(command)
            .await
            .map_err(|error| storage_error(&error))
    }

    async fn read(&self, command: Command) -> Result<Reply, SessionError> {
        self.store
            .bots(command)
            .await
            .map_err(|error| storage_error(&error))
    }

    /// Writes beside a call, which never waits for it. A line of a log that finds no room in the
    /// line of work is left out; anything else waits for room, beside the call too.
    fn write(&self, command: Command) {
        let Some(command) = self.store.bots_beside(command) else {
            return;
        };
        if matches!(command, Command::Note { .. }) {
            tracing::warn!("saving waits, so a line of what a bot did was left out");
            return;
        }
        let store = Arc::clone(&self.store);
        self.rt.spawn(async move {
            if let Err(error) = store.bots(command).await {
                tracing::warn!(%error, "what is kept of a bot could not be changed");
            }
        });
    }

    /// Writes down what a link did.
    pub fn note(&self, act: BotAct) {
        self.write(Command::Note {
            act,
            fold_ms: self.kept.fold_ms,
            keep: self.kept.acts,
        });
    }

    /// A link's log, newest first: the page before the line `before`, or the newest.
    pub async fn acts(&self, bot: &str, before: Option<i64>) -> Result<RemoteBotLog, SessionError> {
        let command = Command::Acts {
            bot: bot.to_owned(),
            before,
            limit: self.kept.page,
        };
        match self.read(command).await? {
            Reply::Acts(log) => Ok(log),
            _ => Ok(RemoteBotLog::default()),
        }
    }

    /// Looks a call's number up, and writes a new one down before the call goes ahead.
    pub async fn number(&self, call: BotNumber) -> Result<BotKnown, SessionError> {
        let command = Command::Number {
            call,
            kept_ms: self.kept.numbers_ms,
        };
        match self.read(command).await? {
            Reply::Known(known) => Ok(known),
            _ => Ok(BotKnown::New),
        }
    }

    /// The answer to the call that carried `number`; without one the number may be used again.
    pub fn answered(&self, bot: &str, number: &str, answer: Option<BotAnswer>) {
        self.write(Command::Answered {
            bot: bot.to_owned(),
            number: number.to_owned(),
            answer,
        });
    }

    /// `chat` is this link's doing.
    pub fn made(&self, bot: &str, chat: &str, at: i64) {
        self.write(Command::Made {
            bot: bot.to_owned(),
            chat: chat.to_owned(),
            at,
        });
    }

    /// The chats that are this link's doing.
    pub async fn made_by(&self, bot: &str) -> Result<Vec<String>, SessionError> {
        let command = Command::MadeBy {
            bot: bot.to_owned(),
        };
        match self.read(command).await? {
            Reply::Chats(chats) => Ok(chats),
            _ => Ok(Vec::new()),
        }
    }

    /// Everything of a link that was removed goes.
    pub fn forget(&self, bot: &str) {
        self.write(Command::Forget {
            bot: bot.to_owned(),
        });
    }

    /// Everything of links other than `bots` goes, and what is older than it is kept.
    pub fn tidy(&self, bots: Vec<String>, now: i64) {
        self.write(Command::Tidy {
            bots,
            acts_before: now.saturating_sub(self.kept.acts_ms),
            numbers_before: now.saturating_sub(self.kept.numbers_ms),
        });
    }
}
