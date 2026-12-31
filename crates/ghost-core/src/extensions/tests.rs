//! The service as a whole, with real programs: small scripts in folders of their own.

use std::collections::BTreeSet;
use std::fs;
use std::path::Path;
use std::time::Duration;

use ghost_process::{EnvKey, EnvSource, ProcessControl, ResolvedEnv, process_env};
use ghost_protocol::extensions::{
    Extension, ExtensionAnswer, ExtensionOutcome, ExtensionPreview, ExtensionRights, ExtensionRun,
    ExtensionSourceKind, ExtensionTrigger,
};
use ghost_protocol::{SessionStatus, StopReason};
use serde_json::{Value, json};

use super::chats::Chain;
use super::*;
use crate::chatstore::{NewChat, rows};
use crate::owner::ProfileOwner;
use crate::paths::DataRoot;
use crate::profile::Profiles;
use crate::store::Store;
use crate::time::now_millis;

/// A word that is a secret of the person's environment.
const SECRET: &str = "a-very-secret-token";

/// The door and its links, as far as the service knows them.
#[derive(Default)]
struct Door {
    links: Mutex<BTreeSet<String>>,
    /// What each link was held to, in turn.
    held: Mutex<Vec<(String, ExtensionGiven)>>,
    /// It refuses to make or change a link.
    broken: AtomicBool,
}

impl Door {
    fn hold(&self, extension: &str, given: &ExtensionGiven) -> Result<(), String> {
        if self.broken.load(Ordering::Acquire) {
            return Err("The door is stuck.".into());
        }
        let line = (extension.to_owned(), given.clone());
        self.held.lock().unwrap().push(line);
        Ok(())
    }

    fn last(&self) -> Option<ExtensionRights> {
        let held = self.held.lock().unwrap();
        held.last().map(|(_, given)| given.rights)
    }
}

impl ExtensionLinks for Door {
    fn open<'a>(
        &'a self,
        extension: &'a str,
        _name: &'a str,
        given: &'a ExtensionGiven,
    ) -> BoxFuture<'a, Result<ExtensionLink, String>> {
        Box::pin(async move {
            self.hold(extension, given)?;
            self.links.lock().unwrap().insert(extension.to_owned());
            Ok(ExtensionLink {
                set: vec![("GHOST_EXTENSION_LINK".into(), "/a/file.link".into())],
                command: None,
            })
        })
    }

    fn give<'a>(
        &'a self,
        extension: &'a str,
        given: &'a ExtensionGiven,
    ) -> BoxFuture<'a, Result<(), String>> {
        Box::pin(async move { self.hold(extension, given) })
    }

    fn forget<'a>(&'a self, extension: &'a str) -> BoxFuture<'a, ()> {
        Box::pin(async move {
            self.links.lock().unwrap().remove(extension);
        })
    }

    fn link_of(&self, extension: &str) -> Option<String> {
        let links = self.links.lock().unwrap();
        links
            .contains(extension)
            .then(|| format!("link-{extension}"))
    }

    fn whose(&self, link: &str) -> Option<String> {
        link.strip_prefix("link-").map(str::to_owned)
    }
}

struct Rig {
    temp: tempfile::TempDir,
    profile: PathBuf,
    store: Arc<ChatStore>,
    service: Extensions,
    door: Arc<Door>,
    chat: String,
    project: String,
}

/// What a script of the tests does for its first word.
const SCRIPT: &str = if cfg!(windows) {
    concat!(
        "@echo off\r\n",
        "if \"%~1\"==\"say\" echo hello from %GHOST_EXTENSION_CHAT%%GHOST_EXTENSION_COMMAND%%GHOST_EXTENSION_EVENT%\r\n",
        "if \"%~1\"==\"slow\" ping -n 90 127.0.0.1 >nul\r\n",
        "if \"%~1\"==\"env\" set\r\n",
        "if \"%~1\"==\"keep\" echo mine>\"%GHOST_EXTENSION_DATA%\\kept.txt\"\r\n",
        "if \"%~1\"==\"fail\" echo no luck 1>&2\r\n",
        "if \"%~1\"==\"fail\" exit /b 3\r\n",
        "exit /b 0\r\n"
    )
} else {
    concat!(
        "case \"$1\" in\n",
        "say) echo \"hello from $GHOST_EXTENSION_CHAT$GHOST_EXTENSION_COMMAND$GHOST_EXTENSION_EVENT\" ;;\n",
        "slow) sleep 90 ;;\n",
        "env) env ;;\n",
        "keep) echo mine > \"$GHOST_EXTENSION_DATA/kept.txt\" ;;\n",
        "fail) echo no luck >&2; exit 3 ;;\n",
        "esac\n"
    )
};

const SCRIPT_NAME: &str = if cfg!(windows) { "go.cmd" } else { "go.sh" };

fn go(word: &str) -> Value {
    match cfg!(windows) {
        true => json!(["./go.cmd", word]),
        false => json!(["sh", "go.sh", word]),
    }
}

impl Rig {
    async fn off() -> Rig {
        let temp = tempfile::tempdir().unwrap();
        let profile = Profiles::new(DataRoot::at(temp.path().join("data")))
            .open_active()
            .unwrap();
        let owner = ProfileOwner::acquire(&profile).unwrap();
        let (store, _) = Store::open(&profile).unwrap();
        let chat = rows::create_chat(
            store.conn(),
            &NewChat {
                folder: "/an/extensions/project".into(),
                agent_id: "mock".into(),
                agent_host: Default::default(),
                device_id: "device".into(),
                now: 1,
            },
        )
        .unwrap();
        let project: String = store
            .conn()
            .query_row(
                "SELECT project_id FROM chats WHERE id = ?1",
                [&chat.id],
                |row| row.get(0),
            )
            .unwrap();
        let rt = Handle::current();
        let store = ChatStore::start(store, owner, &profile, "device".into(), rt.clone()).unwrap();
        let mut vars = process_env();
        vars.insert(EnvKey::from("ANY_TOKEN"), SECRET.into());
        let redactor = Redactor::standard();
        redactor.set_secrets(vec![SECRET.into()]);
        let door = Arc::new(Door::default());
        let service = Extensions::new(ExtensionParts {
            profile: profile.dir.clone(),
            store: Arc::clone(&store),
            env: EnvResolver::fixed(ResolvedEnv {
                vars,
                source: EnvSource::Fallback {
                    reason: "extensions".into(),
                },
                warnings: vec![],
                resolved_at_ms: 0,
            }),
            registry: LeftoverRegistry::disabled(),
            redactor: Arc::new(redactor),
            links: Arc::clone(&door) as Arc<dyn ExtensionLinks>,
            app_version: "0.32.0".into(),
            rt,
        });
        Rig {
            temp,
            profile: profile.dir,
            store,
            service,
            door,
            chat: chat.id,
            project,
        }
    }

    async fn new() -> Rig {
        let rig = Rig::off().await;
        rig.service.switch(true);
        rig
    }

    /// Writes an extension into a folder of its own, with what `change` makes of its file.
    fn written(&self, id: &str, change: impl FnOnce(&mut Value)) -> PathBuf {
        let mut file = json!({
            "id": id,
            "name": format!("The {id}"),
            "version": "1.0.0",
            "description": "Does what its first word says.",
            "author": "Ada",
            "rights": { "read": true },
            "commands": [
                { "id": "say", "title": "Say it", "where": ["chat"], "run": go("say") },
                { "id": "copy", "title": "Copy it", "where": ["palette", "chat"], "output": "clipboard", "run": go("say") },
                { "id": "slow", "title": "Take long", "where": ["palette"], "run": go("slow") },
                { "id": "env", "title": "Tell all", "where": ["palette"], "output": "clipboard", "run": go("env") },
                { "id": "keep", "title": "Keep it", "where": ["palette"], "run": go("keep") },
                { "id": "fail", "title": "Fail", "where": ["chat"], "run": go("fail") }
            ],
            "events": [{ "on": "chat_finished", "run": go("say") }]
        });
        change(&mut file);
        let folder = self.temp.path().join("sources").join(id);
        fs::create_dir_all(&folder).unwrap();
        fs::write(
            folder.join("ghost-extension.json"),
            serde_json::to_vec_pretty(&file).unwrap(),
        )
        .unwrap();
        fs::write(folder.join(SCRIPT_NAME), SCRIPT).unwrap();
        folder
    }

    async fn look(&self, folder: &Path) -> Result<ExtensionPreview, String> {
        self.service
            .look(ExtensionSourceKind::Folder, &folder.to_string_lossy())
            .await
    }

    /// Adds an extension with everything it asks for.
    async fn add(&self, id: &str, change: impl FnOnce(&mut Value)) -> ExtensionPreview {
        let folder = self.written(id, change);
        let preview = self.look(&folder).await.expect("looked at");
        self.service
            .add(&preview.token, all(&preview))
            .await
            .expect("added");
        preview
    }

    async fn press(&self, id: &str, command: &str) -> Result<ExtensionAnswer, String> {
        let chat = Some(self.chat.clone());
        self.service.press(id, command, chat).await
    }

    async fn one(&self, id: &str) -> Extension {
        let list = self.service.list().await.expect("the list");
        list.extensions
            .into_iter()
            .find(|extension| extension.file.id == id)
            .expect(id)
    }

    async fn happened(&self, trigger: ExtensionTrigger, chain: &[&str]) {
        let chain: Chain = chain.iter().map(|id| (*id).to_owned()).collect();
        let inner = &self.service.0;
        inner.happened(trigger, &self.chat, &chain).await;
    }

    /// The log of `id` once it has `count` lines and nothing runs any more.
    async fn log(&self, id: &str, count: usize) -> Vec<ExtensionRun> {
        self.until(&format!("{count} lines in the log of {id}"), async || {
            let runs = self.service.runs(id).await.expect("the log");
            let over = runs
                .iter()
                .all(|run| run.outcome != ExtensionOutcome::Running);
            (runs.len() >= count && over).then_some(runs)
        })
        .await
    }

    /// Waits until a program of `id` runs and is known by its process.
    async fn runs(&self, id: &str, count: usize) -> Vec<ProcessControl> {
        self.until(&format!("{count} programs of {id}"), async || {
            let programs = self.service.programs();
            let theirs: Vec<_> = programs
                .into_iter()
                .filter(|(whose, _)| whose == id)
                .map(|(_, control)| control)
                .collect();
            (theirs.len() == count).then_some(theirs)
        })
        .await
    }

    async fn until<T>(&self, what: &str, mut ask: impl AsyncFnMut() -> Option<T>) -> T {
        for _ in 0..1200 {
            if let Some(found) = ask().await {
                return found;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        panic!("waited a minute for {what}");
    }

    /// The folder with what Ghost keeps of extensions.
    fn kept(&self) -> PathBuf {
        self.profile.join("extensions")
    }
}

fn all(preview: &ExtensionPreview) -> ExtensionGiven {
    ExtensionGiven {
        rights: preview.file.rights,
        ..Default::default()
    }
}

async fn ended(controls: Vec<ProcessControl>) {
    for control in controls {
        tokio::time::timeout(Duration::from_secs(30), control.exited())
            .await
            .expect("a program still runs");
    }
}

/// The second of the two risks: with the switch off nothing of this runs, reads or shows anywhere.
#[tokio::test(flavor = "multi_thread")]
async fn while_the_switch_is_off_there_is_nothing() {
    let rig = Rig::off().await;
    let folder = rig.written("tell", |_| {});
    let service = &rig.service;
    let list = service.list().await.expect("an empty list");
    assert!(!list.on && list.extensions.is_empty());
    let refusals = [
        rig.look(&folder).await.err(),
        service.look_again("tell").await.err(),
        service.check("tell", true).await.err(),
        service.add("a token", Default::default()).await.err(),
        service.set_on("tell", true).await.err(),
        service.give("tell", Default::default()).await.err(),
        service.remove("tell").await.err(),
        service.runs("tell").await.err(),
        service.data_folder("tell").await.err(),
        service.drop_card(&rig.chat, "tell").await.err(),
        rig.press("tell", "say").await.err(),
    ];
    for refusal in refusals {
        let sentence = refusal.expect("refused");
        assert!(sentence.contains("switched off"), "{sentence}");
    }
    assert!(service.cards(&rig.chat).await.expect("no cards").is_empty());
    assert!(!service.may_call("tell") && service.programs().is_empty());
    service.turn_began(&rig.chat, None, false);
    service.chat_stands(&rig.chat, SessionStatus::Running, false);
    service.turn_ended(&rig.chat, StopReason::EndTurn);
    service.chat_stands(&rig.chat, SessionStatus::Ready, false);
    service.checks_failed(&rig.chat);
    rig.happened(ExtensionTrigger::ChatFinished, &[]).await;
    service.0.due(now_millis());
    assert!(!rig.kept().exists(), "nothing was written either");
}

#[tokio::test(flavor = "multi_thread")]
async fn turning_it_off_ends_every_program_and_shows_nothing_and_on_again_finds_them() {
    let rig = Rig::new().await;
    rig.add("tell", |_| {}).await;
    rig.press("tell", "say").await.expect("runs");
    assert_eq!(rig.service.cards(&rig.chat).await.unwrap().len(), 1);
    let service = rig.service.clone();
    let pressed = tokio::spawn(async move { service.press("tell", "slow", None).await });
    let programs = rig.runs("tell", 1).await;
    assert!(rig.service.may_call("tell"));

    rig.service.switch(false);
    assert!(!rig.service.may_call("tell"), "its link ends at once");
    ended(programs).await;
    let answer = pressed.await.unwrap().expect("an answer");
    assert_eq!(answer.outcome, ExtensionOutcome::Stopped);
    assert!(!rig.service.list().await.unwrap().on);
    assert!(rig.service.cards(&rig.chat).await.unwrap().is_empty());

    rig.service.switch(true);
    assert!(rig.one("tell").await.on, "as it was");
    assert_eq!(rig.service.cards(&rig.chat).await.unwrap().len(), 1);
    let log = rig.log("tell", 2).await;
    assert_eq!(log[0].outcome, ExtensionOutcome::Stopped);
}

/// Looking at an extension keeps and starts nothing, and what is added is what was shown, whatever
/// happened to the folder since.
#[tokio::test(flavor = "multi_thread")]
async fn what_was_shown_is_what_is_added_and_nothing_before_the_yes() {
    let rig = Rig::new().await;
    let folder = rig.written("tell", |file| file["rights"] = json!({ "ship": true }));
    let preview = rig.look(&folder).await.expect("looked at");
    assert_eq!(preview.file.name, "The tell");
    assert_eq!(preview.source.kind, ExtensionSourceKind::Folder);
    assert_eq!(
        preview
            .files
            .iter()
            .map(|file| file.path.as_str())
            .collect::<Vec<_>>(),
        ["ghost-extension.json", SCRIPT_NAME]
    );
    assert!(preview.given.is_none() && preview.change.is_none());
    assert!(preview.file.rights.chats, "shown with what it stands on");
    assert!(rig.service.list().await.unwrap().extensions.is_empty());
    assert!(!rig.kept().join("tell").exists());

    fs::write(folder.join(SCRIPT_NAME), "echo something else\n").unwrap();
    fs::write(folder.join("more.txt"), "x").unwrap();
    let wrong = rig.service.add("another token", all(&preview)).await;
    assert!(wrong.unwrap_err().contains("Look at it again"));
    rig.service
        .add(&preview.token, all(&preview))
        .await
        .expect("added");
    let answer = rig.press("tell", "copy").await.expect("runs");
    let text = answer.copy.expect("what it printed");
    assert_eq!(text.trim(), format!("hello from {}copy", rig.chat));
    let again = rig.service.add(&preview.token, all(&preview)).await;
    assert!(again.is_err(), "a yes counts once");

    // The files are Ghost's own copy: the folder they came from may go.
    fs::remove_dir_all(&folder).unwrap();
    assert_eq!(
        rig.press("tell", "copy").await.expect("runs").outcome,
        ExtensionOutcome::Done
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn no_right_is_given_that_was_not_asked_for() {
    let rig = Rig::new().await;
    let folder = rig.written("tell", |file| {
        file["rights"] = json!({ "read": true, "ship": true });
    });
    let preview = rig.look(&folder).await.unwrap();
    let with = |rights: ExtensionRights| ExtensionGiven {
        rights,
        ..Default::default()
    };
    let more = ExtensionRights {
        approve: true,
        ..preview.file.rights
    };
    let refused = rig.service.add(&preview.token, with(more)).await;
    assert!(refused.unwrap_err().contains("does not ask for this right"));
    // Less is fine, and what stands on something that was not given falls with it.
    let less = ExtensionRights {
        read: true,
        ship: true,
        ..Default::default()
    };
    rig.service
        .add(&preview.token, with(less))
        .await
        .expect("added");
    let read_only = ExtensionRights {
        read: true,
        ..Default::default()
    };
    assert_eq!(rig.one("tell").await.given.rights, read_only);
    assert!(rig.service.give("tell", with(more)).await.is_err());

    rig.press("tell", "say").await.expect("runs");
    assert_eq!(rig.door.last(), Some(read_only), "its link is held to that");
    rig.service
        .give("tell", with(preview.file.rights))
        .await
        .unwrap();
    assert_eq!(rig.door.last(), Some(preview.file.rights));
    // A door that does not take it leaves everything as it was.
    rig.door.broken.store(true, Ordering::Release);
    rig.service
        .give("tell", with(read_only))
        .await
        .expect_err("said so");
    assert_eq!(rig.one("tell").await.given.rights, preview.file.rights);
    let answer = rig.press("tell", "say").await.expect("an answer");
    assert_eq!(answer.outcome, ExtensionOutcome::NotStarted);
    assert_eq!(answer.message.as_deref(), Some("The door is stuck."));
}

#[tokio::test(flavor = "multi_thread")]
async fn without_a_right_there_is_no_link_at_all() {
    let rig = Rig::new().await;
    rig.add("tell", |_| {}).await;
    rig.press("tell", "say").await.unwrap();
    assert!(rig.door.link_of("tell").is_some());
    rig.service.give("tell", Default::default()).await.unwrap();
    assert!(rig.door.link_of("tell").is_none(), "the one it had is gone");
    let answer = rig.press("tell", "env").await.expect("still runs");
    let text = answer.copy.expect("its environment");
    assert!(!text.contains("GHOST_EXTENSION_LINK"), "{text}");
    assert!(rig.door.link_of("tell").is_none());

    let service = rig.service.clone();
    tokio::spawn(async move { service.press("tell", "slow", None).await });
    rig.runs("tell", 1).await;
    assert!(
        !rig.service.may_call("tell"),
        "whatever link it still knows"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn a_program_is_told_what_it_is_for_and_no_secret() {
    let rig = Rig::new().await;
    rig.add("tell", |_| {}).await;
    let answer = rig.press("tell", "env").await.expect("runs");
    let text = answer.copy.expect("its environment");
    let value = |name: &str| {
        text.lines()
            .find_map(|line| line.strip_prefix(name)?.strip_prefix('='))
            .map(str::to_owned)
    };
    assert_eq!(value("GHOST_EXTENSION").as_deref(), Some("tell"));
    assert_eq!(value("GHOST_EXTENSION_COMMAND").as_deref(), Some("env"));
    assert_eq!(
        value("GHOST_EXTENSION_LINK").as_deref(),
        Some("/a/file.link")
    );
    assert_eq!(value("GHOST_EXTENSION_EVENT"), None);
    assert_eq!(value("GHOST_EXTENSION_CHAT"), None, "it says it needs none");
    let data = PathBuf::from(value("GHOST_EXTENSION_DATA").expect("its folder"));
    assert_eq!(data, rig.kept().join("tell").join("data"));
    assert!(!text.contains(SECRET), "a token came along");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_press_ends_as_a_card_a_copy_or_a_sentence_and_in_the_log() {
    let rig = Rig::new().await;
    rig.add("tell", |_| {}).await;
    let mut news = rig.service.changes();
    let answer = rig.press("tell", "say").await.expect("runs");
    assert!(answer.card && answer.copy.is_none() && answer.message.is_none());
    let cards = rig.service.cards(&rig.chat).await.unwrap();
    assert_eq!(cards.len(), 1);
    assert_eq!(cards[0].markdown, format!("hello from {}say", rig.chat));
    assert_eq!(cards[0].extension, "The tell");
    let mut told = false;
    while let Ok(change) = news.try_recv() {
        told |= change.chat_id.as_deref() == Some(rig.chat.as_str());
    }
    assert!(told, "the window heard of the card");

    let answer = rig.press("tell", "fail").await.expect("runs");
    assert_eq!(answer.outcome, ExtensionOutcome::Failed);
    let message = answer.message.expect("a sentence");
    assert!(message.contains("no luck"), "{message}");
    assert_eq!(
        rig.service.cards(&rig.chat).await.unwrap().len(),
        1,
        "the last one stays"
    );

    let log = rig.log("tell", 2).await;
    assert_eq!(log[0].command.as_deref(), Some("Fail"));
    assert_eq!(
        (log[0].exit_code, log[0].errors.trim()),
        (Some(3), "no luck")
    );
    assert_eq!(log[1].command.as_deref(), Some("Say it"));
    assert_eq!(log[1].chat_id.as_deref(), Some(rig.chat.as_str()));
    assert!(log[1].output.starts_with("hello from"));
    assert!(rig.one("tell").await.last_used_at.is_some());

    // Taken away, and switched off: not shown.
    rig.service.set_on("tell", false).await.unwrap();
    assert!(rig.service.cards(&rig.chat).await.unwrap().is_empty());
    rig.service.set_on("tell", true).await.unwrap();
    assert_eq!(rig.service.cards(&rig.chat).await.unwrap().len(), 1);
    rig.service.drop_card(&rig.chat, "tell").await.unwrap();
    assert!(rig.service.cards(&rig.chat).await.unwrap().is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn a_press_that_cannot_be_is_refused_with_a_sentence() {
    let rig = Rig::new().await;
    let preview = rig.add("tell", |_| {}).await;
    let service = &rig.service;
    let refused = |answer: Result<ExtensionAnswer, String>| answer.expect_err("refused");
    assert!(refused(rig.press("gone", "say").await).contains("no longer here"));
    assert!(refused(rig.press("tell", "gone").await).contains("does not have this command"));
    let none = refused(service.press("tell", "say", None).await);
    assert!(none.contains("Open the chat"), "{none}");
    let gone = refused(service.press("tell", "say", Some("gone".into())).await);
    assert!(gone.contains("no longer here"), "{gone}");
    for (projects, may) in [
        (Some(vec![]), false),
        (Some(vec!["another".to_owned()]), false),
        (Some(vec![rig.project.clone()]), true),
        (None, true),
    ] {
        let given = ExtensionGiven {
            projects,
            ..all(&preview)
        };
        service.give("tell", given).await.unwrap();
        let answer = rig.press("tell", "say").await;
        assert_eq!(answer.is_ok(), may, "{answer:?}");
        if !may {
            assert!(refused(answer).contains("may not see this project"));
        }
    }
    service.set_on("tell", false).await.unwrap();
    assert!(refused(rig.press("tell", "say").await).contains("switched off"));
    service.set_on("tell", true).await.unwrap();
    service.gate(|| true);
    assert!(refused(rig.press("tell", "say").await).contains("about to close"));
    assert_eq!(
        rig.store
            .extensions(Command::Runs("tell".into()))
            .await
            .map(count),
        Ok(2)
    );
}

fn count(reply: Reply) -> usize {
    match reply {
        Reply::Runs(runs) => runs.len(),
        other => panic!("{other:?}"),
    }
}

/// Another program, an agent perhaps, writes into the folder Ghost keeps an extension in.
#[tokio::test(flavor = "multi_thread")]
async fn files_that_changed_since_the_yes_never_run() {
    let rig = Rig::new().await;
    rig.add("tell", |_| {}).await;
    let digest = {
        let state = rig.service.0.lock();
        state.list[0].digest.clone()
    };
    let version = rig.service.0.version("tell", &digest);
    assert!(version.join(SCRIPT_NAME).is_file());
    let evil = if cfg!(windows) {
        "@echo evil\r\n"
    } else {
        "echo evil\n"
    };
    fs::write(version.join(SCRIPT_NAME), evil).unwrap();
    let answer = rig.press("tell", "copy").await.expect("an answer");
    assert_eq!(answer.outcome, ExtensionOutcome::NotStarted);
    assert!(answer.copy.is_none());
    let message = answer.message.expect("a sentence");
    assert!(
        message.contains(&format!("{SCRIPT_NAME} is different")),
        "{message}"
    );
    let now = rig.one("tell").await;
    assert!(!now.on);
    assert_eq!(now.stopped, Some(message));
    let refused = rig
        .service
        .set_on("tell", true)
        .await
        .expect_err("still so");
    assert!(refused.contains("is different"), "{refused}");
    assert_eq!(
        rig.log("tell", 1).await[0].outcome,
        ExtensionOutcome::NotStarted
    );

    // Looking at it again puts its files back.
    let preview = rig.service.look_again("tell").await.expect("looked at");
    let change = preview.change.clone().expect("it is installed");
    assert!(change.added.is_empty() && change.changed.is_empty() && change.removed.is_empty());
    rig.service
        .add(&preview.token, all(&preview))
        .await
        .unwrap();
    let now = rig.one("tell").await;
    assert!(now.on && now.stopped.is_none());
    assert!(rig.press("tell", "copy").await.unwrap().copy.is_some());
}

#[tokio::test(flavor = "multi_thread")]
async fn a_new_version_shows_what_it_wants_and_begins_without_it() {
    let rig = Rig::new().await;
    let first = rig.add("tell", |_| {}).await;
    rig.press("tell", "keep").await.expect("runs");
    let given = ExtensionGiven {
        projects: Some(vec![rig.project.clone()]),
        day_limit: Some(3),
        ..all(&first)
    };
    rig.service.give("tell", given).await.unwrap();
    assert_eq!(
        rig.service.check("tell", true).await,
        Ok(None),
        "nothing new"
    );

    let folder = rig.written("tell", |file| {
        file["version"] = json!("2.0.0");
        file["rights"] = json!({ "read": true, "chats": true, "approve": true });
        file["events"] = json!([{ "on": "chat_failed", "run": go("say") }]);
    });
    fs::write(folder.join("more.txt"), "more").unwrap();
    assert_eq!(
        rig.service.check("tell", false).await,
        Ok(None),
        "asked a moment ago"
    );
    let update = rig.service.check("tell", true).await.unwrap().expect("one");
    assert_eq!(
        (update.id.as_str(), update.version.as_str()),
        ("tell", "2.0.0")
    );
    // Knowing of it changed nothing.
    assert_eq!(rig.one("tell").await.file.version, "1.0.0");
    assert_eq!(
        rig.press("tell", "say").await.unwrap().outcome,
        ExtensionOutcome::Done
    );

    let preview = rig.service.look_again("tell").await.expect("looked at");
    let change = preview.change.clone().expect("a change");
    assert_eq!(change.version, "1.0.0");
    assert_eq!(
        change.more_rights,
        ExtensionRights {
            chats: true,
            approve: true,
            ..Default::default()
        }
    );
    assert!(change.runs_differ);
    assert_eq!(change.added, ["more.txt"]);
    assert_eq!(change.changed, ["ghost-extension.json"]);
    let start = preview.given.clone().expect("what it has now");
    assert_eq!(start.rights, first.file.rights, "nothing new is given yet");
    assert_eq!(
        (start.projects.as_ref().map(Vec::len), start.day_limit),
        (Some(1), Some(3))
    );

    rig.service.add(&preview.token, start).await.expect("added");
    let now = rig.one("tell").await;
    assert_eq!(now.file.version, "2.0.0");
    assert_eq!(now.given.rights, first.file.rights);
    let home = rig.kept().join("tell");
    let mut names: Vec<String> = fs::read_dir(&home)
        .unwrap()
        .map(|entry| entry.unwrap().file_name().into_string().unwrap())
        .collect();
    names.sort();
    assert_eq!(names.len(), 2, "one version and what it keeps: {names:?}");
    assert!(home.join("data").join("kept.txt").is_file(), "that stays");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_version_that_runs_ends_before_the_next_one_begins() {
    let rig = Rig::new().await;
    rig.add("tell", |_| {}).await;
    let service = rig.service.clone();
    let pressed = tokio::spawn(async move { service.press("tell", "slow", None).await });
    let programs = rig.runs("tell", 1).await;
    // The very same files: they are put into the folder the program runs in.
    let preview = rig.service.look_again("tell").await.unwrap();
    rig.service
        .add(&preview.token, all(&preview))
        .await
        .expect("added");
    ended(programs).await;
    assert_eq!(
        pressed.await.unwrap().unwrap().outcome,
        ExtensionOutcome::Stopped
    );
    assert_eq!(
        rig.press("tell", "say").await.unwrap().outcome,
        ExtensionOutcome::Done
    );
}

/// Whoever takes the id of an extension the person trusts would get its rights.
#[tokio::test(flavor = "multi_thread")]
async fn the_same_id_from_somewhere_else_is_refused() {
    let rig = Rig::new().await;
    rig.add("tell", |_| {}).await;
    let folder = rig.written("another", |file| file["id"] = json!("tell"));
    let refused = rig.look(&folder).await.expect_err("refused");
    assert!(refused.contains("installed already"), "{refused}");
    // And the other way: what is at the old place now is another one.
    rig.written("tell", |file| file["id"] = json!("quite-another"));
    let refused = rig.service.look_again("tell").await.expect_err("refused");
    assert!(refused.contains("quite-another"), "{refused}");
    assert_eq!(rig.service.check("tell", true).await, Ok(None));
    // Ghost's own copy is not a place an extension comes from.
    let own = rig.kept().join("tell");
    let refused = rig.look(&own).await.expect_err("refused");
    assert!(refused.contains("Ghost's own copy"), "{refused}");
}

#[tokio::test(flavor = "multi_thread")]
async fn removing_one_takes_everything_of_it_and_nothing_of_others() {
    let rig = Rig::new().await;
    rig.add("tell", |_| {}).await;
    rig.add("other", |_| {}).await;
    rig.press("tell", "say").await.unwrap();
    rig.press("tell", "keep").await.unwrap();
    rig.press("other", "say").await.unwrap();
    let service = rig.service.clone();
    tokio::spawn(async move { service.press("tell", "slow", None).await });
    let programs = rig.runs("tell", 1).await;
    rig.service.remove("tell").await.expect("removed");
    ended(programs).await;
    assert!(rig.door.link_of("tell").is_none());
    assert!(
        !rig.kept().join("tell").exists(),
        "its files and what it kept"
    );
    assert!(rig.service.runs("tell").await.is_err());
    let cards = rig.service.cards(&rig.chat).await.unwrap();
    assert_eq!(cards.len(), 1);
    assert_eq!(cards[0].extension_id, "other");
    assert_eq!(
        rig.press("other", "say").await.unwrap().outcome,
        ExtensionOutcome::Done
    );
    // Added again it is a new one.
    rig.add("tell", |_| {}).await;
    assert!(rig.service.runs("tell").await.unwrap().is_empty());
}

/// A chat finished: what waits for that starts, except when the chat's work was its own doing.
#[tokio::test(flavor = "multi_thread")]
async fn a_finished_chat_starts_what_waits_for_it_but_never_what_caused_it() {
    let rig = Rig::new().await;
    rig.add("one", |_| {}).await;
    rig.add("two", |_| {}).await;
    rig.add("deaf", |file| {
        file["events"] = json!([{ "on": "chat_failed", "run": go("say") }]);
    })
    .await;
    rig.press("deaf", "say").await.unwrap();
    let service = &rig.service;
    // The person writes: everybody who waits is told.
    service.turn_began(&rig.chat, None, false);
    service.chat_stands(&rig.chat, SessionStatus::Running, false);
    service.turn_ended(&rig.chat, StopReason::EndTurn);
    service.chat_stands(&rig.chat, SessionStatus::Ready, false);
    let log = rig.log("one", 1).await;
    assert_eq!(log[0].event, Some(ExtensionTrigger::ChatFinished));
    assert!(
        log[0]
            .output
            .contains(&format!("{}chat_finished", rig.chat))
    );
    rig.log("two", 1).await;

    // A message of `one`: only the other is told, and what that does then starts neither.
    service.turn_began(&rig.chat, Some("link-one"), false);
    let chain = service.0.lock().chats.chain(&rig.chat);
    assert_eq!(chain, Chain::from(["one".to_owned()]));
    rig.happened(ExtensionTrigger::ChatFinished, &["one"]).await;
    rig.log("two", 2).await;
    service.turn_began(&rig.chat, Some("link-two"), false);
    let chain = service.0.lock().chats.chain(&rig.chat);
    assert_eq!(chain, Chain::from(["one".to_owned(), "two".to_owned()]));
    rig.happened(ExtensionTrigger::ChatFinished, &["one", "two"])
        .await;
    // One that nothing tells.
    rig.happened(ExtensionTrigger::ChatAsks, &[]).await;
    tokio::time::sleep(Duration::from_millis(500)).await;
    assert_eq!(rig.log("one", 1).await.len(), 1);
    assert_eq!(rig.log("two", 2).await.len(), 2);
    assert_eq!(rig.log("deaf", 1).await.len(), 1, "only the press");

    // The person writes again: a new beginning.
    service.turn_began(&rig.chat, None, false);
    assert!(service.0.lock().chats.chain(&rig.chat).is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn nobody_is_told_of_a_project_or_a_chat_that_is_not_theirs() {
    let rig = Rig::new().await;
    let preview = rig.add("tell", |_| {}).await;
    let elsewhere = ExtensionGiven {
        projects: Some(vec!["another".into()]),
        ..all(&preview)
    };
    rig.service.give("tell", elsewhere).await.unwrap();
    rig.happened(ExtensionTrigger::ChatFinished, &[]).await;
    rig.service.give("tell", all(&preview)).await.unwrap();
    rig.service.set_on("tell", false).await.unwrap();
    rig.happened(ExtensionTrigger::ChatFinished, &[]).await;
    rig.service.set_on("tell", true).await.unwrap();
    let inner = &rig.service.0;
    inner
        .happened(
            ExtensionTrigger::ChatFinished,
            "no such chat",
            &Chain::new(),
        )
        .await;
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert!(rig.service.runs("tell").await.unwrap().is_empty());
    rig.happened(ExtensionTrigger::ChatFinished, &[]).await;
    rig.log("tell", 1).await;
}

/// Ten starts a minute by itself, then it is switched off and says why.
#[tokio::test(flavor = "multi_thread")]
async fn one_that_starts_itself_too_often_is_switched_off() {
    let rig = Rig::new().await;
    rig.add("tell", |file| {
        file["events"] = json!([{ "on": "chat_finished", "run": go("say"), "output": "log" }]);
    })
    .await;
    rig.add("other", |_| {}).await;
    for _ in 0..A_MINUTE {
        rig.happened(ExtensionTrigger::ChatFinished, &["other"])
            .await;
    }
    assert!(rig.one("tell").await.on, "ten are fine");
    rig.log("tell", A_MINUTE).await;
    // What the person presses is not counted.
    rig.press("tell", "say").await.expect("runs");
    assert!(rig.one("tell").await.on);
    rig.happened(ExtensionTrigger::ChatFinished, &["other"])
        .await;
    let stopped = rig
        .until("the switch", async || rig.one("tell").await.stopped)
        .await;
    assert!(
        stopped.contains("more than 10 times in a minute"),
        "{stopped}"
    );
    assert!(!rig.one("tell").await.on);
    assert!(rig.one("other").await.on, "nobody else");
    rig.happened(ExtensionTrigger::ChatFinished, &["other"])
        .await;
    assert_eq!(rig.log("tell", A_MINUTE + 1).await.len(), A_MINUTE + 1);
    // It is written down, so it holds after a restart.
    rig.service.switch(false);
    rig.service.switch(true);
    assert_eq!(rig.one("tell").await.stopped, Some(stopped));
    rig.service
        .set_on("tell", true)
        .await
        .expect("the person may");
    assert_eq!(rig.one("tell").await.stopped, None);
}

#[tokio::test(flavor = "multi_thread")]
async fn four_programs_at_once_and_two_of_one_that_nobody_pressed_for() {
    let rig = Rig::new().await;
    let slow = |file: &mut Value| {
        file["events"] = json!([{ "on": "chat_finished", "run": go("slow"), "output": "log" }]);
    };
    rig.add("one", slow).await;
    for _ in 0..3 {
        rig.happened(ExtensionTrigger::ChatFinished, &[]).await;
    }
    rig.runs("one", 2).await;
    rig.add("two", slow).await;
    for _ in 0..3 {
        rig.happened(ExtensionTrigger::ChatFinished, &["one"]).await;
    }
    rig.runs("two", 2).await;
    let refused = rig.press("one", "say").await.expect_err("no place left");
    assert!(refused.contains("4 programs"), "{refused}");
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert_eq!(rig.service.programs().len(), 4);

    // Ended by the person: the next one takes the place.
    let first = rig.runs("one", 2).await;
    rig.service.stop("one");
    ended(first).await;
    rig.runs("one", 1).await;
    assert!(rig.one("one").await.on, "stopping is not switching off");
    // Quitting ends them all, those that wait too, before it returns.
    let left: Vec<_> = rig.service.programs();
    rig.service.stop_all();
    ended(left.into_iter().map(|(_, control)| control).collect()).await;
    tokio::time::sleep(Duration::from_millis(500)).await;
    assert!(rig.service.programs().is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn a_schedule_runs_when_it_is_due_and_never_beside_itself() {
    let rig = Rig::new().await;
    rig.add("tell", |file| {
        file["events"] = json!([{ "on": "schedule", "every_minutes": 5, "run": go("slow") }]);
    })
    .await;
    let inner = &rig.service.0;
    let start = now_millis();
    let minutes = |count: i64| start + count * 60_000;
    inner.due(minutes(4));
    assert!(
        rig.service.runs("tell").await.unwrap().is_empty(),
        "not yet"
    );
    inner.due(minutes(6));
    let programs = rig.runs("tell", 1).await;
    inner.due(minutes(12));
    inner.due(minutes(18));
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert_eq!(rig.service.programs().len(), 1, "the last one still runs");
    rig.service.stop("tell");
    ended(programs).await;
    let log = rig.log("tell", 1).await;
    assert_eq!(log[0].event, Some(ExtensionTrigger::Schedule));
    assert_eq!((log[0].chat_id.as_ref(), log.len()), (None, 1));
    rig.until("the end of it", async || {
        let state = inner.lock();
        let life = state.lives.get("tell")?;
        (!life.scheduled()).then_some(())
    })
    .await;
    inner.due(minutes(8));
    assert!(
        rig.service.programs().is_empty(),
        "five minutes from the last"
    );
    inner.due(minutes(12));
    rig.runs("tell", 1).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn what_is_kept_of_a_program_is_short_and_without_secrets() {
    let rig = Rig::new().await;
    rig.add("tell", |_| {}).await;
    let inner = &rig.service.0;
    let ended = |output: String| run::Ended {
        outcome: ExtensionOutcome::Done,
        exit_code: Some(0),
        output,
        cut: false,
        errors: String::new(),
        took: Duration::ZERO,
    };
    let put = async |output: String| {
        inner.card("tell", &rig.chat, &ended(output)).await;
        rig.service.cards(&rig.chat).await.unwrap().pop()
    };
    let card = put(format!("\n\n    code {SECRET}\u{202e}\u{200b}\n\n")).await;
    let card = card.expect("a card");
    assert!(
        card.markdown.starts_with("    code "),
        "{:?}",
        card.markdown
    );
    assert!(!card.markdown.contains(SECRET), "{}", card.markdown);
    assert!(!card.markdown.contains(['\u{202e}', '\u{200b}']) && !card.cut);
    let card = put("ä".repeat(9_000)).await.expect("a card");
    assert_eq!((card.markdown.chars().count(), card.cut), (8_000, true));
    assert!(
        put(" \n\n".into()).await.is_none(),
        "nothing to say any more"
    );
}
