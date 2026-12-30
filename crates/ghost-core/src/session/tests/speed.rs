//! Who may make a chat's agent answer faster (`session/actor/speed.rs`): the person, for what they
//! send themselves. Everything else runs at the ordinary speed, by whatever road it goes.
//!
//! The demo agent keeps the rule of the driver contract and says how fast each turn ran, so most of
//! these read what a chat did in its saved turns. The scripted agent shows what it was told.

use super::*;
use ghost_drivers::driver::{DriverError, LoggedCommand, PromptSpeed, SteerResult};
use ghost_drivers::factory::StandardDriverFactory;
use ghost_drivers::testing::ScriptHandle;
use ghost_protocol::composer::{ComposerInput, SteeringState};
use ghost_protocol::conversation::ContinuationAction;
use ghost_protocol::session::{
    ConfigCategory, ConfigChoice, ConfigKind, ConfigOption, ConfigValue,
};
use ghost_protocol::{ErrorKind, HoldCause, PromptOrigin, QueueWait};

const FAST: ConfigValue = ConfigValue::Toggle { value: true };
const ORDINARY: ConfigValue = ConfigValue::Toggle { value: false };

fn choice(value: &str) -> ConfigValue {
    ConfigValue::Choice {
        value: value.into(),
    }
}

/// The demo agent, as often as a chat starts it.
fn demo() -> Rig {
    rig_with(
        StandardDriverFactory::new(),
        WriterConfig::STANDARD,
        Knobs::STANDARD,
    )
}

/// A chat with the demo agent, set to `value` of `option` with a model that has it.
async fn chat_at(rig: &Rig, model: &str, option: &str, value: ConfigValue) -> String {
    let chat = rig.manager.create_chat("mock", &rig.folder).await.unwrap();
    status(rig, &chat.id, SessionStatus::Ready).await;
    for (option, value) in [("model", choice(model)), (option, value)] {
        rig.manager
            .set_option(&chat.id, option, value)
            .await
            .expect("the option");
    }
    chat.id
}

async fn fast_chat(rig: &Rig) -> String {
    chat_at(rig, "mock-fast", "fast", FAST).await
}

/// What the chat's control shows.
async fn shown(rig: &Rig, chat: &str) -> Option<ConfigValue> {
    rig.manager
        .lists(chat)
        .await
        .expect("lists")
        .options
        .iter()
        .find(|option| option.category == ConfigCategory::Speed)
        .map(ConfigOption::current)
}

/// What `read` finds in the chat's store, behind everything the chat has to save.
async fn stored<T: Send + 'static>(
    rig: &Rig,
    chat: &str,
    read: impl FnOnce(&rusqlite::Connection, &str) -> T + Send + 'static,
) -> T {
    rig.manager
        .history(chat, u32::MAX, Some(64 * 1024))
        .await
        .expect("history");
    let (put, found) = tokio::sync::oneshot::channel();
    let chat = chat.to_owned();
    rig.store.with_store(move |store| {
        let _ = put.send(read(store.conn(), &chat));
    });
    found.await.expect("read")
}

/// The finished turns, oldest first: who sent each, and the faster speed it ran at.
async fn turns(rig: &Rig, chat: &str) -> Vec<(PromptOrigin, Option<String>)> {
    stored(rig, chat, |conn, chat| {
        let mut read = conn
            .prepare("SELECT payload FROM events WHERE chat_id=?1 AND kind IN ('turn_started','turn_ended') ORDER BY seq")
            .expect("events");
        let rows = read
            .query_map([chat], |row| row.get::<_, String>(0))
            .expect("rows");
        let mut origin = PromptOrigin::Person;
        let mut turns = Vec::new();
        for row in rows {
            match serde_json::from_str(&row.expect("row")).expect("an event") {
                GhostEvent::TurnStarted { origin: from, .. } => origin = from.unwrap_or_default(),
                GhostEvent::TurnEnded { speed, .. } => turns.push((origin, speed)),
                other => panic!("{other:?}"),
            }
        }
        turns
    })
    .await
}

async fn finished(rig: &Rig, chat: &str, count: usize) -> Vec<(PromptOrigin, Option<String>)> {
    for _ in 0..3_000 {
        let turns = turns(rig, chat).await;
        if turns.len() >= count {
            status(rig, chat, SessionStatus::Ready).await;
            return turns;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    panic!("{count} turns did not finish: {:?}", turns(rig, chat).await);
}

/// A turn that goes on until it is stopped, and is with the agent by now.
async fn hang(rig: &Rig, chat: &str) {
    rig.manager.send(chat, "/hang".into()).await.expect("hang");
    for _ in 0..3_000 {
        let running = stored(rig, chat, |conn, chat| {
            conn.query_row(
                "SELECT EXISTS(SELECT 1 FROM turns WHERE chat_id=?1 AND status='running')",
                [chat],
                |row| row.get::<_, bool>(0),
            )
            .expect("turns")
        })
        .await;
        if running {
            return;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    panic!("the turn did not start");
}

fn fast(origin: PromptOrigin) -> (PromptOrigin, Option<String>) {
    (origin, Some("Fast".to_owned()))
}

fn ordinary(origin: PromptOrigin) -> (PromptOrigin, Option<String>) {
    (origin, None)
}

async fn end(rig: Rig) {
    rig.manager.shutdown_all(Duration::from_secs(5)).await;
}

/// Each origin in a chat set to Fast, straight to the agent and out of the queue. Whatever Ghost
/// sends in between, the control keeps the person's choice and their next prompt runs at it.
#[tokio::test]
async fn only_what_the_person_sends_runs_at_the_speed_they_chose() {
    let rig = demo();
    let chat = fast_chat(&rig).await;
    let mut expected = Vec::new();
    for origin in PromptOrigin::ALL {
        rig.manager
            .send_from(&chat, "/echo one".into(), *origin)
            .await
            .expect("send");
        expected.push(if *origin == PromptOrigin::Person {
            fast(*origin)
        } else {
            ordinary(*origin)
        });
        assert_eq!(finished(&rig, &chat, expected.len()).await, expected);
        assert_eq!(shown(&rig, &chat).await, Some(FAST), "after {origin:?}");
    }
    // Queued behind a turn of the person's, in one go.
    rig.manager
        .send(&chat, "/slow".into())
        .await
        .expect("a long turn");
    expected.push(fast(PromptOrigin::Person));
    for origin in PromptOrigin::ALL.iter().rev() {
        let sent = rig
            .manager
            .send_from(&chat, "/echo two".into(), *origin)
            .await
            .expect("queue");
        assert!(sent.queued);
        expected.push(if *origin == PromptOrigin::Person {
            fast(*origin)
        } else {
            ordinary(*origin)
        });
    }
    assert_eq!(finished(&rig, &chat, expected.len()).await, expected);
    assert_eq!(shown(&rig, &chat).await, Some(FAST));
    end(rig).await;
}

/// "Send now" ends the turn under way for the message: it still goes at the speed of who sent it.
#[tokio::test]
async fn send_now_does_not_make_ghosts_prompt_fast() {
    let rig = demo();
    let chat = fast_chat(&rig).await;
    hang(&rig, &chat).await;
    let sent = rig
        .manager
        .send_from(&chat, "/echo checked".into(), PromptOrigin::Check)
        .await
        .expect("queue");
    rig.manager
        .send_now(&chat, &sent.prompt_id)
        .await
        .expect("send now");
    assert_eq!(
        finished(&rig, &chat, 2).await,
        [fast(PromptOrigin::Person), ordinary(PromptOrigin::Check)]
    );
    end(rig).await;
}

/// The agent stops in between and starts for Ghost's prompt: the chat's own speed waits for its
/// person, who finds it as they left it.
#[tokio::test]
async fn a_restart_in_between_changes_nothing() {
    let rig = demo();
    let chat = fast_chat(&rig).await;
    for origin in [PromptOrigin::Schedule, PromptOrigin::Person] {
        rig.manager.stop(&chat).await.expect("stop");
        eventually("the agent is gone", || {
            !rig.manager.shared().live.contains(&chat)
        })
        .await;
        assert_eq!(shown(&rig, &chat).await, Some(FAST), "while it is stopped");
        rig.manager
            .send_from(&chat, "/echo again".into(), origin)
            .await
            .expect("send");
        eventually("the prompt went", || {
            rig.statuses.status(&chat) == Some(SessionStatus::Ready)
        })
        .await;
    }
    assert_eq!(
        finished(&rig, &chat, 2).await,
        [ordinary(PromptOrigin::Schedule), fast(PromptOrigin::Person)]
    );
    assert_eq!(shown(&rig, &chat).await, Some(FAST));
    end(rig).await;
}

/// A model without speeds takes the choice away without a word, and brings it back with it. The
/// other model's own speed is its own choice.
#[tokio::test]
async fn another_model_has_its_own_speeds() {
    let rig = demo();
    let chat = fast_chat(&rig).await;
    let set = async |option: &str, value: ConfigValue| {
        rig.manager
            .set_option(&chat, option, value)
            .await
            .expect("option")
    };
    let mut expected = Vec::new();
    for (model, speeds, speed) in [
        ("mock-plain", None, None),
        ("mock-smart", Some(choice("standard")), None),
        ("mock-fast", Some(FAST), Some("Fast".to_owned())),
    ] {
        set("model", choice(model)).await;
        assert_eq!(shown(&rig, &chat).await, speeds, "{model}");
        for origin in [PromptOrigin::PullRequest, PromptOrigin::Person] {
            rig.manager
                .send_from(&chat, "/echo x".into(), origin)
                .await
                .expect("send");
            expected.push((
                origin,
                speed.clone().filter(|_| origin == PromptOrigin::Person),
            ));
            assert_eq!(finished(&rig, &chat, expected.len()).await, expected);
        }
    }
    set("model", choice("mock-smart")).await;
    set("speed", choice("ultrafast")).await;
    rig.manager
        .send(&chat, "/echo faster".into())
        .await
        .expect("send");
    expected.push((PromptOrigin::Person, Some("Ultrafast".into())));
    assert_eq!(finished(&rig, &chat, expected.len()).await, expected);
    end(rig).await;
}

/// What nobody is watching goes at the ordinary speed in the person's name too, unless its sender
/// was allowed to choose another for it, which holds for that prompt alone.
#[tokio::test]
async fn a_bots_prompt_is_fast_only_when_the_bot_chose_so() {
    let rig = demo();
    let chat = chat_at(&rig, "mock-fast", "fast", ORDINARY).await;
    let send = async |speed: Option<ConfigValue>| {
        rig.manager
            .send_unattended(&chat, "/echo from a bot".into(), Vec::new(), speed)
            .await
            .expect("send");
    };
    let person = PromptOrigin::Person;
    send(None).await;
    finished(&rig, &chat, 1).await;
    send(Some(FAST)).await;
    finished(&rig, &chat, 2).await;
    assert_eq!(shown(&rig, &chat).await, Some(ORDINARY));
    // And the other way round: the chat is fast, the bot's prompt is not.
    rig.manager
        .set_option(&chat, "fast", FAST)
        .await
        .expect("fast");
    send(None).await;
    finished(&rig, &chat, 3).await;
    send(Some(ORDINARY)).await;
    finished(&rig, &chat, 4).await;
    // A speed the model does not have is the ordinary one, not the chat's.
    send(Some(choice("warp"))).await;
    finished(&rig, &chat, 5).await;
    rig.manager
        .send(&chat, "/echo mine".into())
        .await
        .expect("send");
    assert_eq!(
        finished(&rig, &chat, 6).await,
        [
            ordinary(person),
            fast(person),
            ordinary(person),
            ordinary(person),
            ordinary(person),
            fast(person)
        ]
    );
    assert_eq!(shown(&rig, &chat).await, Some(FAST));
    end(rig).await;
}

/// The queue keeps what a sender said of its prompt's speed when Ghost starts again.
#[tokio::test]
async fn a_queued_prompt_keeps_its_speed_through_a_restart_of_ghost() {
    let mut rig = demo();
    let chat = fast_chat(&rig).await;
    hang(&rig, &chat).await;
    for speed in [None, Some(FAST)] {
        rig.manager
            .send_unattended(&chat, "/echo queued".into(), Vec::new(), speed)
            .await
            .expect("queue");
    }
    super::conversation::reopen_manager(&mut rig).await;
    let saved = stored(&rig, &chat, |conn, chat| {
        crate::chatstore::rows::queued(conn, chat).expect("queue")
    })
    .await;
    assert_eq!(
        saved
            .iter()
            .map(|row| row.speed.clone())
            .collect::<Vec<_>>(),
        [
            Some(PromptSpeed::Ordinary),
            Some(PromptSpeed::Exactly(FAST))
        ]
    );
    rig.manager.resume_queue(&chat).await.expect("send them on");
    let turns = finished(&rig, &chat, 3).await;
    assert_eq!(
        turns[1..],
        [ordinary(PromptOrigin::Person), fast(PromptOrigin::Person)]
    );
    end(rig).await;
}

/// The scripted agent, with a switch for its speed.
fn speeds(on: bool) -> Vec<ConfigOption> {
    vec![ConfigOption {
        id: "fast".into(),
        name: "Fast mode".into(),
        description: None,
        category: ConfigCategory::Speed,
        kind: ConfigKind::Toggle { current: on },
        pending: None,
        note: None,
        unavailable: None,
    }]
}

fn scripted(on: bool, steps: Vec<Step>) -> (ScriptedDriver, ScriptHandle) {
    let Step::Emit(DriverEvent::Ready(mut ready)) = ready_step("speed-native") else {
        unreachable!()
    };
    ready.capabilities.steer = true;
    ready.capabilities.resume = true;
    let mut script = vec![
        Step::Spawn(launch()),
        Step::Emit(DriverEvent::Options(speeds(on))),
        Step::Emit(DriverEvent::Ready(ready)),
    ];
    script.extend(steps);
    ScriptedDriver::new(script)
}

async fn ready_chat(rig: &Rig) -> String {
    let chat = rig.manager.create_chat("mock", &rig.folder).await.unwrap();
    status(rig, &chat.id, SessionStatus::Ready).await;
    chat.id
}

/// The rule the next prompt went with.
async fn prompted(handle: &ScriptHandle) -> (String, PromptSpeed) {
    let LoggedCommand::Prompt { turn_id, speed, .. } = tokio::time::timeout(
        Duration::from_secs(30),
        handle.wait_for(CommandMatch::Prompt),
    )
    .await
    .expect("a prompt") else {
        panic!("prompt")
    };
    (turn_id, speed)
}

fn done() -> Step {
    Step::EndTurn {
        stop_reason: StopReason::EndTurn,
        usage: None,
        error: None,
    }
}

fn failed(kind: ErrorKind, message: &str) -> Step {
    Step::EndTurn {
        stop_reason: StopReason::Error,
        usage: None,
        error: Some(DriverError {
            kind,
            message: message.into(),
            detail: None,
        }),
    }
}

/// A turn the person runs fast is theirs: what Ghost has to say does not join it, and does not
/// stop it either. Their own words join it, and into an ordinary turn everybody's do.
#[tokio::test]
async fn ghosts_words_do_not_join_a_fast_turn() {
    use actor::WorkerMode;
    for on in [true, false] {
        let (driver, handle) = scripted(on, Vec::new());
        handle.set_steer_reply(SteerResult::Accepted);
        let rig = rig(vec![driver], WriterConfig::STANDARD, Knobs::STANDARD);
        let chat = ready_chat(&rig).await;
        rig.manager.send(&chat, "Work".into()).await.expect("send");
        let (turn, speed) = prompted(&handle).await;
        assert_eq!(speed, PromptSpeed::Chosen);
        let steer = |mode| {
            rig.manager
                .deliver_worker_message(&chat, "Mind the tests".into(), mode)
        };
        let forced = steer(WorkerMode::Steer).await;
        let auto = steer(WorkerMode::Auto).await.expect("delivered or queued");
        if on {
            assert!(forced.unwrap_err().contains("faster"));
            assert!(auto.contains("Queued"), "{auto}");
        } else {
            assert!(forced.unwrap().contains("running turn"));
            assert!(auto.contains("running turn"), "{auto}");
        }
        let mine = rig
            .manager
            .composer_steer(
                &chat,
                turn,
                ComposerInput {
                    text: "And the docs".into(),
                    ..Default::default()
                },
            )
            .await
            .expect("the person's own words");
        assert_eq!(mine.state, SteeringState::Accepted);
        assert!(
            !handle
                .commands()
                .iter()
                .any(|command| matches!(command, LoggedCommand::Interrupt))
        );
        end(rig).await;
    }
}

/// The person turns the speed up while a turn of theirs runs at the ordinary one: from then on it
/// may be fast, so Ghost's words wait.
#[tokio::test]
async fn a_turn_that_got_fast_takes_no_more_of_ghosts_words() {
    use actor::WorkerMode;
    let (driver, handle) = scripted(false, Vec::new());
    handle.set_steer_reply(SteerResult::Accepted);
    let rig = rig(vec![driver], WriterConfig::STANDARD, Knobs::STANDARD);
    let chat = ready_chat(&rig).await;
    rig.manager.send(&chat, "Work".into()).await.expect("send");
    let (turn, _) = prompted(&handle).await;
    let steer = || {
        rig.manager
            .deliver_worker_message(&chat, "Mind the tests".into(), WorkerMode::Steer)
    };
    assert!(steer().await.is_ok());
    // The agent says so of the running turn, whatever its options say.
    handle.emit(DriverEvent::TurnSpeed {
        turn_id: turn,
        speed: Some("Fast".into()),
    });
    eventually("the turn is known to run fast", || {
        rig.statuses.status(&chat) == Some(SessionStatus::Running)
    })
    .await;
    let mut refused = false;
    for _ in 0..200 {
        if steer().await.is_err() {
            refused = true;
            break;
        }
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    assert!(refused, "Ghost's words joined a turn that runs fast");
    end(rig).await;
}

/// An agent that does not come down from its faster speed: the prompt is not lost and does not run
/// fast. It waits with the reason, and goes with the same rule when the person sends it on.
#[tokio::test]
async fn a_prompt_that_could_not_go_at_its_speed_waits() {
    let (driver, handle) = scripted(
        true,
        vec![
            Step::Expect(CommandMatch::Prompt),
            failed(ErrorKind::NotSent, "The agent stayed at Fast."),
            Step::Expect(CommandMatch::Prompt),
            done(),
        ],
    );
    let rig = rig(vec![driver], WriterConfig::STANDARD, Knobs::STANDARD);
    let chat = ready_chat(&rig).await;
    rig.manager
        .send_unattended(&chat, "Nightly work".into(), Vec::new(), None)
        .await
        .expect("send");
    assert_eq!(prompted(&handle).await.1, PromptSpeed::Ordinary);
    status(&rig, &chat, SessionStatus::Ready).await;
    let sink = Arc::new(Sink::default());
    let attach = rig.manager.attach(&chat, sink).await.expect("attach");
    let queue = &attach.snapshot.session.queue_wait;
    assert_eq!(
        *queue,
        Some(QueueWait::Held {
            after: HoldCause::Error
        })
    );
    assert_eq!(attach.snapshot.queue.len(), 1);
    assert!(attach.snapshot.queue[0].held);
    let error = attach.snapshot.last_error.clone().expect("why");
    assert_eq!(error.kind, ErrorKind::NotSent);
    assert_eq!(error.message, "The agent stayed at Fast.");
    rig.manager.resume_queue(&chat).await.expect("send it on");
    assert_eq!(prompted(&handle).await.1, PromptSpeed::Ordinary);
    end(rig).await;
}

/// A usage limit stops a prompt a bot was allowed to run fast. What Ghost sends to carry on is not
/// that prompt, so it goes at the ordinary speed.
#[tokio::test]
async fn carrying_on_after_a_limit_is_not_fast() {
    let (driver, handle) = scripted(
        true,
        vec![
            Step::Expect(CommandMatch::Prompt),
            failed(ErrorKind::UsageLimit, "You've hit your limit"),
            Step::Expect(CommandMatch::Prompt),
            done(),
        ],
    );
    let rig = rig(vec![driver], WriterConfig::STANDARD, Knobs::STANDARD);
    let chat = ready_chat(&rig).await;
    rig.manager
        .send_unattended(&chat, "Do it fast".into(), Vec::new(), Some(FAST))
        .await
        .expect("send");
    assert_eq!(prompted(&handle).await.1, PromptSpeed::Exactly(FAST));
    status(&rig, &chat, SessionStatus::Ready).await;
    rig.manager.resume_queue(&chat).await.expect("carry on");
    assert_eq!(prompted(&handle).await.1, PromptSpeed::Ordinary);
    assert_eq!(
        finished(&rig, &chat, 2).await[1].0,
        PromptOrigin::Continuation
    );
    end(rig).await;
}

/// Another agent is another bill: it starts at its ordinary speed. The one the chat came from has
/// its own choice again when the chat goes back.
#[tokio::test]
async fn a_handoff_does_not_take_the_speed_along() {
    let mut rig = demo();
    let mut other = ghost_agents::get("mock").expect("mock").clone();
    other.id = "mock-other";
    let fixed = |spec| {
        FixedAgent::new(
            spec,
            ghost_protocol::session::Availability::Ready {
                version: None,
                path: "fixture".into(),
            },
            Some(launch()),
        )
    };
    let shared = &mut Arc::get_mut(&mut rig.manager.inner)
        .expect("only owner")
        .shared;
    Arc::get_mut(shared).expect("no actors").deps.detector = Detector::fixed(vec![
        fixed(ghost_agents::get("mock").unwrap().clone()),
        fixed(other),
    ]);
    let chat = fast_chat(&rig).await;
    rig.manager
        .send(&chat, "/echo one".into())
        .await
        .expect("send");
    finished(&rig, &chat, 1).await;
    for (count, agent) in [(2, "mock-other"), (3, "mock")] {
        rig.manager.stop(&chat).await.expect("stop");
        eventually("the agent is gone", || {
            !rig.manager.shared().live.contains(&chat)
        })
        .await;
        let switch = rig
            .manager
            .continuation_preview(
                &chat,
                ContinuationAction::SwitchAgent {
                    agent_id: agent.into(),
                },
            )
            .await
            .expect("preview");
        rig.manager
            .continuation_apply(&chat, &switch.token)
            .await
            .expect("switch");
        rig.manager
            .send(&chat, "/echo two".into())
            .await
            .expect("send");
        finished(&rig, &chat, count).await;
        if agent == "mock-other" {
            // The same model with it, at its ordinary speed.
            rig.manager
                .set_option(&chat, "model", choice("mock-fast"))
                .await
                .expect("model");
            assert_eq!(shown(&rig, &chat).await, Some(ORDINARY));
        }
    }
    assert_eq!(
        turns(&rig, &chat).await,
        [
            fast(PromptOrigin::Person),
            ordinary(PromptOrigin::Person),
            fast(PromptOrigin::Person)
        ]
    );
    end(rig).await;
}

/// How often the chat warned that a turn ran fast unasked.
async fn warnings(rig: &Rig, chat: &str) -> Vec<String> {
    stored(rig, chat, |conn, chat| {
        let mut read = conn
            .prepare("SELECT json_extract(payload,'$.message') FROM events WHERE chat_id=?1 AND kind='notice' AND json_extract(payload,'$.level')='warning' ORDER BY seq")
            .expect("events");
        read.query_map([chat], |row| row.get::<_, String>(0))
            .expect("rows")
            .map(|row| row.expect("row"))
            .collect()
    })
    .await
}

/// What an agent says of its own speed is believed over what it was told: the turn is marked with
/// the faster speed it had for any part, and when Ghost asked for the ordinary one the chat says so
/// once.
#[tokio::test]
async fn an_agent_that_runs_fast_unasked_is_told_on() {
    let reports = |speeds: &[Option<&str>]| -> Vec<Step> {
        let mut steps = vec![Step::Expect(CommandMatch::Prompt)];
        steps.extend(speeds.iter().map(|speed| {
            Step::EmitInTurn(DriverEvent::TurnSpeed {
                turn_id: String::new(),
                speed: speed.map(str::to_owned),
            })
        }));
        steps.push(done());
        steps
    };
    let mut script = reports(&[Some("Fast"), None, Some("Fast"), None]);
    script.extend(reports(&[Some("Fast")]));
    script.extend(reports(&[Some("Fast")]));
    script.extend(reports(&[]));
    let (driver, _handle) = scripted(true, script);
    let rig = rig(vec![driver], WriterConfig::STANDARD, Knobs::STANDARD);
    let chat = ready_chat(&rig).await;
    rig.manager
        .send_from(&chat, "Report".into(), PromptOrigin::Project)
        .await
        .expect("send");
    finished(&rig, &chat, 1).await;
    let said = warnings(&rig, &chat).await;
    assert_eq!(said.len(), 1, "{said:?}");
    assert!(said[0].contains("Fast") && said[0].contains("ordinary speed"));
    // The person asked for it, and so did a sender who may.
    rig.manager.send(&chat, "Mine".into()).await.expect("send");
    finished(&rig, &chat, 2).await;
    rig.manager
        .send_unattended(&chat, "Allowed".into(), Vec::new(), Some(FAST))
        .await
        .expect("send");
    finished(&rig, &chat, 3).await;
    rig.manager.send(&chat, "Last".into()).await.expect("send");
    assert_eq!(
        finished(&rig, &chat, 4).await,
        [
            fast(PromptOrigin::Project),
            fast(PromptOrigin::Person),
            fast(PromptOrigin::Person),
            ordinary(PromptOrigin::Person)
        ]
    );
    assert_eq!(warnings(&rig, &chat).await.len(), 1);
    end(rig).await;
}

/// The speed the chat's next start asks its agent for.
async fn saved_speed(rig: &Rig, chat: &str) -> Option<ConfigValue> {
    stored(rig, chat, |conn, chat| {
        let json: String = conn
            .query_row(
                "SELECT config_json FROM agent_sessions WHERE chat_id=?1",
                [chat],
                |row| row.get(0),
            )
            .expect("the session");
        serde_json::from_str::<std::collections::BTreeMap<String, ConfigValue>>(&json)
            .expect("options")
            .remove("fast")
    })
    .await
}

/// An agent that takes Fast back for good (nobody pays for it) is not asked for it at every start.
/// One that shows a list from before the choice changes nothing, and nor does one that gets faster
/// by itself: what a start asks for is what the person chose.
#[tokio::test]
async fn a_chat_does_not_ask_again_for_a_speed_its_agent_took_back() {
    let (driver, handle) = scripted(false, Vec::new());
    let rig = rig(vec![driver], WriterConfig::STANDARD, Knobs::STANDARD);
    let chat = ready_chat(&rig).await;
    rig.manager
        .set_option(&chat, "fast", FAST)
        .await
        .expect("fast");
    assert_eq!(saved_speed(&rig, &chat).await, Some(FAST));
    let show = async |on: bool| {
        handle.emit(DriverEvent::Options(speeds(on)));
        for _ in 0..1_000 {
            if shown(&rig, &chat).await == Some(ConfigValue::Toggle { value: on }) {
                return;
            }
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        panic!("the list did not arrive");
    };
    // From before the choice: the agent's own list for it is still on its way.
    show(false).await;
    assert_eq!(saved_speed(&rig, &chat).await, Some(FAST));
    show(true).await;
    assert_eq!(saved_speed(&rig, &chat).await, Some(FAST));
    show(false).await;
    assert_eq!(saved_speed(&rig, &chat).await, Some(ORDINARY));
    show(true).await;
    assert_eq!(saved_speed(&rig, &chat).await, Some(ORDINARY));
    end(rig).await;
}

/// The names of a list say which speed is the ordinary one; the chat's own choice may be any.
#[tokio::test]
async fn a_list_of_speeds_keeps_the_rule_too() {
    let rig = demo();
    for (value, ran) in [
        ("standard", None),
        ("fast", Some("Fast")),
        ("ultrafast", Some("Ultrafast")),
    ] {
        let chat = chat_at(&rig, "mock-smart", "speed", choice(value)).await;
        rig.manager
            .send_from(&chat, "/echo x".into(), PromptOrigin::Project)
            .await
            .expect("send");
        finished(&rig, &chat, 1).await;
        rig.manager
            .send(&chat, "/echo x".into())
            .await
            .expect("send");
        assert_eq!(
            finished(&rig, &chat, 2).await,
            [
                ordinary(PromptOrigin::Project),
                (PromptOrigin::Person, ran.map(str::to_owned))
            ]
        );
        assert_eq!(shown(&rig, &chat).await, Some(choice(value)));
    }
    let list = |choices: &[&str]| ConfigOption {
        kind: ConfigKind::Select {
            current: "fast".into(),
            choices: choices
                .iter()
                .map(|value| ConfigChoice {
                    value: (*value).into(),
                    name: (*value).into(),
                    description: None,
                    group: None,
                })
                .collect(),
        },
        ..speeds(true).remove(0)
    };
    assert_eq!(
        PromptSpeed::Ordinary.value(&list(&["fast", "standard"]), &choice("fast")),
        choice("standard")
    );
    end(rig).await;
}
