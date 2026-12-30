//! What linked bots need of a chat: who sent a message, stopping only what bots sent, and requests
//! that wait for the person whatever the agent does (docs/remote-sessions.md).

use super::*;
use crate::session::actor::BotMsg;
use ghost_drivers::driver::{LoggedCommand, SteerResult};
use ghost_drivers::testing::ScriptHandle;
use ghost_protocol::composer::{ComposerInput, SteeringState};
use ghost_protocol::session::ChatAttach;
use ghost_protocol::{
    AutoAnswer, AutonomyState, HoldCause, PermissionDecision, PermissionRequest, PromptPart,
    PromptSender, QueueWait, ResolvedBy,
};
use serde_json::json;

const KEPT: BotsKept = BotsKept {
    acts_ms: 1000,
    acts: 3,
    page: 2,
    fold_ms: 10,
    numbers_ms: 100,
};

fn grok() -> PromptSender {
    PromptSender {
        id: "link-1".into(),
        name: "Grok Bot".into(),
        kind: "grok".into(),
    }
}

fn muse() -> PromptSender {
    PromptSender {
        id: "link-2".into(),
        name: "Muse".into(),
        kind: "muse".into(),
    }
}

/// An agent that answers whatever it is sent, and ends a turn when the test says so.
fn agent(native: &str) -> (ScriptedDriver, ScriptHandle) {
    let Step::Emit(DriverEvent::Ready(mut ready)) = ready_step(native) else {
        unreachable!()
    };
    ready.capabilities.steer = true;
    ScriptedDriver::new(vec![
        Step::Spawn(launch()),
        Step::Emit(DriverEvent::Ready(ready)),
    ])
}

fn one() -> (Rig, ScriptHandle) {
    let (driver, handle) = agent("bots");
    (
        rig(vec![driver], WriterConfig::STANDARD, Knobs::STANDARD),
        handle,
    )
}

async fn chat(rig: &Rig) -> String {
    let chat = rig.manager.create_chat("mock", &rig.folder).await.unwrap();
    status(rig, &chat.id, SessionStatus::Ready).await;
    chat.id
}

/// The next prompt the agent gets: its turn and its words.
async fn sent(handle: &ScriptHandle) -> (String, String) {
    let next = tokio::time::timeout(
        Duration::from_secs(30),
        handle.wait_for(CommandMatch::Prompt),
    );
    match next.await.expect("a prompt") {
        LoggedCommand::Prompt { turn_id, parts, .. } => match parts.into_iter().next() {
            Some(PromptPart::Text { text }) => (turn_id, text),
            other => panic!("{other:?}"),
        },
        other => panic!("{other:?}"),
    }
}

fn end(handle: &ScriptHandle, turn_id: &str, stop_reason: StopReason) {
    handle.emit(DriverEvent::TurnEnded {
        turn_id: turn_id.into(),
        stop_reason,
        usage: None,
        error: None,
    });
}

async fn look(rig: &Rig, chat: &str) -> ChatAttach {
    let attach = rig
        .manager
        .attach(chat, Arc::new(Sink::default()))
        .await
        .unwrap();
    rig.manager.detach(&attach.subscription_id);
    attach
}

/// Every event of the chat that is in the database, oldest first.
async fn saved(rig: &Rig, chat: &str) -> Vec<GhostEvent> {
    let page = rig.manager.history(chat, u32::MAX, Some(512 * 1024)).await;
    page.unwrap()
        .items
        .into_iter()
        .filter_map(|item| serde_json::from_value(serde_json::to_value(item).unwrap()).ok())
        .map(|item: serde_json::Value| item["event"].clone())
        .filter_map(|event| serde_json::from_value(event).ok())
        .collect()
}

fn interrupts(handle: &ScriptHandle) -> usize {
    handle
        .commands()
        .iter()
        .filter(|command| matches!(command, LoggedCommand::Interrupt))
        .count()
}

fn waiting(attach: &ChatAttach) -> Vec<(String, Option<String>, bool)> {
    attach
        .snapshot
        .queue
        .iter()
        .map(|row| {
            (
                row.preview.clone(),
                row.sender.as_ref().map(|sender| sender.name.clone()),
                row.held,
            )
        })
        .collect()
}

/// That chat and no other.
fn just(chat: &str) -> [String; 1] {
    [chat.to_owned()]
}

async fn stop(rig: &Rig, senders: &[PromptSender], count_only: bool) -> Vec<String> {
    let senders = senders.iter().map(|sender| sender.id.clone()).collect();
    rig.manager
        .stop_sent_by(senders, None, count_only)
        .await
        .unwrap()
}

fn needs(rig: &Rig, chat: &str) -> bool {
    lock(&rig.statuses.updates)
        .iter()
        .rev()
        .find(|update| update.chat_id == chat)
        .is_some_and(|update| update.needs_attention)
}

#[tokio::test]
async fn a_message_says_which_bot_sent_it_wherever_it_stands() {
    let (mut rig, handle) = one();
    handle.set_steer_reply(SteerResult::Accepted);
    let chat = chat(&rig).await;
    // Sent: its turn says so.
    let ack = rig
        .manager
        .send_by(&chat, "From the bot".into(), grok())
        .await
        .unwrap();
    assert!(!ack.queued);
    let (turn, words) = sent(&handle).await;
    assert_eq!(words, "From the bot");
    // Steered into the turn: so does the row of the steering.
    let input = ComposerInput {
        text: "And mind the tests".into(),
        ..Default::default()
    };
    let steered = rig
        .manager
        .composer_steer_by(&chat, turn.clone(), input, Some(muse()))
        .await
        .unwrap();
    assert_eq!(steered.state, SteeringState::Accepted);
    // Waiting: the queue does, and a message of the person's says nothing.
    for (text, sender) in [("Second", Some(grok())), ("Third", Some(muse()))] {
        rig.manager
            .send_by(&chat, text.into(), sender.unwrap())
            .await
            .unwrap();
    }
    rig.manager.send(&chat, "Mine".into()).await.unwrap();
    let grok_said = |held| ("Second".to_owned(), Some("Grok Bot".to_owned()), held);
    let mine = |held| ("Mine".to_owned(), None, held);
    let attach = look(&rig, &chat).await;
    assert_eq!(
        waiting(&attach),
        [
            grok_said(false),
            ("Third".into(), Some("Muse".into()), false),
            mine(false)
        ]
    );
    // Words the person changed are theirs from then on.
    let third = attach.snapshot.queue[1].prompt_id.clone();
    rig.manager
        .edit_queued(&chat, &third, "Third, in my words".into())
        .await
        .unwrap();
    // Read back from the database, all of it is as it was.
    end(&handle, &turn, StopReason::EndTurn);
    let (turn, words) = sent(&handle).await;
    assert_eq!(words, "Second");
    super::conversation::reopen_manager(&mut rig).await;
    let attach = look(&rig, &chat).await;
    assert_eq!(
        waiting(&attach),
        [("Third, in my words".into(), None, true), mine(true)]
    );
    let events = saved(&rig, &chat).await;
    let started: Vec<_> = events
        .iter()
        .filter_map(|event| match event {
            GhostEvent::TurnStarted {
                turn_id, sender, ..
            } => Some((turn_id.clone(), sender.clone())),
            _ => None,
        })
        .collect();
    assert_eq!(started.len(), 2, "{events:?}");
    assert_eq!(started[0].1, Some(grok()));
    assert_eq!(started[1], (turn, Some(grok())));
    let steering: Vec<_> = events
        .iter()
        .filter_map(|event| match event {
            GhostEvent::SteeringStatus { state, sender, .. } => Some((*state, sender.clone())),
            _ => None,
        })
        .collect();
    assert_eq!(
        steering,
        [
            (SteeringState::Pending, Some(muse())),
            (SteeringState::Accepted, None)
        ]
    );
}

#[tokio::test]
async fn stopping_a_bot_ends_its_turn_and_the_persons_messages_go_on() {
    let (rig, handle) = one();
    let chat = chat(&rig).await;
    rig.manager
        .send_by(&chat, "First".into(), grok())
        .await
        .unwrap();
    let (turn, _) = sent(&handle).await;
    rig.manager
        .send_by(&chat, "Second".into(), grok())
        .await
        .unwrap();
    rig.manager.send(&chat, "Mine".into()).await.unwrap();
    rig.manager
        .send_by(&chat, "Another bot's".into(), muse())
        .await
        .unwrap();
    // Counting changes nothing.
    assert_eq!(stop(&rig, &[grok()], true).await, just(&chat));
    assert_eq!(look(&rig, &chat).await.snapshot.queue.len(), 3);
    assert_eq!(interrupts(&handle), 0);
    assert_eq!(stop(&rig, &[grok()], false).await, just(&chat));
    assert_eq!(
        waiting(&look(&rig, &chat).await),
        [
            ("Mine".into(), None, false),
            ("Another bot's".into(), Some("Muse".into()), false)
        ]
    );
    // The turn is asked to stop once, however often a bot is stopped meanwhile: a second press
    // would end the agent.
    status(&rig, &chat, SessionStatus::Cancelling).await;
    assert_eq!(stop(&rig, &[grok()], false).await, just(&chat));
    assert_eq!(interrupts(&handle), 1);
    end(&handle, &turn, StopReason::Cancelled);
    let (_, words) = sent(&handle).await;
    assert_eq!(words, "Mine");
    // Nothing of that bot's is left.
    assert!(stop(&rig, &[grok()], true).await.is_empty());
    assert_eq!(stop(&rig, &[grok(), muse()], true).await, just(&chat));
    rig.manager.shutdown_all(Duration::from_secs(5)).await;
}

#[tokio::test]
async fn stopping_a_bot_leaves_the_persons_turn_alone() {
    let (rig, handle) = one();
    let chat = chat(&rig).await;
    rig.manager.send(&chat, "Mine".into()).await.unwrap();
    let (turn, _) = sent(&handle).await;
    rig.manager
        .send_by(&chat, "The bot's".into(), grok())
        .await
        .unwrap();
    // Nobody is meant by no link, and other links are not meant by this one.
    assert!(stop(&rig, &[], false).await.is_empty());
    assert!(stop(&rig, &[muse()], false).await.is_empty());
    assert_eq!(look(&rig, &chat).await.snapshot.queue.len(), 1);
    // A chat that was not named is left as it is.
    let elsewhere = rig
        .manager
        .stop_sent_by(vec![grok().id], Some(&["another".into()]), false)
        .await;
    assert!(elsewhere.unwrap().is_empty());
    assert_eq!(look(&rig, &chat).await.snapshot.queue.len(), 1);
    assert_eq!(stop(&rig, &[grok()], false).await, just(&chat));
    assert!(look(&rig, &chat).await.snapshot.queue.is_empty());
    assert_eq!(rig.statuses.status(&chat), Some(SessionStatus::Running));
    assert_eq!(interrupts(&handle), 0);
    end(&handle, &turn, StopReason::EndTurn);
    status(&rig, &chat, SessionStatus::Ready).await;
    rig.manager.shutdown_all(Duration::from_secs(5)).await;
}

/// What waits is held as one, whoever sent it, and stays when the turn ends by itself.
#[tokio::test]
async fn a_held_queue_waits_until_somebody_sends_it_on() {
    let (rig, handle) = one();
    let chat = chat(&rig).await;
    assert!(rig.manager.queue(&chat).await.unwrap().is_empty());
    // Nothing waits, so nothing is held, and the next message goes at once.
    assert!(rig.manager.hold_queue(&chat).await.unwrap().is_empty());
    rig.manager.send(&chat, "First".into()).await.unwrap();
    let (turn, _) = sent(&handle).await;
    rig.manager.send(&chat, "Mine".into()).await.unwrap();
    rig.manager
        .send_by(&chat, "The bot's".into(), grok())
        .await
        .unwrap();
    let read = rig.manager.queue(&chat).await.unwrap();
    let texts: Vec<_> = read.iter().map(|row| (&*row.preview, row.held)).collect();
    assert_eq!(texts, [("Mine", false), ("The bot's", false)]);
    let held = rig.manager.hold_queue(&chat).await.unwrap();
    assert!(held.iter().all(|row| row.held), "{held:?}");
    end(&handle, &turn, StopReason::EndTurn);
    status(&rig, &chat, SessionStatus::Ready).await;
    assert_eq!(rig.manager.queue(&chat).await.unwrap(), held);
    assert_eq!(
        look(&rig, &chat).await.snapshot.session.queue_wait,
        Some(QueueWait::Held {
            after: HoldCause::Bot
        }),
        "the chat says who held it"
    );
    rig.manager.resume_queue(&chat).await.unwrap();
    assert_eq!(sent(&handle).await.1, "Mine");
    rig.manager.shutdown_all(Duration::from_secs(5)).await;
}

/// A bot's message that is on its way when the bots are stopped does not arrive, and the next one
/// of the person's goes in its place.
#[tokio::test]
async fn a_bots_message_on_its_way_is_called_back() {
    let (rig, handle) = one();
    let chat = chat(&rig).await;
    let (release, wait) = std::sync::mpsc::channel::<()>();
    rig.store.with_store(move |_| {
        let _ = wait.recv_timeout(Duration::from_secs(30));
    });
    rig.manager
        .send_by(&chat, "The bot's".into(), grok())
        .await
        .unwrap();
    rig.manager.send(&chat, "Mine".into()).await.unwrap();
    status(&rig, &chat, SessionStatus::Running).await;
    assert!(handle.commands().is_empty());
    let stopped = rig
        .manager
        .ask(&chat, |reply| {
            ChatMsg::Bots(BotMsg::Stop {
                senders: vec![grok().id],
                count_only: false,
                reply,
            })
        })
        .await;
    assert!(stopped.unwrap());
    drop(release);
    let (_, words) = sent(&handle).await;
    assert_eq!(words, "Mine");
    rig.manager.shutdown_all(Duration::from_secs(5)).await;
}

/// A bot that waits for its answer is told whether one is on its way. Only a message that waits
/// for something else is called queued, not one whose folder is saved first, as in the app, and
/// not one whose agent has to be started.
#[tokio::test]
async fn a_bots_message_is_queued_only_behind_something() {
    let ((first, handle), (second, again)) = (agent("bots"), agent("bots"));
    let drivers = vec![first, second];
    let mut rig = rig(drivers, WriterConfig::STANDARD, Knobs::STANDARD);
    super::checkpoints::enable(&mut rig, true);
    let chat = chat(&rig).await;
    let send = async |words: &str| {
        let sent = rig.manager.send_by(&chat, words.into(), grok()).await;
        sent.unwrap().queued
    };
    assert!(!send("First").await);
    assert!(send("Second").await);
    let (turn, words) = sent(&handle).await;
    assert_eq!(words, "First");
    end(&handle, &turn, StopReason::EndTurn);
    let (turn, words) = sent(&handle).await;
    assert_eq!(words, "Second");
    end(&handle, &turn, StopReason::EndTurn);
    status(&rig, &chat, SessionStatus::Ready).await;
    rig.manager.stop(&chat).await.unwrap();
    handle.exit(DriverExit::Closed);
    status(&rig, &chat, SessionStatus::Stopped).await;
    assert!(!send("Wake up").await);
    let (turn, words) = sent(&again).await;
    assert_eq!(words, "Wake up");
    // Behind what the person held back it waits for them.
    rig.manager.send(&chat, "Not yet".into()).await.unwrap();
    rig.manager.interrupt(&chat).await.unwrap();
    end(&again, &turn, StopReason::Cancelled);
    status(&rig, &chat, SessionStatus::Ready).await;
    assert!(send("Behind it").await);
    rig.manager.shutdown_all(Duration::from_secs(5)).await;
}

/// A held message of a bot's at the head keeps everything behind it waiting. Taken away, it lets
/// the next one go, which must not be the bot's other one.
#[tokio::test]
async fn a_held_message_of_a_bots_lets_only_the_persons_go() {
    let (rig, handle) = one();
    let chat = chat(&rig).await;
    rig.manager.send(&chat, "Work".into()).await.unwrap();
    let (turn, _) = sent(&handle).await;
    for words in ["One", "Two"] {
        rig.manager
            .send_by(&chat, words.into(), grok())
            .await
            .unwrap();
    }
    rig.manager.interrupt(&chat).await.unwrap();
    rig.manager.send(&chat, "Mine".into()).await.unwrap();
    end(&handle, &turn, StopReason::Cancelled);
    status(&rig, &chat, SessionStatus::Ready).await;
    let held: Vec<bool> = waiting(&look(&rig, &chat).await)
        .into_iter()
        .map(|row| row.2)
        .collect();
    assert_eq!(held, [true, true, false]);
    assert_eq!(stop(&rig, &[grok()], false).await, just(&chat));
    let (_, words) = sent(&handle).await;
    assert_eq!(words, "Mine");
    rig.manager.shutdown_all(Duration::from_secs(5)).await;
}

/// After Ghost closed, what a bot queued waits in chats nobody opened since.
#[tokio::test]
async fn stopping_a_bot_reaches_chats_nobody_opened_yet() {
    let (mut rig, handle) = one();
    let chat = chat(&rig).await;
    rig.manager.send(&chat, "Work".into()).await.unwrap();
    sent(&handle).await;
    rig.manager
        .send_by(&chat, "The bot's".into(), grok())
        .await
        .unwrap();
    rig.manager.send(&chat, "Mine".into()).await.unwrap();
    super::conversation::reopen_manager(&mut rig).await;
    assert!(lock(&rig.manager.inner.actors).is_empty());
    assert_eq!(stop(&rig, &[grok()], true).await, just(&chat));
    assert_eq!(stop(&rig, &[grok()], false).await, just(&chat));
    assert_eq!(
        waiting(&look(&rig, &chat).await),
        [("Mine".into(), None, true)]
    );
    rig.manager.shutdown_all(Duration::from_secs(5)).await;
    let late = rig.manager.stop_sent_by(vec![grok().id], None, false).await;
    assert!(matches!(late, Err(SessionError::ShuttingDown)));
}

fn card() -> BotCard {
    BotCard {
        title: "Grok Bot wants to push 2 commits".into(),
        details: json!({ "branch": "fix/login", "commits": ["Fix the login", "Test it"] }),
        allow: "Allow once".into(),
        decline: "Don't allow".into(),
    }
}

fn is_open(attach: &ChatAttach, id: &str) -> bool {
    attach.snapshot.asks.iter().any(|ask| ask.request_id == id)
}

/// How a request ended, as the chat keeps it.
async fn ended(rig: &Rig, chat: &str, id: &str) -> Option<(PermissionDecision, ResolvedBy)> {
    saved(rig, chat)
        .await
        .into_iter()
        .find_map(|event| match event {
            GhostEvent::PermissionResolved {
                request_id,
                decision,
                by,
            } if request_id == id => Some((decision, by)),
            _ => None,
        })
}

#[tokio::test]
async fn a_bots_request_waits_for_the_person_whatever_the_agent_does() {
    let (rig, handle) = one();
    // The agent may do everything without asking: that is not said to a bot.
    handle.set_autonomy_reply(AutonomyState {
        requested: Autonomy::FullAuto,
        native_mode: None,
        auto_answer: AutoAnswer::All,
        note: None,
    });
    let chat = chat(&rig).await;
    rig.manager
        .set_autonomy(&chat, Autonomy::FullAuto)
        .await
        .unwrap();
    rig.manager.send(&chat, "Work".into()).await.unwrap();
    let (turn, _) = sent(&handle).await;
    let mut asked = rig.manager.ask_for_bot(&chat, card()).await.unwrap();
    assert!(asked.request_id.starts_with("ghost-bot-"));
    eventually("the chat needs the person", || needs(&rig, &chat)).await;
    let shown = look(&rig, &chat).await.snapshot.asks;
    assert_eq!(shown.len(), 1);
    assert_eq!(shown[0].title, "Grok Bot wants to push 2 commits");
    assert_eq!(shown[0].raw_input, Some(card().details));
    let labels: Vec<_> = shown[0].options.iter().map(|o| o.label.as_str()).collect();
    assert_eq!(labels, ["Allow once", "Don't allow"]);
    // It keeps no message back, ends with no turn, and goes with no agent.
    rig.manager.send(&chat, "More".into()).await.unwrap();
    end(&handle, &turn, StopReason::EndTurn);
    let (_, words) = sent(&handle).await;
    assert_eq!(words, "More");
    rig.manager.interrupt(&chat).await.unwrap();
    handle.exit(DriverExit::Closed);
    status(&rig, &chat, SessionStatus::Stopped).await;
    assert!(needs(&rig, &chat));
    assert!(is_open(&look(&rig, &chat).await, &asked.request_id));
    assert!(asked.answer.try_recv().is_err());
    // Only the two buttons it has answer it.
    let wrong = rig
        .manager
        .respond_permission(&chat, &asked.request_id, Some("once".into()))
        .await;
    assert!(matches!(wrong, Err(SessionError::OptionInvalid(_))));
    assert!(is_open(&look(&rig, &chat).await, &asked.request_id));
    rig.manager
        .respond_permission(&chat, &asked.request_id, Some("ghost-bot-allow".into()))
        .await
        .unwrap();
    assert_eq!(asked.answer.await, Ok(true));
    eventually("nothing needs the person", || !needs(&rig, &chat)).await;
    assert!(look(&rig, &chat).await.snapshot.asks.is_empty());
    let Some((PermissionDecision::Selected { option_id, .. }, ResolvedBy::User)) =
        ended(&rig, &chat, &asked.request_id).await
    else {
        panic!("the person answered it")
    };
    assert_eq!(option_id, "ghost-bot-allow");
    let again = rig
        .manager
        .respond_permission(&chat, &asked.request_id, Some("ghost-bot-allow".into()))
        .await;
    assert!(matches!(again, Err(SessionError::RequestNotPending)));
    // The agent heard nothing of it.
    assert!(
        handle
            .commands()
            .iter()
            .all(|command| !matches!(command, LoggedCommand::RespondPermission { .. }))
    );
    rig.manager.shutdown_all(Duration::from_secs(5)).await;
}

/// The agent goes on beside a bot's request. Whoever waits for the agent hears when it asks
/// something itself, though the chat needed the person all along.
#[tokio::test]
async fn a_bots_request_is_told_apart_from_what_the_agent_asks() {
    let (rig, handle) = one();
    let chat = chat(&rig).await;
    rig.manager.send(&chat, "Work".into()).await.unwrap();
    let (turn, _) = sent(&handle).await;
    assert!(!rig.manager.only_bots_ask(&chat));
    let asked = rig.manager.ask_for_bot(&chat, card()).await.unwrap();
    eventually("a bot asks", || rig.manager.only_bots_ask(&chat)).await;
    let said = || {
        let updates = lock(&rig.statuses.updates);
        updates.iter().filter(|said| said.chat_id == chat).count()
    };
    let before = said();
    handle.emit(DriverEvent::Permission {
        turn: Some(turn.as_str().into()),
        request: PermissionRequest {
            request_id: "the-agents".into(),
            tool_call_id: None,
            title: "Run the tests".into(),
            kind: None,
            raw_input: None,
            content: vec![],
            locations: vec![],
            options: vec![ghost_protocol::PermissionOption {
                option_id: "allow".into(),
                kind: ghost_protocol::PermissionOptionKind::AllowOnce,
                label: "Allow once".into(),
            }],
            truncated: None,
        },
    });
    eventually("the agent asks", || !rig.manager.only_bots_ask(&chat)).await;
    assert!(needs(&rig, &chat));
    assert!(said() > before, "it is said to whoever waits");
    rig.manager
        .respond_permission(&chat, "the-agents", Some("allow".into()))
        .await
        .unwrap();
    eventually("only the bot asks", || rig.manager.only_bots_ask(&chat)).await;
    assert!(needs(&rig, &chat));
    rig.manager
        .take_back_ask(&chat, &asked.request_id)
        .await
        .unwrap();
    eventually("nobody asks", || !needs(&rig, &chat)).await;
    assert!(!rig.manager.only_bots_ask(&chat));
    rig.manager.shutdown_all(Duration::from_secs(5)).await;
}

#[tokio::test]
async fn a_bots_request_can_be_declined_dismissed_and_taken_back() {
    let (rig, _handle) = one();
    let chat = chat(&rig).await;
    let declined = rig.manager.ask_for_bot(&chat, card()).await.unwrap();
    let dismissed = rig.manager.ask_for_bot(&chat, card()).await.unwrap();
    let taken = rig.manager.ask_for_bot(&chat, card()).await.unwrap();
    // Oldest first.
    let open: Vec<_> = look(&rig, &chat).await.snapshot.asks;
    let ids: Vec<&str> = open.iter().map(|ask| ask.request_id.as_str()).collect();
    assert_eq!(
        ids,
        [
            &declined.request_id,
            &dismissed.request_id,
            &taken.request_id
        ]
    );
    rig.manager
        .respond_permission(
            &chat,
            &declined.request_id,
            Some("ghost-bot-decline".into()),
        )
        .await
        .unwrap();
    assert_eq!(declined.answer.await, Ok(false));
    rig.manager
        .respond_permission(&chat, &dismissed.request_id, None)
        .await
        .unwrap();
    assert_eq!(dismissed.answer.await, Ok(false));
    rig.manager
        .take_back_ask(&chat, &taken.request_id)
        .await
        .unwrap();
    assert!(taken.answer.await.is_err(), "nobody answered it");
    let twice = rig.manager.take_back_ask(&chat, &taken.request_id).await;
    assert!(matches!(twice, Err(SessionError::RequestNotPending)));
    assert_eq!(
        ended(&rig, &chat, &dismissed.request_id).await,
        Some((PermissionDecision::Cancelled, ResolvedBy::User))
    );
    assert_eq!(
        ended(&rig, &chat, &taken.request_id).await,
        Some((PermissionDecision::Cancelled, ResolvedBy::Agent))
    );
    // A line of what came of it, for whoever reads the chat.
    rig.manager
        .note_in_chat(&chat, "Pushed 2 commits to fix/login.".into());
    let noted = |events: &[GhostEvent]| {
        events.iter().any(|event| {
            matches!(event, GhostEvent::Notice { message, .. }
                if message == "Pushed 2 commits to fix/login.")
        })
    };
    assert!(noted(&saved(&rig, &chat).await));
    rig.manager.shutdown_all(Duration::from_secs(5)).await;
}

/// Whoever waits hears that nobody answered, and the chat does not show an open request that
/// nothing could answer any more.
#[tokio::test]
async fn closing_ghost_takes_bots_requests_back() {
    let (mut rig, _handle) = one();
    let chat = chat(&rig).await;
    let asked = rig.manager.ask_for_bot(&chat, card()).await.unwrap();
    super::conversation::reopen_manager(&mut rig).await;
    assert!(asked.answer.await.is_err());
    assert!(look(&rig, &chat).await.snapshot.asks.is_empty());
    assert_eq!(
        ended(&rig, &chat, &asked.request_id).await,
        Some((PermissionDecision::Cancelled, ResolvedBy::System))
    );
    rig.manager.shutdown_all(Duration::from_secs(5)).await;
    assert!(rig.manager.ask_for_bot(&chat, card()).await.is_err());
}

/// What an event has no room for is not lost: the request names where the whole of it is, and it
/// can be read at once.
#[tokio::test]
async fn a_large_request_can_be_read_whole() {
    let (rig, _handle) = one();
    let chat = chat(&rig).await;
    let commits: Vec<String> = (0..200)
        .map(|n| format!("Commit {n} {}", "x".repeat(80)))
        .collect();
    let details = json!({ "branch": "fix/login", "commits": commits });
    let asked = rig
        .manager
        .ask_for_bot(
            &chat,
            BotCard {
                details: details.clone(),
                ..card()
            },
        )
        .await
        .unwrap();
    let shown = look(&rig, &chat).await.snapshot.asks.remove(0);
    assert_eq!(shown.request_id, asked.request_id);
    assert!(serde_json::to_vec(&shown).unwrap().len() <= ghost_protocol::EVENT_BUDGET);
    assert_ne!(shown.raw_input.as_ref(), Some(&details));
    let blob = shown.truncated.and_then(|cut| cut.blob).expect("the rest");
    let mut whole = String::new();
    loop {
        let part = rig
            .manager
            .blob(&chat, &blob, whole.len() as u64, u32::MAX)
            .await
            .unwrap();
        if part.text.is_empty() {
            break;
        }
        whole.push_str(&part.text);
    }
    let whole: serde_json::Value = serde_json::from_str(&whole).unwrap();
    let request: PermissionRequest = serde_json::from_value(whole).unwrap();
    assert_eq!(request.raw_input, Some(details));
    rig.manager.shutdown_all(Duration::from_secs(5)).await;
}

#[tokio::test]
async fn a_chat_with_a_bots_request_is_not_put_away() {
    let rig = rig(vec![], WriterConfig::STANDARD, Knobs::STANDARD);
    let chat = rig
        .store
        .create_chat(NewChat {
            agent_host: Default::default(),
            agent_id: "mock".into(),
            folder: rig.folder.clone(),
            device_id: "device".into(),
            now: 1,
        })
        .await
        .unwrap()
        .id;
    let asked = rig.manager.ask_for_bot(&chat, card()).await.unwrap();
    let preferences = || Some(crate::onboarding::GeneralPreferences::default());
    // The writes of the request made it a chat of today, so it is asked for itself.
    let refused = rig
        .manager
        .ask(&chat, |reply| ChatMsg::ReserveRetention {
            id: "retention".into(),
            reply,
        })
        .await;
    assert!(matches!(refused, Err(SessionError::Organization(_))));
    let put_away = rig.manager.maintain_chats(preferences, Box::new(())).await;
    assert_eq!(put_away.unwrap(), 0);
    rig.manager
        .take_back_ask(&chat, &asked.request_id)
        .await
        .unwrap();
    rig.manager
        .ask(&chat, |reply| ChatMsg::ReserveRetention {
            id: "retention".into(),
            reply,
        })
        .await
        .unwrap();
    // On its way out, it takes no request any more.
    let late = rig.manager.ask_for_bot(&chat, card()).await;
    assert!(matches!(late, Err(SessionError::Organization(_))));
    rig.manager.shutdown_all(Duration::from_secs(5)).await;
}

fn act(at: i64, what: &str) -> BotAct {
    BotAct {
        bot: "link-1".into(),
        at,
        tool: "read".into(),
        what: what.into(),
        chat: None,
        ok: true,
        detail: None,
    }
}

fn number(at: i64) -> BotNumber {
    BotNumber {
        bot: "link-1".into(),
        number: "n".into(),
        asks: "a".into(),
        at,
    }
}

#[tokio::test]
async fn the_books_keep_what_they_are_told_until_the_link_goes() {
    let rig = rig(vec![], WriterConfig::STANDARD, Knobs::STANDARD);
    let books = rig.manager.bot_books(KEPT);
    for n in 0..4 {
        books.note(act(n * 100, &format!("did {n}")));
    }
    let page = books.acts("link-1", None).await.unwrap();
    let said: Vec<_> = page.acts.iter().map(|act| act.what.as_str()).collect();
    assert_eq!(said, ["did 3", "did 2"]);
    assert!(page.more);
    let before = page.acts[1].id.parse().ok();
    let last = books.acts("link-1", before).await.unwrap();
    assert_eq!(last.acts.len(), 1, "three lines are kept");
    assert_eq!(books.number(number(0)).await.unwrap(), BotKnown::New);
    assert_eq!(books.number(number(1)).await.unwrap(), BotKnown::Begun);
    let answer = BotAnswer {
        text: "Started.".into(),
        error: false,
        chat: None,
    };
    books.answered("link-1", "n", Some(answer.clone()));
    assert_eq!(
        books.number(number(2)).await.unwrap(),
        BotKnown::Answered(answer)
    );
    assert_eq!(books.number(number(101)).await.unwrap(), BotKnown::New);
    let chat = rig.manager.create_chat("mock", &rig.folder).await.unwrap();
    books.made("link-1", &chat.id, 5);
    assert_eq!(
        books.made_by("link-1").await.unwrap(),
        std::slice::from_ref(&chat.id)
    );
    // What is older than it is kept goes, and so does everything of a link that is no more.
    books.tidy(vec!["link-1".into()], 1250);
    let left = books.acts("link-1", None).await.unwrap();
    assert_eq!(left.acts.len(), 1);
    books.forget("link-1");
    assert!(books.acts("link-1", None).await.unwrap().acts.is_empty());
    assert!(books.made_by("link-1").await.unwrap().is_empty());
    rig.manager.shutdown_all(Duration::from_secs(5)).await;
}

/// The books hold nothing up: while saving is paused a line is left out, a numbered call hears
/// that its number cannot be looked up, and what must not be lost waits beside the call for room.
#[tokio::test]
async fn the_books_hold_nothing_up_while_saving_waits() {
    let (config, knobs) = tight();
    let (driver, _handle) = flooding_driver();
    let rig = rig(vec![driver], config, knobs);
    let chat = chat(&rig).await;
    let books = rig.manager.bot_books(KEPT);
    books.note(act(0, "before"));
    books.acts("link-1", None).await.unwrap();
    fill_disk(&rig.store);
    rig.manager.send(&chat, "write a lot".into()).await.unwrap();
    paused(&rig).await;
    let started = std::time::Instant::now();
    books.note(act(100, "left out"));
    assert!(started.elapsed() < Duration::from_secs(15));
    assert!(books.number(number(0)).await.is_err());
    free_disk(&rig.store);
    status(&rig, &chat, SessionStatus::Stopped).await;
    let mut storage = rig.store.status();
    tokio::time::timeout(
        Duration::from_secs(30),
        storage.wait_for(|status| status.state == StorageState::Ok),
    )
    .await
    .expect("saving goes on")
    .unwrap();
    let page = books.acts("link-1", None).await.unwrap();
    assert_eq!(page.acts.len(), 1);
    assert_eq!(page.acts[0].what, "before");
    // The line is full: a chat of the bot's is still written down, a moment later.
    let (release, wait) = std::sync::mpsc::channel::<()>();
    rig.store.with_store(move |_| {
        let _ = wait.recv_timeout(Duration::from_secs(30));
    });
    for n in 0..20 {
        books.note(act(1000 + n * 100, &format!("{n}")));
    }
    let started = std::time::Instant::now();
    books.made("link-1", &chat, 5);
    assert!(started.elapsed() < Duration::from_secs(15));
    drop(release);
    let deadline = tokio::time::Instant::now() + Duration::from_secs(30);
    while books.made_by("link-1").await.unwrap().is_empty() {
        assert!(tokio::time::Instant::now() < deadline, "it was lost");
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    rig.manager.shutdown_all(Duration::from_secs(5)).await;
}

#[tokio::test]
async fn link_queue_uses_current_ownership_and_keeps_the_real_sender() {
    use crate::session::BotQueue;
    let (rig, handle) = one();
    let chat = chat(&rig).await;
    let manager = &rig.manager;
    assert!(
        manager
            .bot_queue(&chat, &grok(), BotQueue::Resume)
            .await
            .is_err()
    );
    manager.send(&chat, "First".into()).await.unwrap();
    let _ = sent(&handle).await;
    let id = manager
        .send_by(&chat, "Mine".into(), grok())
        .await
        .unwrap()
        .prompt_id;
    let edit = BotQueue::Edit(id.clone(), "Changed".into());
    assert!(
        manager
            .bot_queue(&chat, &muse(), edit.clone())
            .await
            .is_err()
    );
    let changed = manager
        .bot_queue(&chat, &grok(), edit.clone())
        .await
        .unwrap();
    assert_eq!(changed[0].sender, Some(grok()));
    assert_eq!(changed[0].preview, "Changed");
    let held = manager
        .bot_queue(&chat, &grok(), BotQueue::Hold)
        .await
        .unwrap();
    assert!(held[0].held);
    manager
        .edit_queued(&chat, &id, "Mine now".into())
        .await
        .unwrap();
    for action in [
        edit,
        BotQueue::Remove(id.clone()),
        BotQueue::Move(id, 0),
        BotQueue::Hold,
        BotQueue::Resume,
    ] {
        assert!(manager.bot_queue(&chat, &grok(), action).await.is_err());
    }
    let rows = manager
        .bot_queue(&chat, &grok(), BotQueue::List)
        .await
        .unwrap();
    assert_eq!(rows[0].preview, "Mine now");
    assert!(rows[0].sender.is_none());
    assert!(rows[0].held);
    manager.shutdown_all(Duration::from_secs(5)).await;
}

#[tokio::test]
async fn link_queue_masks_before_cutting_previews_and_keeps_hidden_words() {
    use crate::project_env::{MemoryVault, ProjectEnv};
    use crate::session::BotQueue;
    use ghost_protocol::{project_env::ProjectEnvInput, workspace::WorkspaceFilter};

    let (rig, handle) = one();
    let chat = chat(&rig).await;
    let manager = &rig.manager;
    manager.send(&chat, "First".into()).await.unwrap();
    let _ = sent(&handle).await;
    let text = format!("{}orchid", "x".repeat(253));
    let id = manager
        .send_by(&chat, text.clone(), grok())
        .await
        .unwrap()
        .prompt_id;
    let vault: Arc<dyn crate::agent_accounts::TokenVault> = Arc::new(MemoryVault::default());
    manager.set_project_env_keys(Some(Arc::new(ProjectEnv::open(
        &rig.profile.dir,
        Ok(vault),
    ))));
    let project = manager
        .workspace_snapshot(WorkspaceFilter {
            project_id: None,
            include_archived: false,
        })
        .await
        .unwrap()
        .chats
        .into_iter()
        .find(|c| c.chat.id == chat)
        .unwrap()
        .project_id;
    manager
        .set_project_env(
            &project,
            vec![ProjectEnvInput {
                name: "PRIVATE_WORD".into(),
                value: "orchid".into(),
                secret: true,
            }],
        )
        .await
        .unwrap();
    let rows = manager
        .bot_queue(&chat, &grok(), BotQueue::List)
        .await
        .unwrap();
    assert_eq!(rows.len(), 1);
    assert!(rows[0].preview.starts_with("xxx"));
    assert!(!rows[0].preview.contains("or"));
    assert!(
        manager
            .bot_queue(
                &chat,
                &grok(),
                BotQueue::Edit(id.clone(), "replaced".into())
            )
            .await
            .is_err()
    );
    assert_eq!(manager.queued_text(&chat, &id).await.unwrap(), text);
    manager.set_project_env_keys(None);
    assert!(
        manager
            .bot_queue(&chat, &grok(), BotQueue::List)
            .await
            .is_err()
    );
    manager.shutdown_all(Duration::from_secs(5)).await;
}
