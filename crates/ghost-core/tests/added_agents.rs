//! The agents a person adds, through the session manager: a stand-in that speaks the Agent Client
//! Protocol, added from a list this test serves and as a command of the person's own, is driven
//! through whole chats as a real process, by Ghost's own driver and spawner. No real agent runs, and
//! nothing leaves this computer.
#![cfg(test)]

#[path = "../../ghost-agents/tests/common/mod.rs"]
mod machine;
mod support;

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use ghost_agents::Detector;
use ghost_agents::added::Sources;
use ghost_agents::registry::Platform;
use ghost_core::agent_accounts::TokenVault;
use ghost_core::project_env::ProjectEnv;
use ghost_core::session::{
    ManagerDeps, ManagerLimits, NewChatDefaults, SessionError, SessionManager, SessionTimings,
};
use ghost_drivers::factory::StandardDriverFactory;
use ghost_fetch::Web;
use ghost_process::{EnvResolver, LeftoverRegistry, LogFactory, Spawner};
use ghost_protocol::added::{
    AddedAgent, AgentOrigin, AgentVariable, AgentVariableInput, OwnAgentInput, OwnCommand,
    SignInKind,
};
use ghost_protocol::session::{ConfigKind, ConfigValue};
use ghost_protocol::{Autonomy, GhostEvent, PermissionRequest, SessionStatus};
use machine::Machine;
use machine::server::Server;
use serde_json::{Value, json};
use sha2::Digest as _;
use support::{Harness, MOCK, Sink, eventually};
use tokio::runtime::Handle;

/// This computer's secure storage.
#[derive(Default)]
struct Vault(Mutex<HashMap<String, String>>);

impl Vault {
    fn kept(&self) -> std::sync::MutexGuard<'_, HashMap<String, String>> {
        self.0
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

impl TokenVault for Vault {
    fn load(&self, account: &str) -> Result<Option<String>, String> {
        Ok(self.kept().get(account).cloned())
    }
    fn save(&self, account: &str, token: &str) -> Result<(), String> {
        self.kept().insert(account.into(), token.into());
        Ok(())
    }
    fn remove(&self, account: &str) -> Result<(), String> {
        self.kept().remove(account);
        Ok(())
    }
}

/// A computer with one agent in the public list, `tool`, and one program of the person's own on
/// its `PATH`, `mine`. Both are the stand-in.
struct World {
    machine: Machine,
    server: Server,
    vault: Arc<Vault>,
    harness: Harness,
}

impl World {
    async fn new() -> World {
        let machine = Machine::with_tools(&["mine"]);
        let program = std::fs::read(machine.install_tool(&machine.fake, "tool")).unwrap();
        let sum = format!("{:x}", sha2::Sha256::digest(&program));
        let list = Arc::new(Mutex::new(Vec::new()));
        let served = Arc::clone(&list);
        let server = Server::start(move |path| match path {
            "/registry.json" => Some(served.lock().unwrap().clone()),
            "/files/tool" => Some(program.clone()),
            _ => None,
        })
        .await;
        let target = json!({
            "archive": format!("{}/files/tool", server.address),
            "cmd": format!("./tool{}", std::env::consts::EXE_SUFFIX),
            "args": ["acp"],
            "sha256": sum,
        });
        *list.lock().unwrap() = json!({"version": "1.0.0", "agents": [{
            "id": "tool", "name": "The tool", "version": "1.0.0", "description": "Does things.",
            "authors": ["Somebody"], "license": "MIT",
            "distribution": {"binary": {
                "windows-x86_64": target, "windows-aarch64": target, "darwin-x86_64": target,
                "darwin-aarch64": target, "linux-x86_64": target, "linux-aarch64": target,
            }}
        }]})
        .to_string()
        .into_bytes();
        let mut world = World {
            machine,
            server,
            vault: Arc::default(),
            harness: Harness::new(Vec::new()),
        };
        world.start();
        world
    }

    fn folder(&self) -> PathBuf {
        self.machine.root.path().join("data/agents")
    }

    fn keys(&self) -> Arc<ProjectEnv> {
        let vault: Arc<dyn TokenVault> = self.vault.clone();
        Arc::new(ProjectEnv::for_agents(&self.folder(), Ok(vault)))
    }

    /// Ghost starts over what this computer keeps: its own drivers and processes, and a detector
    /// that knows the agents added here.
    fn start(&mut self) {
        let rt = Handle::current();
        let env = self.machine.env(&[]);
        let detector = Detector::new(
            EnvResolver::fixed(env.clone()),
            LeftoverRegistry::disabled(),
            self.machine.adapters.clone(),
            rt.clone(),
        );
        detector.enable_added_from(
            self.folder(),
            Sources {
                web: Web::loopback().unwrap(),
                list: format!("{}/registry.json", self.server.address),
                npm: format!("{}/npm", self.server.address),
                python: format!("{}/pypi", self.server.address),
                platform: Platform::here(),
            },
            true,
        );
        let harness = &mut self.harness;
        harness.detector = Arc::clone(&detector);
        harness.manager = SessionManager::new(ManagerDeps {
            worktrees: None,
            checkpoints: None,
            store: harness.store.clone(),
            env: EnvResolver::fixed(env),
            spawner: Spawner::new(LeftoverRegistry::disabled(), rt.clone()),
            detector,
            drivers: StandardDriverFactory::new(),
            logs: LogFactory::new(
                harness.profile.logs_dir().join("protocol"),
                Arc::clone(&harness.redactor),
                rt.clone(),
            ),
            redactor: harness.redactor.clone(),
            device_id: "device".into(),
            app_version: "0.1.0".into(),
            limits: ManagerLimits::STANDARD,
            timings: SessionTimings::STANDARD,
            rt,
        });
        harness.manager.status_subscribe(harness.statuses.clone());
        let keys = self.keys();
        self.harness.manager.set_agent_variable_keys(Some(keys));
    }

    fn manager(&self) -> &SessionManager {
        &self.harness.manager
    }

    /// What the stand-in called `name` is like (`testbin/acp.rs`).
    fn is_like(&self, name: &str, like: Value) {
        std::fs::write(
            self.machine.fake.join(format!("{name}.acp")),
            like.to_string(),
        )
        .unwrap();
    }

    /// Every message the stand-in called `name` got, by its method.
    fn heard(&self, name: &str) -> Vec<String> {
        std::fs::read_to_string(self.machine.fake.join(format!("{name}.heard")))
            .unwrap_or_default()
            .lines()
            .map(|line| serde_json::from_str::<Value>(line).expect("a message"))
            .map(|message| message["method"].as_str().expect("a method").to_owned())
            .collect()
    }

    fn added(&self, id: &str) -> Option<AddedAgent> {
        self.harness
            .detector
            .cached()
            .into_iter()
            .find(|entry| entry.id == id)
            .and_then(|entry| entry.added)
    }

    /// A chat on `agent`, open for messages, and a view of it.
    async fn chat(&self, agent: &str) -> (String, Arc<Sink>) {
        let chat = self.harness.chat_with(agent).await.id;
        self.harness.status(&chat, SessionStatus::Ready).await;
        let sink = Sink::new("view");
        self.manager()
            .attach(&chat, sink.clone())
            .await
            .expect("attach");
        (chat, sink)
    }

    /// Sends `text` and gives everything the agent said since, once its turn is over.
    async fn says(&self, chat: &str, sink: &Arc<Sink>, text: &str) -> String {
        let ended = |sink: &Sink| {
            sink.events()
                .iter()
                .filter(|(_, event)| matches!(event, GhostEvent::TurnEnded { .. }))
                .count()
        };
        let (before, turns) = (sink.events().len(), ended(sink));
        self.manager()
            .send(chat, text.into())
            .await
            .expect("the message is taken");
        eventually("the turn ends", || ended(sink) > turns).await;
        sink.events()[before..]
            .iter()
            .filter_map(|(_, event)| match event {
                GhostEvent::MessageDelta { text, .. } => Some(text.as_str()),
                _ => None,
            })
            .collect()
    }

    /// Starts the chat's agent, which cannot be, and gives what the chat says about that.
    async fn cannot_start(&self, chat: &str) -> String {
        let _ = self.manager().start(chat, false).await;
        self.harness.status(chat, SessionStatus::Failed).await;
        let view = self.manager().attach(chat, Sink::new("another view"));
        let snapshot = view.await.unwrap().snapshot;
        snapshot.last_error.expect("an error").message
    }

    /// Ghost ends, and with it everything it started.
    async fn end(self) {
        self.manager().shutdown_all(Duration::from_secs(8)).await;
        // The profile is not opened again: its last writes may take the time a busy disk needs.
        assert!(self.harness.store.shutdown(Duration::from_secs(90)).await);
    }
}

fn why(error: &SessionError) -> &str {
    match error {
        SessionError::AgentUnavailable(reason) => reason,
        SessionError::OptionInvalid(reason) => reason,
        other => panic!("another error: {other}"),
    }
}

fn own(id: Option<&str>, variables: Vec<AgentVariableInput>) -> OwnAgentInput {
    OwnAgentInput {
        id: id.map(str::to_owned),
        name: "My agent".into(),
        command: OwnCommand {
            program: "mine".into(),
            arguments: "acp".into(),
        },
        variables,
    }
}

fn variable(name: &str, value: Option<&str>, secret: bool) -> AgentVariableInput {
    AgentVariableInput {
        name: name.into(),
        value: value.map(str::to_owned),
        secret,
    }
}

/// Built at run time, so no scanner takes it for a real credential.
fn a_secret() -> String {
    ["only", "a", "test", "0123456789"].join("-")
}

#[tokio::test]
async fn an_agent_of_the_list_works_like_the_others_and_asks_first() {
    let world = World::new().await;
    let manager = world.manager();
    // New chats of this person start without asking. Those of a program Ghost does not know ask.
    manager.set_new_chat_defaults(NewChatDefaults {
        autonomy: Autonomy::FullAuto,
        ..NewChatDefaults::default()
    });
    let list = manager.more_agents(false).await.unwrap();
    assert_eq!(list.agents.len(), 1);
    assert!(manager.offered_agent_size("tool").await.is_some());
    assert_eq!(world.machine.runs("tool").len(), 0, "looking runs nothing");

    assert!(manager.add_agent("tool", "1.0.0").await.unwrap());
    // Asked once what it is, with no chat and no session, in a folder with nothing in it.
    let runs = world.machine.runs("tool");
    assert_eq!(runs.len(), 1);
    assert!(
        std::fs::read_dir(runs[0]["cwd"].as_str().unwrap())
            .unwrap()
            .next()
            .is_none()
    );
    assert_eq!(world.heard("tool"), ["initialize"]);
    let added = world.added("tool").expect("added");
    assert!(matches!(added.origin, AgentOrigin::Download { .. }));
    let answer = added.answer.expect("its answer");
    assert_eq!(
        (answer.name.as_deref(), answer.version.as_deref()),
        (Some("Stand-in"), Some("1.2.3"))
    );
    assert!(answer.images);
    assert_eq!(added.trouble, None);

    let (chat, sink) = world.chat("tool").await;
    let lists = world.harness.lists(&chat).await;
    assert_eq!(lists.autonomy.requested, Autonomy::Ask);
    let offered: Vec<&str> = lists
        .options
        .iter()
        .map(|option| option.id.as_str())
        .collect();
    assert_eq!(offered, ["model", "effort"]);
    let lists = manager
        .set_option(
            &chat,
            "model",
            ConfigValue::Choice {
                value: "large".into(),
            },
        )
        .await
        .unwrap();
    assert!(matches!(
        &lists.options[0].kind,
        ConfigKind::Select { current, .. } if current == "large"
    ));
    let said = world.says(&chat, &sink, "hello there").await;
    assert!(said.contains("hello there"), "{said}");
    assert!(said.ends_with("(to large)"), "{said}");

    // It asks before a command, and what works is not taken from under a chat.
    manager.send(&chat, "run it".into()).await.unwrap();
    let asked = |event: &GhostEvent| matches!(event, GhostEvent::PermissionRequested(_));
    let GhostEvent::PermissionRequested(PermissionRequest { request_id, .. }) =
        sink.wait_for("it asks", asked).await
    else {
        unreachable!("waited for that")
    };
    let refused = manager.remove_added_agent("tool").await.unwrap_err();
    assert!(why(&refused).contains("The tool"), "{refused}");
    assert!(world.added("tool").is_some());
    manager
        .respond_permission(&chat, &request_id, Some("no".into()))
        .await
        .unwrap();
    sink.wait_for(
        "it hears the answer",
        |event| matches!(event, GhostEvent::MessageDelta { text, .. } if text == "You answered: no."),
    )
    .await;
    world.harness.status(&chat, SessionStatus::Ready).await;

    // Removed: its chat stays, keeps its name and its history, and says what to do.
    manager.remove_added_agent("tool").await.unwrap();
    assert!(world.added("tool").is_none() && !manager.has_agent("tool"));
    let kept = manager.chats().await.unwrap();
    assert_eq!(kept[0].agent_name, "The tool");
    assert!(!world.harness.stored(&chat).await.is_empty());
    let gone = "The tool is not among your agents any more. Add it again on the Agents page, or hand this chat to another agent.";
    assert_eq!(world.cannot_start(&chat).await, gone);
    assert_eq!(
        why(&manager.check_added_agent("tool").await.unwrap_err()),
        gone
    );
    assert!(matches!(
        manager
            .create_chat("tool", &world.harness.folder)
            .await
            .unwrap_err(),
        SessionError::UnknownAgent(_)
    ));

    // Added again, the same chat goes on.
    assert!(manager.add_agent("tool", "1.0.0").await.unwrap());
    let said = world.says(&chat, &sink, "and again").await;
    assert!(said.contains("and again"), "{said}");
    world.end().await;
}

#[tokio::test]
async fn a_command_of_ones_own_is_tried_kept_and_gets_its_variables() {
    let world = World::new().await;
    let manager = world.manager();
    let secret = a_secret();
    let given = vec![
        variable("MINE_KEY", Some(&secret), true),
        variable("MINE_MODE", Some("fast"), false),
    ];

    // Trying it keeps nothing.
    let answer = manager
        .try_own_agent(own(None, given.clone()))
        .await
        .unwrap();
    assert_eq!(answer.name.as_deref(), Some("Stand-in"));
    assert!(world.vault.kept().is_empty());
    assert!(
        manager
            .agents(false)
            .await
            .iter()
            .all(|agent| agent.added.is_none())
    );

    let id = manager.save_own_agent(own(None, given)).await.unwrap();
    eventually("it was asked", || {
        world.added(&id).is_some_and(|added| added.answer.is_some())
    })
    .await;
    let (chat, sink) = world.chat(&id).await;
    let said = world.says(&chat, &sink, "say MINE_MODE").await;
    assert_eq!(said, "MINE_MODE is fast.");
    // It got the secret, and nobody reads it: not in the chat, the log, the record or the window.
    let said = world.says(&chat, &sink, "say MINE_KEY").await;
    assert!(said.starts_with("MINE_KEY is "), "{said}");
    assert!(!said.contains("not set"), "{said}");
    let window = manager.agent_variables(&id).await.unwrap();
    assert_eq!(
        window,
        [
            AgentVariable {
                name: "MINE_KEY".into(),
                secret: true,
                value: None,
                unreadable: false,
            },
            AgentVariable {
                name: "MINE_MODE".into(),
                secret: false,
                value: Some("fast".into()),
                unreadable: false,
            },
        ]
    );
    let everywhere = [
        said,
        format!("{:?}", world.harness.stored(&chat).await),
        std::fs::read_to_string(world.folder().join("agents.json")).unwrap(),
        texts(&world.harness.profile.logs_dir()),
    ];
    for text in everywhere {
        assert!(!text.contains(&secret), "{text}");
    }

    // A change reaches the chat before its next message. A secret stays one, whatever is said.
    manager
        .set_agent_variables(
            &id,
            vec![
                variable("MINE_KEY", None, false),
                variable("MINE_MODE", Some("slow"), false),
            ],
        )
        .await
        .unwrap();
    let said = world.says(&chat, &sink, "say MINE_MODE").await;
    assert_eq!(said, "MINE_MODE is slow.");
    let said = world.says(&chat, &sink, "say MINE_KEY").await;
    assert!(
        !said.contains(&secret) && !said.contains("not set"),
        "{said}"
    );
    assert_eq!(manager.agent_variables(&id).await.unwrap()[0].value, None);

    // What cannot be right is refused, and nothing changes.
    for (wrong, about) in [
        (vec![variable("PATH", Some("x"), false)], "PATH"),
        (vec![variable("GHOST_X", Some("x"), false)], "GHOST_X"),
        (vec![variable("NEW", None, true)], "NEW"),
        (
            vec![
                variable("Twice", Some("1"), false),
                variable("TWICE", Some("2"), false),
            ],
            "twice",
        ),
    ] {
        let refused = manager.set_agent_variables(&id, wrong).await.unwrap_err();
        assert!(why(&refused).contains(about), "{refused}");
    }
    assert_eq!(manager.agent_variables(&id).await.unwrap().len(), 2);

    // Without its key the agent is not started half: the chat says which value to give again.
    manager.stop(&chat).await.unwrap();
    world.vault.kept().clear();
    manager.set_agent_variable_keys(Some(world.keys()));
    let runs = world.machine.runs("mine").len();
    let error = world.cannot_start(&chat).await;
    assert!(error.contains("again"), "{error}");
    assert_eq!(world.machine.runs("mine").len(), runs, "not started");
    world.end().await;
}

/// Everything written under `folder`.
fn texts(folder: &std::path::Path) -> String {
    let mut all = String::new();
    for entry in std::fs::read_dir(folder).into_iter().flatten().flatten() {
        let path = entry.path();
        if path.is_dir() {
            all.push_str(&texts(&path));
        } else {
            all.push_str(&String::from_utf8_lossy(
                &std::fs::read(&path).unwrap_or_default(),
            ));
        }
    }
    all
}

#[tokio::test]
async fn an_agent_that_wants_a_sign_in_gets_it_the_way_it_offers() {
    let world = World::new().await;
    let manager = world.manager();
    let methods = json!([
        {"id": "page", "name": "Log in with a page"},
        {"id": "tui", "name": "In a terminal", "type": "terminal", "args": ["login"],
         "env": {"TOOL_SIGN_IN": "1", "PATH": "elsewhere"}},
        {"id": "key", "name": "A key", "type": "env_var", "vars": [{"name": "TOOL_KEY"}]},
    ]);
    world.is_like(
        "tool",
        json!({"signed_out": true, "methods": methods, "refuses": "wrong account"}),
    );
    manager.more_agents(false).await.unwrap();
    assert!(manager.add_agent("tool", "1.0.0").await.unwrap());
    let chat = world.harness.chat_with("tool").await.id;
    world
        .harness
        .status(&chat, SessionStatus::AuthRequired)
        .await;
    let auth = manager
        .attach(&chat, Sink::new("view"))
        .await
        .unwrap()
        .snapshot
        .auth
        .expect("its card");
    assert!(auth.message.contains("The tool"), "{}", auth.message);
    assert!(auth.commands.is_empty(), "Ghost starts it, not the person");
    let kinds: Vec<_> = auth.methods.into_iter().map(|way| way.kind).collect();
    assert_eq!(
        kinds,
        [
            SignInKind::Agent,
            SignInKind::Terminal,
            SignInKind::Variables {
                names: vec!["TOOL_KEY".into()]
            }
        ]
    );

    // It says no: its own words, and nothing is remembered.
    let refused = manager.sign_in_added_agent("tool", "page").await;
    let refused = refused.unwrap_err();
    assert_eq!(why(&refused), "The sign-in did not work: wrong account");
    assert_eq!(world.harness.detector.signed_in_with("tool"), None);
    // The person gives up on a page that never comes back: it ends with all it started.
    world.is_like(
        "tool",
        json!({"signed_out": true, "methods": methods, "hangs_at": "authenticate"}),
    );
    let (waiting, second) = tokio::join!(manager.sign_in_added_agent("tool", "page"), async {
        eventually("it waits", || world.machine.fake.join("tool.pids").exists()).await;
        let second = manager.check_added_agent("tool").await;
        manager.stop_asking_agent("tool");
        second
    });
    assert_eq!(why(&waiting.unwrap_err()), "Stopped.");
    assert!(
        why(&second.unwrap_err()).contains("being asked already"),
        "one at a time"
    );
    for pid in world.machine.pids("tool").await {
        eventually("its programs are gone", || !machine::alive(pid)).await;
    }

    // By itself: then its chat opens, and later starts name the way again.
    world.is_like("tool", json!({"signed_out": true, "methods": methods}));
    manager.sign_in_added_agent("tool", "page").await.unwrap();
    assert_eq!(
        world.harness.detector.signed_in_with("tool").as_deref(),
        Some("page")
    );
    manager.start(&chat, false).await.unwrap();
    world.harness.status(&chat, SessionStatus::Ready).await;
    manager.stop(&chat).await.unwrap();

    // In a terminal: its own program with the words it named, in the person's home, and nothing
    // it says decides where programs are looked for.
    std::fs::remove_file(world.machine.fake.join("tool.signed-in")).unwrap();
    let terminal = manager.prepare_added_sign_in("tool", "tui").await.unwrap();
    let args: Vec<_> = terminal.launch.args.iter().collect();
    assert_eq!(args, ["acp", "login"]);
    assert!(terminal.launch.program.starts_with(world.folder()));
    assert_eq!(terminal.folder, world.machine.home);
    let names: Vec<_> = terminal
        .launch
        .set_env
        .iter()
        .map(|(name, _)| name.to_string_lossy().into_owned())
        .collect();
    assert_eq!(names, ["TOOL_SIGN_IN"]);
    let ran = std::process::Command::new(&terminal.launch.program)
        .args(&terminal.launch.args)
        .env("GHOST_FAKE_DIR", &world.machine.fake)
        .status()
        .unwrap();
    assert!(ran.success());
    manager.start(&chat, false).await.unwrap();
    world.harness.status(&chat, SessionStatus::Ready).await;
    // A way it does not offer for a terminal is not run in one.
    for method in ["page", "key", "none"] {
        let refused = manager.prepare_added_sign_in("tool", method).await;
        assert!(
            why(&refused.unwrap_err()).contains("does not offer this way"),
            "{method}"
        );
    }
    world.end().await;
}

#[tokio::test]
async fn what_an_agent_answers_is_kept_and_only_the_person_starts_it() {
    let world = World::new().await;
    let manager = world.manager();
    world.is_like("tool", json!({"complains": "tool: TOOL_KEY is missing"}));
    manager.more_agents(false).await.unwrap();
    // It was added, though it does not answer: what it said stands there.
    assert!(manager.add_agent("tool", "1.0.0").await.unwrap());
    let trouble = "It ended before it answered. It says: tool: TOOL_KEY is missing";
    let added = world.added("tool").unwrap();
    assert_eq!(added.trouble.as_deref(), Some(trouble));
    assert_eq!(added.answer, None);
    let again = manager.check_added_agent("tool").await.unwrap_err();
    assert_eq!(why(&again), trouble);
    world.is_like("tool", json!({}));
    manager.check_added_agent("tool").await.unwrap();
    let added = world.added("tool").unwrap();
    assert_eq!(added.trouble, None);
    assert!(added.answer.is_some());

    // Nobody else starts it until the person allows that. Ghost's own are not asked about.
    assert!(!added.unattended);
    let refused = manager.refuse_unattended("tool").unwrap_err();
    assert!(why(&refused).starts_with("The tool was added by the person"));
    manager.refuse_unattended("claude-code").unwrap();
    manager.set_agent_unattended("tool", true).await.unwrap();
    manager.refuse_unattended("tool").unwrap();
    manager.set_agent_unattended("tool", false).await.unwrap();
    assert!(manager.refuse_unattended("tool").is_err());

    // What is not one of theirs is not touched by any of this.
    for id in ["claude", "claude-code", "nothing", "../tool"] {
        assert!(manager.remove_added_agent(id).await.is_err(), "{id}");
        assert!(manager.check_added_agent(id).await.is_err(), "{id}");
        assert!(manager.agent_variables(id).await.is_err(), "{id}");
        assert!(
            manager.set_agent_unattended(id, true).await.is_err(),
            "{id}"
        );
        assert!(
            manager.prepare_added_sign_in(id, "page").await.is_err(),
            "{id}"
        );
        assert!(
            manager
                .save_own_agent(own(Some(id), Vec::new()))
                .await
                .is_err(),
            "{id}"
        );
    }

    // Ghost closes over a question that never ends: nothing it started stays.
    world.is_like("tool", json!({"hangs_at": "initialize"}));
    let asking = tokio::spawn({
        let manager = manager.clone();
        async move { manager.check_added_agent("tool").await }
    });
    let pids = world.machine.pids("tool").await;
    let started = std::time::Instant::now();
    world.end().await;
    assert!(asking.await.unwrap().is_err());
    assert!(
        started.elapsed() < Duration::from_secs(50),
        "it was waited for"
    );
    for pid in pids {
        eventually("its programs are gone", || !machine::alive(pid)).await;
    }
}

#[tokio::test]
async fn a_chat_handed_to_an_added_agent_asks_first_again() {
    let world = World::new().await;
    let manager = world.manager();
    manager.set_new_chat_defaults(NewChatDefaults {
        autonomy: Autonomy::FullAuto,
        ..NewChatDefaults::default()
    });
    manager.more_agents(false).await.unwrap();
    assert!(manager.add_agent("tool", "1.0.0").await.unwrap());
    let (chat, sink) = world.chat(MOCK).await;
    let given = world.harness.lists(&chat).await.autonomy.requested;
    assert_eq!(given, Autonomy::FullAuto, "Ghost's own keep the default");
    manager
        .switch_idle_agent(&chat, "tool".into())
        .await
        .unwrap();
    let said = world.says(&chat, &sink, "over to you").await;
    assert!(said.contains("over to you"), "{said}");
    let given = world.harness.lists(&chat).await.autonomy.requested;
    assert_eq!(given, Autonomy::Ask);
    world.end().await;
}
