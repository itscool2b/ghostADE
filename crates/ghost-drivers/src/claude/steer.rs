//! Messages the person sends into Claude Code's running turn, and what becomes of each.
//!
//! Claude Code takes a `user` line at any time. One that comes while a turn runs waits in its own
//! queue until the command that runs now is done, and the model reads it with that command's
//! result: nothing is stopped, neither the turn nor what the agent left running in the background.
//!
//! What it says of the line is the proof of everything told here. `command_lifecycle` names the
//! message by our `uuid`: `queued` when Claude Code has it (a millisecond after it was written),
//! `started` when a turn reads it, and `cancelled`, `discarded` or `refused` when none will. A
//! turn's result lists every message the turn read (`user_message_uuids`).
//!
//! A turn can end before it read the message. Claude Code then opens a turn of its own for it, at
//! once and without reporting itself idle in between, and reads whatever else waits in the same
//! turn. That turn has the first message's `uuid` as its id, as a prompt's turn has the prompt's,
//! so a file checkpoint is found by it too. A Stop asks for unread messages back first
//! (`cancel_async_message`), or they would run right after it.

use super::{Purpose, Session, error};
use crate::driver::{DriverEvent, SteerFate, SteerResult};
use ghost_protocol::{ErrorKind, PromptPart, StopReason};
use serde_json::{Value, json};
use std::time::Duration;
use tokio::{sync::oneshot, time::Instant};

/// How long Claude Code has to say that it has a message.
const NAMED_WITHIN: Duration = Duration::from_secs(5);
/// How long Claude Code has to open a turn for a message the last one did not read, to give one
/// back, and to say that it reads one it would not give back. It does each at once.
const TOLD_WITHIN: Duration = Duration::from_secs(3);

/// The messages of a session's running turn.
#[derive(Default)]
pub(super) struct Steering {
    /// Sent into a turn and read by none so far, oldest first.
    unread: Vec<Steer>,
    /// The `uuid`s the open turn read besides its prompt's.
    joined: Vec<String>,
    /// How far Claude Code is with the open turn's prompt.
    prompt: Prompt,
    /// This Claude Code says what becomes of a message: it did for one.
    names: bool,
    /// A result that came while the prompt still waited ([`Session::ends_turn`]).
    skipped: Option<Value>,
    /// The person's Stop went out, and Claude Code has not come to rest since.
    interrupted: bool,
}

#[derive(Clone, Copy, Default, PartialEq, Eq)]
enum Prompt {
    /// Written, and not named yet by a Claude Code that names messages.
    Written,
    /// In Claude Code's queue: it still answers something of its own, such as the report of an
    /// agent in the background.
    Queued,
    /// Being answered, as far as anything was said about it.
    #[default]
    Begun,
}

/// A message that went to Claude Code for a running turn and that no turn has read yet.
struct Steer {
    /// Its `uuid` on the wire.
    uuid: String,
    message_id: String,
    /// The turn it was sent into.
    turn_id: String,
    /// Answered once Claude Code says that it has the message.
    reply: Option<oneshot::Sender<SteerResult>>,
    stage: Stage,
}

#[derive(Clone, Copy)]
enum Stage {
    /// Written. Claude Code names it by then.
    Written(Instant),
    /// In Claude Code's queue, for the running turn to read.
    Queued,
    /// That turn ended without reading it. Claude Code opens one for it by then.
    Owed(Instant),
    /// Asked back.
    Asked,
    /// Claude Code would not give it back, so a turn reads it. It says so by then.
    Taken(Instant),
}

impl Steering {
    /// Every message sent into a turn is accounted for.
    pub(super) fn is_settled(&self) -> bool {
        self.unread.is_empty()
    }

    /// When Claude Code is due to say something about one.
    pub(super) fn due(&self) -> Option<Instant> {
        self.unread
            .iter()
            .filter_map(|steer| match steer.stage {
                Stage::Written(due) | Stage::Owed(due) | Stage::Taken(due) => Some(due),
                Stage::Queued | Stage::Asked => None,
            })
            .min()
    }

    fn find(&self, uuid: &str) -> Option<usize> {
        self.unread.iter().position(|steer| steer.uuid == uuid)
    }
}

/// The id a message has on the wire, where Claude Code takes only a UUID: the one its own id ends
/// in (`PromptOrigin::message_id` puts who sent it before that).
fn wire_id(message_id: &str) -> &str {
    message_id.rsplit('.').next().unwrap_or(message_id)
}

/// The messages a result says its turn read, oldest first.
fn named(result: &Value) -> impl Iterator<Item = &str> {
    result["user_message_uuids"]
        .as_array()
        .into_iter()
        .flatten()
        .chain(Some(&result["user_message_uuid"]))
        .filter_map(Value::as_str)
}

impl Session {
    /// Writes a message for the running turn. It counts as taken when Claude Code names it, and
    /// is answered then ([`Self::lifecycle`]).
    pub(super) fn steer(
        &mut self,
        turn_id: String,
        message_id: String,
        parts: &[PromptPart],
        reply: oneshot::Sender<SteerResult>,
    ) {
        if reply.is_closed() {
            return;
        }
        let running = self.ready
            && !self.stopping
            && self.failure.is_none()
            && !self.steering.interrupted
            && self.turn.as_deref() == Some(turn_id.as_str());
        let content = if !running {
            Err("The selected turn is no longer running or has not started yet.".into())
        } else if self.configuring() {
            Err("Claude Code is changing a setting. Send the message again in a moment.".into())
        } else {
            crate::attachments::claude(parts, self.setup.attachment_dir.as_deref())
        };
        let content = match content {
            Ok(content) => content,
            Err(message) => {
                let _ = reply.send(SteerResult::Rejected { message });
                return;
            }
        };
        let uuid = wire_id(&message_id).to_owned();
        self.user(&uuid, content);
        if let Some(failure) = &self.failure {
            let _ = reply.send(SteerResult::Rejected {
                message: failure.message.clone(),
            });
            return;
        }
        self.steering.unread.push(Steer {
            uuid,
            message_id,
            turn_id,
            reply: Some(reply),
            stage: Stage::Written(Instant::now() + NAMED_WITHIN),
        });
    }

    /// A prompt's turn opens.
    pub(super) fn open_prompt(&mut self, turn_id: &str) {
        self.open_turn(turn_id);
        self.steering.interrupted = false;
        if self.steering.names {
            self.steering.prompt = Prompt::Written;
        }
    }

    fn open_turn(&mut self, turn_id: &str) {
        self.translator.begin_turn();
        self.idle = false;
        self.turn = Some(turn_id.into());
        self.steering.joined.clear();
        self.steering.prompt = Prompt::Begun;
        self.steering.skipped = None;
        self.outbox.push_back(DriverEvent::RunState { idle: false });
    }

    /// What Claude Code says of a message it was given.
    pub(super) fn lifecycle(&mut self, uuid: &str, state: &str) {
        self.steering.names = true;
        let unread = matches!(state, "cancelled" | "discarded" | "refused");
        if self.turn.as_deref() == Some(uuid) {
            let was = self.steering.prompt;
            self.steering.prompt = if state == "queued" {
                Prompt::Queued
            } else {
                Prompt::Begun
            };
            if unread && was != Prompt::Begun {
                self.end_unread(state == "cancelled");
            }
            return;
        }
        let Some(at) = self.steering.find(uuid) else {
            return;
        };
        match state {
            "queued" => self.taken(at),
            "started" => self.read(at),
            // Not seen without `started`: whichever turn read it, it is done.
            "completed" => {
                let turn_id = self.turn.clone();
                let turn_id = turn_id.unwrap_or_else(|| self.steering.unread[at].turn_id.clone());
                self.settle(at, SteerFate::Read { turn_id });
            }
            _ if unread => self.settle(at, SteerFate::Unread),
            _ => {}
        }
    }

    /// Claude Code has the message.
    fn taken(&mut self, at: usize) {
        let steer = &mut self.steering.unread[at];
        if matches!(steer.stage, Stage::Written(_)) {
            steer.stage = Stage::Queued;
        }
        if let Some(reply) = steer.reply.take() {
            let _ = reply.send(SteerResult::Waiting);
        }
    }

    /// A turn reads the message: the open one, or one that opens for it.
    fn read(&mut self, at: usize) {
        let uuid = self.steering.unread[at].uuid.clone();
        if let Some(turn_id) = self.turn.clone() {
            self.steering.joined.push(uuid);
            self.settle(at, SteerFate::Read { turn_id });
            return;
        }
        self.idle = false;
        self.settle(
            at,
            SteerFate::Opens {
                turn_id: uuid.clone(),
            },
        );
        self.open_turn(&uuid);
        // The others wait for this turn now.
        for steer in &mut self.steering.unread {
            if matches!(steer.stage, Stage::Owed(_)) {
                steer.stage = Stage::Queued;
            }
        }
        // The Stop came too late to have the message back, so it stops the turn that reads it.
        if self.steering.interrupted {
            self.request(json!({"subtype":"interrupt"}), Purpose::Interrupt);
        }
    }

    fn settle(&mut self, at: usize, fate: SteerFate) {
        let steer = self.steering.unread.remove(at);
        // One that was not answered yet hears the end of it at once.
        let answer = steer.reply.map(|reply| {
            let answer = match &fate {
                SteerFate::Read { turn_id } if *turn_id == steer.turn_id => SteerResult::Accepted,
                SteerFate::Read { .. } | SteerFate::Opens { .. } => SteerResult::Waiting,
                SteerFate::Unread => SteerResult::Rejected {
                    message: "Claude Code gave the message back before the turn read it.".into(),
                },
                SteerFate::Unknown => SteerResult::Unconfirmed {
                    message:
                        "Claude Code did not say whether it has the message. It was not sent again."
                            .into(),
                },
            };
            let _ = reply.send(answer.clone());
            answer
        });
        if answer.is_none_or(|answer| answer == SteerResult::Waiting) {
            self.outbox.push_back(DriverEvent::Steered {
                message_id: steer.message_id,
                fate,
            });
        }
        if self.at_rest() {
            self.outbox.push_back(DriverEvent::RunState { idle: true });
        }
    }

    /// Claude Code is idle and every message is accounted for.
    pub(super) fn at_rest(&self) -> bool {
        self.idle && self.steering.is_settled()
    }

    /// Whether this result ends the open turn. It lists the messages its turn read. One that lists
    /// none ends whatever is open, unless the open turn's prompt still waits: then it ends work of
    /// Claude Code's own.
    pub(super) fn ends_turn(&mut self, result: &Value) -> bool {
        let mut named = named(result).peekable();
        if named.peek().is_some() {
            return named.any(|id| {
                self.turn.as_deref() == Some(id)
                    || self.steering.joined.iter().any(|joined| joined == id)
            });
        }
        let own = self.turn.is_some() && self.steering.prompt != Prompt::Begun;
        if own {
            self.steering.skipped = Some(result.clone());
        }
        !own
    }

    /// The open turn's result lists what the turn read, also where `started` was not seen.
    pub(super) fn read_by(&mut self, result: &Value) {
        for id in named(result) {
            if let Some(at) = self.steering.find(id) {
                self.read(at);
            }
        }
    }

    /// The turn is over. What it did not read is owed: Claude Code goes on with it by itself.
    pub(super) fn turn_over(&mut self) {
        self.steering.joined.clear();
        self.steering.prompt = Prompt::Begun;
        self.steering.skipped = None;
        let due = Instant::now() + TOLD_WITHIN;
        for steer in &mut self.steering.unread {
            if matches!(steer.stage, Stage::Written(_) | Stage::Queued) {
                steer.stage = Stage::Owed(due);
            }
        }
    }

    /// Claude Code came to rest. A prompt it had in its queue does not wait there any more: a turn
    /// whose end was missed is over with the result that came meanwhile.
    pub(super) fn rested(&mut self) {
        self.steering.interrupted = false;
        if self.turn.is_some() && self.steering.prompt == Prompt::Queued {
            match self.steering.skipped.take() {
                Some(result) => {
                    self.steering.prompt = Prompt::Begun;
                    self.event(result);
                }
                None => self.end_unread(false),
            }
        }
    }

    /// The open turn's prompt never began and will not: no result comes for it.
    fn end_unread(&mut self, cancelled: bool) {
        for event in self.translator.close_open() {
            self.outbox.push_back(DriverEvent::Event {
                turn: self.turn.clone(),
                event,
            });
        }
        self.withdraw_turn();
        if let Some(turn_id) = self.turn.take() {
            self.outbox.push_back(DriverEvent::TurnEnded {
                turn_id,
                stop_reason: if cancelled {
                    StopReason::Cancelled
                } else {
                    StopReason::Error
                },
                usage: None,
                error: (!cancelled).then(|| {
                    error(
                        ErrorKind::AgentError,
                        "Claude Code did not take this message.",
                    )
                }),
            });
        }
        self.turn_over();
    }

    /// The person stops the turn. Claude Code would go on with every message no turn has read, so
    /// those are asked back first.
    pub(super) fn ask_back(&mut self) {
        self.steering.interrupted = true;
        if self.steering.prompt != Prompt::Begun
            && let Some(uuid) = self.turn.clone()
        {
            self.ask(uuid);
        }
        for at in 0..self.steering.unread.len() {
            let steer = &mut self.steering.unread[at];
            if !matches!(steer.stage, Stage::Asked | Stage::Taken(_)) {
                steer.stage = Stage::Asked;
                let uuid = steer.uuid.clone();
                self.ask(uuid);
            }
        }
    }

    fn ask(&mut self, uuid: String) {
        self.request_until(
            json!({"subtype":"cancel_async_message","message_uuid":uuid}),
            Purpose::AskBack { uuid },
            Instant::now() + TOLD_WITHIN,
        );
    }

    /// The answer to that: whether Claude Code gave the message back, when it said.
    pub(super) fn asked_back(&mut self, uuid: &str, given: Option<bool>) {
        if self.turn.as_deref() == Some(uuid) {
            if self.steering.prompt != Prompt::Begun && given == Some(true) {
                self.end_unread(true);
            }
            return;
        }
        // Mostly settled already: `cancelled` comes before this answer.
        let Some(at) = self.steering.find(uuid) else {
            return;
        };
        match given {
            Some(true) => self.settle(at, SteerFate::Unread),
            Some(false) => {
                self.steering.unread[at].stage = Stage::Taken(Instant::now() + TOLD_WITHIN);
            }
            None => self.settle(at, SteerFate::Unknown),
        }
    }

    /// What Claude Code was silent about for too long.
    pub(super) fn expire_steering(&mut self, now: Instant) {
        for at in (0..self.steering.unread.len()).rev() {
            let steer = &mut self.steering.unread[at];
            match steer.stage {
                // That it was written is all there is then, and has to do as the proof.
                Stage::Written(due) if now >= due => {
                    tracing::warn!("Claude Code did not say that it has a message; it was written");
                    self.taken(at);
                }
                Stage::Owed(due) if now >= due => {
                    steer.stage = Stage::Asked;
                    let uuid = steer.uuid.clone();
                    self.ask(uuid);
                }
                Stage::Taken(due) if now >= due => self.settle(at, SteerFate::Unknown),
                _ => {}
            }
        }
    }
}
