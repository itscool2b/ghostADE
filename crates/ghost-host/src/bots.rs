//! What linked bots need of the open workspace's chats, for the remote service: messages that say
//! who sent them, requests only the person answers, and the books that are kept of each link
//! (`docs/remote-sessions.md`, "What a bot may do"). The service decides what a bot may do before
//! any of this is reached; the chats' manager does it.

mod checks;
mod prompts;
pub use prompts::saved_prompt;
mod usage;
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
pub fn books(chats: &SessionManager, fail: fn(SessionError) -> BackendError) -> Arc<dyn Books> {
    Arc::new(WorkspaceBooks(chats.bot_books(KEPT), fail))
}

struct WorkspaceBooks(BotBooks, fn(SessionError) -> BackendError);

pub fn postbox(
    chats: &SessionManager,
    fail: fn(SessionError) -> BackendError,
) -> Arc<dyn ghost_remote::Postbox> {
    Arc::new(WorkspaceBooks(chats.bot_books(KEPT), fail))
}

impl ghost_remote::Postbox for WorkspaceBooks {
    fn run(
        &self,
        command: ghost_protocol::signals::Command,
    ) -> BoxFuture<'_, Result<ghost_protocol::signals::Reply, BackendError>> {
        Box::pin(async move { self.0.signals(command).await.map_err(self.1) })
    }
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
        Box::pin(async move { self.0.acts(bot, before).await.map_err(self.1) })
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
            Ok(match self.0.number(call).await.map_err(self.1)? {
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
        Box::pin(async move { self.0.made_by(bot).await.map_err(self.1) })
    }

    fn forget(&self, bot: &str) {
        self.0.forget(bot);
    }

    fn tidy(&self, bots: Vec<String>, now: i64) {
        self.0.tidy(bots, now);
    }
}

/// Executes a control for one verified sender. History, prompts and private side conversations
/// remain local. Chat ids and operation permissions are checked again in the link's fence.
pub async fn control(
    chats: &SessionManager,
    chat: &str,
    operation: ghost_remote::bot::control::Operation,
    sender: &PromptSender,
) -> Result<String, SessionError> {
    use ghost_protocol::composer::SteeringState;
    use ghost_protocol::side_chat::{SideAsk, SideChoice};
    use ghost_remote::bot::control::{Change, Operation};
    let say = match operation {
        Operation::Usage { switch } => return usage::usage(chats, chat, switch).await,
        Operation::PlanNote {
            request,
            option,
            note,
        } => {
            chats.decline_plan(chat, &request, &option, &note).await?;
            return Ok("Asked for changes to this plan.".into());
        }
        Operation::CheckResults => return checks::results(chats, chat).await,
        Operation::RunChecks { again } => {
            let run = chats
                .run_chat_checks(chat, again.as_deref(), ghost_core::session::CheckAsker::Bot)
                .await?;
            return Ok(checks::summary(&run));
        }
        Operation::FixChecks { run } => {
            let run = chats
                .fix_checks_by(chat, &run, Some(sender.clone()))
                .await?;
            return Ok(checks::summary(&run));
        }
        Operation::Ask {
            question,
            agent,
            model,
            thinking,
        } => {
            let choice = agent.map(|agent_id| SideChoice {
                agent_id,
                model,
                effort: thinking,
                speed: None,
            });
            let answer = chats
                .ask_about_once(SideAsk {
                    about: chat.into(),
                    question,
                    choice,
                    ..Default::default()
                })
                .await?;
            return Ok(format!("{}: {}", answer.agent_id, answer.text));
        }
        Operation::Steer { turn, text } => {
            let input = ComposerInput {
                text,
                attachments: Vec::new(),
                mentions: Vec::new(),
                annotations: Vec::new(),
                issues: Vec::new(),
            };
            let ack = chats
                .composer_steer_by(chat, turn, input, Some(sender.clone()))
                .await?;
            match ack.state {
                SteeringState::Pending => "Steering sent. The agent has yet to confirm it.",
                SteeringState::Accepted => "The agent accepted the instruction in the running turn.",
                SteeringState::Rejected => return Err(SessionError::Organization(ack.detail.unwrap_or_else(||"This turn declined the instruction. Check the queue before sending again.".into()))),
                SteeringState::Unconfirmed => "Delivery was not confirmed. Read the chat before trying again.",
            }
        }
        Operation::Pin(pin) => {
            chats.chat_pin(chat, pin).await?;
            if pin {
                "Pinned the chat."
            } else {
                "Unpinned the chat."
            }
        }
        Operation::Snooze(Some(0)) => {
            chats.chat_wake(chat).await?;
            "Brought the chat back."
        }
        Operation::Snooze(minutes) => {
            let now = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_millis();
            let now = i64::try_from(now).unwrap_or(i64::MAX);
            chats
                .chat_snooze(
                    chat,
                    minutes.map(|n| now.saturating_add(i64::from(n) * 60_000)),
                )
                .await?;
            "Set the chat aside."
        }
        Operation::ForceStop => {
            chats.force_stop(chat).await?;
            "Stopped the agent."
        }
        Operation::Queue(change) => {
            let queue = chats.queue(chat).await?;
            let mine = |prompt: &ghost_protocol::session::QueuedPrompt| {
                prompt.sender.as_ref().is_some_and(|s| s.id == sender.id)
            };
            match &change {
                Change::List => {}
                Change::Hold | Change::Resume if queue.iter().all(mine) => {}
                Change::Move(id, _) | Change::Edit(id, _) | Change::Remove(id)
                    if queue.iter().any(|p| p.prompt_id == *id && mine(p)) => {}
                _ => {
                    return Err(SessionError::Organization(
                        "This bot can change only its own waiting messages.".into(),
                    ));
                }
            }
            let queue = match change {
                Change::List => queue,
                Change::Edit(id, text) => chats.edit_queued(chat, &id, text).await?,
                Change::Move(id, index) => chats.move_queued(chat, &id, index).await?,
                Change::Remove(id) => {
                    chats.cancel_queued(chat, &id).await?;
                    chats.queue(chat).await?
                }
                Change::Hold => chats.hold_queue(chat).await?,
                Change::Resume => {
                    chats.resume_queue(chat).await?;
                    chats.queue(chat).await?
                }
            };
            if queue.is_empty() {
                return Ok("No messages waiting.".into());
            }
            return Ok(queue
                .iter()
                .enumerate()
                .take(40)
                .map(|(at, p)| {
                    format!(
                        "{}. {}{}{}: {}",
                        at + 1,
                        p.prompt_id,
                        if p.held { " held" } else { "" },
                        if mine(p) { " yours" } else { "" },
                        p.preview
                    )
                })
                .collect::<Vec<_>>()
                .join("\n"));
        }
    };
    Ok(say.into())
}

pub async fn find_code(
    chats: &SessionManager,
    project: &str,
    query: &str,
) -> Result<String, SessionError> {
    let found = chats.find_code(project, query, |_| true).await?;
    let mut lines = found
        .lines
        .iter()
        .take(40)
        .map(|line| {
            let folder = line
                .folder
                .as_ref()
                .map_or_else(String::new, |folder| format!("{folder}/"));
            format!("{folder}{}:{} {}", line.path, line.line, line.text)
        })
        .collect::<Vec<_>>();
    if found.more || !found.whole || found.lines.len() > 40 || !found.left_out.is_empty() {
        lines.push("Partial results. Narrow the query for more.".to_owned());
    }
    Ok(lines.join("\n"))
}
