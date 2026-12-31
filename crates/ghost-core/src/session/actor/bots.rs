//! What the linked bots need of a chat (docs/remote-sessions.md): requests the person sees before
//! a bot's act leaves the computer, stopping what bots sent, and a line that says what came of it.
//!
//! A bot's request is Ghost's own and has nothing to do with the chat's agent, which may work,
//! stop or change meanwhile. So it stands beside the agent's requests and not among them: it holds
//! no turn and no queue back, no access level answers it, and it waits until the person answers,
//! it is taken back, or Ghost closes.

use super::*;
use crate::session::normalize::fit_own_request;
use ghost_protocol::{BOT_REQUEST, PermissionOption, PermissionOptionKind, PromptSender};

/// The two answers of a bot's request.
const ALLOW: &str = "ghost-bot-allow";
const DECLINE: &str = "ghost-bot-decline";

/// What the person is asked for a bot.
#[derive(Debug, Clone, PartialEq)]
pub struct BotCard {
    /// What is asked, in one line.
    pub title: String,
    /// What exactly would happen, as named values.
    pub details: serde_json::Value,
    /// The words on the button that allows it, and on the one that does not.
    pub allow: String,
    pub decline: String,
}

/// A bot's request that waits for the person.
#[derive(Debug)]
pub struct BotAsked {
    pub request_id: String,
    /// Whether they allowed it. Closed without an answer: it was taken back, the chat is gone, or
    /// Ghost closed.
    pub answer: oneshot::Receiver<bool>,
}

/// A request in the chat, and who hears the answer.
pub(super) struct BotAsk {
    request: PermissionRequest,
    answer: oneshot::Sender<bool>,
}

pub(crate) enum BotMsg {
    /// Shows the person a request.
    Ask {
        card: BotCard,
        reply: oneshot::Sender<Result<BotAsked, SessionError>>,
    },
    /// Takes a request back before it was answered.
    TakeBack {
        request_id: String,
        reply: oneshot::Sender<Result<(), SessionError>>,
    },
    /// Stops what these links sent: a turn one of their messages began, and those of their
    /// messages that wait. Answers whether there is any; `count_only` changes nothing.
    Stop {
        senders: Vec<String>,
        count_only: bool,
        reply: oneshot::Sender<Result<bool, SessionError>>,
    },
    /// Leaves a line in the chat.
    Note { line: String },
    /// Answers the messages that wait, the next one first; with `hold`, once all of them are held.
    Queue {
        hold: bool,
        reply: oneshot::Sender<Result<Vec<QueuedPrompt>, SessionError>>,
    },
    LinkQueue {
        sender: String,
        change: crate::session::BotQueue,
        masker: crate::project_env::Masker,
        reply: oneshot::Sender<Result<Vec<QueuedPrompt>, SessionError>>,
    },
    /// Answers what hides the secrets the chat's agent was given.
    Masker {
        reply: oneshot::Sender<Result<crate::project_env::Masker, SessionError>>,
    },
}

impl BotMsg {
    pub(super) fn refuse(self, error: SessionError) {
        match self {
            BotMsg::Ask { reply, .. } => drop(reply.send(Err(error))),
            BotMsg::TakeBack { reply, .. } => drop(reply.send(Err(error))),
            BotMsg::Stop { reply, .. } => drop(reply.send(Err(error))),
            BotMsg::Queue { reply, .. } | BotMsg::LinkQueue { reply, .. } => {
                drop(reply.send(Err(error)))
            }
            BotMsg::Masker { reply } => drop(reply.send(Err(error))),
            BotMsg::Note { .. } => {}
        }
    }
}

impl ChatActor {
    pub(super) fn on_bots(&mut self, msg: BotMsg) {
        match msg {
            BotMsg::Ask { card, reply } => {
                let asked = self.ask_for_bot(card);
                drop(reply.send(asked));
            }
            BotMsg::TakeBack { request_id, reply } => {
                let taken = self.close_bot_ask(
                    &request_id,
                    PermissionDecision::Cancelled,
                    ResolvedBy::Agent,
                );
                drop(reply.send(taken.map(drop).ok_or(SessionError::RequestNotPending)));
            }
            BotMsg::Stop {
                senders,
                count_only,
                reply,
            } => {
                let any = self.stop_sent_by(&senders, count_only);
                drop(reply.send(Ok(any)));
            }
            BotMsg::Note { line } => {
                self.push(
                    GhostEvent::Notice {
                        level: NoticeLevel::Info,
                        message: line,
                    },
                    None,
                );
                self.flush();
            }
            BotMsg::LinkQueue {
                sender,
                change,
                masker,
                reply,
            } => {
                drop(reply.send(self.link_queue(&sender, change, &masker)));
            }
            BotMsg::Queue { hold, reply } => {
                if hold {
                    self.hold_queue(HoldCause::Bot);
                }
                drop(reply.send(Ok(self.queued_prompts())));
            }
            BotMsg::Masker { reply } => {
                let given = self.env.as_ref().map(|env| env.masker.clone());
                drop(reply.send(Ok(given.unwrap_or_default())));
            }
        }
    }

    /// All ownership checks and mutations share one turn. A person's edit changes the
    /// owner, so a link can never rely on a list obtained before that edit.
    fn link_queue(
        &mut self,
        sender: &str,
        change: crate::session::BotQueue,
        masker: &crate::project_env::Masker,
    ) -> Result<Vec<QueuedPrompt>, SessionError> {
        use crate::session::BotQueue;
        let mine = |row: &QueuedRow| row.sender.as_ref().is_some_and(|by| by.id == sender);
        let refused = || {
            SessionError::Organization("This bot can change only its own waiting messages.".into())
        };
        match &change {
            BotQueue::List => {}
            BotQueue::Hold | BotQueue::Resume => {
                // Both affect every waiting message, including pending steering and
                // limit continuations. Empty resume must not relaunch an idle chat.
                if self.queue.is_empty()
                    || !self.queue.iter().all(mine)
                    || self.sending_id().is_some()
                    || !self.steered.is_empty()
                    || self.limit_holds()
                {
                    return Err(refused());
                }
            }
            BotQueue::Edit(id, _) | BotQueue::Move(id, _) | BotQueue::Remove(id) => {
                if !mine(&self.queue[self.waiting(id)?]) {
                    return Err(refused());
                }
            }
        }
        match change {
            BotQueue::List => {}
            BotQueue::Hold => self.hold_queue(HoldCause::Bot),
            BotQueue::Resume => {
                self.require_workspace()?;
                self.resume_queue();
            }
            BotQueue::Edit(id, text) => {
                self.edit_queued(&id, text, Some(masker))?;
            }
            BotQueue::Move(id, index) => {
                self.move_queued(&id, index)?;
            }
            BotQueue::Remove(id) => self.cancel_queued(&id)?,
        }
        Ok(self.queue_previews(Some(masker)))
    }

    /// Whether the message waits for something else: a turn, a message before it, or the person.
    /// One whose folder is being saved, or whose agent starts first, goes out by itself.
    pub(super) fn waits_in_line(&self, prompt_id: &str) -> bool {
        let turn = self.turn.as_ref();
        turn.is_some_and(|turn| turn.prompt_id != prompt_id)
            || (self.queue.first()).is_some_and(|row| row.id != prompt_id || row.held)
    }

    fn ask_for_bot(&mut self, card: BotCard) -> Result<BotAsked, SessionError> {
        self.require_workspace()?;
        if self.quitting || self.shared.is_shutting_down() {
            return Err(SessionError::ShuttingDown);
        }
        if self.retention_reservation {
            return Err(SessionError::Organization(
                "This chat is being archived or deleted.".into(),
            ));
        }
        let request_id = format!("{BOT_REQUEST}{}", new_id());
        let option = |option_id: &str, kind, label| PermissionOption {
            option_id: option_id.into(),
            kind,
            label,
        };
        let request = self.masked(PermissionRequest {
            request_id: request_id.clone(),
            tool_call_id: None,
            title: card.title,
            // Of no kind an agent's work has, so nothing that answers those reads it as one.
            kind: None,
            raw_input: Some(card.details),
            content: Vec::new(),
            locations: Vec::new(),
            options: vec![
                option(ALLOW, PermissionOptionKind::AllowOnce, card.allow),
                option(DECLINE, PermissionOptionKind::RejectOnce, card.decline),
            ],
            truncated: None,
        });
        let (request, blobs) = fit_own_request(request);
        // A blob goes out before the row that names it.
        for op in blobs {
            self.queue_op(op);
        }
        // Outside any turn: it outlives the one that runs.
        self.push_normalized(GhostEvent::PermissionRequested(request.clone()), None);
        let (sender, answer) = oneshot::channel();
        self.bot_asks.insert(
            request_id.clone(),
            BotAsk {
                request,
                answer: sender,
            },
        );
        self.flush();
        self.refresh_attention();
        Ok(BotAsked { request_id, answer })
    }

    /// The person's answer to a bot's request: allowed, declined, or dismissed, which declines.
    pub(super) fn answer_bot_ask(
        &mut self,
        request_id: &str,
        option_id: Option<String>,
    ) -> Result<(), SessionError> {
        let allowed = match option_id.as_deref() {
            Some(ALLOW) => true,
            Some(DECLINE) | None => false,
            Some(other) => {
                return Err(SessionError::OptionInvalid(format!(
                    "\"{other}\" isn't one of this request's options."
                )));
            }
        };
        let decision = match option_id {
            Some(option_id) => PermissionDecision::Selected {
                option_id,
                plan: None,
                note: None,
            },
            None => PermissionDecision::Cancelled,
        };
        let answer = self
            .close_bot_ask(request_id, decision, ResolvedBy::User)
            .ok_or(SessionError::RequestNotPending)?;
        // Nobody hears it when the bot's link went away a moment ago: then nothing is done.
        let _ = answer.send(allowed);
        Ok(())
    }

    /// Settles a bot's request in the chat; whoever waits for it is the caller's to tell.
    fn close_bot_ask(
        &mut self,
        request_id: &str,
        decision: PermissionDecision,
        by: ResolvedBy,
    ) -> Option<oneshot::Sender<bool>> {
        let ask = self.bot_asks.remove(request_id)?;
        self.push_normalized(
            GhostEvent::PermissionResolved {
                request_id: request_id.to_owned(),
                decision,
                by,
            },
            None,
        );
        self.flush();
        self.refresh_attention();
        Some(ask.answer)
    }

    /// Ghost closes, or the chat's project was removed: no request of a bot's stays open.
    pub(super) fn close_bot_asks(&mut self) {
        let open: Vec<String> = self.bot_asks.keys().cloned().collect();
        for id in open {
            // Dropped unanswered: whoever waits learns that it was withdrawn.
            drop(self.close_bot_ask(&id, PermissionDecision::Cancelled, ResolvedBy::System));
        }
    }

    /// The requests of bots that wait, oldest first, for a view that opens now: the page of
    /// history it gets may begin after them.
    pub(super) fn open_bot_asks(&self) -> Vec<PermissionRequest> {
        self.bot_asks
            .values()
            .map(|ask| ask.request.clone())
            .collect()
    }

    /// Stops what `senders` sent. What waits of theirs is taken off the queue first, so that none
    /// of it goes when the turn ends. What others queued goes on: only the bots were stopped.
    fn stop_sent_by(&mut self, senders: &[String], count_only: bool) -> bool {
        let theirs = |sender: &Option<PromptSender>| {
            sender
                .as_ref()
                .is_some_and(|sender| senders.contains(&sender.id))
        };
        let waiting: Vec<String> = self
            .queue
            .iter()
            .filter(|row| theirs(&row.sender))
            .map(|row| row.id.clone())
            .collect();
        let running = self.turn.as_ref().is_some_and(|turn| theirs(&turn.sender));
        if count_only || (waiting.is_empty() && !running) {
            return running || !waiting.is_empty();
        }
        // The one on its way is still a row of the queue; its way ends, and the next one goes when
        // that is told.
        if self
            .checkpointing
            .as_ref()
            .is_some_and(|(id, _)| waiting.contains(id))
        {
            self.cancel_checkpoint();
        }
        // From the end: taking the held one at the head away lets the next one go, which is then
        // somebody else's.
        for id in waiting.into_iter().rev() {
            let _ = self.cancel_queued(&id);
        }
        // A second press would end the agent, and with it more than was asked for.
        if running && self.status == SessionStatus::Running {
            match self.queue.first().filter(|row| !row.held) {
                Some(next) => {
                    let next = next.id.clone();
                    self.interrupt_for(&next);
                }
                None => self.interrupt(),
            }
        }
        true
    }
}
