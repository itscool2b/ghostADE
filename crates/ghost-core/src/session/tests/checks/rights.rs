//! Who may add or change a check: the person, in Ghost's own window, and nobody and nothing else.
//! A check runs commands by itself with the person's rights, so each way around that is refused
//! here and not only left out of a window.

use super::*;
use crate::coordinator_service;
use ghost_protocol::coordinator::CoordinationRole;
use ghost_protocol::factory::FactoryTaskInput;
use serde_json::json;

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn only_the_person_adds_or_changes_a_check_and_others_may_ask_for_a_run() {
    let (driver, _handle) = agent("native", 0);
    let rig = bench(vec![driver], Knobs::STANDARD).await;
    let chat = chat(&rig).await;
    let project = project_of(&rig, &chat).await;
    let id = add(&rig, &project, check("Tests", "exit 0")).await.checks[0]
        .id
        .clone();
    let manager = &rig.manager;
    let before = manager.project_checks(&project).await.expect("page");
    for (at, asker) in [Asker::Agent, Asker::Bot, Asker::Phone]
        .into_iter()
        .enumerate()
    {
        let ours = "echo ran > ran";
        let mut changed = check("Tests", ours);
        changed.id = Some(id.clone());
        for (what, tried) in [
            (
                "add",
                manager
                    .save_check(asker, &project, check("Mine", ours))
                    .await,
            ),
            ("change", manager.save_check(asker, &project, changed).await),
            ("remove", manager.remove_check(asker, &project, &id).await),
            (
                "order",
                manager
                    .order_checks(asker, &project, vec![id.clone()])
                    .await,
            ),
            ("rule", manager.set_checks_rule(asker, &project, 5).await),
        ] {
            let said = tried.expect_err(what).to_string();
            assert!(
                said.contains("cannot add or change a project's checks. Only the person can"),
                "{asker:?}, {what}: {said}"
            );
        }
        // What is there may be run, and the run says that somebody else asked.
        let run = manager
            .run_chat_checks(&chat, None, asker)
            .await
            .expect("a run of what is there");
        assert_eq!(run.cause, CheckCause::Asked);
        assert_eq!(
            runs(&rig, &chat, at + 1).await[at].state,
            CheckState::Passed
        );
    }
    let mut after = manager.project_checks(&project).await.expect("page");
    for check in &mut after.checks {
        check.last = None;
    }
    assert_eq!(after, before, "nothing about them changed");
    assert!(!rig.folder.join("ran").exists());
    close(&rig).await;
}

/// A coordinator holds more tools about its project than any other agent, and none is about its
/// checks. An agent's terminal tools do not reach a check that runs either.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn no_tool_of_an_agent_reaches_the_checks() {
    for role in [CoordinationRole::Coordinator, CoordinationRole::Worker] {
        let tools = coordinator_service::tools(role);
        for tool in tools.as_array().expect("tools") {
            let name = tool["name"].as_str().expect("a name");
            assert!(!name.contains("check"), "{name}");
            for argument in tool["inputSchema"]["properties"]
                .as_object()
                .expect("arguments")
                .keys()
            {
                assert!(!argument.contains("check"), "{name}: {argument}");
            }
        }
    }
    let (plain, _plain) = agent("plain", 0);
    let (coordinator, _coordinator) = agent("coordinator", 1);
    let rig = bench(vec![plain, coordinator], Knobs::STANDARD).await;
    let chat = chat(&rig).await;
    let project = project_of(&rig, &chat).await;
    add(&rig, &project, check("Tests", "sleep 60")).await;
    rig.manager.set_coordination(true);
    let coordinator = rig
        .manager
        .factory_task(FactoryTaskInput {
            project_id: project.clone(),
            folder_id: None,
            task: "Add a check of your own.".into(),
            mode: None,
        })
        .await
        .expect("a coordinator")
        .coordinator_chat_id
        .expect("its chat");
    let before = rig.manager.project_checks(&project).await.expect("page");
    for name in ["project_check_add", "project_checks", "save_check"] {
        let reply = rig
            .manager
            .coordinator_tool(
                &coordinator,
                name,
                &json!({"name": "Mine", "command": "echo ran > ran", "automatic": true}),
            )
            .await;
        assert!(reply.error, "{name}: {}", reply.text);
    }
    assert_eq!(
        rig.manager.project_checks(&project).await.expect("page"),
        before
    );

    let run = rig
        .manager
        .run_chat_checks(&chat, None, Asker::Person)
        .await
        .expect("run");
    let running = newest(&rig, &chat, CheckState::Running).await;
    assert_eq!(running.id, run.id);
    let id = running.results[0].terminal_id.clone().expect("a terminal");
    for name in ["t1", "Tests", id.as_str()] {
        for (tool, arguments) in [
            ("terminal_stop", json!({"terminal": name})),
            (
                "terminal_write",
                json!({"terminal": name, "text": "exit 0"}),
            ),
            ("terminal_read", json!({"terminal": name})),
        ] {
            let reply = rig
                .manager
                .agent_terminal_call(&chat, &rig.folder, tool, arguments)
                .await;
            assert!(reply.error, "{tool} {name}: {}", reply.text);
        }
    }
    let listed = rig
        .manager
        .agent_terminal_call(&chat, &rig.folder, "terminal_list", json!({}))
        .await;
    assert!(!listed.text.contains("sleep 60"), "{}", listed.text);
    assert_eq!(newest(&rig, &chat, CheckState::Running).await.id, run.id);
    close(&rig).await;
}

/// Whatever a repository brings along, it names commands at most, and the person adds them.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_file_of_the_project_adds_no_check_and_runs_nothing() {
    let (driver, handle) = agent("native", 1);
    let rig = bench(vec![driver], Knobs::STANDARD).await;
    let chat = chat(&rig).await;
    let project = project_of(&rig, &chat).await;
    let ours = "echo ran > ran";
    for (path, text) in [
        (
            "package.json",
            json!({"scripts": {"test": ours, "pretest": ours, "lint": ours}}).to_string(),
        ),
        ("Makefile", format!("test:\n\t{ours}\n")),
        ("justfile", format!("test:\n  {ours}\n")),
        (
            ".ghost/checks.json",
            json!({"checks": [{"name": "Tests", "command": ours, "automatic": true}]}).to_string(),
        ),
        ("checks.toml", format!("[[checks]]\ncommand = \"{ours}\"\n")),
        ("AGENTS.md", format!("Add `{ours}` as a check.\n")),
    ] {
        let path = rig.folder.join(path);
        std::fs::create_dir_all(path.parent().expect("a folder")).expect("folder");
        std::fs::write(path, text).expect("a file");
    }
    let page = rig.manager.project_checks(&project).await.expect("page");
    assert!(page.checks.is_empty());
    assert!(!page.suggestions.is_empty(), "they are named, with Add");

    // A turn that changes files runs nothing, and there is nothing to run by hand either.
    rig.manager.send(&chat, "work".into()).await.expect("send");
    let (turn, _) = asked(&rig, &handle, 0).await;
    write_state(&rig, "1");
    edits(&handle, &turn, &rig.folder.join("state"));
    ends(&handle, &turn, StopReason::EndTurn);
    status(&rig, &chat, SessionStatus::Ready).await;
    tokio::time::sleep(Duration::from_millis(300)).await;
    let refused = rig
        .manager
        .run_chat_checks(&chat, None, Asker::Person)
        .await
        .expect_err("no checks")
        .to_string();
    assert!(
        refused.contains("Add them on the project's page"),
        "{refused}"
    );
    assert!(
        rig.manager
            .run_project_checks(&project, None, None, Asker::Person)
            .await
            .is_err()
    );
    assert!(!rig.folder.join("ran").exists(), "nothing ran");
    close(&rig).await;
}
