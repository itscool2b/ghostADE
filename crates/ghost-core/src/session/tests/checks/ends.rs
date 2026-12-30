//! How a run ends before its time: by hand, because Ghost closes, or because it went away.

use super::*;
use crate::chatstore::checks::{Command, RunRow};
use ghost_protocol::checks::CheckResult;

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn quitting_says_which_checks_end_stops_them_and_waits_for_none() {
    let (driver, handle) = agent("native", 1);
    let rig = bench(vec![driver], Knobs::STANDARD).await;
    let chat = chat(&rig).await;
    rig.manager
        .chat_rename(&chat, "Fix login")
        .await
        .expect("name");
    let project = project_of(&rig, &chat).await;
    add(&rig, &project, check("Tests", "sleep 60")).await;
    rig.manager.send(&chat, "work".into()).await.expect("send");
    let (turn, _) = asked(&rig, &handle, 1).await;
    write_state(&rig, "1");
    ends(&handle, &turn, StopReason::EndTurn);
    let run = newest(&rig, &chat, CheckState::Running).await;
    let stops = rig.manager.stops(0);
    assert_eq!(stops.checks, ["\u{201c}Fix login\u{201d}"]);
    assert!(stops.commands.is_empty(), "it is no command of an agent's");
    assert_eq!(
        stops.question(Leaving::Quit),
        None,
        "they are no reason to ask"
    );
    assert_eq!(
        stops.ahead(Leaving::Quit).as_deref(),
        Some("Quitting ends the checks that run in \u{201c}Fix login\u{201d}.")
    );
    assert!(
        rig.manager.unfinished().await.is_empty(),
        "nothing waits for them"
    );
    let began = Instant::now();
    close(&rig).await;
    assert!(
        began.elapsed() < Duration::from_secs(15),
        "{:?}",
        began.elapsed()
    );
    // Opened again, Ghost says that it closed, not that they failed.
    let conn = rusqlite::Connection::open(rig.profile.db_path()).expect("the database");
    let saved: (String, String) = conn
        .query_row(
            "SELECT state, reason FROM check_runs WHERE id = ?1",
            [&run.id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .expect("the run");
    assert_eq!(saved, ("stopped".into(), "closed".into()));
    let again = rig
        .manager
        .run_chat_checks(&chat, None, Asker::Person)
        .await;
    assert!(again.is_err(), "nothing begins any more");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_run_waits_while_ghost_is_asked_to_close_and_goes_when_it_stays() {
    let (driver, _handle) = agent("native", 0);
    let rig = bench(vec![driver], Knobs::STANDARD).await;
    let chat = chat(&rig).await;
    let project = project_of(&rig, &chat).await;
    add(&rig, &project, check("Tests", "echo ran > ran")).await;
    let closing = rig.manager.close_gate().expect("the gate was open");
    rig.manager
        .run_chat_checks(&chat, None, Asker::Person)
        .await
        .expect("run");
    tokio::time::sleep(Duration::from_millis(300)).await;
    let waits = newest(&rig, &chat, CheckState::Waiting).await;
    assert_eq!(waits.results[0].terminal_id, None);
    assert!(!rig.folder.join("ran").exists());
    drop(closing);
    assert_eq!(
        runs(&rig, &chat, 1).await[0].state,
        CheckState::Passed,
        "Ghost stays open after all"
    );
    close(&rig).await;
}

/// A run as an earlier Ghost saved it.
fn left(chat: &str, project: &str, id: &str, state: CheckState, needs: bool) -> RunRow {
    RunRow {
        folder: "/work".into(),
        alone: false,
        sent_prompt: None,
        outputs: vec![String::new()],
        sums: vec![None],
        run: CheckRun {
            id: id.into(),
            project_id: project.into(),
            chat_id: Some(chat.into()),
            turn_id: None,
            cause: CheckCause::Turn,
            state,
            reason: None,
            note: None,
            results: vec![CheckResult {
                check_id: "check".into(),
                name: "Tests".into(),
                command: "exit 1".into(),
                limit_minutes: LIMIT_MINUTES,
                state,
                exit_code: None,
                terminal_id: Some("gone".into()),
                started_at: Some(1),
                ended_at: (!state.open()).then_some(2),
                changed: None,
            }],
            tries: 0,
            most: 0,
            sent: false,
            needs,
            picture: None,
            started_at: 1,
            ended_at: (!state.open()).then_some(2),
        },
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_run_a_crash_left_open_is_put_right_and_a_failure_still_stands() {
    let (one, _one) = agent("one", 0);
    let (two, _two) = agent("two", 0);
    let rig = plain_bench(vec![one, two], Knobs::STANDARD, true).await;
    let cut = chat(&rig).await;
    let failed = chat(&rig).await;
    let project = project_of(&rig, &cut).await;
    for row in [
        left(&cut, &project, "cut", CheckState::Running, false),
        left(&failed, &project, "failed", CheckState::Failed, true),
    ] {
        rig.store
            .checks(Command::Put(Box::new(row)))
            .await
            .expect("saved");
    }
    // Until that is read nothing begins, and then what is begun is kept apart from it.
    let early = rig.manager.run_chat_checks(&cut, None, Asker::Person).await;
    assert!(early.is_err());
    rig.manager.start_checks();
    rig.manager.start_checks();
    let run = newest(&rig, &cut, CheckState::Stopped).await;
    assert_eq!(
        (run.reason, run.results[0].state),
        (Some(CheckStop::Closed), CheckState::Stopped)
    );
    eventually("the failure stands", || {
        let standing = rig.manager.checks_standing();
        standing.len() == 1 && standing[0].id == "failed" && standing[0].needs
    })
    .await;
    rig.manager.checks_seen(&failed).await.expect("seen");
    assert!(!runs(&rig, &failed, 1).await[0].needs);
    close(&rig).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn one_check_stopped_in_its_terminal_ends_alone_and_a_run_ends_whole() {
    let (driver, _handle) = agent("native", 0);
    let rig = bench(vec![driver], Knobs::STANDARD).await;
    let chat = chat(&rig).await;
    let project = project_of(&rig, &chat).await;
    add(&rig, &project, check("Tests", "echo begun; sleep 60")).await;
    add(&rig, &project, check("Lint", "echo looked")).await;
    let press = async || {
        rig.manager
            .run_chat_checks(&chat, None, Asker::Person)
            .await
            .expect("run");
        newest(&rig, &chat, CheckState::Running).await
    };
    let run = press().await;
    // What it printed so far can be read while it runs.
    let deadline = tokio::time::Instant::now() + Duration::from_secs(20);
    while rig.manager.checks_output(&run.id).await.expect("output")[0] != "begun" {
        assert!(tokio::time::Instant::now() < deadline, "nothing printed");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    let terminals = rig.manager.agent_terminals().expect("terminals");
    let id = run.results[0].terminal_id.as_deref().expect("a terminal");
    terminals.stop(&terminals.by_id(id).expect("the terminal"));
    let run = runs(&rig, &chat, 1).await.remove(0);
    assert_eq!(
        run.results
            .iter()
            .map(|result| result.state)
            .collect::<Vec<_>>(),
        [CheckState::Stopped, CheckState::Passed]
    );
    assert_eq!(
        (run.state, run.reason, run.needs),
        (CheckState::Stopped, Some(CheckStop::Person), false)
    );

    let run = press().await;
    rig.manager.stop_checks(&run.id);
    let run = runs(&rig, &chat, 2).await.remove(1);
    assert_eq!(
        run.results
            .iter()
            .map(|result| (result.state, result.started_at.is_some()))
            .collect::<Vec<_>>(),
        [(CheckState::Stopped, true), (CheckState::Stopped, false)]
    );
    assert_eq!(run.reason, Some(CheckStop::Person));
    assert!(
        terminals.list(&chat).iter().all(|info| !info.running),
        "nothing runs on"
    );
    close(&rig).await;
}
