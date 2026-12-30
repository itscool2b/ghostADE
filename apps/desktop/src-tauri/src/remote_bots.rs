//! What linked bots need of the open workspace's chats, for the remote service: messages that say
//! who sent them, requests only the person answers, and the books that are kept of each link
//! (`docs/remote-sessions.md`, "What a bot may do"). The service decides what a bot may do before
//! any of this is reached; the chats' manager does it.

use std::sync::Arc;

use ghost_core::session::{
    BotAct, BotAnswer, BotBooks, BotCard, BotKnown, BotNumber, BotsKept, SessionError,
    SessionManager,
};
use ghost_protocol::{PromptSender, composer::ComposerInput, session::PromptAck};
use ghost_remote::{
    Asked, BackendError, Books, BoxFuture, PersonCard,
    books::{
        ACTS_FOLD_MS, ACTS_KEPT, ACTS_KEPT_MS, ACTS_PAGE, Act, FirstAnswer, Known, Numbered,
        ONCE_KEPT_MS, Page,
    },
};

/// Sends a bot's message in the person's name; the chat keeps which bot it was.
pub async fn send(
    chats: &SessionManager,
    chat_id: &str,
    text: String,
    attachments: Vec<String>,
    sender: &PromptSender,
) -> Result<PromptAck, SessionError> {
    if attachments.is_empty() {
        return chats.send_by(chat_id, text, sender.clone()).await;
    }
    let input = ComposerInput {
        text,
        attachments,
        annotations: Vec::new(),
        mentions: Vec::new(),
        issues: Vec::new(),
    };
    chats
        .composer_send_by(chat_id, input, Some(sender.clone()))
        .await
}

/// Shows the person `card` in the chat. Answered by them alone, whenever that is.
pub async fn ask(
    chats: &SessionManager,
    chat_id: &str,
    card: PersonCard,
) -> Result<Asked, SessionError> {
    let PersonCard {
        title,
        details,
        allow,
        decline,
    } = card;
    let card = BotCard {
        title,
        details,
        allow,
        decline,
    };
    let asked = chats.ask_for_bot(chat_id, card).await?;
    Ok(Asked {
        request_id: asked.request_id,
        answer: asked.answer,
    })
}

/// How much is kept, and for how long, as the service says.
const KEPT: BotsKept = BotsKept {
    acts_ms: ACTS_KEPT_MS,
    acts: ACTS_KEPT,
    page: ACTS_PAGE,
    fold_ms: ACTS_FOLD_MS,
    numbers_ms: ONCE_KEPT_MS,
};

/// The workspace's books. They hold its database and nothing else of the app, neither a lease on
/// the workspace nor a lock: the service writes in them while it holds its own list of links.
pub fn books(chats: &SessionManager) -> Arc<dyn Books> {
    Arc::new(WorkspaceBooks(chats.bot_books(KEPT)))
}

struct WorkspaceBooks(BotBooks);

pub fn postbox(chats: &SessionManager) -> Arc<dyn ghost_remote::Postbox> {
    Arc::new(WorkspaceBooks(chats.bot_books(KEPT)))
}

impl ghost_remote::Postbox for WorkspaceBooks {
    fn run(
        &self,
        command: ghost_protocol::signals::Command,
    ) -> BoxFuture<'_, Result<ghost_protocol::signals::Reply, BackendError>> {
        Box::pin(async move { self.0.signals(command).await.map_err(failed) })
    }
}

fn failed(error: SessionError) -> BackendError {
    crate::remote::failed(error.into())
}

impl Books for WorkspaceBooks {
    fn note(&self, act: Act) {
        let Act {
            bot,
            at,
            tool,
            what,
            chat,
            ok,
            detail,
        } = act;
        self.0.note(BotAct {
            bot,
            at,
            tool,
            what,
            chat,
            ok,
            detail,
        });
    }

    fn acts<'a>(
        &'a self,
        bot: &'a str,
        before: Option<i64>,
    ) -> BoxFuture<'a, Result<Page, BackendError>> {
        Box::pin(async move { self.0.acts(bot, before).await.map_err(failed) })
    }

    fn number(&self, call: Numbered) -> BoxFuture<'_, Result<Known, BackendError>> {
        let Numbered {
            bot,
            number,
            asks,
            at,
        } = call;
        let call = BotNumber {
            bot,
            number,
            asks,
            at,
        };
        Box::pin(async move {
            Ok(match self.0.number(call).await.map_err(failed)? {
                BotKnown::New => Known::New,
                BotKnown::Answered(BotAnswer { text, error, chat }) => {
                    Known::Answered(FirstAnswer { text, error, chat })
                }
                BotKnown::Begun => Known::Begun,
                BotKnown::Taken => Known::Taken,
            })
        })
    }

    fn answered(&self, bot: &str, number: &str, answer: Option<FirstAnswer>) {
        let answer =
            answer.map(|FirstAnswer { text, error, chat }| BotAnswer { text, error, chat });
        self.0.answered(bot, number, answer);
    }

    fn made(&self, bot: &str, chat: &str, at: i64) {
        self.0.made(bot, chat, at);
    }

    fn made_by<'a>(&'a self, bot: &'a str) -> BoxFuture<'a, Result<Vec<String>, BackendError>> {
        Box::pin(async move { self.0.made_by(bot).await.map_err(failed) })
    }

    fn forget(&self, bot: &str) {
        self.0.forget(bot);
    }

    fn tidy(&self, bots: Vec<String>, now: i64) {
        self.0.tidy(bots, now);
    }
}

#[cfg(test)]
mod tests;
