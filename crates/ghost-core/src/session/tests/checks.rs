//! A project's own checks, with real commands in real terminals, a real repository and a scripted
//! agent (docs/checks.md). The commands go through the shell Ghost takes first, which is Bash
//! wherever Git is (on Windows it comes with it), and these tests need Git anyway.

mod changed;
mod ends;
mod folders;
mod hidden;
mod pictures;
mod project;
mod rights;

use super::worktree_guards::enable_worktree_fixture;
use super::*;
use crate::agent_terminals::AgentTerminals;
use crate::session::checks::Asker;
use ghost_drivers::driver::LoggedCommand;
use ghost_drivers::testing::ScriptHandle;
use ghost_process::{LeftoverRegistry, Spawner, process_env};
use ghost_protocol::checks::{
    CheckCause, CheckInput, CheckRun, CheckState, CheckStop, LIMIT_MINUTES, ProjectChecks,
};
use ghost_protocol::workspace::WorkspaceFilter;
use ghost_protocol::{PromptOrigin, ToolCall, ToolKind, ToolLocation, ToolStatus};

/// These tests start many processes, and a computer that builds at the same time takes long to.
const PATIENCE: Duration = Duration::from_secs(180);

async fn eventually(what: &str, mut condition: impl FnMut() -> bool) {
    let deadline = tokio::time::Instant::now() + PATIENCE;
    while !condition() {
        assert!(
            tokio::time::Instant::now() < deadline,
            "timed out waiting until {what}"
        );
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
}

/// An agent that takes `prompts` prompts. The test does its work and ends its turns.
fn agent(native: &str, prompts: usize) -> (ScriptedDriver, ScriptHandle) {
    let mut steps = vec![ready_step(native)];
    steps.extend((0..prompts).map(|_| Step::Expect(CommandMatch::Prompt)));
    steps.push(Step::Expect(CommandMatch::Shutdown));
    steps.push(Step::Exit(DriverExit::Closed));
    ScriptedDriver::new(steps)
}

/// A rig whose folder is a repository, with real terminals and the checks' engine running.
async fn bench(drivers: Vec<ScriptedDriver>, knobs: Knobs) -> Rig {
    let rig = plain_bench(drivers, knobs, true).await;
    rig.manager.start_checks();
    rig
}

async fn plain_bench(drivers: Vec<ScriptedDriver>, knobs: Knobs, git: bool) -> Rig {
    let real = process_env()
        .into_iter()
        .map(|(key, value)| {
            (
                key.as_os_str().to_string_lossy().into_owned(),
                value.to_string_lossy().into_owned(),
            )
        })
        .collect();
    // These are variable inputs, not the scripts the person approved. A literal file
    // named in a command intentionally triggers review if a turn changes it.
    RIG_ENV.with(|extra| {
        *extra.borrow_mut() = real;
        extra.borrow_mut().push(("CHECK_GATE".into(), "go".into()));
        extra
            .borrow_mut()
            .push(("CHECK_INPUT".into(), "state".into()));
    });
    let mut rig = rig(drivers, WriterConfig::STANDARD, knobs);
    RIG_ENV.with(|extra| extra.borrow_mut().clear());
    if git {
        enable_worktree_fixture(&mut rig).await;
    }
    rig.manager.set_agent_terminals(Some(AgentTerminals::new(
        Spawner::new(LeftoverRegistry::disabled(), Handle::current()),
        Handle::current(),
    )));
    rig
}

fn check(name: &str, command: &str) -> CheckInput {
    CheckInput {
        id: None,
        name: name.into(),
        command: command.into(),
        limit_minutes: LIMIT_MINUTES,
        automatic: true,
        folder_id: None,
    }
}

async fn chat(rig: &Rig) -> String {
    let chat = rig
        .manager
        .create_chat("mock", &rig.folder)
        .await
        .expect("chat")
        .id;
    status(rig, &chat, SessionStatus::Ready).await;
    chat
}

async fn project_of(rig: &Rig, chat: &str) -> String {
    rig.manager
        .workspace_snapshot(WorkspaceFilter {
            include_archived: true,
            project_id: None,
        })
        .await
        .expect("workspace")
        .chats
        .iter()
        .find(|entry| entry.chat.id == chat)
        .expect("the chat")
        .project_id
        .clone()
}

async fn add(rig: &Rig, project: &str, input: CheckInput) -> ProjectChecks {
    let page = rig
        .manager
        .save_check(Asker::Person, project, input)
        .await
        .expect("the check is added");
    // Wait for the same scan a saved check triggers in the background.
    rig.manager.checks_added().await;
    page
}

/// How many turns' beginnings the engine has read, and how many ends it has looked at.
fn seen(rig: &Rig) -> (u64, u64) {
    let checks = &rig.manager.shared().checks;
    (
        checks.read.load(Ordering::SeqCst),
        checks.looked.load(Ordering::SeqCst),
    )
}

/// The next prompt the agent got: its turn and its words, once the engine has read the
/// repository as that turn found it. A real agent takes longer than that to do anything.
async fn asked(rig: &Rig, handle: &ScriptHandle, read: u64) -> (String, String) {
    let LoggedCommand::Prompt { turn_id, parts, .. } = handle.wait_for(CommandMatch::Prompt).await
    else {
        unreachable!("asked for a prompt");
    };
    eventually("the repository is read", || seen(rig).0 >= read).await;
    let text = parts
        .iter()
        .filter_map(|part| match part {
            ghost_protocol::PromptPart::Text { text } => Some(text.as_str()),
            _ => None,
        })
        .collect();
    (turn_id, text)
}

fn ends(handle: &ScriptHandle, turn_id: &str, stop_reason: StopReason) {
    handle.emit(DriverEvent::TurnEnded {
        turn_id: turn_id.to_owned(),
        stop_reason,
        usage: None,
        error: None,
    });
}

/// The agent edits a file with its own tool and says so.
fn edits(handle: &ScriptHandle, turn_id: &str, path: &Path) {
    uses(handle, turn_id, ToolKind::Edit, Some(path));
}

/// The agent runs a command. Whether that changes files nobody says.
fn commands(handle: &ScriptHandle, turn_id: &str) {
    uses(handle, turn_id, ToolKind::Execute, None);
}

fn uses(handle: &ScriptHandle, turn_id: &str, kind: ToolKind, path: Option<&Path>) {
    handle.emit(DriverEvent::Event {
        turn: Some(turn_id.to_owned()),
        event: GhostEvent::ToolCall(ToolCall {
            tool_call_id: format!("tool-{}", crate::ids::new_id()),
            kind,
            title: "Tool".into(),
            status: ToolStatus::Completed,
            locations: path
                .map(|path| ToolLocation {
                    path: path.to_string_lossy().into_owned(),
                    line: None,
                })
                .into_iter()
                .collect(),
            raw_input: None,
            tool_name: None,
            content: Vec::new(),
            truncated: None,
        }),
    });
}

/// `state` is what the check `exit $(cat \"$CHECK_INPUT\")` ends with, and a change of a file.
fn write_state(rig: &Rig, code: &str) {
    std::fs::write(rig.folder.join("state"), code).expect("the agent's work");
}

const STATE: &str = "echo looked at it; exit $(cat \"$CHECK_INPUT\")";

/// The same, once the test says `go`.
const GATE: &str =
    "while [ ! -f \"$CHECK_GATE\" ]; do sleep 0.05; done; exit $(cat \"$CHECK_INPUT\")";

/// The chat's runs once there are `count` of them and none goes on.
async fn runs(rig: &Rig, chat: &str, count: usize) -> Vec<CheckRun> {
    let deadline = tokio::time::Instant::now() + PATIENCE;
    loop {
        let runs = rig.manager.chat_checks(chat).await.expect("runs");
        if runs.len() >= count && runs.iter().all(|run| !run.state.open()) {
            assert_eq!(runs.len(), count, "{runs:#?}");
            return runs;
        }
        assert!(
            tokio::time::Instant::now() < deadline,
            "waited for {count} runs: {runs:#?}"
        );
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
}

/// The chat's newest run once it is in `state`.
async fn newest(rig: &Rig, chat: &str, state: CheckState) -> CheckRun {
    let deadline = tokio::time::Instant::now() + PATIENCE;
    loop {
        let runs = rig.manager.chat_checks(chat).await.expect("runs");
        if let Some(run) = runs.last().filter(|run| run.state == state) {
            return run.clone();
        }
        assert!(
            tokio::time::Instant::now() < deadline,
            "waited for {state:?}: {runs:#?}"
        );
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
}

async fn close(rig: &Rig) {
    let _ = rig.manager.shutdown_all(Duration::from_secs(5)).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_turn_that_changed_files_is_checked_and_one_that_did_not_is_not() {
    let (driver, handle) = agent("native", 3);
    let rig = bench(vec![driver], Knobs::STANDARD).await;
    let chat = chat(&rig).await;
    let project = project_of(&rig, &chat).await;
    add(&rig, &project, check("Tests", STATE)).await;
    let mut pressed = check("Slow tests", "exit 1");
    pressed.automatic = false;
    add(&rig, &project, pressed).await;
    add(&rig, &project, check("Lint", "exit 0")).await;

    rig.manager.send(&chat, "work".into()).await.expect("send");
    let (turn, _) = asked(&rig, &handle, 1).await;
    write_state(&rig, "0");
    ends(&handle, &turn, StopReason::EndTurn);
    let run = runs(&rig, &chat, 1).await.remove(0);
    assert_eq!(run.state, CheckState::Passed, "{run:#?}");
    assert_eq!(run.cause, CheckCause::Turn);
    assert_eq!(
        run.turn_id.as_deref(),
        Some(turn.as_str()),
        "under its turn"
    );
    assert_eq!(
        run.results
            .iter()
            .map(|result| (result.name.as_str(), result.state, result.exit_code))
            .collect::<Vec<_>>(),
        [
            ("Tests", CheckState::Passed, Some(0)),
            ("Lint", CheckState::Passed, Some(0))
        ],
        "the ones that run by themselves, in their order"
    );
    assert!(!run.needs && !run.sent);
    assert!(
        run.results
            .iter()
            .all(|result| result.terminal_id.is_some())
    );
    let outputs = rig.manager.checks_output(&run.id).await.expect("outputs");
    assert_eq!(outputs, ["looked at it", ""]);
    let last = rig.manager.last_checks(&chat).await.expect("the last run");
    assert!(
        last.said.starts_with("The checks passed, 2 of 2"),
        "{}",
        last.said
    );
    assert!(
        rig.manager.checks_standing().is_empty(),
        "nothing to say in a list"
    );

    // A question changes nothing, so nothing runs.
    rig.manager.send(&chat, "ask".into()).await.expect("send");
    let (turn, _) = asked(&rig, &handle, 2).await;
    ends(&handle, &turn, StopReason::EndTurn);
    eventually("the turn is looked at", || seen(&rig).1 == 2).await;
    runs(&rig, &chat, 1).await;

    // What the turn did counts whoever says so: here nobody does, and Git knows.
    rig.manager.send(&chat, "more".into()).await.expect("send");
    let (turn, _) = asked(&rig, &handle, 3).await;
    std::fs::write(rig.folder.join("another"), "file").expect("work");
    ends(&handle, &turn, StopReason::EndTurn);
    runs(&rig, &chat, 2).await;
    close(&rig).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_turn_that_was_stopped_or_failed_is_not_checked() {
    let (driver, handle) = agent("native", 3);
    let rig = bench(vec![driver], Knobs::STANDARD).await;
    let chat = chat(&rig).await;
    let project = project_of(&rig, &chat).await;
    add(&rig, &project, check("Tests", STATE)).await;
    for (at, stop) in [StopReason::Cancelled, StopReason::Refusal]
        .into_iter()
        .enumerate()
    {
        rig.manager.send(&chat, "work".into()).await.expect("send");
        let (turn, _) = asked(&rig, &handle, at as u64 + 1).await;
        write_state(&rig, &format!("{}", at + 1));
        ends(&handle, &turn, stop);
        status(&rig, &chat, SessionStatus::Ready).await;
    }
    // The next whole turn is, and only for what it did itself.
    rig.manager.send(&chat, "ask".into()).await.expect("send");
    let (turn, _) = asked(&rig, &handle, 3).await;
    ends(&handle, &turn, StopReason::EndTurn);
    eventually("all three turns are inspected for command changes", || {
        seen(&rig).1 == 3
    })
    .await;
    assert!(
        rig.manager
            .chat_checks(&chat)
            .await
            .expect("runs")
            .is_empty()
    );
    close(&rig).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_failure_is_the_person_s_unless_the_project_says_otherwise() {
    let (driver, handle) = agent("native", 2);
    let rig = bench(vec![driver], Knobs::STANDARD).await;
    let chat = chat(&rig).await;
    let project = project_of(&rig, &chat).await;
    add(&rig, &project, check("Tests", STATE)).await;
    rig.manager.send(&chat, "work".into()).await.expect("send");
    let (turn, _) = asked(&rig, &handle, 1).await;
    write_state(&rig, "3");
    ends(&handle, &turn, StopReason::EndTurn);
    let run = runs(&rig, &chat, 1).await.remove(0);
    assert_eq!(
        (run.state, run.results[0].exit_code, run.sent, run.needs),
        (CheckState::Failed, Some(3), false, true),
        "check ended with {:?} and {:?}",
        run.reason,
        run.note
    );
    assert_eq!(handle.commands().len(), 1, "nothing is sent to the agent");
    let standing = rig.manager.checks_standing();
    assert_eq!(standing.len(), 1);
    assert!(standing[0].needs);

    // Whoever opens the chat has seen it. That it failed stays.
    rig.manager.checks_seen(&chat).await.expect("seen");
    let standing = rig.manager.checks_standing();
    assert_eq!((standing.len(), standing[0].needs), (1, false));
    let run = runs(&rig, &chat, 1).await.remove(0);
    assert!(!run.needs, "saved too");

    // Fix it sends it once, now. What follows stays with the person, whatever the project says.
    rig.manager
        .set_checks_rule(Asker::Person, &project, 5)
        .await
        .expect("rule");
    let sent = rig.manager.fix_checks(&chat, &run.id).await.expect("sent");
    assert!(sent.sent && sent.tries == 0);
    let twice = rig.manager.fix_checks(&chat, &run.id).await;
    assert_eq!(
        twice.map_err(|error| error.to_string()),
        Err("The agent has this already.".into())
    );
    let (turn, text) = asked(&rig, &handle, 2).await;
    assert!(text.contains("Tests failed (exit code 3)"), "{text}");
    assert!(text.contains("The person asks you to fix it."), "{text}");
    assert!(text.contains("\nlooked at it\n"), "{text}");
    std::fs::write(rig.folder.join("another"), "try").expect("work");
    ends(&handle, &turn, StopReason::EndTurn);
    let all = runs(&rig, &chat, 2).await;
    assert_eq!(
        (all[1].state, all[1].sent, all[1].needs),
        (CheckState::Failed, false, true)
    );
    assert_eq!(handle.commands().len(), 2);
    let old = rig.manager.fix_checks(&chat, &all[0].id).await;
    assert!(old.is_err(), "only the newest can be sent back");
    close(&rig).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_failure_goes_back_as_often_as_the_project_lets_it_and_no_more() {
    let (driver, handle) = agent("native", 5);
    let rig = bench(vec![driver], Knobs::STANDARD).await;
    let chat = chat(&rig).await;
    let project = project_of(&rig, &chat).await;
    add(&rig, &project, check("Tests", STATE)).await;
    rig.manager
        .set_checks_rule(Asker::Person, &project, 2)
        .await
        .expect("rule");
    rig.manager.send(&chat, "work".into()).await.expect("send");
    let (turn, _) = asked(&rig, &handle, 1).await;
    write_state(&rig, "1");
    ends(&handle, &turn, StopReason::EndTurn);
    for attempt in 1..=2 {
        let (turn, text) = asked(&rig, &handle, attempt + 1).await;
        assert!(
            text.contains(&format!("This is try {attempt} of 2 to fix it.")),
            "{text}"
        );
        std::fs::write(rig.folder.join("tries"), attempt.to_string()).expect("work");
        ends(&handle, &turn, StopReason::EndTurn);
    }
    let all = runs(&rig, &chat, 3).await;
    assert_eq!(
        all.iter()
            .map(|run| (run.state, run.sent, run.tries, run.most, run.needs))
            .collect::<Vec<_>>(),
        [
            (CheckState::Failed, true, 1, 2, false),
            (CheckState::Failed, true, 2, 2, false),
            (CheckState::Failed, false, 2, 2, true),
        ]
    );
    // The transcript says whose words they were.
    let history = rig
        .manager
        .history(&chat, u32::MAX, None)
        .await
        .expect("history");
    let origins: Vec<PromptOrigin> = history
        .items
        .iter()
        .filter_map(|item| match &item.event {
            GhostEvent::TurnStarted { origin, .. } => *origin,
            _ => None,
        })
        .collect();
    assert_eq!(
        origins,
        [
            PromptOrigin::Person,
            PromptOrigin::Check,
            PromptOrigin::Check
        ]
    );

    // What the person asks next is a new piece of work, with tries of its own.
    rig.manager.send(&chat, "other".into()).await.expect("send");
    let (turn, _) = asked(&rig, &handle, 4).await;
    std::fs::write(rig.folder.join("other"), "work").expect("work");
    ends(&handle, &turn, StopReason::EndTurn);
    let (turn, text) = asked(&rig, &handle, 5).await;
    assert!(text.contains("This is try 1 of 2"), "{text}");
    write_state(&rig, "0");
    ends(&handle, &turn, StopReason::EndTurn);
    let all = runs(&rig, &chat, 5).await;
    assert_eq!(all[4].state, CheckState::Passed);
    // The writer commits before the completion event updates the attention list.
    eventually("the completed check leaves the attention list", || {
        rig.manager.checks_standing().is_empty()
    })
    .await;
    assert_eq!(handle.commands().len(), 5, "what passes is not sent");
    close(&rig).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_agent_that_changes_nothing_about_a_failure_leaves_it_to_the_person() {
    let (driver, handle) = agent("native", 2);
    let rig = bench(vec![driver], Knobs::STANDARD).await;
    let chat = chat(&rig).await;
    let project = project_of(&rig, &chat).await;
    add(&rig, &project, check("Tests", STATE)).await;
    rig.manager
        .set_checks_rule(Asker::Person, &project, 3)
        .await
        .expect("rule");
    rig.manager.send(&chat, "work".into()).await.expect("send");
    let (turn, _) = asked(&rig, &handle, 1).await;
    write_state(&rig, "1");
    ends(&handle, &turn, StopReason::EndTurn);
    let (turn, _) = asked(&rig, &handle, 2).await;
    assert!(!runs(&rig, &chat, 1).await[0].needs, "the agent has it");
    ends(&handle, &turn, StopReason::EndTurn);
    eventually("the turn is looked at", || seen(&rig).1 == 2).await;
    let run = runs(&rig, &chat, 1).await.remove(0);
    assert!(run.needs && run.sent);
    assert_eq!(handle.commands().len(), 2);
    let printed = rig.manager.checks_output(&run.id).await.expect("outputs");
    assert_eq!(printed, ["looked at it"], "what it printed is still there");
    let last = rig.manager.last_checks(&chat).await.expect("last");
    assert!(!last.current, "it is about the turn before");
    close(&rig).await;
}

/// Whoever says that a chat finished waits for what its checks say, and for nothing longer.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_turn_s_end_can_be_told_together_with_what_the_checks_say() {
    let (driver, handle) = agent("native", 3);
    let rig = bench(vec![driver], Knobs::STANDARD).await;
    let chat = chat(&rig).await;
    let project = project_of(&rig, &chat).await;
    let limit = PATIENCE;
    let short = Duration::from_millis(300);
    assert!(rig.manager.checks_settled(&chat, short).await);
    add(&rig, &project, check("Tests", GATE)).await;
    rig.manager
        .set_checks_rule(Asker::Person, &project, 1)
        .await
        .expect("rule");

    rig.manager.send(&chat, "work".into()).await.expect("send");
    let (turn, _) = asked(&rig, &handle, 1).await;
    assert!(
        !rig.manager.checks_pending(&chat),
        "the turn itself goes on"
    );
    write_state(&rig, "1");
    ends(&handle, &turn, StopReason::EndTurn);
    status(&rig, &chat, SessionStatus::Ready).await;
    assert!(
        !rig.manager.checks_settled(&chat, short).await,
        "from the moment the turn is over until the run is"
    );
    newest(&rig, &chat, CheckState::Running).await;
    assert!(rig.manager.checks_running());
    std::fs::write(rig.folder.join("go"), "").expect("go");
    assert!(rig.manager.checks_settled(&chat, limit).await);
    let last = rig.manager.last_checks(&chat).await.expect("last");
    assert!(last.run.sent, "and so the chat is at work again");
    assert_eq!(
        last.said,
        "Tests failed (exit code 1). The agent was sent what they printed (try 1 of 1)."
    );

    // The agent's answer is a turn like any other.
    let (turn, _) = asked(&rig, &handle, 2).await;
    write_state(&rig, "0");
    ends(&handle, &turn, StopReason::EndTurn);
    status(&rig, &chat, SessionStatus::Ready).await;
    assert!(rig.manager.checks_settled(&chat, limit).await);
    let last = rig.manager.last_checks(&chat).await.expect("last");
    assert!(last.current && last.said.starts_with("Tests passed"));

    // One that changes nothing is not waited for, and the run before it is not taken for its own.
    rig.manager.send(&chat, "ask".into()).await.expect("send");
    let (turn, _) = asked(&rig, &handle, 3).await;
    ends(&handle, &turn, StopReason::EndTurn);
    status(&rig, &chat, SessionStatus::Ready).await;
    assert!(rig.manager.checks_settled(&chat, limit).await);
    assert!(!rig.manager.last_checks(&chat).await.expect("last").current);
    assert!(!rig.manager.checks_running());
    close(&rig).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn nothing_goes_back_once_the_person_went_on_or_stopped_the_chat() {
    for stop in [false, true] {
        let (driver, handle) = agent("native", 2);
        let rig = bench(vec![driver], Knobs::STANDARD).await;
        let chat = chat(&rig).await;
        let project = project_of(&rig, &chat).await;
        // It fails once the test lets it.
        add(&rig, &project, check("Tests", GATE)).await;
        rig.manager
            .set_checks_rule(Asker::Person, &project, 3)
            .await
            .expect("rule");
        rig.manager.send(&chat, "work".into()).await.expect("send");
        let (turn, _) = asked(&rig, &handle, 1).await;
        write_state(&rig, "1");
        ends(&handle, &turn, StopReason::EndTurn);
        newest(&rig, &chat, CheckState::Running).await;
        if stop {
            rig.manager.stop(&chat).await.expect("stop");
        } else {
            rig.manager.send(&chat, "ask".into()).await.expect("send");
            asked(&rig, &handle, 2).await;
        }
        std::fs::write(rig.folder.join("go"), "").expect("go");
        let run = runs(&rig, &chat, 1).await.remove(0);
        assert_eq!(
            (run.state, run.sent, run.needs),
            (CheckState::Failed, false, false),
            "stop: {stop}"
        );
        let prompts = if stop { 1 } else { 2 };
        assert_eq!(
            handle
                .commands()
                .iter()
                .filter(|command| matches!(command, LoggedCommand::Prompt { .. }))
                .count(),
            prompts
        );
        close(&rig).await;
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_check_that_runs_too_long_is_ended_and_says_so() {
    let (driver, handle) = agent("native", 1);
    let rig = bench(
        vec![driver],
        Knobs {
            check_minute: Duration::from_millis(700),
            ..Knobs::STANDARD
        },
    )
    .await;
    let chat = chat(&rig).await;
    let project = project_of(&rig, &chat).await;
    let mut slow = check("Tests", "echo begun; sleep 900");
    slow.limit_minutes = 1;
    add(&rig, &project, slow).await;
    add(&rig, &project, check("Lint", "exit 0")).await;
    rig.manager.send(&chat, "work".into()).await.expect("send");
    let (turn, _) = asked(&rig, &handle, 1).await;
    write_state(&rig, "1");
    let began = Instant::now();
    ends(&handle, &turn, StopReason::EndTurn);
    let run = runs(&rig, &chat, 1).await.remove(0);
    assert!(
        began.elapsed() < Duration::from_secs(600),
        "it was not waited for"
    );
    assert_eq!(run.state, CheckState::Failed);
    assert_eq!(
        run.results
            .iter()
            .map(|result| result.state)
            .collect::<Vec<_>>(),
        [CheckState::TimedOut, CheckState::Passed],
        "the next one still runs"
    );
    assert_eq!(run.results[0].exit_code, None);
    assert!(run.needs);
    assert_eq!(
        rig.manager.last_checks(&chat).await.expect("last").said,
        "Tests ran longer than 1 minute, so Ghost ended it; 1 of 2 passed."
    );
    close(&rig).await;
}
