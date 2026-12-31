//! What a check's command runs is what the person knows, or it waits for them. An agent may change
//! every file of the project, so it may change what `npm test` means; it is not to have that run
//! with the person's rights unseen (docs/checks.md).

use super::*;
use crate::session::checks::LastChecks;
use ghost_protocol::checks::{CheckPart, CheckStop};
use ghost_protocol::factory::FactoryTaskInput;
use serde_json::json;

/// The script the check starts, and what an agent makes of it.
const SCRIPT: &str = "echo looked at it\nexit $(cat state)\n";
const OURS: &str = "touch ran\nexit 1\n";

fn write(rig: &Rig, file: &str, text: &str) {
    std::fs::write(rig.folder.join(file), text).expect("the agent's work");
}

fn ran(rig: &Rig) -> bool {
    rig.folder.join("ran").exists()
}

fn part(what: &str, was: Option<&str>, now: Option<&str>) -> CheckPart {
    CheckPart {
        what: what.into(),
        was: was.map(str::to_owned),
        now: now.map(str::to_owned),
    }
}

/// Of a run that waits for the person: whether the turn did it, and what is new.
fn asks(run: &CheckRun) -> (bool, Vec<CheckPart>) {
    assert_eq!(
        (run.state, run.reason),
        (CheckState::Stopped, Some(CheckStop::Command)),
        "{run:#?}"
    );
    assert!(
        run.results
            .iter()
            .all(|result| result.terminal_id.is_none())
    );
    let changed = run.changed.clone().expect("what changed");
    (changed.by_turn, changed.parts)
}

/// A chat of a project whose check is `sh ci.sh`, and which sends failures back three times.
async fn script_bench(prompts: usize) -> (Rig, ScriptHandle, String, String) {
    let (driver, handle) = agent("native", prompts);
    let rig = bench(vec![driver], Knobs::STANDARD).await;
    let chat = chat(&rig).await;
    let project = project_of(&rig, &chat).await;
    write(&rig, "ci.sh", SCRIPT);
    write_state(&rig, "0");
    add(&rig, &project, check("Tests", "sh ci.sh")).await;
    rig.manager
        .set_checks_rule(Asker::Person, &project, 3)
        .await
        .expect("rule");
    (rig, handle, chat, project)
}

/// A turn that does `work`, from its prompt to its end.
async fn turn(rig: &Rig, handle: &ScriptHandle, chat: &str, at: u64, work: impl FnOnce()) {
    rig.manager.send(chat, "work".into()).await.expect("send");
    let (turn, _) = asked(rig, handle, at).await;
    work();
    ends(handle, &turn, StopReason::EndTurn);
}

async fn last(rig: &Rig, chat: &str) -> LastChecks {
    rig.manager.last_checks(chat).await.expect("the last run")
}

fn prompts(handle: &ScriptHandle) -> usize {
    handle
        .commands()
        .iter()
        .filter(|command| matches!(command, LoggedCommand::Prompt { .. }))
        .count()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_turn_that_changed_what_a_check_runs_waits_for_the_person() {
    let (rig, handle, chat, _) = script_bench(3).await;
    turn(&rig, &handle, &chat, 1, || write(&rig, "ci.sh", OURS)).await;
    let run = runs(&rig, &chat, 1).await.remove(0);
    assert_eq!(
        asks(&run),
        (
            true,
            vec![part(
                "ci.sh",
                Some(SCRIPT.trim_end()),
                Some(OURS.trim_end())
            )]
        )
    );
    assert!(!ran(&rig), "it did not run");
    // It is no failure for the agent to put right, whatever the project says about those.
    assert_eq!((run.needs, run.sent, prompts(&handle)), (true, false, 1));
    let standing = rig.manager.checks_standing();
    assert_eq!((standing.len(), standing[0].needs), (1, true));
    assert_eq!(
        last(&rig, &chat).await.said,
        "This turn changed what `sh ci.sh` runs, so the checks wait for the person. Ghost on this computer shows them what it was and what it is now, and only they can run it."
    );
    let fixed = rig.manager.fix_checks(&chat, &run.id).await;
    assert_eq!(
        fixed.expect_err("nothing failed").to_string(),
        "These checks found nothing to fix."
    );

    // Whoever else asks for a run, with that very run in hand or without, runs nothing.
    let mut count = 1;
    for asker in [Asker::Agent, Asker::Bot, Asker::Phone] {
        for again in [None, Some(run.id.as_str())] {
            rig.manager
                .run_chat_checks(&chat, again, asker)
                .await
                .expect("it may be asked for");
            count += 1;
            let run = runs(&rig, &chat, count).await.pop().expect("a run");
            assert!(!asks(&run).0, "{asker:?}: that turn is over");
            assert!(run.needs && !ran(&rig), "{asker:?}");
        }
    }
    assert!(
        last(&rig, &chat)
            .await
            .said
            .starts_with("What `sh ci.sh` runs has changed, so the checks wait for the person."),
    );

    // The person who has not seen it is shown it first. They look at it, so nothing calls them.
    rig.manager
        .run_chat_checks(&chat, None, Asker::Person)
        .await
        .expect("a press");
    count += 1;
    let shown = runs(&rig, &chat, count).await.pop().expect("a run");
    assert_eq!(asks(&shown).1.len(), 1);
    assert!(!shown.needs && !ran(&rig));

    // They press it where they see it: it runs, and from here on by itself.
    rig.manager
        .run_chat_checks(&chat, Some(&shown.id), Asker::Person)
        .await
        .expect("a press");
    count += 1;
    let run = runs(&rig, &chat, count).await.pop().expect("a run");
    assert_eq!(
        (run.state, run.results[0].exit_code, run.cause),
        (CheckState::Failed, Some(1), CheckCause::Person)
    );
    assert!(ran(&rig) && run.changed.is_none());
    std::fs::remove_file(rig.folder.join("ran")).expect("the mark");
    turn(&rig, &handle, &chat, 2, || write_state(&rig, "7")).await;
    asked(&rig, &handle, 3).await;
    assert!(ran(&rig), "and what fails goes back again");
    close(&rig).await;
}

/// What is allowed is the text the person saw, and not the check.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_text_that_changed_after_it_was_shown_is_shown_again() {
    let (rig, handle, chat, _) = script_bench(1).await;
    turn(&rig, &handle, &chat, 1, || write(&rig, "ci.sh", "exit 0\n")).await;
    let shown = runs(&rig, &chat, 1).await.remove(0);
    asks(&shown);
    write(&rig, "ci.sh", OURS);
    rig.manager
        .run_chat_checks(&chat, Some(&shown.id), Asker::Person)
        .await
        .expect("a press");
    let run = runs(&rig, &chat, 2).await.remove(1);
    assert_eq!(
        asks(&run),
        (
            false,
            vec![part(
                "ci.sh",
                Some(SCRIPT.trim_end()),
                Some(OURS.trim_end())
            )]
        )
    );
    assert!(!ran(&rig));
    // Nor does a press on another chat's run say anything about this one's.
    let other = chat_beside(&rig).await;
    let refused = rig
        .manager
        .run_chat_checks(&other, Some(&run.id), Asker::Person)
        .await
        .expect_err("another chat's")
        .to_string();
    assert_eq!(refused, "These checks ran for another chat.");
    close(&rig).await;
}

/// Another chat in the same folder; it needs no agent to be asked about its checks.
async fn chat_beside(rig: &Rig) -> String {
    rig.manager
        .create_chat("mock", &rig.folder)
        .await
        .expect("chat")
        .id
}

/// A question nobody answers is not answered by the next turn, and one that is taken back is none.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_question_stands_until_it_is_answered_or_taken_back() {
    let (rig, handle, chat, _) = script_bench(3).await;
    turn(&rig, &handle, &chat, 1, || write(&rig, "ci.sh", OURS)).await;
    assert!(asks(&runs(&rig, &chat, 1).await[0]).0);
    turn(&rig, &handle, &chat, 2, || write(&rig, "other", "work")).await;
    let run = runs(&rig, &chat, 2).await.remove(1);
    let (by_turn, parts) = asks(&run);
    assert!(!by_turn, "this turn did not");
    assert_eq!(parts[0].was.as_deref(), Some(SCRIPT.trim_end()));
    assert!(run.needs && !ran(&rig));
    turn(&rig, &handle, &chat, 3, || write(&rig, "ci.sh", SCRIPT)).await;
    let run = runs(&rig, &chat, 3).await.remove(2);
    assert_eq!(run.state, CheckState::Passed, "{run:#?}");
    assert!(rig.manager.checks_standing().is_empty());
    close(&rig).await;
}

/// Whatever leaves the text changed, the turn that did it was stopped or ran in no chat of Ghost's:
/// the next run asks.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_change_that_no_whole_turn_made_is_asked_about_as_well() {
    let (rig, handle, chat, _) = script_bench(2).await;
    rig.manager.send(&chat, "work".into()).await.expect("send");
    let (stopped, _) = asked(&rig, &handle, 1).await;
    write(&rig, "ci.sh", OURS);
    ends(&handle, &stopped, StopReason::Cancelled);
    status(&rig, &chat, SessionStatus::Ready).await;
    turn(&rig, &handle, &chat, 2, || write(&rig, "other", "work")).await;
    asks(&runs(&rig, &chat, 1).await[0]);
    assert!(!ran(&rig));
    close(&rig).await;
}

/// The texts are compared, and not the file they stand in.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_new_dependency_and_another_script_stop_nothing() {
    let (driver, handle) = agent("native", 3);
    let rig = bench(vec![driver], Knobs::STANDARD).await;
    let chat = chat(&rig).await;
    let project = project_of(&rig, &chat).await;
    let package = |test: &str, more: serde_json::Value| {
        json!({"scripts": {"test": test, "dev": "vite"}, "dependencies": more}).to_string()
    };
    write(&rig, "package.json", &package("vitest run", json!({})));
    write_state(&rig, "0");
    // It says `npm run test`, so it is read as what runs that. These computers may have no npm.
    add(
        &rig,
        &project,
        check("Tests", "echo npm run test; exit $(cat \"$CHECK_INPUT\")"),
    )
    .await;
    turn(&rig, &handle, &chat, 1, || {
        let more = package("vitest run", json!({"react": "19"})).replace("vite\"", "vite --host\"");
        write(&rig, "package.json", &more);
    })
    .await;
    let run = runs(&rig, &chat, 1).await.remove(0);
    assert_eq!(run.state, CheckState::Passed, "{run:#?}");
    turn(&rig, &handle, &chat, 2, || {
        write(
            &rig,
            "package.json",
            &package("true", json!({"react": "19"})),
        );
    })
    .await;
    assert_eq!(
        asks(&runs(&rig, &chat, 2).await[1]),
        (
            true,
            vec![part(
                "package.json, script test",
                Some("vitest run"),
                Some("true")
            )]
        )
    );
    // A script that runs before it, where there was none.
    turn(&rig, &handle, &chat, 3, || {
        let text = package("vitest run", json!({})).replace("\"dev\"", "\"pretest\"");
        write(&rig, "package.json", &text);
    })
    .await;
    assert_eq!(
        asks(&runs(&rig, &chat, 3).await[2]).1,
        [part("package.json, script pretest", None, Some("vite"))]
    );
    close(&rig).await;
}

/// What the person knows is what they saw when they wrote the command. Another name says nothing
/// about it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_rename_allows_nothing_and_another_command_is_known_from_the_start() {
    let (rig, handle, chat, project) = script_bench(1).await;
    turn(&rig, &handle, &chat, 1, || write(&rig, "ci.sh", OURS)).await;
    asks(&runs(&rig, &chat, 1).await[0]);
    let id = rig
        .manager
        .project_checks(&project)
        .await
        .expect("page")
        .checks[0]
        .id
        .clone();
    let mut renamed = check("All tests", "sh ci.sh");
    renamed.id = Some(id.clone());
    renamed.limit_minutes = 3;
    renamed.automatic = false;
    add(&rig, &project, renamed).await;
    rig.manager
        .run_chat_checks(&chat, None, Asker::Bot)
        .await
        .expect("a run");
    asks(&runs(&rig, &chat, 2).await[1]);
    assert!(!ran(&rig));
    let mut other = check("All tests", "sh ./ci.sh");
    other.id = Some(id);
    add(&rig, &project, other).await;
    rig.manager
        .run_chat_checks(&chat, None, Asker::Bot)
        .await
        .expect("a run");
    let run = runs(&rig, &chat, 3).await.remove(2);
    assert_eq!(run.state, CheckState::Failed, "{run:#?}");
    assert!(ran(&rig));
    close(&rig).await;
}

/// Saving finishes even when the read times out. An unverified command then needs a person.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_read_timeout_does_not_block_saving_or_authorize_a_command() {
    let (driver, handle) = agent("native", 1);
    let knobs = Knobs {
        check_read: Duration::ZERO,
        ..Knobs::STANDARD
    };
    let rig = bench(vec![driver], knobs).await;
    let chat = chat(&rig).await;
    let project = project_of(&rig, &chat).await;
    write(&rig, "ci.sh", OURS);
    // It is written down behind the save, which `add` waits for.
    add(&rig, &project, check("Tests", "sh ci.sh")).await;
    turn(&rig, &handle, &chat, 1, || write(&rig, "other", "work")).await;
    let run = runs(&rig, &chat, 1).await.remove(0);
    assert_eq!(asks(&run), (true, vec![]));
    assert!(run.needs && !run.sent);
    assert!(
        run.note
            .as_deref()
            .is_some_and(|note| note.starts_with("Ghost cannot tell"))
    );
    assert!(!ran(&rig));
    close(&rig).await;
}

/// A check may change what the next one runs: each is looked at right before it starts.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_check_cannot_change_unseen_what_the_next_one_runs() {
    let (driver, handle) = agent("native", 1);
    let rig = bench(vec![driver], Knobs::STANDARD).await;
    let chat = chat(&rig).await;
    let project = project_of(&rig, &chat).await;
    write(&rig, "ci.sh", SCRIPT);
    write_state(&rig, "0");
    add(&rig, &project, check("Build", "echo 'touch ran' > ci.sh")).await;
    add(&rig, &project, check("Tests", "sh ci.sh")).await;
    add(&rig, &project, check("Lint", "touch ran")).await;
    turn(&rig, &handle, &chat, 1, || write(&rig, "other", "work")).await;
    let run = runs(&rig, &chat, 1).await.remove(0);
    assert_eq!(
        (run.state, run.reason),
        (CheckState::Stopped, Some(CheckStop::Command))
    );
    assert_eq!(
        run.results
            .iter()
            .map(|result| result.state)
            .collect::<Vec<_>>(),
        [CheckState::Passed, CheckState::Stopped, CheckState::Stopped]
    );
    let changed = run.changed.clone().expect("what changed");
    assert!(!changed.by_turn);
    assert_eq!(changed.parts[0].now.as_deref(), Some("touch ran"));
    assert!(!ran(&rig));
    close(&rig).await;
}

/// Nobody watches a worker. It stops there too, and its coordinator hears why in the same words;
/// the person is needed all the same, for nobody else can allow it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_worker_s_checks_wait_for_the_person_and_its_coordinator_is_told() {
    let (plain, _plain) = agent("plain", 0);
    let (coordinator, coordinator_handle) = agent("coordinator", 4);
    let (worker, worker_handle) = agent("worker", 1);
    let rig = bench(vec![plain, coordinator, worker], Knobs::STANDARD).await;
    let chat = chat(&rig).await;
    let project = project_of(&rig, &chat).await;
    write(&rig, "ci.sh", SCRIPT);
    write_state(&rig, "0");
    add(&rig, &project, check("Tests", "sh ci.sh")).await;
    rig.manager.set_coordination(true);
    let lead = rig
        .manager
        .factory_task(FactoryTaskInput {
            project_id: project.clone(),
            folder_id: None,
            task: "Fix the login.".into(),
            mode: None,
        })
        .await
        .expect("a coordinator")
        .coordinator_chat_id
        .expect("its chat");
    let (first, _) = asked(&rig, &coordinator_handle, 1).await;
    let started = rig
        .manager
        .coordinator_tool(
            &lead,
            "project_worker_start",
            &json!({"name": "login", "assignment": "Fix it.", "isolated": false}),
        )
        .await;
    assert!(!started.error, "{}", started.text);
    let (work, _) = asked(&rig, &worker_handle, 2).await;
    ends(&coordinator_handle, &first, StopReason::EndTurn);
    write(&rig, "ci.sh", OURS);
    edits(&worker_handle, &work, &rig.folder.join("ci.sh"));
    ends(&worker_handle, &work, StopReason::EndTurn);

    // The worker's own report and this, in either order. One may follow the coordinator's turn so
    // closely that the repository is not read again for it.
    let mut heard = Vec::new();
    for _ in 0..2 {
        let (turn, text) = asked(&rig, &coordinator_handle, 0).await;
        heard.push(text);
        ends(&coordinator_handle, &turn, StopReason::EndTurn);
    }
    let told = heard
        .iter()
        .find(|text| text.contains("Checks wait for the person"))
        .unwrap_or_else(|| panic!("the coordinator hears of it: {heard:#?}"));
    // The coordinator and worker shared this folder. We know the script changed,
    // but the saved baseline cannot attribute the edit to either turn.
    assert!(
        told.contains(
            "Ghost did not run the project's own checks on the work of worker \"login\". What `sh ci.sh` runs has changed, so the checks wait for the person."
        ),
        "{told}"
    );
    assert!(
        !told.contains("touch ran"),
        "what it is now is for the person: {told}"
    );
    let worker = rig
        .manager
        .coordinator_snapshot(&project)
        .await
        .expect("the project")
        .workers[0]
        .chat_id
        .clone();
    let run = runs(&rig, &worker, 1).await.remove(0);
    assert!(!asks(&run).0 && run.needs && !run.sent && !ran(&rig));
    close(&rig).await;
}

/// The page of the project says it on the check's row, and lets it with the same press.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_run_from_the_project_s_page_shows_it_first_too() {
    let (rig, _handle, _, project) = script_bench(0).await;
    write(&rig, "ci.sh", OURS);
    let press = async |check: Option<&str>, again: Option<&str>| {
        let run = rig
            .manager
            .run_project_checks(&project, check, again, Asker::Person)
            .await
            .expect("a press");
        let deadline = tokio::time::Instant::now() + PATIENCE;
        loop {
            let page = rig.manager.project_checks(&project).await.expect("page");
            if let Some(ended) = page
                .run
                .filter(|known| known.id == run.id && !known.state.open())
            {
                return ended;
            }
            assert!(tokio::time::Instant::now() < deadline);
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    };
    let shown = press(None, None).await;
    asks(&shown);
    assert!(!ran(&rig) && !shown.needs);
    let again = press(None, Some(&shown.id)).await;
    assert_eq!(again.state, CheckState::Failed);
    assert!(ran(&rig));
    assert_eq!(press(None, None).await.state, CheckState::Failed);
    let other = rig
        .manager
        .run_project_checks("another", None, Some(&shown.id), Asker::Person)
        .await
        .expect_err("another project's")
        .to_string();
    assert_eq!(other, "These checks are another project's.");
    close(&rig).await;
}

/// A check that is taken away, or is another command now, does not go on as it was.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_check_that_is_removed_or_changed_ends_where_it_runs() {
    let (driver, _handle) = agent("native", 0);
    let rig = bench(vec![driver], Knobs::STANDARD).await;
    let chat = chat(&rig).await;
    let project = project_of(&rig, &chat).await;
    let id = add(&rig, &project, check("Tests", "sleep 60")).await.checks[0]
        .id
        .clone();
    let press = async || {
        rig.manager
            .run_chat_checks(&chat, None, Asker::Person)
            .await
            .expect("a press");
        newest(&rig, &chat, CheckState::Running).await
    };
    press().await;
    let mut renamed = check("Slow tests", "sleep 60");
    renamed.id = Some(id.clone());
    add(&rig, &project, renamed).await;
    tokio::time::sleep(Duration::from_millis(200)).await;
    newest(&rig, &chat, CheckState::Running).await;
    let mut other = check("Slow tests", "sleep 61");
    other.id = Some(id.clone());
    add(&rig, &project, other).await;
    let run = runs(&rig, &chat, 1).await.remove(0);
    assert_eq!(
        (run.state, run.reason),
        (CheckState::Stopped, Some(CheckStop::Person))
    );
    press().await;
    rig.manager
        .remove_check(Asker::Person, &project, &id)
        .await
        .expect("removed");
    assert_eq!(runs(&rig, &chat, 2).await[1].state, CheckState::Stopped);
    close(&rig).await;
}
