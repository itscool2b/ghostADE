//! The agents a person adds, through the detector: the public list from a server of this computer,
//! programs from it and through npm, a command of the person's own, updates, removal and a new
//! start of Ghost. The programs are stand-ins, and Ghost never runs one while it only looks.

#[cfg(test)]
mod common;

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use common::server::Server;
use common::{Machine, Reaper, gone};
use ghost_agents::added::{OwnAgent, SealedVariable, Sources};
use ghost_agents::registry::Platform;
use ghost_agents::{Detector, LaunchError};
use ghost_fetch::Web;
use ghost_process::{EnvKey, LaunchSpec, ProcessCwd, ResolvedEnv};
use ghost_protocol::added::{AddStep, AgentAnswer, AgentOrigin, Offer, OwnCommand};
use ghost_protocol::agents::AgentUpdateState;
use ghost_protocol::plugins::HarnessStatus;
use ghost_protocol::session::{AgentEntry, Availability};
use serde_json::{Value, json};
use sha2::Digest as _;
use tokio::sync::mpsc;

/// What the server answers now; a test changes the list while Ghost runs.
type Shelf = Arc<Mutex<Vec<(String, Vec<u8>)>>>;

#[cfg(test)]
struct World {
    machine: Machine,
    server: Server,
    shelf: Shelf,
}

#[cfg(test)]
impl World {
    async fn new(tools: &[&str]) -> World {
        let machine = Machine::with_tools(tools);
        let shelf = Shelf::default();
        let served = Arc::clone(&shelf);
        let server = Server::start(move |path| {
            served
                .lock()
                .unwrap()
                .iter()
                .find(|(at, _)| at == path)
                .map(|(_, bytes)| bytes.clone())
        })
        .await;
        World {
            machine,
            server,
            shelf,
        }
    }

    fn serve(&self, path: &str, bytes: Vec<u8>) {
        let mut shelf = self.shelf.lock().unwrap();
        shelf.retain(|(at, _)| at != path);
        shelf.push((path.to_owned(), bytes));
    }

    /// The public list with these agents in it.
    fn list(&self, agents: &[Value]) {
        self.serve(
            "/v1/latest/registry.json",
            json!({"version": "1.0.0", "agents": agents})
                .to_string()
                .into_bytes(),
        );
    }

    /// An agent that is one file for every system, served and listed with its checksum.
    fn file_agent(&self, id: &str, version: &str) -> Value {
        // This crate's stand-in program: it writes a line down whenever it runs.
        let program = std::fs::read(self.machine.install_tool(&self.machine.fake, id)).unwrap();
        let path = format!("/files/{id}-{version}");
        let sum = format!("{:x}", sha2::Sha256::digest(&program));
        self.serve(&path, program);
        let target = json!({
            "archive": format!("{}{path}", self.server.address),
            "cmd": format!("./{id}{}", std::env::consts::EXE_SUFFIX),
            "args": ["acp"],
            "sha256": sum,
        });
        json!({
            "id": id, "name": format!("The {id}"), "version": version,
            "description": "Does things.", "authors": ["Somebody"], "license": "MIT",
            "distribution": {"binary": {
                "windows-x86_64": target, "windows-aarch64": target, "darwin-x86_64": target,
                "darwin-aarch64": target, "linux-x86_64": target, "linux-aarch64": target,
            }}
        })
    }

    fn folder(&self) -> PathBuf {
        self.machine.root.path().join("data/agents")
    }

    fn sources(&self) -> Sources {
        Sources {
            web: Web::loopback().unwrap(),
            list: format!("{}/v1/latest/registry.json", self.server.address),
            npm: format!("{}/npm", self.server.address),
            python: format!("{}/pypi", self.server.address),
            platform: Platform::here(),
        }
    }

    /// A start of Ghost over this computer's data.
    fn ghost(&self) -> Arc<Detector> {
        self.ghost_in(self.machine.env(&[]))
    }

    fn ghost_in(&self, env: ResolvedEnv) -> Arc<Detector> {
        let detector = self.machine.detector(env);
        detector.enable_added_from(self.folder(), self.sources(), true);
        detector
    }
}

#[cfg(test)]
fn npm_agent(id: &str, package: &str, version: &str) -> Value {
    json!({
        "id": id, "name": format!("The {id}"), "version": version, "description": "Does things.",
        "authors": ["Somebody"], "license": "Apache-2.0",
        "distribution": {"npx": {
            "package": format!("{package}@{version}"), "args": ["--acp"], "env": {"AGENT_MODE": "acp"}
        }}
    })
}

/// The file the server hands out for a `file_agent`.
#[cfg(test)]
fn stand_in(world: &World, id: &str) -> PathBuf {
    world
        .machine
        .fake
        .join(format!("{id}{}", std::env::consts::EXE_SUFFIX))
}

#[cfg(test)]
fn entry(detector: &Detector, id: &str) -> Option<AgentEntry> {
    detector.cached().into_iter().find(|entry| entry.id == id)
}

#[cfg(test)]
async fn add(detector: &Detector, id: &str, version: &str) -> Result<bool, String> {
    detector.more_agents(true).await?;
    detector.add_agent(id, version, || async {}).await
}

#[cfg(test)]
async fn launch(detector: &Detector, id: &str) -> Result<LaunchSpec, LaunchError> {
    let spec = detector.agent(id).expect("an agent");
    detector
        .prepare_launch(&spec, mpsc::unbounded_channel().0)
        .await
}

#[cfg(test)]
async fn until(what: &str, mut holds: impl FnMut() -> bool) {
    let deadline = tokio::time::Instant::now() + Duration::from_secs(30);
    while !holds() {
        assert!(tokio::time::Instant::now() < deadline, "never: {what}");
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
}

#[cfg(test)]
fn args(launch: &LaunchSpec) -> Vec<String> {
    launch
        .args
        .iter()
        .map(|arg| arg.to_string_lossy().into_owned())
        .collect()
}

#[tokio::test]
async fn an_agent_of_the_list_is_added_started_and_removed_and_only_a_start_runs_it() {
    let world = World::new(&[]).await;
    world.list(&[world.file_agent("tool", "1.0.0"), json!({"id": "broken"})]);
    let ghost = world.ghost();
    // Nothing is asked of the network until the person opens the list.
    ghost.detect_all(true).await;
    assert_eq!(world.server.asked(), Vec::<String>::new());
    assert!(!ghost.is_added("tool"));

    let more = ghost.more_agents(false).await.unwrap();
    assert_eq!(more.agents.len(), 1, "an entry without a shape is left out");
    let offered = &more.agents[0];
    assert_eq!(offered.offer, Offer::Open);
    assert_eq!(offered.maker.as_deref(), Some("Somebody"));
    assert_eq!(more.notice, None);
    assert_eq!(
        ghost.offer_size("tool").await,
        Some(std::fs::metadata(stand_in(&world, "tool")).unwrap().len())
    );

    // The person agreed to the version they read about, and to no other.
    let refused = ghost.add_agent("tool", "0.9.0", || async {}).await;
    assert!(refused.unwrap_err().contains("names version 1.0.0"));
    assert!(ghost.add_agent("gone", "1.0.0", || async {}).await.is_err());
    assert!(!world.folder().join("installed").exists());

    let checked = AtomicUsize::new(0);
    let added = ghost
        .add_agent("tool", "1.0.0", || async {
            // Its program is in place, it stands among the others, and its line says so.
            assert_eq!(ghost.adding_agents()[0].step, AddStep::Checking);
            assert!(launch(&ghost, "tool").await.is_ok());
            checked.fetch_add(1, Ordering::SeqCst);
        })
        .await;
    assert_eq!(added, Ok(true));
    assert_eq!(checked.load(Ordering::SeqCst), 1);
    assert!(ghost.adding_agents().is_empty());
    assert_eq!(
        ghost.more_agents(false).await.unwrap().agents[0].offer,
        Offer::Added
    );
    assert!(
        ghost
            .add_agent("tool", "1.0.0", || async {})
            .await
            .unwrap_err()
            .contains("already")
    );

    let shown = entry(&ghost, "tool").expect("among the agents");
    assert!(
        matches!(&shown.availability, Availability::Ready { version: Some(version), .. } if version == "The tool 1.0.0"),
        "{:?}",
        shown.availability
    );
    assert!(!shown.needs_download && !shown.terminal && shown.connections.is_none());
    let about = shown.added.expect("what it is");
    assert_eq!(about.license.as_deref(), Some("MIT"));
    assert!(matches!(about.origin, AgentOrigin::Download { .. }));
    assert!(about.size.is_some_and(|size| size > 1000));
    assert!(!about.unattended);
    assert!(matches!(
        shown.harness,
        Some(HarnessStatus::UpToDate { .. })
    ));

    let started = launch(&ghost, "tool").await.unwrap();
    assert!(
        started
            .program
            .starts_with(world.folder().join("installed/tool/1.0.0"))
    );
    assert_eq!(args(&started), ["acp"]);
    assert_eq!(started.cwd, ProcessCwd::ChatFolder);
    // Looking for it, however often, never ran it.
    ghost.detect_all(true).await;
    assert!(world.machine.runs("tool").is_empty());

    // A new start of Ghost finds it again, without the network.
    let asked = world.server.asked().len();
    let again = world.ghost();
    assert!(again.is_added("tool"));
    again.detect_all(true).await;
    assert!(launch(&again, "tool").await.is_ok());
    assert_eq!(world.server.asked().len(), asked);

    // What it is not: an agent whose executable can be chosen, or one with a sign-in of its own
    // that Ghost knows.
    assert!(again.installations("tool").await.is_err());
    assert!(again.select_installation("tool", None).await.is_err());
    let maintenance = again.maintenance("tool").await;
    assert!(!maintenance.auth_status && !maintenance.login_available);

    again.remove_agent("tool").await.unwrap();
    assert!(!again.is_added("tool") && entry(&again, "tool").is_none());
    assert!(!world.folder().join("installed/tool").exists());
    assert_eq!(again.removed_agents()["tool"], "The tool");
    assert!(matches!(
        launch_of(&again, &shown.id).await,
        Err(LaunchError::Missing { .. })
    ));
    assert!(again.remove_agent("tool").await.is_err());
    assert!(again.remove_agent("claude").await.is_err());
    // It can come back, under the same id.
    assert_eq!(add(&again, "tool", "1.0.0").await, Ok(true));
    assert!(again.removed_agents().is_empty());
    assert!(launch(&again, "tool").await.is_ok());
}

/// A launch by id alone, for an agent that may be gone.
#[cfg(test)]
async fn launch_of(detector: &Detector, id: &str) -> Result<LaunchSpec, LaunchError> {
    let spec = detector.choose_connection(id).await?;
    detector
        .prepare_launch(&spec, mpsc::unbounded_channel().0)
        .await
}

#[tokio::test]
async fn npm_brings_exactly_the_named_version_with_every_script_off() {
    let world = World::new(&["node"]).await;
    world.machine.install_npm_entry();
    world.list(&[npm_agent("helper", "@maker/helper", "2.1.0")]);
    world.serve(
        "/npm/@maker%2fhelper/2.1.0",
        json!({"dist": {"unpackedSize": 123_456}})
            .to_string()
            .into_bytes(),
    );
    let ghost = world.ghost();
    ghost.more_agents(true).await.unwrap();
    assert_eq!(ghost.offer_size("helper").await, Some(123_456));
    assert_eq!(add(&ghost, "helper", "2.1.0").await, Ok(true));

    let home = world.folder().join("installed/helper/2.1.0");
    let runs = world.machine.runs("npm");
    assert_eq!(runs.len(), 1);
    let said: Vec<&str> = runs[0]["argv"]
        .as_array()
        .unwrap()
        .iter()
        .skip(1)
        .map(|arg| arg.as_str().unwrap())
        .collect();
    assert_eq!(
        said,
        [
            "install",
            "--ignore-scripts",
            "--no-audit",
            "--no-fund",
            "--save-exact",
            "@maker/helper@2.1.0"
        ]
    );
    assert_eq!(runs[0]["scripts_off"], "true", "for an npm that npm starts");
    assert_eq!(runs[0]["allow_git"], "none");
    assert_eq!(
        std::fs::canonicalize(runs[0]["cwd"].as_str().unwrap()).unwrap(),
        std::fs::canonicalize(&home).unwrap(),
        "in its own folder, and nowhere else"
    );
    let manifest = std::fs::read_to_string(home.join("package.json")).unwrap();
    assert!(manifest.contains("\"private\": true"));

    let started = launch(&ghost, "helper").await.unwrap();
    assert_eq!(started.program, world.machine.tool("node"));
    let entry_file = home.join("node_modules/@maker/helper/dist/index.js");
    assert_eq!(Path::new(&started.args[0]), entry_file);
    assert_eq!(args(&started)[1..], ["--acp"]);
    assert_eq!(started.set_env, [("AGENT_MODE".into(), "acp".into())]);
    assert_eq!(started.label, "The helper");

    // Without a Node.js it says what is missing, and with a program that is gone, what to do.
    let bare = world.ghost_in(
        world
            .machine
            .env_with_path(&[world.machine.home.as_path()], &[]),
    );
    bare.detect_all(true).await;
    let reason = |detector: &Detector| match entry(detector, "helper").unwrap().availability {
        Availability::Missing { reason } | Availability::Broken { reason } => reason,
        other => panic!("{other:?}"),
    };
    assert!(
        reason(&bare).starts_with("Node.js 22.19"),
        "{}",
        reason(&bare)
    );
    std::fs::remove_file(&entry_file).unwrap();
    ghost.detect_all(true).await;
    assert!(
        reason(&ghost).contains("add it again"),
        "{}",
        reason(&ghost)
    );
}

#[tokio::test]
async fn what_npm_could_not_do_is_said_and_nothing_stays() {
    let world = World::new(&["node"]).await;
    world.list(&[npm_agent("helper", "helper", "2.1.0")]);
    let ghost = world.ghost();
    // No npm beside this Node.js.
    let reason = add(&ghost, "helper", "2.1.0").await.unwrap_err();
    assert!(reason.contains("npm was not found"), "{reason}");
    world.machine.install_npm_entry();
    world.machine.mode("npm", "fail");
    let reason = add(&ghost, "helper", "2.1.0").await.unwrap_err();
    assert_eq!(
        reason,
        "npm could not install it: npm error code E404. Nothing was added."
    );
    // The line stays until it is put away or tried again.
    let line = ghost.adding_agents().remove(0);
    assert_eq!(
        (line.id.as_str(), line.name.as_str()),
        ("helper", "The helper")
    );
    assert_eq!(line.step, AddStep::Failed { message: reason });
    assert!(!ghost.is_added("helper"));
    assert!(!world.folder().join("installed/helper/2.1.0").exists());
    ghost.stop_adding("helper");
    assert!(ghost.adding_agents().is_empty());

    // Another version than the one the person read about is thrown away.
    world.machine.mode("npm", "ok");
    let other = json!({"name": "helper", "version": "2.2.0", "bin": "dist/index.js"});
    std::fs::write(world.machine.fake.join("npm.manifest"), other.to_string()).unwrap();
    let reason = add(&ghost, "helper", "2.1.0").await.unwrap_err();
    assert_eq!(reason, "npm installed helper 2.2.0, not 2.1.0.");
    assert!(!ghost.is_added("helper"));

    // And after all that it can still be added.
    std::fs::remove_file(world.machine.fake.join("npm.manifest")).unwrap();
    assert_eq!(add(&ghost, "helper", "2.1.0").await, Ok(true));
    assert!(ghost.adding_agents().is_empty());
}

#[tokio::test]
async fn stopping_ends_npm_and_everything_it_started() {
    let world = World::new(&["node"]).await;
    world.machine.install_npm_entry();
    world.machine.mode("npm", "hang");
    world.list(&[npm_agent("helper", "helper", "2.1.0")]);
    let ghost = world.ghost();
    ghost.more_agents(true).await.unwrap();
    let adding = tokio::spawn({
        let ghost = Arc::clone(&ghost);
        async move { ghost.add_agent("helper", "2.1.0", || async {}).await }
    });
    let (_reaper, held) = Reaper::hold(&world.machine.pids("npm").await);
    assert_eq!(ghost.adding_agents()[0].step, AddStep::Installing);
    // Nobody adds it a second time meanwhile, and it cannot be removed.
    let twice = ghost.add_agent("helper", "2.1.0", || async {}).await;
    assert!(twice.unwrap_err().contains("being added already"));
    ghost.stop_adding("helper");
    assert_eq!(adding.await.unwrap(), Ok(false));
    for process in &held {
        assert!(gone(process).await);
    }
    assert!(ghost.adding_agents().is_empty() && !ghost.is_added("helper"));
    assert!(!world.folder().join("installed/helper/2.1.0").exists());

    // The same when nobody waits for it any more: it says that it stopped.
    let _ = std::fs::remove_file(world.machine.fake.join("npm.pids"));
    let adding = tokio::spawn({
        let ghost = Arc::clone(&ghost);
        async move { ghost.add_agent("helper", "2.1.0", || async {}).await }
    });
    let (_reaper, held) = Reaper::hold(&world.machine.pids("npm").await);
    adding.abort();
    for process in &held {
        assert!(gone(process).await);
    }
    until("the line says it stopped", || {
        matches!(&ghost.adding_agents()[0].step, AddStep::Failed { message } if message.contains("stopped before"))
    })
    .await;
}

#[tokio::test]
async fn an_update_is_offered_then_taken_and_never_from_another_place() {
    let world = World::new(&[]).await;
    world.list(&[world.file_agent("tool", "1.0.0")]);
    let ghost = world.ghost();
    assert_eq!(add(&ghost, "tool", "1.0.0").await, Ok(true));
    ghost
        .set_answer(
            "tool",
            Ok(AgentAnswer {
                images: true,
                ..AgentAnswer::default()
            }),
        )
        .await
        .unwrap();
    ghost.set_unattended("tool", true).await.unwrap();
    let way = Some("page".to_owned());
    ghost.set_signed_in_with("tool", way.clone()).await.unwrap();
    let sealed = vec![SealedVariable {
        name: "KEY".into(),
        secret: true,
        nonce: vec![1],
        sealed: vec![2],
        updated_at: 3,
    }];
    ghost
        .set_sealed_variables("tool", sealed.clone())
        .await
        .unwrap();
    // Nothing newer: the button is there, and it changes nothing.
    ghost.update("tool").await.unwrap();
    assert!(matches!(
        entry(&ghost, "tool").unwrap().update,
        Some(AgentUpdateState::Unchanged { .. })
    ));

    world.list(&[world.file_agent("tool", "1.1.0")]);
    ghost.more_agents(true).await.unwrap();
    let shown = entry(&ghost, "tool").unwrap();
    assert!(
        matches!(&shown.harness, Some(HarnessStatus::UpdateAvailable { version, latest, .. }) if version == "1.0.0" && latest == "1.1.0"),
        "{:?}",
        shown.harness
    );
    assert_eq!(ghost.maintenance("tool").await.update_unavailable, None);
    // Never by itself, and not while the caller says no (it works in a chat, say).
    let refused = ghost
        .update_when("tool", || async { Err("It is working in a chat.".into()) })
        .await;
    assert_eq!(refused.unwrap_err().to_string(), "It is working in a chat.");
    assert!(world.folder().join("installed/tool/1.0.0").exists());
    assert!(!world.folder().join("installed/tool/1.1.0").exists());

    ghost.update("tool").await.unwrap();
    let shown = entry(&ghost, "tool").unwrap();
    assert!(
        matches!(&shown.update, Some(AgentUpdateState::Updated { from: Some(from), to, .. }) if from == "1.0.0" && to == "1.1.0"),
        "{:?}",
        shown.update
    );
    let about = shown.added.unwrap();
    assert!(about.unattended && about.answer.unwrap().images);
    assert_eq!(
        ghost.sealed_variables("tool"),
        sealed,
        "what the person set stays"
    );
    assert_eq!(ghost.signed_in_with("tool"), way);
    let started = launch(&ghost, "tool").await.unwrap();
    assert!(
        started
            .program
            .starts_with(world.folder().join("installed/tool/1.1.0"))
    );
    // A chat may still run the old one: it goes at the next start.
    let old = world.folder().join("installed/tool/1.0.0");
    assert!(old.exists());
    let again = world.ghost();
    assert!(!old.exists());
    assert!(world.folder().join("installed/tool/1.1.0").exists());

    // The list names another place for it by now. That is not what the person agreed to.
    let elsewhere = npm_agent("tool", "tool", "1.2.0");
    world.list(std::slice::from_ref(&elsewhere));
    again.more_agents(true).await.unwrap();
    let reason = again.maintenance("tool").await.update_unavailable.unwrap();
    assert!(reason.contains("another place"), "{reason}");
    assert!(again.update("tool").await.is_err());
    assert!(
        launch(&again, "tool")
            .await
            .unwrap()
            .program
            .starts_with(world.folder().join("installed/tool/1.1.0"))
    );
    // Out of the list altogether: it stays, and hears of nothing newer.
    world.list(&[npm_agent("other", "other", "1.0.0")]);
    again.more_agents(true).await.unwrap();
    assert!(
        matches!(entry(&again, "tool").unwrap().harness, Some(HarnessStatus::Unknown { reason, .. }) if reason.contains("no longer"))
    );
    assert!(launch(&again, "tool").await.is_ok());
}

#[tokio::test]
async fn a_failed_update_leaves_the_version_that_works() {
    let world = World::new(&[]).await;
    world.list(&[world.file_agent("tool", "1.0.0")]);
    let ghost = world.ghost();
    assert_eq!(add(&ghost, "tool", "1.0.0").await, Ok(true));
    let mut next = world.file_agent("tool", "1.1.0");
    for (_, target) in next["distribution"]["binary"].as_object_mut().unwrap() {
        target["sha256"] = json!("0".repeat(64));
    }
    world.list(&[next]);
    ghost.more_agents(true).await.unwrap();
    let error = ghost.update("tool").await.unwrap_err().to_string();
    assert!(error.contains("does not match the checksum"), "{error}");
    let shown = entry(&ghost, "tool").unwrap();
    assert!(matches!(
        shown.update,
        Some(AgentUpdateState::Failed { .. })
    ));
    assert!(!world.folder().join("installed/tool/1.1.0").exists());
    let started = launch(&ghost, "tool").await.unwrap();
    assert!(
        started
            .program
            .starts_with(world.folder().join("installed/tool/1.0.0"))
    );
}

#[tokio::test]
async fn a_command_of_ones_own_is_kept_changed_and_removed_and_nothing_of_it_is_touched() {
    let world = World::new(&["mine"]).await;
    let ghost = world.ghost();
    let own = |id: &str, name: &str, program: &str, arguments: &str| OwnAgent {
        id: id.into(),
        name: name.into(),
        command: OwnCommand {
            program: program.into(),
            arguments: arguments.into(),
        },
        variables: Vec::new(),
    };
    let id = ghost.own_agent_id("My agent");
    assert_eq!(id, "own-my-agent");
    // Trying it first says how it would start, or why it cannot.
    let tried = ghost
        .own_launch(&own(&id, "", " mine ", "acp --name 'two words'").command)
        .await
        .unwrap();
    assert_eq!(tried.program, world.machine.tool("mine"));
    assert_eq!(args(&tried), ["acp", "--name", "two words"]);
    assert_eq!(
        ghost
            .own_launch(&own(&id, "", "other", "").command)
            .await
            .unwrap_err(),
        "other was not found on your PATH."
    );
    for (bad, said) in [
        (own(&id, "  ", "mine", "acp"), "a name"),
        (own(&id, "My agent", "", "acp"), "which command"),
        (own(&id, "My agent", "mine", "\"open"), "not closed"),
        (own(&id, "Claude Code", "mine", "acp"), "called Claude Code"),
    ] {
        let reason = ghost.save_own_agent(bad).await.unwrap_err();
        assert!(reason.contains(said), "{reason}");
    }
    assert!(ghost.cached().iter().all(|entry| entry.added.is_none()));

    ghost
        .save_own_agent(own(&id, " My  agent ", "mine", "acp --key hidden"))
        .await
        .unwrap();
    assert_ne!(ghost.own_agent_id("My agent"), id);
    let shown = entry(&ghost, &id).unwrap();
    assert_eq!(shown.name, "My agent");
    assert!(matches!(shown.availability, Availability::Ready { .. }));
    assert_eq!(shown.launch, "mine acp --key hidden");
    let started = launch(&ghost, &id).await.unwrap();
    assert_eq!(args(&started), ["acp", "--key", "hidden"]);
    assert_eq!(
        started.label, "My agent",
        "no argument in a label: labels are logged"
    );
    assert!(world.machine.runs("mine").is_empty(), "nothing ran");
    let maintenance = ghost.maintenance(&id).await;
    assert!(
        maintenance
            .update_unavailable
            .unwrap()
            .contains("did not install it")
    );
    assert!(ghost.update(&id).await.is_err());

    // The way it signed in stays with the command, and not with another one.
    ghost
        .set_signed_in_with(&id, Some("page".into()))
        .await
        .unwrap();
    let renamed = own(&id, "Mine", "mine", "acp --key hidden");
    ghost.save_own_agent(renamed).await.unwrap();
    assert_eq!(ghost.signed_in_with(&id).as_deref(), Some("page"));
    assert_eq!(ghost_agents::name_of(&id).as_deref(), Some("Mine"));

    // A command that is gone by now says so, and is found again when it is back.
    let moved = own(&id, "My agent", "elsewhere", "acp");
    ghost.save_own_agent(moved).await.unwrap();
    assert_eq!(ghost.signed_in_with(&id), None);
    assert!(matches!(
        entry(&ghost, &id).unwrap().availability,
        Availability::Missing { reason } if reason == "elsewhere was not found on your PATH."
    ));
    world.machine.install_tool(&world.machine.bin, "elsewhere");
    ghost.detect_all(true).await;
    assert!(launch(&ghost, &id).await.is_ok());

    ghost.remove_agent(&id).await.unwrap();
    assert!(
        world.machine.tool("elsewhere").exists(),
        "the program is the person's own"
    );
    assert_eq!(ghost.removed_agents()[&id], "My agent");
    // Chats of the removed one name it by its id: a new agent never takes that over by accident.
    assert_eq!(ghost.own_agent_id("My agent"), "own-my-agent-2");
    // They show its name still, as those of Ghost's own agents do.
    assert_eq!(ghost_agents::name_of(&id).as_deref(), Some("My agent"));
    assert_eq!(
        ghost_agents::name_of("claude").as_deref(),
        Some("Claude Code")
    );
    assert_eq!(ghost_agents::name_of("never-heard-of"), None);
}

#[tokio::test]
async fn an_added_agent_starts_unattended_only_when_the_person_allowed_it() {
    let world = World::new(&[]).await;
    world.list(&[world.file_agent("tool", "1.0.0")]);
    let ghost = world.ghost();
    assert_eq!(add(&ghost, "tool", "1.0.0").await, Ok(true));
    assert!(!ghost.may_start_unattended("tool"));
    assert!(
        ghost.may_start_unattended("claude"),
        "Ghost's own are not asked about"
    );
    ghost.set_unattended("tool", true).await.unwrap();
    assert!(ghost.may_start_unattended("tool"));
    assert!(world.ghost().may_start_unattended("tool"), "it is kept");
    assert!(ghost.set_unattended("claude", true).await.is_err());

    ghost
        .set_answer("tool", Err("It ended before it answered.".into()))
        .await
        .unwrap();
    let about = entry(&ghost, "tool").unwrap().added.unwrap();
    assert_eq!(
        about.trouble.as_deref(),
        Some("It ended before it answered.")
    );
}

#[tokio::test]
async fn a_file_from_a_newer_ghost_stops_adding_and_loses_nothing() {
    let world = World::new(&[]).await;
    world.list(&[world.file_agent("tool", "1.0.0")]);
    std::fs::create_dir_all(world.folder()).unwrap();
    let file = world.folder().join("agents.json");
    let newer = br#"{"version":9,"agents":[{"id":"later"}]}"#;
    std::fs::write(&file, newer).unwrap();
    let ghost = world.ghost();
    let more = ghost.more_agents(true).await.unwrap();
    assert!(more.notice.unwrap().contains("newer Ghost"));
    let reason = add(&ghost, "tool", "1.0.0").await.unwrap_err();
    assert!(reason.contains("newer Ghost"), "{reason}");
    assert!(!world.folder().join("installed/tool").exists());
    assert_eq!(std::fs::read(&file).unwrap(), newer);
    assert!(ghost.cached().iter().all(|entry| entry.added.is_none()));
}

#[tokio::test]
async fn a_detector_without_a_folder_offers_nothing() {
    let machine = Machine::with_tools(&[]);
    let detector = machine.detector(machine.env(&[]));
    assert!(detector.more_agents(true).await.is_err());
    assert!(
        detector
            .add_agent("tool", "1.0.0", || async {})
            .await
            .is_err()
    );
    assert!(detector.adding_agents().is_empty());
    assert!(detector.may_start_unattended("tool"));
}

/// The real npm against a registry of this computer. A package's scripts must never run: that is
/// npm's doing, so npm itself is asked.
#[tokio::test]
async fn the_real_npm_runs_nothing_a_package_brings() {
    let here = ghost_process::process_env();
    let Some(node) = ghost_process::find_exe("node", &here) else {
        eprintln!("no Node.js on this computer: npm was not asked");
        return;
    };
    let node_folder = node.parent().unwrap().to_path_buf();
    let world = World::new(&[]).await;
    let proof = world.machine.root.path().join("a-script-ran");
    let script = "node -e \"require('fs').appendFileSync(process.env.GHOST_PROOF, 'ran')\"";
    let scripts = json!({
        "preinstall": script, "install": script, "postinstall": script, "prepare": script
    });
    for (name, needs) in [
        ("scripted", json!({"below": "1.0.0"})),
        ("below", json!({})),
    ] {
        let manifest = json!({
            "name": name, "version": "1.0.0", "bin": "cli.js", "scripts": scripts,
            "dependencies": needs,
        });
        let packed = tar_gz(&[
            ("package/package.json", manifest.to_string().as_bytes()),
            ("package/cli.js", b"#!/usr/bin/env node\n"),
        ]);
        let path = format!("/npm/{name}/-/{name}-1.0.0.tgz");
        let mut version = manifest.clone();
        version["dist"] = json!({"tarball": format!("{}{path}", world.server.address)});
        version["hasInstallScript"] = json!(true);
        world.serve(&path, packed);
        world.serve(
            &format!("/npm/{name}"),
            json!({"name": name, "dist-tags": {"latest": "1.0.0"}, "versions": {"1.0.0": version}})
                .to_string()
                .into_bytes(),
        );
    }
    world.list(&[npm_agent("scripted", "scripted", "1.0.0")]);
    let system: Vec<PathBuf> = if cfg!(windows) {
        let root = here.get(&EnvKey::from("SystemRoot")).map(PathBuf::from);
        root.into_iter().map(|root| root.join("System32")).collect()
    } else {
        ["/usr/bin", "/bin"].map(PathBuf::from).to_vec()
    };
    let mut path: Vec<&Path> = vec![&node_folder];
    path.extend(system.iter().map(PathBuf::as_path));
    let registry = format!("{}/npm/", world.server.address);
    let cache = world.machine.root.path().join("npm-cache");
    let ghost = world.ghost_in(world.machine.env_with_path(
        &path,
        &[
            ("npm_config_registry", registry.as_str()),
            ("npm_config_cache", cache.to_str().unwrap()),
            ("GHOST_PROOF", proof.to_str().unwrap()),
        ],
    ));
    let added = add(&ghost, "scripted", "1.0.0").await;
    if added
        .as_ref()
        .is_err_and(|reason| reason.contains("npm was not found"))
    {
        eprintln!("no npm beside this computer's Node.js: it was not asked");
        return;
    }
    assert_eq!(added, Ok(true));
    let modules = world.folder().join("installed/scripted/1.0.0/node_modules");
    assert!(
        modules.join("below/package.json").is_file(),
        "what it needs came too"
    );
    assert!(
        !proof.exists(),
        "a package ran something while it was installed"
    );
    let started = launch(&ghost, "scripted").await.unwrap();
    assert_eq!(Path::new(&started.args[0]), modules.join("scripted/cli.js"));
}

#[cfg(test)]
fn tar_gz(files: &[(&str, &[u8])]) -> Vec<u8> {
    let mut tar = tar::Builder::new(flate2::write::GzEncoder::new(
        Vec::new(),
        flate2::Compression::fast(),
    ));
    for (name, bytes) in files {
        let mut header = tar::Header::new_gnu();
        header.set_mode(0o644);
        header.set_size(bytes.len() as u64);
        tar.append_data(&mut header, name, *bytes).unwrap();
    }
    tar.into_inner().unwrap().finish().unwrap()
}
