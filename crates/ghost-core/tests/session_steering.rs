//! Messages into a running turn, from the message box and with Send now, through the session manager
//! with scripted drivers on paused time: read there, refused, given back, answered in a turn of
//! their own, or on their way as the turn is stopped or the agent dies. Whatever happens, nothing
//! is stopped for a message, and it stands in one place: with the agent, or in the queue.

mod support;

use std::io::Cursor;
use std::sync::Arc;
use std::time::Duration;

use ghost_drivers::driver::{
    DriverError, DriverEvent, DriverExit, LoggedCommand, ResumeOutcome, SteerFate, SteerResult,
};
use ghost_drivers::testing::{CommandMatch, ScriptHandle, ScriptedDriver, Step};
use ghost_protocol::composer::{ComposerInput, SteeringAck, SteeringState, SteeringStep};
use ghost_protocol::{
    Capabilities, ErrorKind, GhostEvent, HoldCause, PromptOrigin, PromptPart, PromptState,
    QueueWait, SessionStatus, StopReason,
};
use support::*;

use helpers::*;

/// What these tests share; test code, so failing loudly with `expect` is right here.
#[cfg(test)]
mod helpers {
    use super::*;

    /// The continuation Ghost sends for what a usage limit stopped.
    pub const CONTINUATION: &str = "Your usage limit stopped the last turn";

    /// An agent as Claude Code is: it takes messages into a running turn, can be interrupted, and
    /// says when it rests.
    pub fn steerable(resumed: ResumeOutcome) -> (ScriptedDriver, ScriptHandle) {
        let mut info = ready_info("n1");
        info.resumed = resumed;
        info.capabilities = Capabilities {
            steer: true,
            interrupt: true,
            images: true,
            ..Capabilities::default()
        };
        ScriptedDriver::new(vec![
            Step::Emit(DriverEvent::RunState { idle: true }),
            Step::Emit(DriverEvent::Ready(info)),
        ])
    }

    /// A chat with such an agent and a view that records what it receives.
    pub struct Chat {
        pub h: Harness,
        pub agent: ScriptHandle,
        pub id: String,
        pub sink: Arc<Sink>,
    }

    impl Chat {
        pub async fn new() -> Chat {
            let (driver, agent) = steerable(ResumeOutcome::New);
            let h = Harness::new(vec![driver]);
            let id = h.chat().await.id;
            h.status(&id, SessionStatus::Ready).await;
            let sink = Sink::new("main");
            h.manager.attach(&id, sink.clone()).await.expect("attach");
            Chat { h, agent, id, sink }
        }

        /// The turn `text` opens.
        pub async fn turn(&self, text: &str) -> String {
            self.send(text).await;
            prompt_turn(&self.agent).await
        }

        /// Sends `text` as a prompt, which waits behind a running turn. Its id.
        pub async fn send(&self, text: &str) -> String {
            let sent = self.h.manager.send(&self.id, text.into()).await;
            sent.expect("send").prompt_id
        }

        /// Sends `text` into `turn`, and what the agent answers.
        pub async fn steer(&self, turn: &str, text: &str, answer: SteerResult) -> SteeringAck {
            self.agent.set_steer_reply(answer);
            let input = ComposerInput {
                text: text.into(),
                ..ComposerInput::default()
            };
            self.h
                .manager
                .composer_steer(&self.id, turn.into(), input)
                .await
                .expect("steer")
        }

        /// Send now for a queued prompt, and what the agent answers.
        pub async fn send_now(&self, prompt: &str, answer: SteerResult) -> Result<(), String> {
            self.agent.set_steer_reply(answer);
            let sent = self.h.manager.send_now(&self.id, prompt).await;
            sent.map(|_| ()).map_err(|error| error.to_string())
        }

        /// The agent says what became of a message it had.
        pub fn fate(&self, message: &SteeringAck, fate: SteerFate) {
            self.agent.emit(DriverEvent::Steered {
                message_id: message.message_id.clone(),
                fate,
            });
        }

        pub fn end(&self, turn: &str, reason: StopReason) {
            self.agent.emit(ended(turn, reason));
        }

        pub fn fail(&self, turn: &str, kind: ErrorKind) {
            self.agent.emit(DriverEvent::TurnEnded {
                turn_id: turn.into(),
                stop_reason: StopReason::Error,
                usage: None,
                error: Some(DriverError {
                    kind,
                    message: "It went wrong.".into(),
                    detail: None,
                }),
            });
        }

        pub fn rest(&self) {
            self.agent.emit(DriverEvent::RunState { idle: true });
        }

        /// The queue as the person sees it: the words, and whether they are held.
        pub async fn queue(&self) -> Vec<(String, bool)> {
            queue(&self.h, &self.id).await
        }

        pub async fn wait(&self) -> Option<QueueWait> {
            wait_now(&self.h, &self.id).await
        }

        /// Waits until the live view shows a message in this state.
        pub async fn shows(&self, wanted: SteeringState, moved: bool) {
            let step = moved.then_some(SteeringStep::Moved);
            self.sink
                .wait_for(&format!("a message {wanted:?}, moved: {moved}"), |event| {
                    matches!(event, GhostEvent::SteeringStatus { state, step: at, .. }
                        if *state == wanted && *at == step)
                })
                .await;
        }

        /// The words that were sent into a turn, in the order the agent got them.
        pub fn steered(&self) -> Vec<String> {
            let sent = self.agent.commands().into_iter();
            sent.filter_map(|command| match command {
                LoggedCommand::Steer { parts, .. } => match parts.as_slice() {
                    [PromptPart::Text { text }] => Some(text.clone()),
                    other => panic!("one text part, got {other:?}"),
                },
                _ => None,
            })
            .collect()
        }

        /// How many messages went into a turn, and how often the agent was interrupted.
        pub fn steers(&self) -> usize {
            self.count(|command| matches!(command, LoggedCommand::Steer { .. }))
        }

        pub fn interrupts(&self) -> usize {
            self.count(|command| matches!(command, LoggedCommand::Interrupt))
        }

        fn count(&self, which: impl Fn(&LoggedCommand) -> bool) -> usize {
            self.agent.commands().iter().filter(|c| which(c)).count()
        }
    }

    pub async fn queue(h: &Harness, chat: &str) -> Vec<(String, bool)> {
        let rows = h.queue(chat).await.into_iter();
        rows.map(|row| (row.preview, row.held)).collect()
    }

    /// A message as the transcript shows it. `sent` is `None` for a turn's own prompt.
    #[derive(Debug, Clone, PartialEq)]
    pub struct Said {
        pub turn: String,
        pub text: String,
        pub sent: Option<(SteeringState, Option<SteeringStep>)>,
        pub detail: Option<String>,
    }

    /// Every message in the stored transcript, in order.
    pub async fn transcript(h: &Harness, chat: &str) -> Vec<Said> {
        let mut ids: Vec<String> = Vec::new();
        let mut said: Vec<Said> = Vec::new();
        for item in h.history(chat).await {
            let turn = item.turn_id.unwrap_or_default();
            let (id, text, status) = match item.event {
                GhostEvent::UserMessageDelta { message_id, text } => (message_id, text, None),
                GhostEvent::SteeringStatus {
                    message_id,
                    state,
                    detail,
                    step,
                    ..
                } => (message_id, String::new(), Some((state, step, detail))),
                _ => continue,
            };
            let at = ids
                .iter()
                .position(|known| *known == id)
                .unwrap_or_else(|| {
                    ids.push(id);
                    said.push(Said {
                        turn,
                        text: String::new(),
                        sent: None,
                        detail: None,
                    });
                    said.len() - 1
                });
            said[at].text.push_str(&text);
            if let Some((state, step, detail)) = status {
                said[at].sent = Some((state, step));
                said[at].detail = detail;
            }
        }
        said
    }

    /// The words that stand with the agent, each with its turn. What moved on, and what the turn
    /// refused, does not.
    pub async fn read(h: &Harness, chat: &str) -> Vec<(String, String)> {
        let said = transcript(h, chat).await.into_iter();
        said.filter(|said| !matches!(said.sent, Some((SteeringState::Rejected, _))))
            .map(|said| (said.turn, said.text))
            .collect()
    }

    /// The same as `pairs`, owned.
    pub fn at<const N: usize>(pairs: [(&str, &str); N]) -> Vec<(String, String)> {
        pairs.map(|(a, b)| (a.to_owned(), b.to_owned())).into()
    }

    pub fn waiting<const N: usize>(rows: [(&str, bool); N]) -> Vec<(String, bool)> {
        rows.map(|(text, held)| (text.to_owned(), held)).into()
    }

    pub fn picture() -> Vec<u8> {
        let mut png = Cursor::new(Vec::new());
        image::DynamicImage::new_rgb8(4, 4)
            .write_to(&mut png, image::ImageFormat::Png)
            .expect("a picture");
        png.into_inner()
    }

    /// Long enough for anything Ghost would do by itself.
    pub async fn a_while() {
        tokio::time::sleep(Duration::from_secs(120)).await;
    }
}

/// Send now puts the message into the running turn, with its picture. Nothing is stopped, what
/// else waits keeps its place, and the message is gone from the queue for good.
#[tokio::test(start_paused = true)]
async fn send_now_goes_into_the_running_turn_with_its_files_and_stops_nothing() {
    let c = Chat::new().await;
    let turn = c.turn("first").await;
    c.send("later").await;
    let pasted = c.h.manager.composer_paste(&c.id, picture(), None).await;
    let input = ComposerInput {
        text: "look at this".into(),
        attachments: vec![pasted.expect("the picture").id],
        ..ComposerInput::default()
    };
    let sent = c.h.manager.composer_send(&c.id, input).await.expect("send");
    let words = c.queue().await[1].0.clone();

    c.send_now(&sent.prompt_id, SteerResult::Accepted)
        .await
        .expect("send now");
    let LoggedCommand::Steer { turn_id, parts, .. } = command(&c.agent, CommandMatch::Steer).await
    else {
        panic!("a message into the turn")
    };
    assert_eq!(turn_id, turn);
    assert!(
        matches!(&parts[..], [PromptPart::Text { text }, PromptPart::Image { .. }] if text == "look at this"),
        "the words and the picture: {parts:?}"
    );
    assert_eq!(c.interrupts(), 0);
    assert_eq!(c.queue().await, waiting([("later", false)]));
    assert_eq!(
        read(&c.h, &c.id).await,
        at([(&turn, "first"), (&turn, &words)])
    );

    c.end(&turn, StopReason::EndTurn);
    c.rest();
    let next = prompt_turn(&c.agent).await;
    assert_eq!(prompts(&c.agent), ["first", "later"]);
    let (id, again) = (c.id.clone(), steerable(ResumeOutcome::Resumed).0);
    let h = c.h.restart(vec![again], Options::default()).await;
    assert_eq!(queue(&h, &id).await, []);
    assert_eq!(
        read(&h, &id).await,
        at([(&turn, "first"), (&turn, &words), (&next, "later")])
    );
}

/// What Ghost itself queued stays its own in the turn: a view never shows it as the person's words.
#[tokio::test(start_paused = true)]
async fn send_now_keeps_who_sent_the_message() {
    let c = Chat::new().await;
    c.turn("first").await;
    let sent =
        c.h.manager
            .send_from(&c.id, "a report".into(), PromptOrigin::Project)
            .await
            .expect("send");
    c.send_now(&sent.prompt_id, SteerResult::Accepted)
        .await
        .expect("send now");
    let LoggedCommand::Steer { message_id, .. } = command(&c.agent, CommandMatch::Steer).await
    else {
        panic!("a message into the turn")
    };
    assert_eq!(PromptOrigin::of_message(&message_id), PromptOrigin::Project);
}

/// A turn that does not take the message leaves it first in the queue: the person reads why, and
/// it goes when the turn is over, once.
#[tokio::test(start_paused = true)]
async fn a_message_the_turn_refuses_goes_next() {
    let c = Chat::new().await;
    let turn = c.turn("first").await;
    c.send("second").await;
    let third = c.send("third").await;
    let refused = SteerResult::Rejected {
        message: "It is changing a setting.".into(),
    };
    let error = c.send_now(&third, refused).await.expect_err("refused");
    assert!(
        error.contains("first in the queue") && error.contains("It is changing a setting."),
        "{error}"
    );
    assert_eq!(
        c.queue().await,
        waiting([("third", false), ("second", false)])
    );
    assert_eq!((c.steers(), c.interrupts()), (1, 0));
    let said = transcript(&c.h, &c.id).await;
    let moved = Some((SteeringState::Rejected, Some(SteeringStep::Moved)));
    assert_eq!(said[1].sent, moved);
    assert_eq!(
        said[1].detail.as_deref(),
        Some("It is changing a setting. It is in the queue.")
    );
    // A view puts it where it is without asking for the queue again.
    c.sink
        .wait_for("the message in its place", |event| {
            matches!(event, GhostEvent::PromptLifecycle { prompt_id, state: PromptState::Queued, held: Some(false), place: Some(0), .. }
                if *prompt_id == third)
        })
        .await;

    c.end(&turn, StopReason::EndTurn);
    c.rest();
    let next = prompt_turn(&c.agent).await;
    assert_eq!(prompts(&c.agent), ["first", "third"]);
    c.end(&next, StopReason::EndTurn);
    c.rest();
    prompt_turn(&c.agent).await;
    assert_eq!(prompts(&c.agent), ["first", "third", "second"]);
}

/// Nobody can say whether the agent has the message: it is held at the head of the queue, and only
/// the person sends it again.
#[tokio::test(start_paused = true)]
async fn a_message_without_an_answer_is_held_until_the_person_sends_it_again() {
    let c = Chat::new().await;
    let turn = c.turn("first").await;
    c.send("second").await;
    let third = c.send("third").await;
    let lost = SteerResult::Unconfirmed {
        message: "The answer was lost.".into(),
    };
    let error = c.send_now(&third, lost).await.expect_err("nobody knows");
    assert!(
        error.contains("The answer was lost.") && error.contains("not sent twice"),
        "{error}"
    );
    assert_eq!(
        c.queue().await,
        waiting([("third", true), ("second", false)])
    );
    let unconfirmed = Some(QueueWait::Held {
        after: HoldCause::Unconfirmed,
    });
    assert_eq!(c.wait().await, unconfirmed);

    c.end(&turn, StopReason::EndTurn);
    c.rest();
    a_while().await;
    assert_eq!(prompts(&c.agent), ["first"], "Ghost never sends it again");
    assert_eq!(c.wait().await, unconfirmed);
    c.send_now(&third, SteerResult::Accepted)
        .await
        .expect("send it again");
    prompt_turn(&c.agent).await;
    assert_eq!(prompts(&c.agent), ["first", "third"]);
    assert_eq!(c.queue().await, waiting([("second", false)]));
}

/// An agent that has a message says later what became of it. Until then the message is Ghost's to
/// keep, and the queue waits. Then the turn has read it, and it is in the queue no more.
#[tokio::test(start_paused = true)]
async fn a_message_the_agent_has_waits_for_its_next_step() {
    let c = Chat::new().await;
    let turn = c.turn("first").await;
    let ack = c.steer(&turn, "aside", SteerResult::Waiting).await;
    assert_eq!(ack.state, SteeringState::Accepted, "the agent has it");
    let has_it = Some((SteeringState::Pending, Some(SteeringStep::Waiting)));
    assert_eq!(transcript(&c.h, &c.id).await[1].sent, has_it);
    assert_eq!(c.queue().await, [], "it stands in the turn");
    c.fate(
        &ack,
        SteerFate::Read {
            turn_id: turn.clone(),
        },
    );
    c.shows(SteeringState::Accepted, false).await;
    assert_eq!(
        read(&c.h, &c.id).await,
        at([(&turn, "first"), (&turn, "aside")])
    );
    let (id, again) = (c.id.clone(), steerable(ResumeOutcome::Resumed).0);
    let h = c.h.restart(vec![again], Options::default()).await;
    assert_eq!(queue(&h, &id).await, []);
}

/// The turn ends before the agent read the message, and the agent answers it in a turn of its own:
/// the answer stands there, Ghost sends the message no second time, and the queue goes on after it.
#[tokio::test(start_paused = true)]
async fn a_message_the_ended_turn_had_not_read_gets_a_turn_of_its_own() {
    let c = Chat::new().await;
    let turn = c.turn("first").await;
    c.send("later").await;
    let ack = c.steer(&turn, "aside", SteerResult::Waiting).await;
    c.end(&turn, StopReason::EndTurn);
    a_while().await;
    assert_eq!(
        prompts(&c.agent),
        ["first"],
        "nothing overtakes the message"
    );
    let own = ack.message_id.clone();
    c.fate(
        &ack,
        SteerFate::Opens {
            turn_id: own.clone(),
        },
    );
    c.agent.emit(DriverEvent::Event {
        turn: Some(own.clone()),
        event: message("answer", "This is about the aside."),
    });
    c.sink
        .wait_for("the answer", |event| {
            matches!(event, GhostEvent::MessageDelta { text, .. } if text == "This is about the aside.")
        })
        .await;
    assert_eq!(c.wait().await, Some(QueueWait::Working));
    c.end(&own, StopReason::EndTurn);
    c.rest();
    let later = prompt_turn(&c.agent).await;
    assert_eq!(prompts(&c.agent), ["first", "later"]);
    assert_eq!(c.steers(), 1);
    assert_eq!(
        read(&c.h, &c.id).await,
        at([(&turn, "first"), (&own, "aside"), (&later, "later")])
    );
    // The turns are whole in the store: each opened and ended, the answer in the second.
    let turns: Vec<(String, &str)> =
        c.h.history(&c.id)
            .await
            .into_iter()
            .filter_map(|item| {
                let what = match item.event {
                    GhostEvent::TurnStarted { .. } => "opens",
                    GhostEvent::MessageDelta { .. } => "answer",
                    GhostEvent::TurnEnded { .. } => "ends",
                    _ => return None,
                };
                Some((item.turn_id?, what))
            })
            .collect();
    let of = |turn: &str, what: &'static str| (turn.to_owned(), what);
    assert_eq!(
        turns,
        [
            of(&turn, "opens"),
            of(&turn, "ends"),
            of(&own, "opens"),
            of(&own, "answer"),
            of(&own, "ends"),
            of(&later, "opens"),
        ]
    );
}

/// Two messages in a row reach the agent in their order. A turn that opens for the first reads the
/// second too, and both stand in it.
#[tokio::test(start_paused = true)]
async fn two_messages_in_a_row_stand_in_the_turn_that_read_them() {
    let c = Chat::new().await;
    let turn = c.turn("first").await;
    let one = c.steer(&turn, "one", SteerResult::Waiting).await;
    let two = c.steer(&turn, "two", SteerResult::Waiting).await;
    assert_eq!(c.steered(), ["one", "two"]);
    c.end(&turn, StopReason::EndTurn);
    let own = one.message_id.clone();
    c.fate(
        &one,
        SteerFate::Opens {
            turn_id: own.clone(),
        },
    );
    c.fate(
        &two,
        SteerFate::Read {
            turn_id: own.clone(),
        },
    );
    c.shows(SteeringState::Accepted, false).await;
    assert_eq!(
        read(&c.h, &c.id).await,
        at([(&turn, "first"), (&own, "one"), (&own, "two")])
    );
    assert_eq!(c.queue().await, []);
}

/// Two at once, and an agent that takes its time: the second waits for the answer to the first, so
/// each goes once, in the order they were sent.
#[tokio::test(start_paused = true)]
async fn a_message_waits_for_the_answer_to_the_one_before_it() {
    let c = Chat::new().await;
    c.turn("first").await;
    let (one, two) = (c.send("one").await, c.send("two").await);
    c.agent.hold_steer_replies();
    let answer = async {
        command(&c.agent, CommandMatch::Steer).await;
        tokio::time::sleep(Duration::from_secs(10)).await;
        assert_eq!(c.steered(), ["one"], "the second waits");
        c.agent.set_steer_reply(SteerResult::Waiting);
    };
    let (one, two, ()) = tokio::join!(
        c.h.manager.send_now(&c.id, &one),
        c.h.manager.send_now(&c.id, &two),
        answer,
    );
    one.expect("the first");
    two.expect("the second");
    assert_eq!(c.steered(), ["one", "two"]);
    assert_eq!(c.queue().await, []);
}

/// The turn ends before the agent has answered for the message. Nothing goes before it, and an
/// agent that did not take it gets it next, once.
#[tokio::test(start_paused = true)]
async fn an_answer_that_comes_after_the_turn_is_waited_for() {
    let c = Chat::new().await;
    let turn = c.turn("first").await;
    c.send("later").await;
    let second = c.send("second").await;
    c.agent.hold_steer_replies();
    let answer = async {
        command(&c.agent, CommandMatch::Steer).await;
        c.end(&turn, StopReason::EndTurn);
        c.rest();
        tokio::time::sleep(Duration::from_secs(10)).await;
        assert_eq!(prompts(&c.agent), ["first"], "nothing goes before it");
        c.agent.set_steer_reply(SteerResult::Rejected {
            message: "The turn is over.".into(),
        });
    };
    let (sent, ()) = tokio::join!(c.h.manager.send_now(&c.id, &second), answer);
    sent.expect("it goes next, as they asked");
    let next = prompt_turn(&c.agent).await;
    assert_eq!(prompts(&c.agent), ["first", "second"]);
    c.end(&next, StopReason::EndTurn);
    c.rest();
    prompt_turn(&c.agent).await;
    assert_eq!(prompts(&c.agent), ["first", "second", "later"]);
    assert_eq!((c.steers(), c.interrupts()), (1, 0));
}

/// The same with a Stop: what the agent then refuses waits in the queue, held like the rest.
#[tokio::test(start_paused = true)]
async fn a_message_without_an_answer_yet_is_held_by_a_stop() {
    let c = Chat::new().await;
    let turn = c.turn("first").await;
    c.send("later").await;
    let second = c.send("second").await;
    c.agent.hold_steer_replies();
    let stop = async {
        command(&c.agent, CommandMatch::Steer).await;
        c.h.manager.interrupt(&c.id).await.expect("Stop");
        command(&c.agent, CommandMatch::Interrupt).await;
        c.agent.set_steer_reply(SteerResult::Rejected {
            message: "The turn is being stopped.".into(),
        });
    };
    let (sent, ()) = tokio::join!(c.h.manager.send_now(&c.id, &second), stop);
    sent.expect("it waits in the queue");
    c.end(&turn, StopReason::Cancelled);
    c.rest();
    c.h.status(&c.id, SessionStatus::Ready).await;
    a_while().await;
    assert_eq!(prompts(&c.agent), ["first"], "a Stop sends nothing");
    assert_eq!(
        c.queue().await,
        waiting([("second", true), ("later", true)])
    );
}

/// What the agent gives back unread goes next, in the order it was written, whichever came back
/// first.
#[tokio::test(start_paused = true)]
async fn messages_given_back_unread_go_next_in_their_order() {
    let c = Chat::new().await;
    let turn = c.turn("first").await;
    c.send("later").await;
    let one = c.steer(&turn, "one", SteerResult::Waiting).await;
    let two = c.steer(&turn, "two", SteerResult::Waiting).await;
    let three = c.steer(&turn, "three", SteerResult::Waiting).await;
    c.fate(&two, SteerFate::Unread);
    c.fate(&three, SteerFate::Unread);
    c.fate(&one, SteerFate::Unread);
    c.shows(SteeringState::Rejected, true).await;
    let rows = [
        ("one", false),
        ("two", false),
        ("three", false),
        ("later", false),
    ];
    assert_eq!(c.queue().await, waiting(rows));
    let mut turn = turn;
    for _ in rows {
        c.end(&turn, StopReason::EndTurn);
        c.rest();
        turn = prompt_turn(&c.agent).await;
    }
    assert_eq!(
        prompts(&c.agent),
        ["first", "one", "two", "three", "later"],
        "each once"
    );
}

/// The person stops the turn: what it had not read waits in the queue, held like the rest, before
/// what was written later.
#[tokio::test(start_paused = true)]
async fn a_stop_holds_what_the_turn_had_not_read() {
    let c = Chat::new().await;
    let turn = c.turn("first").await;
    let ack = c.steer(&turn, "aside", SteerResult::Waiting).await;
    c.send("later").await;
    c.h.manager.interrupt(&c.id).await.expect("Stop");
    command(&c.agent, CommandMatch::Interrupt).await;
    c.fate(&ack, SteerFate::Unread);
    c.end(&turn, StopReason::Cancelled);
    c.rest();
    c.h.status(&c.id, SessionStatus::Ready).await;
    a_while().await;
    assert_eq!(prompts(&c.agent), ["first"], "a Stop sends nothing");
    assert_eq!(c.queue().await, waiting([("aside", true), ("later", true)]));
    let stopped = Some(QueueWait::Held {
        after: HoldCause::Stop,
    });
    assert_eq!(c.wait().await, stopped);
    c.h.manager.resume_queue(&c.id).await.expect("Send");
    let next = prompt_turn(&c.agent).await;
    c.end(&next, StopReason::EndTurn);
    c.rest();
    prompt_turn(&c.agent).await;
    assert_eq!(prompts(&c.agent), ["first", "aside", "later"]);
}

/// The Stop came too late to have the message back: the turn that opens for it is one that is
/// being stopped, and the queue stays held.
#[tokio::test(start_paused = true)]
async fn a_turn_that_opens_under_a_stop_is_stopped_too() {
    let c = Chat::new().await;
    let turn = c.turn("first").await;
    let ack = c.steer(&turn, "aside", SteerResult::Waiting).await;
    c.send("later").await;
    c.end(&turn, StopReason::EndTurn);
    c.h.manager.interrupt(&c.id).await.expect("Stop");
    c.h.status(&c.id, SessionStatus::Cancelling).await;
    let own = ack.message_id.clone();
    c.fate(
        &ack,
        SteerFate::Opens {
            turn_id: own.clone(),
        },
    );
    c.shows(SteeringState::Rejected, true).await;
    assert_eq!(
        c.h.statuses.last(&c.id).expect("status").status,
        SessionStatus::Cancelling
    );
    c.end(&own, StopReason::Cancelled);
    c.rest();
    c.h.status(&c.id, SessionStatus::Ready).await;
    a_while().await;
    assert_eq!(prompts(&c.agent), ["first"]);
    assert_eq!(c.queue().await, waiting([("later", true)]));
}

/// An agent may call the turn it stopped a failed one. That holds nothing more: what the person
/// wrote after the Stop goes.
#[tokio::test(start_paused = true)]
async fn a_stopped_turn_that_fails_does_not_hold_what_was_written_after_the_stop() {
    let c = Chat::new().await;
    let turn = c.turn("first").await;
    let ack = c.steer(&turn, "aside", SteerResult::Waiting).await;
    c.end(&turn, StopReason::EndTurn);
    c.h.manager.interrupt(&c.id).await.expect("Stop");
    c.h.status(&c.id, SessionStatus::Cancelling).await;
    let own = ack.message_id.clone();
    c.fate(
        &ack,
        SteerFate::Opens {
            turn_id: own.clone(),
        },
    );
    c.shows(SteeringState::Rejected, true).await;
    c.send("instead").await;
    c.fail(&own, ErrorKind::AgentError);
    c.rest();
    prompt_turn(&c.agent).await;
    assert_eq!(prompts(&c.agent), ["first", "instead"]);
}

/// The agent dies with a message: nobody can say whether it read it, so it is held, the first of
/// what waits, and nothing sends it by itself.
#[tokio::test(start_paused = true)]
async fn a_message_an_agent_died_with_is_held() {
    let c = Chat::new().await;
    let turn = c.turn("first").await;
    c.send("later").await;
    c.steer(&turn, "aside", SteerResult::Waiting).await;
    c.agent.exit(DriverExit::Crashed {
        exit: None,
        stderr_tail: String::new(),
    });
    c.h.status(&c.id, SessionStatus::Stopped).await;
    assert_eq!(c.queue().await, waiting([("aside", true), ("later", true)]));
    assert_eq!(
        c.wait().await,
        Some(QueueWait::Held {
            after: HoldCause::Unconfirmed
        })
    );
    let said = transcript(&c.h, &c.id).await;
    assert_eq!(said[1].sent, Some((SteeringState::Unconfirmed, None)));
    assert_eq!(
        said[1].detail.as_deref(),
        Some(
            "The agent stopped before it said whether it read this message. It waits in the queue and is not sent again by itself."
        )
    );
}

/// The person force stops the agent with a message on its way: the same.
#[tokio::test(start_paused = true)]
async fn a_message_in_a_force_stopped_agent_is_held() {
    let c = Chat::new().await;
    let turn = c.turn("first").await;
    c.steer(&turn, "aside", SteerResult::Waiting).await;
    c.h.manager.force_stop(&c.id).await.expect("force stop");
    c.h.status(&c.id, SessionStatus::Stopped).await;
    assert_eq!(c.queue().await, waiting([("aside", true)]));
    assert_eq!(
        c.wait().await,
        Some(QueueWait::Held {
            after: HoldCause::Unconfirmed
        })
    );
}

/// Ghost itself dies with a message on its way: it comes back held, and its place in the ended
/// turn says that nobody knows.
#[tokio::test(start_paused = true)]
async fn a_message_on_its_way_survives_a_crash_of_ghost() {
    let c = Chat::new().await;
    let turn = c.turn("first").await;
    c.send("later").await;
    c.steer(&turn, "aside", SteerResult::Waiting).await;
    let (id, (again, agent)) = (c.id.clone(), steerable(ResumeOutcome::Resumed));
    let h = c.h.crash_and_restart(vec![again], Options::default()).await;
    assert_eq!(
        queue(&h, &id).await,
        waiting([("aside", true), ("later", true)])
    );
    assert_eq!(
        wait_now(&h, &id).await,
        Some(QueueWait::Held {
            after: HoldCause::Restart
        })
    );
    let said = transcript(&h, &id).await;
    assert_eq!(said[1].sent, Some((SteeringState::Unconfirmed, None)));
    a_while().await;
    assert_eq!(prompts(&agent), Vec::<String>::new());
}

/// An agent that rests without a word about a message broke its contract. The queue does not wait
/// for ever, and the message is not sent by itself.
#[tokio::test(start_paused = true)]
async fn an_agent_at_rest_is_not_waited_for() {
    let c = Chat::new().await;
    let turn = c.turn("first").await;
    c.steer(&turn, "aside", SteerResult::Waiting).await;
    c.end(&turn, StopReason::EndTurn);
    c.rest();
    c.shows(SteeringState::Unconfirmed, false).await;
    assert_eq!(c.queue().await, waiting([("aside", true)]));
    c.h.status(&c.id, SessionStatus::Ready).await;
}

/// The continuation after a usage limit means nothing to a turn that goes on. Send now puts it
/// first and stops nothing: an agent that takes messages is never interrupted for one.
#[tokio::test(start_paused = true)]
async fn what_no_turn_takes_goes_next_and_stops_nothing() {
    let c = Chat::new().await;
    let turn = c.turn("first").await;
    c.fail(&turn, ErrorKind::UsageLimit);
    c.rest();
    let second = c.send("second").await;
    let third = c.send("third").await;
    c.send_now(&second, SteerResult::Accepted)
        .await
        .expect("send now");
    let turn = prompt_turn(&c.agent).await;
    // The turn works, and the person lets the stopped prompt go on after it.
    c.h.manager.resume_queue(&c.id).await.expect("Send");
    let stopped = c.h.queue(&c.id).await[0].clone();
    assert_eq!(stopped.origin, Some(PromptOrigin::Continuation));
    c.h.manager
        .move_queued(&c.id, &third, 0)
        .await
        .expect("move");
    c.send_now(&stopped.prompt_id, SteerResult::Accepted)
        .await
        .expect("send now");
    assert_eq!((c.steers(), c.interrupts()), (0, 0));
    c.end(&turn, StopReason::EndTurn);
    c.rest();
    prompt_turn(&c.agent).await;
    let sent = prompts(&c.agent);
    assert!(sent[2].starts_with(CONTINUATION), "{sent:?}");
}

/// A usage limit stops the turn, the agent goes on by itself with a message the turn had not read,
/// and meets the limit again. Its session holds both, so one continuation stands for both.
#[tokio::test(start_paused = true)]
async fn one_continuation_stands_for_all_a_usage_limit_stopped() {
    let c = Chat::new().await;
    stopped_twice(&c).await;
    c.h.manager.resume_queue(&c.id).await.expect("Send");
    prompt_turn(&c.agent).await;
    let sent = prompts(&c.agent);
    assert_eq!(sent.len(), 2, "{sent:?}");
    assert!(sent[1].starts_with(CONTINUATION), "{sent:?}");
    assert_eq!(c.queue().await, []);
}

/// The same after Ghost restarted: a session the agent resumes gets the one continuation, a new one
/// gets both messages back in their order.
#[tokio::test(start_paused = true)]
async fn what_a_usage_limit_stopped_goes_on_after_a_restart() {
    for (resumed, wanted) in [
        (ResumeOutcome::Resumed, vec![CONTINUATION]),
        (ResumeOutcome::New, vec!["first", "aside"]),
    ] {
        let c = Chat::new().await;
        stopped_twice(&c).await;
        let (id, (again, agent)) = (c.id.clone(), steerable(resumed));
        let h = c.h.restart(vec![again], Options::default()).await;
        assert_eq!(
            queue(&h, &id).await,
            waiting([("first", true), ("aside", true)])
        );
        h.manager.resume_queue(&id).await.expect("Send");
        for _ in &wanted {
            let turn = prompt_turn(&agent).await;
            agent.emit(ended(&turn, StopReason::EndTurn));
            agent.emit(DriverEvent::RunState { idle: true });
        }
        h.status(&id, SessionStatus::Ready).await;
        a_while().await;
        let sent = prompts(&agent);
        assert!(
            sent.len() == wanted.len() && sent.iter().zip(&wanted).all(|(a, b)| a.starts_with(b)),
            "{sent:?}, wanted {wanted:?}"
        );
        assert_eq!(queue(&h, &id).await, []);
    }
}

/// A turn that ends at a sign-in error leaves its prompt before the message it had not read.
#[tokio::test(start_paused = true)]
async fn a_sign_in_error_keeps_the_order() {
    let c = Chat::new().await;
    let turn = c.turn("first").await;
    c.steer(&turn, "aside", SteerResult::Waiting).await;
    c.fail(&turn, ErrorKind::AuthRequired);
    c.h.status(&c.id, SessionStatus::AuthRequired).await;
    assert_eq!(c.queue().await, waiting([("first", true), ("aside", true)]));
    assert_eq!(
        c.wait().await,
        Some(QueueWait::Held {
            after: HoldCause::SignIn
        })
    );
}

/// "first" and "aside" met the same usage limit, the second in a turn the agent opened for it.
#[cfg(test)]
async fn stopped_twice(c: &Chat) {
    let turn = c.turn("first").await;
    let ack = c.steer(&turn, "aside", SteerResult::Waiting).await;
    c.fail(&turn, ErrorKind::UsageLimit);
    let own = ack.message_id.clone();
    c.fate(
        &ack,
        SteerFate::Opens {
            turn_id: own.clone(),
        },
    );
    c.fail(&own, ErrorKind::UsageLimit);
    c.rest();
    c.h.status(&c.id, SessionStatus::Ready).await;
    assert_eq!(c.queue().await, waiting([("first", true), ("aside", true)]));
    assert_eq!(
        c.wait().await,
        Some(QueueWait::Held {
            after: HoldCause::UsageLimit
        })
    );
}
