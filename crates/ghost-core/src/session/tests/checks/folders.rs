//! Which work a run looks at: whose turn it was, in which folder, and what makes it worthless.

use super::*;
use ghost_protocol::git::{WorktreeChatInput, WorktreeChatPreview};

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_new_change_stops_a_run_and_what_the_person_asked_for_meanwhile_goes_on() {
    let (driver, handle) = agent("native", 3);
    let rig = bench(vec![driver], Knobs::STANDARD).await;
    let chat = chat(&rig).await;
    let project = project_of(&rig, &chat).await;
    add(&rig, &project, check("Tests", GATE)).await;
    let state = rig.folder.join("state");
    rig.manager.send(&chat, "work".into()).await.expect("send");
    let (turn, _) = asked(&rig, &handle, 1).await;
    write_state(&rig, "1");
    ends(&handle, &turn, StopReason::EndTurn);
    let first = newest(&rig, &chat, CheckState::Running).await;

    // The next turn begins, and only looks at first: what runs still says something about the
    // files. Its first edit makes that worthless.
    rig.manager.send(&chat, "more".into()).await.expect("send");
    let (turn, _) = asked(&rig, &handle, 2).await;
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert_eq!(newest(&rig, &chat, CheckState::Running).await.id, first.id);
    write_state(&rig, "0");
    edits(&handle, &turn, &state);
    let stopped = runs(&rig, &chat, 1).await.remove(0);
    assert_eq!(
        (stopped.state, stopped.reason),
        (CheckState::Stopped, Some(CheckStop::Changed))
    );
    assert!(!stopped.needs && !stopped.sent, "nobody has to do anything");
    assert!(rig.manager.checks_standing().is_empty());

    // The person wants to know how it stands in the middle of that turn. Its next edit is no
    // reason to keep that from them.
    let mine = rig
        .manager
        .run_chat_checks(&chat, None, Asker::Person)
        .await
        .expect("run");
    assert_eq!(mine.cause, CheckCause::Person);
    assert_eq!(
        mine.turn_id,
        Some(turn.clone()),
        "it stands under the turn it looks at"
    );
    assert_eq!(
        newest(&rig, &chat, CheckState::Running).await.id,
        mine.id,
        "they run now"
    );
    edits(&handle, &turn, &state);
    tokio::time::sleep(Duration::from_millis(300)).await;
    std::fs::write(rig.folder.join("go"), "").expect("go");
    let mine = runs(&rig, &chat, 2).await.remove(1);
    assert_eq!(mine.state, CheckState::Passed);
    ends(&handle, &turn, StopReason::EndTurn);
    let after = runs(&rig, &chat, 3).await.remove(2);
    assert_eq!(
        (after.cause, after.state),
        (CheckCause::Turn, CheckState::Passed),
        "and the turn is checked as every turn is"
    );

    // A turn that begins after they asked is another matter.
    std::fs::remove_file(rig.folder.join("go")).expect("wait again");
    let mine = rig
        .manager
        .run_chat_checks(&chat, None, Asker::Person)
        .await
        .expect("run");
    rig.manager.send(&chat, "third".into()).await.expect("send");
    let (turn, _) = asked(&rig, &handle, 3).await;
    assert!(
        rig.manager
            .chat_checks(&chat)
            .await
            .expect("runs")
            .last()
            .is_some_and(|run| run.id == mine.id && run.state.open())
    );
    edits(&handle, &turn, &state);
    let stopped = runs(&rig, &chat, 4).await.remove(3);
    assert_eq!(stopped.reason, Some(CheckStop::Changed));
    close(&rig).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_newer_run_of_the_folder_takes_the_place_of_the_one_before_it() {
    let (driver, handle) = agent("native", 2);
    let rig = bench(vec![driver], Knobs::STANDARD).await;
    let chat = chat(&rig).await;
    let project = project_of(&rig, &chat).await;
    add(&rig, &project, check("Tests", GATE)).await;
    rig.manager.send(&chat, "work".into()).await.expect("send");
    let (turn, _) = asked(&rig, &handle, 1).await;
    write_state(&rig, "1");
    ends(&handle, &turn, StopReason::EndTurn);
    newest(&rig, &chat, CheckState::Running).await;
    // This turn says of a command and of no edit, so only its end tells that the files are others.
    // Without the command they might be the check's own doing, which still runs.
    rig.manager.send(&chat, "more".into()).await.expect("send");
    let (turn, _) = asked(&rig, &handle, 2).await;
    commands(&handle, &turn);
    write_state(&rig, "0");
    ends(&handle, &turn, StopReason::EndTurn);
    eventually("the second run", || {
        rig.manager
            .checks_standing()
            .iter()
            .any(|run| run.turn_id.as_deref() == Some(turn.as_str()))
    })
    .await;
    std::fs::write(rig.folder.join("go"), "").expect("go");
    let all = runs(&rig, &chat, 2).await;
    assert_eq!(
        all.iter()
            .map(|run| (run.state, run.reason))
            .collect::<Vec<_>>(),
        [
            (CheckState::Stopped, Some(CheckStop::Changed)),
            (CheckState::Passed, None)
        ]
    );
    assert!(all[1].results[0].started_at >= all[0].ended_at);
    close(&rig).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn two_chats_in_one_folder_are_checked_one_after_another_and_each_for_its_own_work() {
    let (one, one_handle) = agent("one", 1);
    let (two, two_handle) = agent("two", 1);
    let rig = bench(vec![one, two], Knobs::STANDARD).await;
    let first = chat(&rig).await;
    let second = chat(&rig).await;
    let project = project_of(&rig, &first).await;
    add(&rig, &project, check("Tests", GATE)).await;
    for chat in [&first, &second] {
        rig.manager.send(chat, "work".into()).await.expect("send");
    }
    let (one_turn, _) = asked(&rig, &one_handle, 2).await;
    let (two_turn, _) = asked(&rig, &two_handle, 2).await;
    write_state(&rig, "0");
    edits(&one_handle, &one_turn, &rig.folder.join("state"));
    // The second only answered a question, while the files around it became others.
    ends(&two_handle, &two_turn, StopReason::EndTurn);
    eventually("the second is looked at", || seen(&rig).1 == 1).await;
    assert!(
        rig.manager
            .chat_checks(&second)
            .await
            .expect("runs")
            .is_empty(),
        "what the first changed is not the second's"
    );
    ends(&one_handle, &one_turn, StopReason::EndTurn);
    newest(&rig, &first, CheckState::Running).await;

    // Asked for in the same folder, the second's wait until the first's are done.
    let waits = rig
        .manager
        .run_chat_checks(&second, None, Asker::Person)
        .await
        .expect("run");
    assert_eq!(waits.state, CheckState::Waiting);
    let twice = rig
        .manager
        .run_chat_checks(&second, None, Asker::Person)
        .await
        .expect("run");
    assert_eq!(twice.id, waits.id, "two presses are one run");
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert_eq!(
        newest(&rig, &second, CheckState::Waiting).await.results[0].terminal_id,
        None
    );
    std::fs::write(rig.folder.join("go"), "").expect("go");
    let one = runs(&rig, &first, 1).await.remove(0);
    let two = runs(&rig, &second, 1).await.remove(0);
    assert_eq!(
        (one.state, two.state),
        (CheckState::Passed, CheckState::Passed)
    );
    assert!(two.results[0].started_at >= one.ended_at, "never both");
    close(&rig).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_chat_in_a_worktree_is_checked_there_as_the_folder_it_came_from_is() {
    let (direct, _direct) = agent("direct", 0);
    let (driver, handle) = agent("worktree", 1);
    let rig = bench(vec![direct, driver], Knobs::STANDARD).await;
    let first = chat(&rig).await;
    let project = project_of(&rig, &first).await;
    let folder_id = add(&rig, &project, check("Tests", STATE)).await.checks[0]
        .folder_id
        .clone();
    write_state(&rig, "1");
    let preview = rig
        .manager
        .worktree_chat_preview(WorktreeChatInput {
            folder_id,
            agent_id: "mock".into(),
            start_branch: None,
            branch: None,
            title: None,
            bring_changes: false,
            run_setup: true,
            from_remote: false,
        })
        .await
        .expect("preview");
    let WorktreeChatPreview::Worktree { plan } = preview else {
        panic!("a repository");
    };
    let made = rig
        .manager
        .worktree_chat_apply(&plan.token)
        .await
        .expect("the worktree")
        .chat
        .chat;
    status(&rig, &made.id, SessionStatus::Ready).await;
    assert_ne!(Path::new(&made.folder), rig.folder);
    rig.manager
        .send(&made.id, "work".into())
        .await
        .expect("send");
    let (turn, _) = asked(&rig, &handle, 1).await;
    std::fs::write(Path::new(&made.folder).join("state"), "0").expect("work");
    ends(&handle, &turn, StopReason::EndTurn);
    let run = runs(&rig, &made.id, 1).await.remove(0);
    assert_eq!(
        run.state,
        CheckState::Passed,
        "the worktree's own files, not the project folder's: {run:#?}"
    );

    // What its files name is the project's once, not once for each worktree.
    for folder in [rig.folder.as_path(), Path::new(&made.folder)] {
        std::fs::write(folder.join("go.mod"), "module example.test/app\n").expect("go.mod");
    }
    let page = rig.manager.project_checks(&project).await.expect("page");
    assert_eq!(
        page.suggestions
            .iter()
            .map(|found| found.command.as_str())
            .collect::<Vec<_>>(),
        ["go test ./...", "go vet ./..."]
    );
    close(&rig).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_side_chat_and_a_chat_without_a_folder_are_never_checked() {
    for mark in [
        "INSERT INTO side_chats (chat_id, about_chat_id, created_at) SELECT id, id, 1 FROM chats",
        "UPDATE projects SET loose = 1",
    ] {
        let (driver, handle) = agent("native", 1);
        let rig = bench(vec![driver], Knobs::STANDARD).await;
        let chat = chat(&rig).await;
        let project = project_of(&rig, &chat).await;
        add(&rig, &project, check("Tests", "echo ran > ran")).await;
        let (done, written) = tokio::sync::oneshot::channel();
        rig.store.with_store(move |store| {
            let rows = store.conn().execute(mark, []).expect("the mark");
            let _ = done.send(rows);
        });
        assert_eq!(written.await.expect("the mark"), 1);
        rig.manager.send(&chat, "work".into()).await.expect("send");
        let (turn, _) = asked(&rig, &handle, 0).await;
        edits(&handle, &turn, &rig.folder.join("state"));
        write_state(&rig, "1");
        ends(&handle, &turn, StopReason::EndTurn);
        status(&rig, &chat, SessionStatus::Ready).await;
        let refused = rig
            .manager
            .run_chat_checks(&chat, None, Asker::Person)
            .await;
        assert!(refused.is_err(), "{mark}");
        tokio::time::sleep(Duration::from_millis(300)).await;
        assert_eq!(
            seen(&rig),
            (0, 0),
            "nothing is read or looked at for it: {mark}"
        );
        assert!(!rig.folder.join("ran").exists());
        close(&rig).await;
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn without_git_what_the_agent_says_it_edited_counts() {
    let (driver, handle) = agent("native", 3);
    let rig = plain_bench(vec![driver], Knobs::STANDARD, false).await;
    rig.manager.start_checks();
    let chat = chat(&rig).await;
    let project = project_of(&rig, &chat).await;
    add(&rig, &project, check("Tests", STATE)).await;
    write_state(&rig, "0");
    // A file outside the project is none of its business.
    let elsewhere = rig.profile.dir.join("plan.md");
    for (at, path, count) in [
        (1, None, 0),
        (2, Some(elsewhere), 0),
        (3, Some(rig.folder.join("state")), 1),
    ] {
        rig.manager.send(&chat, "work".into()).await.expect("send");
        let (turn, _) = asked(&rig, &handle, 0).await;
        if let Some(path) = &path {
            edits(&handle, &turn, path);
        }
        ends(&handle, &turn, StopReason::EndTurn);
        eventually("the turn is looked at", || seen(&rig).1 == at).await;
        assert_eq!(runs(&rig, &chat, count).await.len(), count, "{path:?}");
    }
    close(&rig).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn work_that_goes_on_with_the_next_message_is_checked_once_at_its_end() {
    let (driver, handle) = agent("native", 2);
    let rig = bench(vec![driver], Knobs::STANDARD).await;
    let chat = chat(&rig).await;
    let project = project_of(&rig, &chat).await;
    add(&rig, &project, check("Tests", STATE)).await;
    rig.manager.send(&chat, "work".into()).await.expect("send");
    let (turn, _) = asked(&rig, &handle, 1).await;
    write_state(&rig, "0");
    let queued = rig.manager.send(&chat, "more".into()).await.expect("send");
    assert!(queued.queued);
    ends(&handle, &turn, StopReason::EndTurn);
    // The next one begins at once and changes nothing itself.
    let (last, _) = asked(&rig, &handle, 1).await;
    ends(&handle, &last, StopReason::EndTurn);
    let run = runs(&rig, &chat, 1).await.remove(0);
    assert_eq!(run.turn_id, Some(last));
    assert_eq!(seen(&rig), (1, 1), "one piece of work, read once");
    close(&rig).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_change_the_person_asked_for_goes_before_the_checks() {
    let (driver, _handle) = agent("native", 1);
    let rig = bench(vec![driver], Knobs::STANDARD).await;
    let chat = chat(&rig).await;
    let project = project_of(&rig, &chat).await;
    add(&rig, &project, check("Tests", "sleep 60")).await;
    let key = live::normalize_path(rig.folder.clone());
    let in_folder = || {
        rig.manager
            .shared()
            .live
            .terminals_in(std::slice::from_ref(&key))
    };
    let run = async || {
        rig.manager
            .run_chat_checks(&chat, None, Asker::Person)
            .await
            .expect("run");
        newest(&rig, &chat, CheckState::Running).await
    };

    // A terminal somebody opened there is in its way, and named; the checks then go on.
    let first = run().await;
    let terminal = rig.manager.hold_folder(&rig.folder).expect("a terminal");
    assert_eq!(in_folder(), 2);
    let refused = rig
        .manager
        .exclusive_can_go(std::slice::from_ref(&key), None, &[])
        .await;
    match refused {
        Err(SessionError::FolderBusy { blockers, .. }) => {
            assert_eq!(blockers.terminals, 1, "the checks' own is not named");
        }
        other => panic!("a terminal is open there: {other:?}"),
    }
    assert_eq!(
        newest(&rig, &chat, CheckState::Running).await.id,
        first.id,
        "nothing is stopped for a change that cannot happen"
    );
    drop(terminal);

    // Nothing else is there: the checks stop, and the change has the folder.
    let began = Instant::now();
    rig.manager
        .exclusive_can_go(std::slice::from_ref(&key), None, &[])
        .await
        .expect("it can go");
    assert_eq!(in_folder(), 0);
    assert!(began.elapsed() < Duration::from_secs(20));
    let stopped = runs(&rig, &chat, 1).await.remove(0);
    assert_eq!(
        (stopped.state, stopped.reason),
        (CheckState::Stopped, Some(CheckStop::Folder))
    );

    // An archived chat leaves nothing running either.
    run().await;
    rig.manager.chat_archive(&chat, true).await.expect("away");
    assert_eq!(in_folder(), 0);
    assert_eq!(
        runs(&rig, &chat, 2).await[1].reason,
        Some(CheckStop::Person)
    );
    close(&rig).await;
}
