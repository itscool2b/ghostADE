//! The gate that whoever closes Ghost closes first (`closing.rs`): nothing new begins, what runs
//! goes on, and what was held back meanwhile goes once it opens again.

use super::*;
use crate::onboarding::GeneralPreferences;
use ghost_drivers::driver::LoggedCommand;
use ghost_drivers::testing::ScriptHandle;
use ghost_protocol::tasks::{BackgroundTask, TaskKind, TaskStatus};

/// An agent that takes two prompts. The test ends their turns.
fn two_prompts(native: &str) -> (ScriptedDriver, ScriptHandle) {
    ScriptedDriver::new(vec![
        ready_step(native),
        Step::Expect(CommandMatch::Prompt),
        Step::Expect(CommandMatch::Prompt),
        Step::Expect(CommandMatch::Shutdown),
        Step::Exit(DriverExit::Closed),
    ])
}

/// A chat whose agent never ran.
async fn asleep(rig: &Rig) -> String {
    rig.store
        .create_chat(NewChat {
            agent_host: Default::default(),
            agent_id: "mock".into(),
            folder: rig.folder.clone(),
            device_id: "device".into(),
            now: 1,
        })
        .await
        .expect("saved chat")
        .id
}

/// A chat with a name, its agent ready.
async fn ready(rig: &Rig, title: &str) -> String {
    let chat = rig
        .manager
        .create_chat("mock", &rig.folder)
        .await
        .expect("chat")
        .id;
    status(rig, &chat, SessionStatus::Ready).await;
    rig.manager.chat_rename(&chat, title).await.expect("rename");
    chat
}

/// A command the agent of `handle` left running.
fn leaves_running(handle: &ScriptHandle, command: &str) {
    handle.emit(DriverEvent::Event {
        turn: None,
        event: GhostEvent::TaskUpdated(BackgroundTask {
            task_id: command.into(),
            kind: TaskKind::Command,
            title: command.into(),
            agent_type: None,
            tool_call_id: None,
            parent_task_id: None,
            backgrounded: true,
            status: TaskStatus::Running,
            activity: None,
            tool_uses: None,
            tokens: None,
            duration_ms: None,
            started_at: None,
            ended_at: None,
            prompt: None,
            summary: None,
            summary_truncated: None,
        }),
    });
    handle.emit(DriverEvent::BackgroundWork {
        open: 1,
        commands: 1,
    });
}

#[tokio::test]
async fn what_is_new_waits_behind_the_gate_and_what_runs_goes_on() {
    let (first, running_agent) = two_prompts("running");
    let (second, sleeping_agent) = two_prompts("sleeping");
    let rig = rig(vec![first, second], WriterConfig::STANDARD, Knobs::STANDARD);
    let manager = &rig.manager;
    let running = ready(&rig, "Site").await;
    let sleeping = asleep(&rig).await;
    manager.send(&running, "first".into()).await.expect("send");
    let LoggedCommand::Prompt { turn_id, .. } = running_agent.wait_for(CommandMatch::Prompt).await
    else {
        unreachable!("asked for a prompt");
    };

    let closing = manager.close_gate().expect("the gate was open");
    assert!(
        manager.close_gate().is_none(),
        "whoever comes second hears that Ghost closes already"
    );
    // A message to a chat that works, one that would wake a chat, and a start by itself.
    for chat in [&running, &sleeping] {
        let sent = manager.send(chat, "second".into()).await.expect("send");
        assert!(sent.queued, "it waits in its chat");
    }
    manager
        .start(&sleeping, false)
        .await
        .expect("a start waits, it does not fail");
    // The turn that runs goes on to its own end; the message behind it waits.
    running_agent.emit(DriverEvent::TurnEnded {
        turn_id,
        stop_reason: StopReason::EndTurn,
        usage: None,
        error: None,
    });
    status(&rig, &running, SessionStatus::Ready).await;
    tokio::time::sleep(Duration::from_millis(150)).await;
    assert_eq!(running_agent.commands().len(), 1);
    assert!(
        !manager.shared().live.contains(&sleeping),
        "nothing started, and nothing keeps a place among the running agents"
    );

    // Ghost stays open after all: both messages go.
    drop(closing);
    running_agent.wait_for(CommandMatch::Prompt).await;
    sleeping_agent.wait_for(CommandMatch::Prompt).await;
    assert!(manager.close_gate().is_some(), "it can be closed again");
    let _ = manager.shutdown_all(Duration::from_secs(5)).await;
}

#[tokio::test]
async fn a_quit_behind_the_gate_starts_nothing_and_keeps_what_was_sent() {
    let (driver, agent) = two_prompts("sleeping");
    let rig = rig(vec![driver], WriterConfig::STANDARD, Knobs::STANDARD);
    let chat = asleep(&rig).await;
    let closing = rig.manager.close_gate().expect("the gate was open");
    rig.manager
        .send(&chat, "for later".into())
        .await
        .expect("send");
    let _ = rig.manager.shutdown_all(Duration::from_secs(5)).await;
    // The guard goes with the program. It must not wake a chat on its way out.
    drop(closing);
    tokio::time::sleep(Duration::from_millis(150)).await;
    assert!(agent.commands().is_empty());
    assert!(!rig.manager.shared().live.contains(&chat));
    assert!(matches!(
        rig.manager.begin(WorkKind::Commit, Of::Nobody),
        Err(SessionError::ShuttingDown)
    ));
    let queue = rig.store.load_chat(&chat).await.expect("chat").queue;
    assert_eq!(queue.len(), 1, "the message is saved in its chat");
}

#[tokio::test]
async fn a_commit_under_way_is_waited_for_by_name_and_a_new_one_is_refused() {
    let mut rig = rig(vec![], WriterConfig::STANDARD, Knobs::STANDARD);
    super::worktree_guards::enable_worktree_fixture(&mut rig).await;
    for (key, value) in [
        ("user.name", "Fixture"),
        ("user.email", "fixture@localhost"),
        ("commit.gpgSign", "false"),
    ] {
        super::project_tools::fixture_git(&rig.folder, &["config", key, value]).await;
    }
    let manager = &rig.manager;
    let chat = asleep(&rig).await;
    std::fs::write(rig.folder.join("note.txt"), "committed\n").expect("file");
    let preview = manager
        .git_commit_preview(
            &chat,
            ghost_protocol::git::CommitInput {
                message: "Add a note".into(),
                paths: vec!["note.txt".into()],
            },
        )
        .await
        .expect("commit review");

    let under_way = manager
        .begin(WorkKind::Commit, Of::Chat(chat.clone()))
        .expect("the gate is open");
    let closing = manager.close_gate().expect("the gate was open");
    let mut changes = manager.unfinished_changes();
    changes.borrow_and_update();
    // The chat is named even though its agent never ran since Ghost started.
    let finishing = manager.unfinished().await;
    assert_eq!(finishing.len(), 1);
    assert_eq!(finishing[0].kind, WorkKind::Commit);
    let name = finishing[0].name.as_deref().expect("a name");
    assert!(name.starts_with("a chat with "), "{name}");
    assert!(!manager.at_rest());
    match manager.git_commit_apply(&chat, &preview.token).await {
        Err(SessionError::Closing) => {}
        other => panic!("expected the gate to refuse it, got {other:?}"),
    }
    // Whoever waits hears of its end.
    drop(under_way);
    tokio::time::timeout(Duration::from_secs(5), changes.changed())
        .await
        .expect("told in time")
        .expect("still there");
    assert!(manager.unfinished().await.is_empty());
    assert!(manager.at_rest());

    // The refusal used nothing up: the same review commits once the gate is open.
    drop(closing);
    manager
        .git_commit_apply(&chat, &preview.token)
        .await
        .expect("commit");
}

#[tokio::test]
async fn stopping_names_who_works_and_who_waits_and_what_else_ends() {
    let (work, work_agent) = two_prompts("work");
    let (asking, asking_agent) = ScriptedDriver::new(vec![
        ready_step("asking"),
        Step::Expect(CommandMatch::Prompt),
        super::stop_many::card(),
        Step::Expect(CommandMatch::Shutdown),
        Step::Exit(DriverExit::Closed),
    ]);
    let (serving, serving_agent) = two_prompts("serving");
    let (idle, _idle_agent) = two_prompts("idle");
    // Its agent never gets ready: the chat was opened a moment ago.
    let (opening, _opening_agent) = ScriptedDriver::new(vec![
        Step::Expect(CommandMatch::Shutdown),
        Step::Exit(DriverExit::Closed),
    ]);
    let rig = rig(
        vec![work, asking, serving, idle, opening],
        WriterConfig::STANDARD,
        Knobs::STANDARD,
    );
    let manager = &rig.manager;
    let work = ready(&rig, "Fix login").await;
    let asking = ready(&rig, "Docs").await;
    ready(&rig, "Site").await;
    ready(&rig, "Idle").await;
    let opened = manager
        .create_chat("mock", &rig.folder)
        .await
        .expect("chat")
        .id;
    status(&rig, &opened, SessionStatus::Starting).await;
    leaves_running(&serving_agent, "pnpm dev");
    eventually("only the command would end", || {
        let stops = manager.stops(0);
        stops.commands == ["pnpm dev"] && stops.is_empty()
    })
    .await;
    assert_eq!(
        manager.stops(0).question(Leaving::Quit),
        None,
        "a command, an idle agent and one that only starts are no reason to ask"
    );

    manager.send(&work, "work".into()).await.expect("send");
    work_agent.wait_for(CommandMatch::Prompt).await;
    manager.send(&asking, "ask".into()).await.expect("send");
    asking_agent.wait_for(CommandMatch::Prompt).await;
    eventually("one works and one asks", || {
        let stops = manager.stops(0);
        stops.working == ["\u{201c}Fix login\u{201d}"] && stops.waiting == ["\u{201c}Docs\u{201d}"]
    })
    .await;
    assert_eq!(
        manager.stops(1).question(Leaving::Quit).as_deref(),
        Some(
            "\u{201c}Fix login\u{201d} is working. \u{201c}Docs\u{201d} is waiting for your \
             answer. Quitting stops them. What they wrote is kept; send a message to go on.\n\n\
             A terminal of yours is open. Quitting closes it and ends what runs in it.\n\n\
             A command an agent left running ends too: pnpm dev"
        )
    );

    // An agent of its own beside the command is work, and so is a start somebody waits for.
    serving_agent.emit(DriverEvent::BackgroundWork {
        open: 2,
        commands: 1,
    });
    manager.send(&opened, "hello".into()).await.expect("send");
    eventually("both count as working now", || {
        let working = manager.stops(0).working;
        working.len() == 3
            && working.contains(&"\u{201c}Site\u{201d}".to_owned())
            && working.iter().any(|name| name.starts_with("a chat with "))
    })
    .await;
    // Asking changed nothing: every agent still runs.
    for agent in [&work_agent, &asking_agent, &serving_agent] {
        assert!(!agent.commands().contains(&LoggedCommand::Shutdown));
    }
    let _ = manager.shutdown_all(Duration::from_secs(5)).await;
}

#[tokio::test]
async fn ghosts_own_cleanup_gives_way_and_is_never_waited_for() {
    let rig = rig(vec![], WriterConfig::STANDARD, Knobs::STANDARD);
    let manager = &rig.manager;
    asleep(&rig).await;
    let clean = || manager.maintain_chats(|| Some(GeneralPreferences::default()), Box::new(()));
    let closing = manager.close_gate().expect("the gate was open");
    assert!(matches!(clean().await, Err(SessionError::Closing)));
    assert!(manager.unfinished().await.is_empty());
    assert!(manager.at_rest());
    assert_eq!(manager.chats().await.expect("chats").len(), 1);
    drop(closing);
    assert_eq!(clean().await.expect("cleanup"), 1, "it goes on afterwards");
}
