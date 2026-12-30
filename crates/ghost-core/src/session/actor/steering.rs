//! Messages into a running turn: from the message box, from the queue's Send now and from a
//! coordinated project. Nothing is stopped for them.
//!
//! A message is stored before it is sent, and has exactly one place at every moment: on its way
//! here ([`Steered`]), read by the agent, or in the queue. One the agent did not read goes back to
//! the queue, so none is lost. One the agent may have read waits there held, so none is sent twice
//! by itself.
use super::*;
use crate::chatstore::steering::Command;
use ghost_drivers::driver::{SteerFate, SteerResult};
use ghost_protocol::composer::{SteeringAck, SteeringState, SteeringStep};

/// A driver answers within seconds. One that does not is not waited for any longer.
const ANSWER_TIMEOUT: Duration = Duration::from_secs(45);

fn sequence_room(next: u32, text_bytes: usize) -> bool {
    // A delta fragment contains at least one source byte. This deliberately reserves far more
    // than ordinary frame packing needs, plus every status and incidental header events.
    u32::try_from(text_bytes)
        .ok()
        .and_then(|bytes| bytes.checked_add(16))
        .and_then(|events| next.checked_add(events))
        .is_some_and(|end| end <= SEQ_LIMIT)
}

/// A message on its way into the running turn, until it is known what became of it.
pub(super) struct Steered {
    /// Its bubble in the turn, and the id the agent knows it by.
    message_id: String,
    turn_id: String,
    /// The same message as a queued prompt: what waits when the turn does not take it.
    row: QueuedRow,
    /// Ghost keeps it whatever happens, because it came from the queue or the agent has it. Until
    /// then its sender still has the words.
    kept: bool,
    /// What it stands behind if it comes back: its turn's prompt, should that come back too, and
    /// what was sent into the turn before it.
    behind: Vec<String>,
    stage: Stage,
    /// Who waits to hear that the agent has it.
    reply: Option<Reply>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Stage {
    /// It is being stored.
    Saving,
    /// It is stored and goes once the message before it was answered.
    Saved,
    /// The driver has it.
    Sent,
    /// The agent has it and reads it at its next step.
    Waiting,
}

enum Reply {
    Steer(oneshot::Sender<Result<SteeringAck, SessionError>>),
    Queue(oneshot::Sender<Result<Vec<QueuedPrompt>, SessionError>>),
}

/// What became of a message.
enum Outcome {
    /// The agent read it in the turn with this id.
    Read(String),
    /// The agent answers it in a turn of its own, with this id.
    Opens(String),
    /// The agent had it and gave it back unread.
    Unread,
    /// The agent never had it, for this reason.
    Refused(String),
    /// Nobody can say whether the agent read it, for this reason.
    Unsure(String),
}

pub(super) enum Completion {
    /// It is stored and may be sent, or could not be stored.
    Saved {
        message_id: String,
        turn_id: String,
        result: Result<(), SessionError>,
    },
    /// The driver's answer.
    Answered {
        message_id: String,
        result: SteerResult,
    },
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum WorkerMode {
    Auto,
    Steer,
    Redirect,
    Queue,
}

pub(crate) enum WorkerDelivery {
    Steering(oneshot::Receiver<Result<SteeringAck, SessionError>>),
    Redirecting,
    Queued,
    Sent,
}

impl ChatActor {
    // Decide and act in the same mailbox turn. A late "send now" must never interrupt
    // the next task, jump a person's held prompt or answer a permission request.
    pub(super) fn worker_message(
        &mut self,
        text: String,
        mode: WorkerMode,
    ) -> Result<WorkerDelivery, SessionError> {
        self.require_workspace()?;
        self.require_remote_handoff()?;
        let parts = vec![PromptPart::Text { text: text.clone() }];
        let running = self.status == SessionStatus::Running && self.turn.is_some();
        let steers = self.capabilities.as_ref().is_some_and(|c| c.steer);
        let mode = if running
            && mode == WorkerMode::Auto
            && steers
            && !self.may_join_turn(&speed::speed_by_origin(PromptOrigin::Project))
        {
            // The person runs this turn faster than ordinary. It is theirs, so it is neither
            // joined nor stopped: the message is the next turn.
            WorkerMode::Queue
        } else {
            mode
        };
        if mode != WorkerMode::Queue && self.normalizer.has_open_requests() {
            return Err(SessionError::OptionInvalid(
                "The worker needs the person to answer a request. Nothing sent.".into(),
            ));
        }
        if mode == WorkerMode::Steer || (running && mode == WorkerMode::Auto && self.can_steer()) {
            let turn = self.turn.as_ref().ok_or_else(|| {
                SessionError::OptionInvalid("No active turn to steer. Nothing sent.".into())
            })?;
            let (reply, answer) = oneshot::channel();
            self.steer(
                turn.id.clone(),
                text,
                parts,
                PromptOrigin::Project,
                None,
                reply,
            );
            return Ok(WorkerDelivery::Steering(answer));
        }
        let redirect = running && mode != WorkerMode::Queue;
        if redirect
            && (!self.capabilities.as_ref().is_some_and(|c| c.interrupt)
                || self.checkpointing.is_some()
                || self.steering_pending()
                || self
                    .turn
                    .as_ref()
                    .is_some_and(|turn| turn.interrupt_requested)
                || !self.queue.is_empty()
                || self.store.is_paused())
        {
            return Err(SessionError::OptionInvalid("Cannot safely interrupt this worker. Nothing sent. Use queue for a later follow-up.".into()));
        }
        let ack = self.send(text, parts, PromptOrigin::Project, None)?;
        if redirect {
            self.interrupt_for(&ack.prompt_id);
            Ok(WorkerDelivery::Redirecting)
        } else if ack.queued {
            Ok(WorkerDelivery::Queued)
        } else {
            Ok(WorkerDelivery::Sent)
        }
    }

    /// Whether a message is on its way into a turn. Nothing else goes to the agent meanwhile, and
    /// nothing changes under it.
    pub(super) fn steering_pending(&self) -> bool {
        !self.steered.is_empty()
    }

    /// Whether a message on its way was sent into this turn, whose history is then not complete.
    pub(super) fn steering_into(&self, turn_id: &str) -> bool {
        self.steered
            .iter()
            .any(|message| message.turn_id == turn_id)
    }

    /// Whether this agent takes messages into a running turn at all.
    pub(super) fn can_steer(&self) -> bool {
        self.capabilities.as_ref().is_some_and(|caps| caps.steer)
    }

    fn steering_allowed(&self, turn_id: &str) -> bool {
        !self.organizing
            && !self.quitting
            && !self.shared.is_shutting_down()
            && self.status == SessionStatus::Running
            && self.can_steer()
            && self
                .turn
                .as_ref()
                .is_some_and(|turn| turn.id == turn_id && !turn.interrupt_requested)
            && self.driver.as_ref().is_some_and(|driver| {
                driver.ready && driver.events.is_some() && driver.stop == Stop::None
            })
    }

    /// Why this message cannot go into this turn now.
    fn steering_refusal(
        &self,
        turn_id: &str,
        text: &str,
        parts: &[PromptPart],
        speed: PromptSpeed,
    ) -> Option<SessionError> {
        let limits = &self.shared.deps.limits;
        if !self.steering_allowed(turn_id) {
            Some(SessionError::OptionInvalid(
                "This agent cannot steer the selected running turn.".into(),
            ))
        } else if self.steered.len() >= limits.max_queue {
            Some(SessionError::QueueFull(limits.max_queue))
        } else if !self.may_join_turn(&speed) {
            Some(SessionError::OptionInvalid(
                "This turn runs faster than the ordinary speed, which the person chose for their own messages. Nothing sent. Queue it as a message of its own.".into(),
            ))
        } else if self.store.is_paused() {
            Some(SessionError::StorageUnavailable(
                "Wait for saving to resume before steering.".into(),
            ))
        } else if text.trim().is_empty() {
            Some(SessionError::PromptEmpty)
        } else if text.len() > limits.max_prompt_bytes {
            Some(SessionError::PromptTooLarge {
                bytes: text.len(),
                limit: limits.max_prompt_bytes,
            })
        } else if !sequence_room(self.batcher.next_seq(), text.len()) {
            Some(SessionError::Internal(
                "This chat is too long to continue; start a new chat.".into(),
            ))
        } else if parts
            .iter()
            .any(|part| matches!(part, PromptPart::Image { .. }))
            && self.capabilities.as_ref().is_some_and(|caps| !caps.images)
        {
            Some(SessionError::OptionInvalid(
                "This agent does not support images. Remove the image or choose another agent."
                    .into(),
            ))
        } else {
            None
        }
    }

    pub(super) fn steer(
        &mut self,
        turn_id: String,
        text: String,
        parts: Vec<PromptPart>,
        origin: PromptOrigin,
        sender: Option<PromptSender>,
        reply: oneshot::Sender<Result<SteeringAck, SessionError>>,
    ) {
        if let Some(error) = self.steering_refusal(
            &turn_id,
            &text,
            &parts,
            if sender.is_some() {
                PromptSpeed::Ordinary
            } else {
                speed::speed_by_origin(origin)
            },
        ) {
            let _ = reply.send(Err(error));
            return;
        }
        let row = QueuedRow {
            id: new_id(),
            chat_id: self.chat_id.clone(),
            text,
            parts,
            held: false,
            created_at: now_millis(),
            speed: sender.as_ref().map(|_| PromptSpeed::Ordinary),
            sender,
            origin,
        };
        self.accept_prompt(&row.id, false);
        self.send_into(turn_id, row, false, Reply::Steer(reply));
    }

    /// Where the queued message stands that the running turn takes now, if it can take one. `None`
    /// leaves Send now to go another way ([`Self::send_now`]).
    pub(super) fn steerable(&self, prompt_id: &str) -> Option<usize> {
        let turn = self.turn.as_ref()?;
        let at = self.waiting(prompt_id).ok()?;
        let row = self.queue.get(at)?;
        // The words Ghost sends to go on after a usage limit mean nothing to a turn that goes on.
        let fits = row.origin != PromptOrigin::Continuation
            && self.require_workspace().is_ok()
            && self.control_pending.is_none()
            && self
                .steering_refusal(
                    &turn.id,
                    &row.text,
                    &row.parts,
                    row.speed
                        .clone()
                        .unwrap_or_else(|| speed::speed_by_origin(row.origin)),
                )
                .is_none();
        fits.then_some(at)
    }

    /// "Send now" with a turn that takes it: the message leaves the queue for the turn, with its
    /// files and its sender, and nothing is stopped.
    pub(super) fn steer_queued(
        &mut self,
        at: usize,
        reply: oneshot::Sender<Result<Vec<QueuedPrompt>, SessionError>>,
    ) {
        let Some(turn_id) = self.turn.as_ref().map(|turn| turn.id.clone()) else {
            let _ = reply.send(Ok(self.queued_prompts()));
            return;
        };
        let mut row = self.queue.remove(at);
        row.held = false;
        if row.parts.is_empty() {
            row.parts = vec![PromptPart::Text {
                text: row.text.clone(),
            }];
        }
        // It waits no more: it stands in the turn. `Started` is for a turn of its own, and a phone
        // that sent the prompt would wait for that turn.
        self.push(
            GhostEvent::PromptLifecycle {
                sender: row.sender.clone(),
                prompt_id: row.id.clone(),
                state: PromptState::Cancelled,
                preview: None,
                held: None,
                origin: None,
                place: None,
            },
            None,
        );
        self.info_dirty = true;
        self.send_into(turn_id, row, true, Reply::Queue(reply));
    }

    /// Shows the message in the turn and stores it; it is sent once it is stored.
    fn send_into(&mut self, turn_id: String, row: QueuedRow, kept: bool, reply: Reply) {
        // A steering message has no TurnStarted of its own. Tag the id we generate,
        // never infer its origin from text a person can type.
        let message_id = row.origin.message_id(&new_id());
        let parts = row.parts.clone();
        self.flush();
        let seq = self.batcher.next_seq();
        self.push(
            GhostEvent::SteeringStatus {
                message_id: message_id.clone(),
                state: SteeringState::Pending,
                detail: None,
                // Said once, here: what comes of the message names it by its id.
                sender: row.sender.clone(),
                step: None,
            },
            Some(&turn_id),
        );
        self.push(
            GhostEvent::UserMessageDelta {
                message_id: message_id.clone(),
                text: row.text.clone(),
            },
            Some(&turn_id),
        );
        self.flush();
        let behind = self
            .turn
            .iter()
            .map(|turn| turn.prompt_id.clone())
            .chain(self.steered.iter().map(|earlier| earlier.row.id.clone()))
            .collect();
        self.steered.push(Steered {
            message_id: message_id.clone(),
            turn_id: turn_id.clone(),
            row,
            kept,
            behind,
            stage: Stage::Saving,
            reply: Some(reply),
        });
        let (saved, barrier) = oneshot::channel();
        self.queue_op(Op::Barrier(saved));
        let store = Arc::clone(&self.store);
        let command = Command::Begin {
            chat_id: self.chat_id.clone(),
            turn_id: turn_id.clone(),
            message_id: message_id.clone(),
            seq,
            parts,
        };
        self.in_flight.push(
            async move {
                let result = async {
                    store.answer(barrier).await.map_err(|_| {
                        SessionError::StorageUnavailable(
                            "The steering message is still saving. It was not sent.".into(),
                        )
                    })?;
                    store
                        .steering(command)
                        .await
                        .map_err(|error| storage_error(&error))
                }
                .await;
                Done::Steering(Box::new(Completion::Saved {
                    message_id,
                    turn_id,
                    result,
                }))
            }
            .boxed(),
        );
    }

    fn steered_at(&self, message_id: &str) -> Option<usize> {
        self.steered
            .iter()
            .position(|message| message.message_id == message_id)
    }

    pub(super) fn steering_done(&mut self, completion: Completion) {
        match completion {
            Completion::Saved {
                message_id,
                turn_id,
                result,
            } => {
                let Some(at) = self.steered_at(&message_id) else {
                    // The agent stopped while it was being stored. Its bubble says so already, and
                    // the store hears it only now that it knows the message.
                    if result.is_ok() {
                        self.finish_steering(message_id, SteeringState::Rejected, None, None);
                        self.seal(&turn_id);
                    }
                    return;
                };
                match result {
                    Ok(()) => self.steered[at].stage = Stage::Saved,
                    Err(error) => {
                        match self.steered[at].reply.take() {
                            Some(Reply::Steer(reply)) => drop(reply.send(Err(error))),
                            Some(Reply::Queue(reply)) => drop(reply.send(Err(error))),
                            None => {}
                        }
                        self.settle(
                            at,
                            Outcome::Refused(
                                "The message could not be saved and was not sent.".into(),
                            ),
                        );
                    }
                }
            }
            Completion::Answered { message_id, result } => {
                // What became of it can be known before the answer, which then says nothing new.
                let Some(at) = self.steered_at(&message_id) else {
                    return;
                };
                match result {
                    SteerResult::Waiting => self.steering_waits(at),
                    SteerResult::Accepted => {
                        let turn_id = self.steered[at].turn_id.clone();
                        self.settle(at, Outcome::Read(turn_id));
                    }
                    SteerResult::Rejected { message } => {
                        let why = self.error_text(&message, false);
                        self.settle(at, Outcome::Refused(why));
                    }
                    SteerResult::Unconfirmed { message } => {
                        let why = self.error_text(&message, false);
                        self.settle(at, Outcome::Unsure(why));
                    }
                }
            }
        }
        self.after_steering();
    }

    /// The driver says what became of a message the agent had (rule 11 of the driver contract).
    pub(super) fn steering_fate(&mut self, message_id: &str, fate: SteerFate) {
        let Some(at) = self.steered_at(message_id) else {
            tracing::warn!(chat_id = %self.chat_id, message_id, ?fate, "what became of a message that is not on its way was ignored");
            return;
        };
        let outcome = match fate {
            SteerFate::Read { turn_id } => Outcome::Read(turn_id),
            SteerFate::Opens { turn_id } => Outcome::Opens(turn_id),
            SteerFate::Unread => Outcome::Unread,
            SteerFate::Unknown => Outcome::Unsure(self.unsaid()),
        };
        self.settle(at, outcome);
        self.after_steering();
    }

    fn unsaid(&self) -> String {
        format!(
            "{} did not say whether it read this message.",
            self.agent_label()
        )
    }

    /// The agent rests. What it still has against rule 11 of the driver contract is not waited for,
    /// so that the queue goes on.
    pub(super) fn steering_overdue(&mut self) {
        while let Some(at) = self.steered.iter().position(|message| {
            message.stage == Stage::Waiting
                && self
                    .turn
                    .as_ref()
                    .is_none_or(|turn| turn.id != message.turn_id)
        }) {
            tracing::warn!(chat_id = %self.chat_id, message_id = %self.steered[at].message_id, "an agent at rest never said what became of a message");
            self.settle(at, Outcome::Unsure(self.unsaid()));
        }
    }

    /// The agent's process is gone. What was still on its way was never sent, or nobody can say.
    pub(super) fn steering_ended(&mut self) {
        while let Some(message) = self.steered.first() {
            let outcome = match message.stage {
                Stage::Saving | Stage::Saved => {
                    Outcome::Refused("The agent stopped before this message was sent.".into())
                }
                Stage::Sent | Stage::Waiting => Outcome::Unsure(
                    "The agent stopped before it said whether it read this message.".into(),
                ),
            };
            self.settle(0, outcome);
        }
    }

    /// The queue is held: so is what may come back to it. Whether that changed anything.
    pub(super) fn hold_steered(&mut self) -> bool {
        let mut changed = false;
        for message in &mut self.steered {
            changed |= !std::mem::replace(&mut message.row.held, true);
        }
        changed
    }

    pub(super) fn release_steered(&mut self) {
        for message in &mut self.steered {
            message.row.held = false;
        }
    }

    /// Goes on with what waited for a message on its way.
    fn after_steering(&mut self) {
        self.steer_next();
        if !self.steering_pending() {
            self.release_if_idle();
            self.dispatch_next();
        }
    }

    /// Sends the next stored message. One waits for the answer to the one before it, so they
    /// arrive in the order they were written.
    fn steer_next(&mut self) {
        while let Some(at) = self
            .steered
            .iter()
            .position(|message| message.stage != Stage::Waiting)
        {
            let message = &self.steered[at];
            if message.stage != Stage::Saved {
                return;
            }
            // Nobody waits for the answer any more, and the words are still with their sender.
            let given_up = !message.kept
                && matches!(&message.reply, Some(Reply::Steer(reply)) if reply.is_closed());
            if given_up || !self.steering_allowed(&message.turn_id) {
                self.settle(
                    at,
                    Outcome::Refused("The turn ended or was stopped before this was sent.".into()),
                );
                continue;
            }
            let (reply, answer) = oneshot::channel();
            let message_id = message.message_id.clone();
            let command = DriverCommand::Steer {
                turn_id: message.turn_id.clone(),
                message_id: message_id.clone(),
                parts: message.row.parts.clone(),
                reply,
            };
            self.steered[at].stage = Stage::Sent;
            self.send_command(command);
            self.in_flight.push(
                async move {
                    let result = match tokio::time::timeout(ANSWER_TIMEOUT, answer).await {
                        Ok(Ok(result)) => result,
                        _ => SteerResult::Unconfirmed {
                            message: "The agent did not confirm that it has this message.".into(),
                        },
                    };
                    Done::Steering(Box::new(Completion::Answered { message_id, result }))
                }
                .boxed(),
            );
            return;
        }
    }

    /// The agent has the message and reads it at its next step. Its sender is done with it: from
    /// here on Ghost keeps it, and a crash brings it back into the queue, held.
    fn steering_waits(&mut self, at: usize) {
        let first = self.queue.first().map(|row| row.created_at);
        let message = &mut self.steered[at];
        message.stage = Stage::Waiting;
        let stored = std::mem::replace(&mut message.kept, true);
        if let Some(first) = first.filter(|_| !stored) {
            // It goes before everything that waits.
            message.row.created_at = message.row.created_at.min(first.saturating_sub(1));
        }
        let (message_id, turn_id) = (message.message_id.clone(), message.turn_id.clone());
        let (row, reply) = (message.row.clone(), message.reply.take());
        if !stored {
            self.queue_op(Op::QueuePut(row));
        }
        self.push(
            GhostEvent::SteeringStatus {
                sender: None,
                message_id: message_id.clone(),
                state: SteeringState::Pending,
                detail: None,
                step: Some(SteeringStep::Waiting),
            },
            Some(&turn_id),
        );
        self.answer(reply, message_id, SteeringState::Accepted, None);
    }

    /// What became of a message is known: its bubble says so, it stands where it belongs, and its
    /// sender hears it.
    fn settle(&mut self, at: usize, outcome: Outcome) {
        let agent = self.agent_label();
        let mut message = self.steered.remove(at);
        let reply = message.reply.take();
        let message_id = message.message_id.clone();
        // A turn opens after the one before it ended. A driver that says so earlier means that one.
        let outcome = match (outcome, &self.turn) {
            (Outcome::Opens(turn_id), Some(open)) => {
                tracing::warn!(chat_id = %self.chat_id, turn_id, open = %open.id, "a turn opened for a message while another was open; it counts as read there");
                Outcome::Read(open.id.clone())
            }
            (outcome, _) => outcome,
        };
        let (state, detail) = match outcome {
            Outcome::Read(turn_id) if turn_id == message.turn_id => {
                self.prompt_accepted.remove(&message.row.id);
                self.sent_on(&message.row.id);
                let taken = Some(message.row.id.clone());
                self.conclude(&message, SteeringState::Accepted, None, None, taken);
                (SteeringState::Accepted, None)
            }
            Outcome::Read(turn_id) => {
                self.prompt_accepted.remove(&message.row.id);
                self.sent_on(&message.row.id);
                let detail = format!("{agent} read this in the turn after this one.");
                self.moved(&message, detail);
                self.show_read(message, &turn_id);
                (SteeringState::Accepted, None)
            }
            Outcome::Opens(turn_id) => {
                self.sent_on(&message.row.id);
                let detail = format!("{agent} answers this in a turn of its own.");
                self.moved(&message, detail);
                self.open_steered(message, &turn_id);
                (SteeringState::Accepted, None)
            }
            Outcome::Unread => {
                let detail = format!("{agent} did not read this. It is in the queue.");
                self.moved(&message, detail);
                self.come_back(message);
                (SteeringState::Accepted, None)
            }
            Outcome::Refused(why) => {
                if message.kept {
                    self.moved(&message, format!("{why} It is in the queue."));
                    self.come_back(message);
                } else {
                    self.prompt_accepted.remove(&message.row.id);
                    let detail = Some(why.clone());
                    self.conclude(&message, SteeringState::Rejected, detail, None, None);
                }
                (SteeringState::Rejected, Some(why))
            }
            Outcome::Unsure(why) => {
                let detail = if message.kept {
                    format!("{why} It waits in the queue and is not sent again by itself.")
                } else {
                    why.clone()
                };
                let state = SteeringState::Unconfirmed;
                self.conclude(&message, state, Some(detail), None, None);
                if message.kept {
                    message.row.held = true;
                    self.unsure.push(message.row.id.clone());
                    self.come_back(message);
                } else {
                    self.prompt_accepted.remove(&message.row.id);
                }
                (state, Some(why))
            }
        };
        self.answer(reply, message_id, state, detail);
    }

    /// Tells the sender what became of the message. `Accepted` leaves nothing for them to do: the
    /// agent has it, or it goes next.
    fn answer(
        &self,
        reply: Option<Reply>,
        message_id: String,
        state: SteeringState,
        detail: Option<String>,
    ) {
        match reply {
            None => {}
            Some(Reply::Steer(reply)) => {
                let _ = reply.send(Ok(SteeringAck {
                    message_id,
                    state,
                    detail,
                }));
            }
            Some(Reply::Queue(reply)) => {
                let agent = self.agent_label();
                let why = detail.unwrap_or_default();
                // With no turn left to wait for it goes next, as they asked.
                let waits = self
                    .turn
                    .as_ref()
                    .is_some_and(|turn| !turn.interrupt_requested);
                let _ = reply.send(match state {
                    SteeringState::Rejected if waits => Err(SessionError::OptionInvalid(format!(
                        "{agent} did not take this message into its turn, so it is first in the queue. {why}"
                    ))),
                    SteeringState::Unconfirmed => Err(SessionError::OptionInvalid(format!(
                        "{why} It is held in the queue, so it is not sent twice: send it again, or remove it."
                    ))),
                    _ => Ok(self.queued_prompts()),
                });
            }
        }
    }

    /// Writes for good what became of a message, in the store and under its bubble. `taken` is the
    /// queued row that goes with it.
    fn conclude(
        &mut self,
        message: &Steered,
        state: SteeringState,
        detail: Option<String>,
        step: Option<SteeringStep>,
        taken: Option<String>,
    ) {
        self.finish_steering(message.message_id.clone(), state, detail.clone(), taken);
        self.push(
            GhostEvent::SteeringStatus {
                sender: None,
                message_id: message.message_id.clone(),
                state,
                detail,
                step,
            },
            Some(&message.turn_id),
        );
        self.flush();
        self.seal(&message.turn_id);
    }

    /// The turn did not take the message, which stands somewhere else now.
    fn moved(&mut self, message: &Steered, detail: String) {
        self.conclude(
            message,
            SteeringState::Rejected,
            Some(detail),
            Some(SteeringStep::Moved),
            None,
        );
    }

    fn finish_steering(
        &mut self,
        message_id: String,
        state: SteeringState,
        detail: Option<String>,
        taken: Option<String>,
    ) {
        self.queue_op(Op::Steering(Command::Finish {
            chat_id: self.chat_id.clone(),
            message_id,
            state,
            detail,
            taken,
        }));
    }

    /// A turn that ended is sealed once nothing sent into it is on its way.
    fn seal(&mut self, turn_id: &str) {
        if self.turn.as_ref().is_some_and(|turn| turn.id == turn_id) || self.steering_into(turn_id)
        {
            return;
        }
        self.queue_op(Op::CompactTurn {
            chat_id: self.chat_id.clone(),
            turn_id: turn_id.to_owned(),
        });
    }

    /// Shows a message in the turn that read it, which another message opened.
    fn show_read(&mut self, message: Steered, turn_id: &str) {
        let Steered { row, .. } = message;
        let message_id = row.origin.message_id(&new_id());
        let seq = self.batcher.next_seq();
        self.push(
            GhostEvent::SteeringStatus {
                sender: None,
                message_id: message_id.clone(),
                state: SteeringState::Accepted,
                detail: None,
                step: None,
            },
            Some(turn_id),
        );
        self.push(
            GhostEvent::UserMessageDelta {
                message_id: message_id.clone(),
                text: row.text,
            },
            Some(turn_id),
        );
        self.flush();
        self.queue_op(Op::Steering(Command::Begin {
            chat_id: self.chat_id.clone(),
            turn_id: turn_id.to_owned(),
            message_id: message_id.clone(),
            seq,
            parts: row.parts,
        }));
        self.finish_steering(message_id, SteeringState::Accepted, None, Some(row.id));
    }

    /// The agent answers the message in a turn of its own, which has no checkpoint: the agent is at
    /// work in the folder already.
    fn open_steered(&mut self, message: Steered, turn_id: &str) {
        let Steered { row, behind, .. } = message;
        let after_limit = self
            .limit_held
            .last()
            .is_some_and(|held| behind.contains(held));
        let mut timing = PromptTiming::new(self.prompt_accepted.get(&row.id).copied());
        timing.driver_enqueued = Some(Instant::now());
        let prompt = Prompt {
            sender: row.sender,
            speed: row.speed,
            id: row.id,
            parts: row.parts,
            text: row.text,
            created_at: row.created_at,
            origin: row.origin,
        };
        self.open_turn(&prompt, turn_id, None, None, None, timing);
        if let Some(turn) = &mut self.turn {
            turn.after_limit = after_limit;
        }
    }

    /// Puts a message into the queue: before everything that waits, behind what was written before
    /// it and came back too.
    fn come_back(&mut self, message: Steered) {
        let Steered { row, behind, .. } = message;
        let at = self
            .queue
            .iter()
            .rposition(|waiting| behind.contains(&waiting.id))
            .map_or(0, |last| last + 1);
        let (id, held, origin) = (row.id.clone(), row.held, ghost_origin(row.origin));
        let preview = cap_chars(row.text.clone(), PREVIEW_CHARS);
        let sender = row.sender.clone();
        self.queue.insert(at, row);
        self.save_order(Some(&id));
        let place = self
            .queued_prompts()
            .iter()
            .position(|waiting| waiting.prompt_id == id);
        self.push(
            GhostEvent::PromptLifecycle {
                sender,
                prompt_id: id,
                state: PromptState::Queued,
                preview: Some(preview),
                held: Some(held),
                origin,
                place: place.and_then(|place| u32::try_from(place).ok()),
            },
            None,
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn steering_reserves_sequence_space_for_split_text_and_final_outcome() {
        assert!(!sequence_room(SEQ_LIMIT, 1));
        assert!(!sequence_room(u32::MAX, 1));
        assert!(!sequence_room(SEQ_LIMIT - 16, 1));
        let text = "\u{0}".repeat(20_000);
        let mut batcher = FrameBatcher::new("chat").starting_at(SEQ_LIMIT - 20_016);
        batcher.push_tagged(
            GhostEvent::UserMessageDelta {
                message_id: "steer".into(),
                text: text.clone(),
            },
            None,
        );
        let frames = batcher.flush_tagged();
        assert!(frames.len() > 1, "escaped text must split");
        assert!(sequence_room(SEQ_LIMIT - 20_016, text.len()));
        assert!(
            batcher.next_seq() + 3 < SEQ_LIMIT,
            "every outcome still fits"
        );
    }
}
