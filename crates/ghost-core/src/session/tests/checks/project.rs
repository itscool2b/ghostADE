//! What belongs to the whole project: its page, its variables, and a factory's coordinator.

use super::*;
use crate::project_env::{MemoryVault, ProjectEnv};
use ghost_protocol::checks::MAX_CHECKS;
use ghost_protocol::factory::FactoryTaskInput;
use ghost_protocol::project_env::ProjectEnvInput;
use ghost_protocol::workspace::{ProjectChatCreate, ProjectCreate, ProjectInput};
use serde_json::json;

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_project_s_page_offers_what_its_files_name_and_runs_what_was_added() {
    let (driver, handle) = agent("native", 0);
    let rig = bench(vec![driver], Knobs::STANDARD).await;
    let chat = chat(&rig).await;
    let project = project_of(&rig, &chat).await;
    let mut changes = rig.manager.checks_changes();
    std::fs::write(
        rig.folder.join("package.json"),
        json!({"scripts": {"test": "vitest run", "dev": "vite", "lint": "biome check"}})
            .to_string(),
    )
    .expect("package.json");
    let page = rig.manager.project_checks(&project).await.expect("page");
    assert!(page.checks.is_empty() && page.run.is_none());
    let offered: Vec<(&str, &str)> = page
        .suggestions
        .iter()
        .map(|found| (found.name.as_str(), found.command.as_str()))
        .collect();
    assert_eq!(
        offered,
        [("Tests", "npm run test"), ("Lint", "npm run lint")]
    );
    let nothing = rig
        .manager
        .run_project_checks(&project, None, None, Asker::Person)
        .await
        .expect_err("no checks")
        .to_string();
    assert_eq!(nothing, "This project has no checks yet. Add one first.");

    // One that was added is offered no more, whatever name the person gave it.
    let page = add(&rig, &project, check("My tests", "npm run test")).await;
    assert_eq!(page.suggestions.len(), 1);
    assert_eq!(page.checks[0].limit_minutes, LIMIT_MINUTES);
    let change = changes.recv().await.expect("a change");
    assert_eq!((change.project_id.as_str(), change.run), (&*project, None));
    let id = page.checks[0].id.clone();
    let mut changed = check("Tests", GATE);
    changed.id = Some(id.clone());
    let page = add(&rig, &project, changed).await;
    assert_eq!((page.checks.len(), &page.checks[0].id), (1, &id));
    write_state(&rig, "1");
    let page = add(&rig, &project, check("Lint", "exit 0")).await;
    let lint = page.checks[1].id.clone();

    // A run from the page is nobody's chat's, and there is one at a time.
    let run = rig
        .manager
        .run_project_checks(&project, None, None, Asker::Person)
        .await
        .expect("run");
    assert_eq!((run.chat_id.as_deref(), run.results.len()), (None, 2));
    let twice = rig
        .manager
        .run_project_checks(&project, Some(&lint), None, Asker::Person)
        .await
        .expect("run");
    assert_eq!(twice.id, run.id);
    std::fs::write(rig.folder.join("go"), "").expect("go");
    let ended = async |id: &str| {
        let deadline = tokio::time::Instant::now() + PATIENCE;
        loop {
            let page = rig.manager.project_checks(&project).await.expect("page");
            if page
                .run
                .as_ref()
                .is_some_and(|run| run.id == id && !run.state.open())
            {
                return page;
            }
            assert!(tokio::time::Instant::now() < deadline, "{page:#?}");
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    };
    let page = ended(&run.id).await;
    let last = |page: &ProjectChecks| {
        page.checks
            .iter()
            .map(|check| check.last.as_ref().map(|last| last.state))
            .collect::<Vec<_>>()
    };
    assert_eq!(
        last(&page),
        [Some(CheckState::Failed), Some(CheckState::Passed)]
    );
    let run = page.run.clone().expect("the run");
    assert!(
        !run.needs && rig.manager.checks_standing().is_empty(),
        "whoever pressed it looks at it"
    );
    assert!(
        rig.manager
            .chat_checks(&chat)
            .await
            .expect("runs")
            .is_empty(),
        "no chat's"
    );

    // One of them alone, and what the page says of the other stays.
    let one = rig
        .manager
        .run_project_checks(&project, Some(&lint), None, Asker::Person)
        .await
        .expect("run");
    assert_eq!(one.results.len(), 1);
    let page = ended(&one.id).await;
    assert_eq!(
        last(&page),
        [Some(CheckState::Failed), Some(CheckState::Passed)]
    );
    let gone = rig
        .manager
        .run_project_checks(&project, Some("gone"), None, Asker::Person)
        .await;
    assert!(gone.is_err());
    assert!(handle.commands().is_empty(), "no agent hears of any of it");

    // Six are enough.
    for at in page.checks.len()..MAX_CHECKS {
        add(&rig, &project, check(&format!("Check {at}"), "exit 0")).await;
    }
    let more = rig
        .manager
        .save_check(Asker::Person, &project, check("One more", "exit 0"))
        .await
        .expect_err("too many")
        .to_string();
    assert!(more.contains("at most 6 checks"), "{more}");
    close(&rig).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_project_s_variables_reach_a_check_and_its_secrets_are_never_kept() {
    let (driver, handle) = agent("native", 2);
    let rig = bench(vec![driver], Knobs::STANDARD).await;
    let vault: Arc<dyn crate::agent_accounts::TokenVault> = Arc::new(MemoryVault::default());
    rig.manager
        .set_project_env_keys(Some(Arc::new(ProjectEnv::open(
            &rig.profile.dir,
            Ok(vault),
        ))));
    // The project is there before its chat: a variable that changes starts the agent again.
    let made = rig
        .manager
        .project_create(ProjectCreate {
            project: ProjectInput {
                name: "Variables".into(),
                color: None,
                default_agent: None,
                default_model: None,
            },
            folder: rig.folder.to_string_lossy().into_owned(),
        })
        .await
        .expect("project");
    let project = made.id.clone();
    // Built at run time, so that no scanner takes it for a real one.
    let secret = ["only", "for", "this", "test"].join("-");
    rig.manager
        .set_project_env(
            &project,
            vec![
                ProjectEnvInput {
                    name: "CHECK_KEY".into(),
                    value: secret.clone(),
                    secret: true,
                },
                ProjectEnvInput {
                    name: "CHECK_PLACE".into(),
                    value: "staging".into(),
                    secret: false,
                },
            ],
        )
        .await
        .expect("variables");
    let chat = rig
        .manager
        .chat_project_create(ProjectChatCreate {
            agent_id: "mock".into(),
            folder_id: made.folders[0].id.clone(),
            allow_busy_folder: false,
        })
        .await
        .expect("chat")
        .chat
        .id;
    status(&rig, &chat, SessionStatus::Ready).await;
    add(
        &rig,
        &project,
        check(
            "Tests",
            "echo \"at $CHECK_PLACE with $CHECK_KEY\"; exit $(cat \"$CHECK_INPUT\")",
        ),
    )
    .await;
    rig.manager
        .set_checks_rule(Asker::Person, &project, 1)
        .await
        .expect("rule");
    rig.manager.send(&chat, "work".into()).await.expect("send");
    let (turn, _) = asked(&rig, &handle, 1).await;
    write_state(&rig, "1");
    ends(&handle, &turn, StopReason::EndTurn);
    // What goes to the agent has the place and not the key.
    let (_, text) = asked(&rig, &handle, 2).await;
    assert!(text.contains("\nat staging with "), "{text}");
    assert!(!text.contains(&secret), "{text}");
    let run = runs(&rig, &chat, 1).await.remove(0);
    let outputs = rig.manager.checks_output(&run.id).await.expect("outputs");
    assert!(outputs[0].starts_with("at staging with "), "{outputs:?}");
    assert!(!outputs[0].contains(&secret), "{outputs:?}");
    let (reply, kept) = tokio::sync::oneshot::channel();
    rig.store.with_store(move |store| {
        let saved: Vec<String> = store
            .conn()
            .prepare("SELECT output FROM check_results")
            .and_then(|mut rows| rows.query_map([], |row| row.get(0))?.collect())
            .expect("what is kept");
        let _ = reply.send(saved);
    });
    let kept = kept.await.expect("what is kept");
    assert!(kept.iter().all(|output| !output.contains(&secret)));

    // A run from the project's page has them too.
    rig.manager
        .run_project_checks(&project, None, None, Asker::Person)
        .await
        .expect("run");
    let deadline = tokio::time::Instant::now() + PATIENCE;
    let page = loop {
        let page = rig.manager.project_checks(&project).await.expect("page");
        if page.run.as_ref().is_some_and(|run| !run.state.open()) {
            break page.run.expect("the run");
        }
        assert!(tokio::time::Instant::now() < deadline);
        tokio::time::sleep(Duration::from_millis(20)).await;
    };
    let outputs = rig.manager.checks_output(&page.id).await.expect("outputs");
    assert!(outputs[0].starts_with("at staging with "), "{outputs:?}");
    assert!(!outputs[0].contains(&secret), "{outputs:?}");
    close(&rig).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_worker_s_work_is_checked_and_its_coordinator_hears_what_failed() {
    let (plain, _plain) = agent("plain", 0);
    let (coordinator, coordinator_handle) = agent("coordinator", 4);
    let (worker, worker_handle) = agent("worker", 1);
    let rig = bench(vec![plain, coordinator, worker], Knobs::STANDARD).await;
    let chat = chat(&rig).await;
    let project = project_of(&rig, &chat).await;
    add(&rig, &project, check("Tests", STATE)).await;
    rig.manager.set_coordination(true);
    let task = |task: &str| FactoryTaskInput {
        project_id: project.clone(),
        folder_id: None,
        task: task.into(),
        mode: None,
    };
    let lead = rig
        .manager
        .factory_task(task("Fix the login."))
        .await
        .expect("a coordinator")
        .coordinator_chat_id
        .expect("its chat");
    let (turn, _) = asked(&rig, &coordinator_handle, 1).await;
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
    ends(&coordinator_handle, &turn, StopReason::EndTurn);
    write_state(&rig, "4");
    edits(&worker_handle, &work, &rig.folder.join("state"));
    ends(&worker_handle, &work, StopReason::EndTurn);

    // These messages can share a repository read with the preceding turn. Neither
    // edits anything. Wait for both actual prompts, irrespective of read count.
    let mut heard = Vec::new();
    for _ in 0..2 {
        let (turn, text) = asked(&rig, &coordinator_handle, 0).await;
        heard.push(text);
        ends(&coordinator_handle, &turn, StopReason::EndTurn);
    }
    let found = heard
        .iter()
        .find(|text| text.contains("Checks failed"))
        .unwrap_or_else(|| panic!("the checks reach the coordinator: {heard:#?}"));
    assert!(
        found.contains(
            "Ghost ran the project's own checks on the work of worker \"login\". Tests failed (exit code 4)."
        ),
        "{found}"
    );
    let snapshot = rig
        .manager
        .coordinator_snapshot(&project)
        .await
        .expect("the project");
    let worker = snapshot.workers[0].chat_id.clone();
    let run = runs(&rig, &worker, 1).await.remove(0);
    assert_eq!(
        (run.state, run.needs),
        (CheckState::Failed, false),
        "somebody acts on it, and it is not the person"
    );
    let overview = rig
        .manager
        .coordinator_tool(&lead, "project_overview", &json!({}))
        .await;
    assert!(
        overview
            .text
            .contains("; checks: Tests failed (exit code 4)."),
        "{}",
        overview.text
    );
    close(&rig).await;
}
