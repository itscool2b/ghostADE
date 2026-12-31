use super::*;
use ghost_drivers::driver::{DriverCommand, LoggedCommand, SteerResult};
use ghost_drivers::testing::ScriptHandle;
use ghost_protocol::{
    PromptPart,
    composer::{ComposerInput, SteeringState},
};

fn driver(supported: bool) -> (ScriptedDriver, ScriptHandle) {
    let Step::Emit(DriverEvent::Ready(mut ready)) = ready_step("steering-native") else {
        unreachable!()
    };
    ready.capabilities.steer = supported;
    ScriptedDriver::new(vec![
        Step::Spawn(launch()),
        Step::Emit(DriverEvent::Ready(ready)),
    ])
}

async fn open(rig: &Rig, handle: &ScriptHandle) -> (String, String) {
    let chat = rig.manager.create_chat("mock", &rig.folder).await.unwrap();
    status(rig, &chat.id, SessionStatus::Ready).await;
    rig.manager
        .send(&chat.id, "Original prompt".into())
        .await
        .unwrap();
    let LoggedCommand::Prompt { turn_id, .. } = handle.wait_for(CommandMatch::Prompt).await else {
        panic!("prompt")
    };
    (chat.id, turn_id)
}

fn input(text: &str) -> ComposerInput {
    ComposerInput {
        text: text.into(),
        ..Default::default()
    }
}

#[tokio::test]
async fn steering_saves_exact_input_before_delivery_and_preserves_accepted_context() {
    let (driver, handle) = driver(true);
    handle.set_steer_reply(SteerResult::Accepted);
    let rig = rig(vec![driver], WriterConfig::STANDARD, Knobs::STANDARD);
    let (chat, turn) = open(&rig, &handle).await;
    let ack = rig
        .manager
        .composer_steer(&chat, turn.clone(), input("Focus on tests"))
        .await
        .unwrap();
    assert_eq!(ack.state, SteeringState::Accepted);
    let LoggedCommand::Steer {
        message_id,
        turn_id,
        parts,
    } = handle.wait_for(CommandMatch::Steer).await
    else {
        panic!("steer")
    };
    assert_eq!(turn_id, turn);
    assert_eq!(message_id, ack.message_id);
    assert_eq!(
        parts,
        vec![PromptPart::Text {
            text: "Focus on tests".into()
        }]
    );
    // The reply is from the driver. A direct saved read uses a second channel
    // and can overtake the actor's writes. Read the live chat through the actor first.
    let history = rig
        .manager
        .history(&chat, u32::MAX, Some(64 * 1024))
        .await
        .unwrap();
    assert_eq!(history.unsaved_from, None);
    let message_id = ack.message_id;
    let check = message_id.clone();
    let (report, saved) = tokio::sync::oneshot::channel();
    rig.store.with_store(move |store| {
        let pending: bool = store.conn().query_row(
            "SELECT EXISTS(SELECT 1 FROM events WHERE kind='steering_status'
             AND json_extract(payload,'$.message_id')=?1 AND json_extract(payload,'$.state')='pending')",
            [&check], |row| row.get(0),
        ).unwrap();
        report.send(pending).unwrap();
    });
    assert!(saved.await.unwrap());
    let context = rig
        .store
        .conversation(
            crate::chatstore::conversation::ConversationCommand::Snapshot {
                chat_id: chat.clone(),
                selected: Some(turn.clone()),
                target_agent: None,
                include_selected: true,
            },
        )
        .await
        .unwrap();
    let crate::chatstore::conversation::ConversationReply::Snapshot(context) = context else {
        panic!("snapshot")
    };
    assert_eq!(
        context.selected.as_ref().unwrap().prompt,
        "Original prompt\n\nFocus on tests"
    );
    assert_eq!(context.selected.as_ref().unwrap().parts.len(), 2);
    rig.manager.shutdown_all(Duration::from_secs(5)).await;
    assert!(rig.store.shutdown(Duration::from_secs(30)).await);
    drop(rig.manager);
    drop(rig.store);

    // Check the committed outcome and the exact input after reopening the profile.
    let _owner = ProfileOwner::acquire(&rig.profile).unwrap();
    let (reopened, _) = Store::open(&rig.profile).unwrap();
    let (state, json): (String, String) = reopened
        .conn()
        .query_row(
            "SELECT state,parts_json FROM steering_inputs WHERE message_id=?1",
            [&message_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!(state, "accepted");
    assert_eq!(
        serde_json::from_str::<Vec<PromptPart>>(&json).unwrap(),
        parts
    );
}

#[tokio::test]
async fn steering_rejection_stays_visible_but_never_enters_retry_context() {
    let (driver, handle) = driver(true);
    handle.set_steer_reply(SteerResult::Rejected {
        message: "Native review cannot be steered.".into(),
    });
    let rig = rig(vec![driver], WriterConfig::STANDARD, Knobs::STANDARD);
    let (chat, turn) = open(&rig, &handle).await;
    assert!(
        rig.manager
            .composer_steer(&chat, "stale-turn".into(), input("stale"))
            .await
            .is_err()
    );
    let ack = rig
        .manager
        .composer_steer(&chat, turn.clone(), input("Undelivered text"))
        .await
        .unwrap();
    assert_eq!(ack.state, SteeringState::Rejected);
    let context = rig
        .store
        .conversation(
            crate::chatstore::conversation::ConversationCommand::Snapshot {
                chat_id: chat.clone(),
                selected: Some(turn),
                target_agent: None,
                include_selected: true,
            },
        )
        .await
        .unwrap();
    let crate::chatstore::conversation::ConversationReply::Snapshot(context) = context else {
        panic!("snapshot")
    };
    assert_eq!(context.selected.as_ref().unwrap().prompt, "Original prompt");
    assert_eq!(context.selected.as_ref().unwrap().parts.len(), 1);
    assert_eq!(
        handle
            .commands()
            .iter()
            .filter(|cmd| matches!(cmd, LoggedCommand::Steer { .. }))
            .count(),
        1
    );
    rig.manager.shutdown_all(Duration::from_secs(5)).await;
}

#[tokio::test]
async fn unsupported_steering_never_becomes_a_queued_prompt() {
    let (driver, handle) = driver(false);
    let rig = rig(vec![driver], WriterConfig::STANDARD, Knobs::STANDARD);
    let (chat, turn) = open(&rig, &handle).await;
    assert!(
        rig.manager
            .composer_steer(&chat, turn, input("Do not queue"))
            .await
            .is_err()
    );
    assert_eq!(
        handle
            .commands()
            .iter()
            .filter(|cmd| matches!(cmd, LoggedCommand::Prompt { .. }))
            .count(),
        1
    );
    assert!(
        !handle
            .commands()
            .iter()
            .any(|cmd| matches!(cmd, LoggedCommand::Steer { .. }))
    );
    rig.manager.shutdown_all(Duration::from_secs(5)).await;
}

struct LateSteering {
    prompts: mpsc::UnboundedSender<String>,
    release: Arc<tokio::sync::Notify>,
}
impl AgentDriver for LateSteering {
    fn run(self: Box<Self>, mut ctx: DriverContext) -> BoxFuture<'static, DriverExit> {
        async move {
            let Step::Emit(DriverEvent::Ready(mut ready)) = ready_step("late-steering") else {
                unreachable!()
            };
            ready.capabilities.steer = true;
            let event = DriverEvent::Ready(ready);
            ctx.events
                .reserve(event.approx_bytes())
                .await
                .unwrap()
                .send(event);
            while let Some(command) = ctx.commands.recv().await {
                match command {
                    DriverCommand::Prompt { turn, .. } => {
                        let _ = self.prompts.send(turn.turn_id);
                    }
                    DriverCommand::Steer { turn_id, reply, .. } => {
                        let event = DriverEvent::TurnEnded {
                            turn_id,
                            stop_reason: StopReason::EndTurn,
                            usage: None,
                            error: None,
                        };
                        ctx.events
                            .reserve(event.approx_bytes())
                            .await
                            .unwrap()
                            .send(event);
                        self.release.notified().await;
                        let _ = reply.send(SteerResult::Accepted);
                    }
                    DriverCommand::SetAutonomy { autonomy, reply } => {
                        let _ = reply.send(Ok(ghost_protocol::AutonomyState {
                            requested: autonomy,
                            native_mode: None,
                            auto_answer: ghost_protocol::AutoAnswer::Never,
                            note: None,
                        }));
                    }
                    DriverCommand::Shutdown { .. } => break,
                    _ => {}
                }
            }
            DriverExit::Closed
        }
        .boxed()
    }
}

#[tokio::test]
async fn turn_compaction_waits_for_the_final_late_steering_event() {
    let (prompts, mut received) = mpsc::unbounded_channel();
    let release = Arc::new(tokio::sync::Notify::new());
    let factory = Arc::new(OneDriver(Mutex::new(Some(Box::new(LateSteering {
        prompts,
        release: release.clone(),
    })))));
    let rig = rig_with(factory, WriterConfig::STANDARD, Knobs::STANDARD);
    let chat = rig.manager.create_chat("mock", &rig.folder).await.unwrap();
    status(&rig, &chat.id, SessionStatus::Ready).await;
    rig.manager.send(&chat.id, "Original".into()).await.unwrap();
    let turn = received.recv().await.unwrap();
    let manager = rig.manager.clone();
    let chat_id = chat.id.clone();
    let turn_id = turn.clone();
    let steering = tokio::spawn(async move {
        manager
            .composer_steer(&chat_id, turn_id, input("Late accepted input"))
            .await
    });
    status(&rig, &chat.id, SessionStatus::Ready).await;
    rig.manager
        .history(&chat.id, u32::MAX, Some(64 * 1024))
        .await
        .unwrap();
    let check = turn.clone();
    rig.store.with_store(move |store| {
        let (state, compacted): (String, Option<i64>) = store
            .conn()
            .query_row(
                "SELECT status,compacted_at FROM turns WHERE id=?1",
                [check],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!(state, "completed");
        assert!(compacted.is_none());
    });
    release.notify_one();
    assert_eq!(
        steering.await.unwrap().unwrap().state,
        SteeringState::Accepted
    );
    rig.manager
        .history(&chat.id, u32::MAX, Some(64 * 1024))
        .await
        .unwrap();
    rig.store.with_store(move|store|{
        let (compacted,last):(Option<i64>,u32)=store.conn().query_row("SELECT compacted_at,last_event_seq FROM turns WHERE id=?1",[&turn],|r|Ok((r.get(0)?,r.get(1)?))).unwrap();
        let final_seq:u32=store.conn().query_row("SELECT seq FROM events WHERE turn_id=?1 AND kind='steering_status' AND json_extract(payload,'$.state')='accepted'",[turn],|r|r.get(0)).unwrap();
        assert!(compacted.is_some());assert_eq!(last,final_seq);
    });
    rig.manager.shutdown_all(Duration::from_secs(5)).await;
}

fn crashed() -> DriverExit {
    DriverExit::Crashed {
        exit: None,
        stderr_tail: String::new(),
    }
}

/// An agent that never answers a message and dies on command, the answer still open.
struct SilentAgent {
    prompts: mpsc::UnboundedSender<String>,
    dies: Arc<tokio::sync::Notify>,
}
impl AgentDriver for SilentAgent {
    fn run(self: Box<Self>, mut ctx: DriverContext) -> BoxFuture<'static, DriverExit> {
        async move {
            let Step::Emit(DriverEvent::Ready(mut ready)) = ready_step("silent") else {
                unreachable!()
            };
            ready.capabilities.steer = true;
            let event = DriverEvent::Ready(ready);
            ctx.events
                .reserve(event.approx_bytes())
                .await
                .unwrap()
                .send(event);
            let mut unanswered = Vec::new();
            loop {
                let command = tokio::select! {
                    command = ctx.commands.recv() => command,
                    () = self.dies.notified() => return crashed(),
                };
                match command {
                    Some(DriverCommand::Prompt { turn, .. }) => {
                        let _ = self.prompts.send(turn.turn_id);
                    }
                    Some(DriverCommand::Steer { reply, .. }) => {
                        unanswered.push(reply);
                        self.dies.notify_one();
                    }
                    Some(DriverCommand::Shutdown { .. }) | None => return DriverExit::Closed,
                    Some(_) => {}
                }
            }
        }
        .boxed()
    }
}

/// The agent dies before it answered for a message from the message box: its sender still has the
/// words and hears that nobody knows, and Ghost queues nothing they did not ask for.
#[tokio::test]
async fn a_message_never_answered_stays_with_its_sender() {
    let (prompts, mut received) = mpsc::unbounded_channel();
    let factory = Arc::new(OneDriver(Mutex::new(Some(Box::new(SilentAgent {
        prompts,
        dies: Arc::new(tokio::sync::Notify::new()),
    })))));
    let rig = rig_with(factory, WriterConfig::STANDARD, Knobs::STANDARD);
    let chat = rig.manager.create_chat("mock", &rig.folder).await.unwrap();
    status(&rig, &chat.id, SessionStatus::Ready).await;
    rig.manager.send(&chat.id, "Original".into()).await.unwrap();
    let turn = received.recv().await.unwrap();
    let ack = rig
        .manager
        .composer_steer(&chat.id, turn, input("Anybody there?"))
        .await
        .unwrap();
    assert_eq!(ack.state, SteeringState::Unconfirmed);
    assert!(ack.detail.is_some_and(|why| !why.is_empty()));
    status(&rig, &chat.id, SessionStatus::Stopped).await;
    let attach = rig
        .manager
        .attach(&chat.id, Arc::new(Sink::default()))
        .await
        .unwrap();
    assert!(attach.snapshot.queue.is_empty());
    rig.manager.shutdown_all(Duration::from_secs(5)).await;
}

/// The agent dies while a message for it is still being stored. It was never sent, its sender
/// hears so, and the store learns it as soon as it knows the message.
#[tokio::test]
async fn a_message_the_agent_never_got_is_not_left_pending() {
    let (driver, handle) = driver(true);
    let rig = rig(vec![driver], WriterConfig::STANDARD, Knobs::STANDARD);
    let (chat, turn) = open(&rig, &handle).await;
    assert!(rig.store.barrier().await);
    let (release, held) = std::sync::mpsc::channel::<()>();
    rig.store.with_store(move |_| {
        let _ = held.recv_timeout(Duration::from_secs(30));
    });
    let (reply, answer) = oneshot::channel();
    let sent = rig.manager.actor(&chat).send(ChatMsg::Steer {
        sender: None,
        expected_turn_id: turn,
        text: "Too late".into(),
        parts: vec![PromptPart::Text {
            text: "Too late".into(),
        }],
        reply,
    });
    assert!(sent.is_ok());
    handle.exit(crashed());
    let ack = answer.await.unwrap().unwrap();
    assert_eq!(ack.state, SteeringState::Rejected);
    assert_eq!(
        ack.detail.as_deref(),
        Some("The agent stopped before this message was sent.")
    );
    drop(release);
    let deadline = std::time::Instant::now() + Duration::from_secs(20);
    loop {
        let id = ack.message_id.clone();
        let (found, state) = oneshot::channel();
        rig.store.with_store(move |store| {
            let state = store.conn().query_row(
                "SELECT state FROM steering_inputs WHERE message_id=?1",
                [id],
                |row| row.get::<_, String>(0),
            );
            let _ = found.send(state.ok());
        });
        if state.await.unwrap().as_deref() == Some("rejected") {
            break;
        }
        assert!(std::time::Instant::now() < deadline, "it stayed pending");
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    assert!(
        !handle
            .commands()
            .iter()
            .any(|command| matches!(command, LoggedCommand::Steer { .. }))
    );
    rig.manager.shutdown_all(Duration::from_secs(5)).await;
}

/// A worker that has the coordinator's message and reads it at its next step: delivered, and
/// nothing of it is interrupted.
#[tokio::test]
async fn coordinator_hears_that_the_worker_has_its_message() {
    use actor::WorkerMode;
    let (driver, handle) = driver(true);
    handle.set_steer_reply(SteerResult::Waiting);
    let rig = rig(vec![driver], WriterConfig::STANDARD, Knobs::STANDARD);
    let (chat, _) = open(&rig, &handle).await;
    for mode in [WorkerMode::Auto, WorkerMode::Steer] {
        let heard = rig
            .manager
            .deliver_worker_message(&chat, "Revise the tests".into(), mode)
            .await;
        assert_eq!(heard, Ok("Delivered to the running turn."));
    }
    let commands = handle.commands();
    let count = |which: fn(&LoggedCommand) -> bool| commands.iter().filter(|c| which(c)).count();
    assert_eq!(count(|c| matches!(c, LoggedCommand::Steer { .. })), 2);
    assert_eq!(count(|c| matches!(c, LoggedCommand::Interrupt)), 0);
    rig.manager.shutdown_all(Duration::from_secs(5)).await;
}

#[tokio::test]
async fn coordinator_steers_once_and_never_retries_uncertain_delivery() {
    use actor::WorkerMode;
    let (driver, handle) = driver(true);
    let rig = rig(vec![driver], WriterConfig::STANDARD, Knobs::STANDARD);
    let (chat, turn) = open(&rig, &handle).await;
    handle.set_steer_reply(SteerResult::Accepted);
    let send = |mode| {
        rig.manager
            .deliver_worker_message(&chat, "Revise the tests".into(), mode)
    };
    assert!(
        send(WorkerMode::Auto)
            .await
            .unwrap()
            .contains("running turn")
    );
    let LoggedCommand::Steer {
        turn_id,
        message_id,
        ..
    } = handle.wait_for(CommandMatch::Steer).await
    else {
        panic!("expected steering")
    };
    assert_eq!(turn_id, turn);
    assert!(message_id.starts_with("project."));
    handle.set_steer_reply(SteerResult::Unconfirmed {
        message: "lost acknowledgement".into(),
    });
    assert!(
        send(WorkerMode::Steer)
            .await
            .unwrap_err()
            .contains("Do not resend")
    );
    handle.set_steer_reply(SteerResult::Rejected {
        message: "too late".into(),
    });
    assert!(
        send(WorkerMode::Auto)
            .await
            .unwrap_err()
            .contains("Nothing queued")
    );
    assert!(send(WorkerMode::Queue).await.unwrap().contains("Queued"));
    assert!(send(WorkerMode::Redirect).await.is_err());
    assert_eq!(
        handle
            .commands()
            .iter()
            .filter(|cmd| matches!(cmd, LoggedCommand::Steer { .. }))
            .count(),
        3
    );
    assert!(
        !handle
            .commands()
            .iter()
            .any(|cmd| matches!(cmd, LoggedCommand::Interrupt))
    );
    rig.manager.shutdown_all(Duration::from_secs(5)).await;
}

#[tokio::test]
async fn coordinator_redirects_only_when_the_driver_can_interrupt() {
    use actor::WorkerMode;
    for interrupt in [false, true] {
        let Step::Emit(DriverEvent::Ready(mut ready)) = ready_step("worker") else {
            unreachable!()
        };
        ready.capabilities.interrupt = interrupt;
        let (driver, handle) = ScriptedDriver::new(vec![
            Step::Spawn(launch()),
            Step::Emit(DriverEvent::Ready(ready)),
        ]);
        let rig = rig(vec![driver], WriterConfig::STANDARD, Knobs::STANDARD);
        let (chat, _) = open(&rig, &handle).await;
        let send = |mode| {
            rig.manager
                .deliver_worker_message(&chat, "Use the new spec".into(), mode)
        };
        assert!(send(WorkerMode::Steer).await.is_err());
        let result = send(WorkerMode::Auto).await;
        if interrupt {
            assert!(result.unwrap().contains("Interrupt requested"));
            handle.wait_for(CommandMatch::Interrupt).await;
        } else {
            assert!(result.is_err());
            assert!(send(WorkerMode::Queue).await.unwrap().contains("Queued"));
        }
        rig.manager.shutdown_all(Duration::from_secs(5)).await;
    }
}
