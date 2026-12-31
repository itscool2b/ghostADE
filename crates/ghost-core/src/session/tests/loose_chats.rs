//! Chats started without a folder, from the first message to where each of them ends.
//!
//! Every test names the place their folders go in ([`watched`]): nothing here may ever leave a
//! folder in somebody's home.

use super::conversation::{reopen_manager, stop, turn, turn_driver};
use super::terminal_chats::{argv, claude_rig, with_home};
use super::*;
use ghost_agents::AgentSpec;
use ghost_drivers::driver::LoggedCommand;
use ghost_drivers::testing::ScriptHandle;
use ghost_protocol::conversation::ContinuationAction;
use ghost_protocol::memory::SaveProjectMemory;
use ghost_protocol::workspace::{
    ChatMove, ProjectChatCreate, ProjectCreate, ProjectInput, ProjectSummary, WorkspaceChat,
    WorkspaceFilter, WorkspaceSnapshot,
};
use ghost_protocol::{Autonomy, DriverKind, PromptPart};

/// What an agent was started with.
#[derive(Debug, Clone)]
struct Started {
    folder: PathBuf,
    resume: Option<String>,
    autonomy: Autonomy,
    add_dirs: Vec<PathBuf>,
    tools: Vec<String>,
}

impl Started {
    /// Whether it was given the tools of a project's shared memory.
    fn shares_memory(&self) -> bool {
        self.tools.iter().any(|tool| tool == "ghost-project-memory")
    }
}

type Starts = Arc<Mutex<Vec<Started>>>;

struct Watching {
    inner: Arc<dyn DriverFactory>,
    starts: Starts,
}

struct Watched {
    inner: Box<dyn AgentDriver>,
    starts: Starts,
}

impl DriverFactory for Watching {
    fn create(&self, kind: DriverKind) -> Box<dyn AgentDriver> {
        Box::new(Watched {
            inner: self.inner.create(kind),
            starts: Arc::clone(&self.starts),
        })
    }
}

impl AgentDriver for Watched {
    fn run(self: Box<Self>, ctx: DriverContext) -> BoxFuture<'static, DriverExit> {
        lock(&self.starts).push(Started {
            folder: ctx.setup.folder.clone(),
            resume: ctx.setup.resume.clone(),
            autonomy: ctx.setup.autonomy,
            add_dirs: ctx.setup.add_dirs.clone(),
            tools: ctx
                .setup
                .mcp_servers
                .iter()
                .map(|server| server.definition.id.clone())
                .collect(),
        });
        self.inner.run(ctx)
    }
}

fn mock() -> AgentSpec {
    ghost_agents::get("mock").expect("mock").clone()
}

/// The scripted agent as one whose own sessions go on from any folder.
fn keeps_its_session() -> AgentSpec {
    AgentSpec {
        kind: DriverKind::Claude,
        ..mock()
    }
}

fn watched(drivers: Vec<ScriptedDriver>, spec: AgentSpec) -> (Rig, Starts) {
    let starts = Starts::default();
    let rig = rig_with_spec(
        Arc::new(Watching {
            inner: ghost_drivers::testing::ScriptedDriverFactory::new(drivers),
            starts: Arc::clone(&starts),
        }),
        WriterConfig::STANDARD,
        Knobs::STANDARD,
        spec,
    );
    rig.manager.set_loose_chats_folder(Some(place(&rig)));
    (rig, starts)
}

fn place(rig: &Rig) -> PathBuf {
    rig._dir.path().join("Ghost")
}

/// The folders made in the place so far.
fn folders(rig: &Rig) -> Vec<PathBuf> {
    std::fs::read_dir(place(rig))
        .map(|entries| entries.map(|entry| entry.unwrap().path()).collect())
        .unwrap_or_default()
}

/// An agent that is never asked anything, and could take up its session again.
fn idle(native: &str) -> ScriptedDriver {
    let mut ready = ready_step(native);
    if let Step::Emit(DriverEvent::Ready(info)) = &mut ready {
        info.capabilities.resume = true;
    }
    ScriptedDriver::new(vec![
        ready,
        Step::Expect(CommandMatch::Shutdown),
        Step::Exit(DriverExit::Closed),
    ])
    .0
}

/// An agent that goes on until it is stopped.
fn working(native: &str) -> (ScriptedDriver, ScriptHandle) {
    ScriptedDriver::new(vec![
        ready_step(native),
        Step::Expect(CommandMatch::Prompt),
        Step::Hang,
    ])
}

async fn loose(rig: &Rig) -> WorkspaceChat {
    let made = rig.manager.chat_loose_create("mock").await.unwrap();
    status(rig, &made.chat.id, SessionStatus::Ready).await;
    made
}

async fn all(rig: &Rig) -> WorkspaceSnapshot {
    rig.manager
        .workspace_snapshot(WorkspaceFilter {
            include_archived: true,
            project_id: None,
        })
        .await
        .unwrap()
}

/// The chat as it is saved now.
async fn saved(rig: &Rig, chat: &str) -> WorkspaceChat {
    all(rig)
        .await
        .chats
        .into_iter()
        .find(|entry| entry.chat.id == chat)
        .expect("the chat")
}

async fn project(rig: &Rig, name: &str, folder: &Path) -> ProjectSummary {
    std::fs::create_dir_all(folder).unwrap();
    rig.manager
        .project_create(ProjectCreate {
            project: ProjectInput {
                name: name.into(),
                color: None,
                default_agent: None,
                default_model: None,
            },
            folder: folder.to_string_lossy().into_owned(),
        })
        .await
        .unwrap()
}

fn to(project: &ProjectSummary) -> ChatMove {
    ChatMove {
        project_id: project.id.clone(),
        folder_id: Some(project.folders[0].id.clone()),
        allow_busy_folder: false,
    }
}

/// The text of the prompt an agent was given last.
fn told(handle: &ScriptHandle) -> Vec<String> {
    let LoggedCommand::Prompt { parts, .. } = handle
        .commands()
        .into_iter()
        .rfind(|command| matches!(command, LoggedCommand::Prompt { .. }))
        .expect("a prompt")
    else {
        unreachable!()
    };
    parts
        .into_iter()
        .filter_map(|part| match part {
            PromptPart::Text { text } => Some(text),
            _ => None,
        })
        .collect()
}

async fn notices(rig: &Rig, chat: &str) -> Vec<String> {
    rig.manager
        .history(chat, u32::MAX, None)
        .await
        .unwrap()
        .items
        .into_iter()
        .filter_map(|item| match item.event {
            GhostEvent::Notice { message, .. } => Some(message),
            _ => None,
        })
        .collect()
}

#[tokio::test]
async fn a_chat_starts_with_nothing_chosen_in_a_folder_of_its_own() {
    let (driver, handle) = turn_driver("loose", "It ran out of memory.");
    let (rig, starts) = watched(vec![driver], keeps_its_session());
    let made = loose(&rig).await;
    assert!(made.marks.loose);
    let folder = PathBuf::from(&made.chat.folder);
    // The day and four letters or digits, in the place that was made with it.
    assert_eq!(folders(&rig).len(), 1);
    assert_eq!(folder.file_name(), folders(&rig)[0].file_name());
    let name = folder.file_name().unwrap().to_string_lossy().into_owned();
    assert_eq!(name.len(), "2026-12-30-a1b2".len(), "{name}");
    assert_eq!(std::fs::read_dir(&folder).unwrap().count(), 0, "and empty");
    // The agent works there, may edit what is in it, and is given nothing of any project.
    let start = lock(&starts)[0].clone();
    assert_eq!(start.folder, folder);
    assert_eq!(start.autonomy, Autonomy::AutoEdit);
    assert!(start.add_dirs.is_empty(), "{start:?}");
    assert!(!start.shares_memory(), "{start:?}");
    turn(&rig, &made.chat.id, &handle, "Read this crash log").await;
    assert_eq!(told(&handle), ["Read this crash log"]);
    // It is held in a project that says it is not one.
    let all = all(&rig).await;
    assert_eq!(all.projects.len(), 1);
    assert!(all.projects[0].loose);
    assert_eq!(all.projects[0].id, made.project_id);
    rig.manager.shutdown_all(Duration::from_secs(5)).await;
}

#[tokio::test]
async fn chats_started_at_once_each_get_a_folder_and_a_project_of_their_own() {
    let (rig, starts) = watched(vec![], mock());
    let made =
        futures::future::join_all((0..8).map(|_| rig.manager.create_loose_chat("mock", false)))
            .await;
    let made: Vec<_> = made.into_iter().map(Result::unwrap).collect();
    let folders: std::collections::HashSet<_> =
        made.iter().map(|chat| chat.chat.folder.clone()).collect();
    let projects: std::collections::HashSet<_> =
        made.iter().map(|chat| chat.project_id.clone()).collect();
    assert_eq!((folders.len(), projects.len()), (8, 8));
    assert!(folders.iter().all(|folder| Path::new(folder).is_dir()));
    assert!(lock(&starts).is_empty(), "no agent was asked to start");
}

/// Whatever goes wrong, there is no chat, no project and no folder afterwards, and the person is
/// told in words what to do.
#[tokio::test]
async fn a_chat_that_could_not_be_made_leaves_nothing_behind() {
    let (rig, _starts) = watched(vec![], mock());
    let nothing = async |rig: &Rig, why: &str| {
        let all = all(rig).await;
        assert!(all.projects.is_empty() && all.chats.is_empty(), "{why}");
        assert!(folders(rig).is_empty(), "{why}");
    };
    // An agent there is not: nothing was even begun.
    let error = rig.manager.chat_loose_create("nobody").await.unwrap_err();
    assert!(matches!(error, SessionError::UnknownAgent(_)), "{error:?}");
    assert!(!place(&rig).exists());
    // The drive with the place on it is not connected.
    let gone = rig._dir.path().join("gone");
    rig.manager.set_loose_chats_folder(Some(gone.join("Ghost")));
    let error = rig.manager.chat_loose_create("mock").await.unwrap_err();
    assert!(error.to_string().contains("is not there"), "{error}");
    assert!(error.to_string().contains("Settings, Chats"), "{error}");
    assert!(!gone.exists(), "folders above the place are never made");
    nothing(&rig, "the place is gone").await;
    // A file stands where the place should be.
    std::fs::write(&gone, "x").unwrap();
    rig.manager.set_loose_chats_folder(Some(gone.clone()));
    let error = rig.manager.chat_loose_create("mock").await.unwrap_err();
    assert!(error.to_string().contains("is a file"), "{error}");
    nothing(&rig, "the place is a file").await;
    // Ghost is on its way out.
    rig.manager.set_loose_chats_folder(Some(place(&rig)));
    rig.manager.shutdown_all(Duration::from_secs(5)).await;
    let error = rig.manager.chat_loose_create("mock").await.unwrap_err();
    assert!(matches!(error, SessionError::ShuttingDown), "{error:?}");
    assert!(folders(&rig).is_empty());
}

/// The folder was made and the chat could not be saved: the folder goes again.
#[tokio::test]
async fn a_full_disk_leaves_no_folder_without_a_chat() {
    let (rig, _starts) = watched(vec![], mock());
    // Pages that are free again would take the first hundreds of chats.
    rig.store
        .with_store(|store| store.conn().execute_batch("VACUUM").expect("no free pages"));
    fill_disk(&rig.store);
    let mut made = 0;
    let error = loop {
        match rig.manager.create_loose_chat("mock", false).await {
            Ok(_) => made += 1,
            Err(error) => break error,
        }
        assert!(made < 1000, "the disk never fills up");
    };
    assert!(error.to_string().contains("The disk is full"), "{error}");
    let same = async || {
        let mut chats: Vec<_> = all(&rig)
            .await
            .chats
            .into_iter()
            .map(|chat| {
                PathBuf::from(chat.chat.folder)
                    .file_name()
                    .unwrap()
                    .to_owned()
            })
            .collect();
        let mut folders: Vec<_> = folders(&rig)
            .iter()
            .map(|folder| folder.file_name().unwrap().to_owned())
            .collect();
        chats.sort();
        folders.sort();
        assert_eq!(chats, folders, "each folder has its chat");
        chats.len()
    };
    assert_eq!(same().await, made);
    free_disk(&rig.store);
    rig.manager.create_loose_chat("mock", false).await.unwrap();
    assert_eq!(same().await, made + 1);
}

#[tokio::test]
async fn it_goes_on_after_a_restart_where_and_as_it_was() {
    let (first, h1) = turn_driver("own-session", "first answer");
    let (second, h2) = turn_driver("own-session", "second answer");
    let (mut rig, starts) = watched(vec![first, second], keeps_its_session());
    let made = loose(&rig).await;
    turn(&rig, &made.chat.id, &h1, "first words").await;
    std::fs::write(Path::new(&made.chat.folder).join("notes.md"), "mine").unwrap();
    reopen_manager(&mut rig).await;
    // Settings' defaults changed meanwhile. The chat keeps what it started with.
    rig.manager.set_new_chat_defaults(NewChatDefaults {
        autonomy_chosen: true,
        ..NewChatDefaults::default()
    });
    assert!(rig.manager.is_loose_chat(&made.chat.id).await.unwrap());
    turn(&rig, &made.chat.id, &h2, "second words").await;
    let start = lock(&starts)[1].clone();
    assert_eq!(start.folder, PathBuf::from(&made.chat.folder));
    assert_eq!(start.resume.as_deref(), Some("own-session"));
    assert_eq!(start.autonomy, Autonomy::AutoEdit);
    assert!(!start.shares_memory(), "{start:?}");
    assert_eq!(told(&h2), ["second words"], "nothing is told twice");
    assert_eq!(folders(&rig).len(), 1);
    rig.manager.shutdown_all(Duration::from_secs(5)).await;
}

/// Allow edits, until the person chose a level for new chats. Nothing here raises a level, and a
/// chat in a project is as it was.
#[tokio::test]
async fn its_access_is_allow_edits_until_the_person_chose_a_level() {
    for (level, chosen, wanted) in [
        (Autonomy::FullAuto, false, Autonomy::AutoEdit),
        (Autonomy::FullAuto, true, Autonomy::FullAuto),
        (Autonomy::AutoEdit, true, Autonomy::AutoEdit),
        (Autonomy::Ask, true, Autonomy::Ask),
        // A settings file from somewhere else: never above what it says.
        (Autonomy::Ask, false, Autonomy::Ask),
    ] {
        let (rig, starts) = watched(vec![idle("without"), idle("within")], mock());
        rig.manager.set_new_chat_defaults(NewChatDefaults {
            autonomy: level,
            autonomy_chosen: chosen,
            ..NewChatDefaults::default()
        });
        loose(&rig).await;
        let chat = rig.manager.create_chat("mock", &rig.folder).await.unwrap();
        status(&rig, &chat.id, SessionStatus::Ready).await;
        let given: Vec<_> = lock(&starts).iter().map(|start| start.autonomy).collect();
        assert_eq!(given, [wanted, level], "{level:?}, chosen: {chosen}");
        rig.manager.shutdown_all(Duration::from_secs(5)).await;
    }
}

/// Claude Code and Codex take their own session along, so all they need to be told is the folder.
#[tokio::test]
async fn it_moves_into_a_project_with_the_agents_own_session() {
    let (first, h1) = turn_driver("own-session", "first answer");
    let (second, h2) = turn_driver("own-session", "second answer");
    let (rig, starts) = watched(vec![first, second], keeps_its_session());
    let made = loose(&rig).await;
    let id = &made.chat.id;
    turn(&rig, id, &h1, "first words").await;
    let file = Path::new(&made.chat.folder).join("notes.md");
    std::fs::write(&file, "mine").unwrap();
    let project = project(&rig, "Website", &rig.folder).await;
    // Its agent idles, so it stops by itself.
    let moved = rig.manager.chat_move(id, to(&project)).await.unwrap();
    assert!(!moved.marks.loose);
    assert_eq!(moved.project_id, project.id);
    assert_eq!(moved.chat.folder, project.folders[0].path.clone().unwrap());
    assert!(h1.commands().contains(&LoggedCommand::Shutdown));
    // The hidden project went with it. What was in the folder is still there.
    let now = all(&rig).await;
    assert_eq!(
        now.projects
            .iter()
            .map(|p| p.id.as_str())
            .collect::<Vec<_>>(),
        [project.id.as_str()]
    );
    assert_eq!(std::fs::read_to_string(&file).unwrap(), "mine");
    let from = made.chat.folder.clone();
    let there = moved.chat.folder.clone();
    assert_eq!(
        notices(&rig, id).await,
        [format!(
            "This chat works in {there} from now on. The files it made so far are still in {from}."
        )]
    );
    // It says what the next message carries.
    let pending = rig.manager.conversation_pending(id).await.unwrap().unwrap();
    assert!(!pending.uses_native_fork);
    turn(&rig, id, &h2, "Put it on the site").await;
    let start = lock(&starts)[1].clone();
    assert_eq!(start.folder, PathBuf::from(&there));
    assert_eq!(start.resume.as_deref(), Some("own-session"));
    assert_eq!(
        start.autonomy,
        Autonomy::AutoEdit,
        "moving raises nothing, and lowers nothing"
    );
    assert!(start.shares_memory(), "the project's: {start:?}");
    let text = told(&h2);
    assert_eq!(text[1], "Put it on the site");
    assert!(
        text[0].starts_with(&format!(
            "Working folder changes from {from} to {there}.\nWork in {there} from now on. The files made so far are still in {from}.\n"
        )),
        "{}",
        text[0]
    );
    assert!(
        !text[0].contains("first words"),
        "its own session knows that: {}",
        text[0]
    );
    // Once.
    assert_eq!(rig.manager.conversation_pending(id).await.unwrap(), None);
    rig.manager.shutdown_all(Duration::from_secs(5)).await;
}

/// Every other agent starts anew in the project, and reads what was said.
#[tokio::test]
async fn it_moves_into_a_project_with_the_conversation_as_text() {
    let (first, h1) = turn_driver("one", "first answer");
    let (second, h2) = turn_driver("two", "second answer");
    let (third, h3) = turn_driver("two", "third answer");
    let (mut rig, starts) = watched(vec![first, second, third], mock());
    let made = loose(&rig).await;
    let id = made.chat.id.clone();
    turn(&rig, &id, &h1, "first words").await;
    let project = project(&rig, "Website", &rig.folder).await;
    let moved = rig.manager.chat_move(&id, to(&project)).await.unwrap();
    // The move and what goes along are saved: they are still so after a restart.
    reopen_manager(&mut rig).await;
    turn(&rig, &id, &h2, "Go on").await;
    let start = lock(&starts)[1].clone();
    assert_eq!(start.folder, PathBuf::from(&moved.chat.folder));
    assert_eq!(
        start.resume, None,
        "a session of another folder is not used"
    );
    let text = told(&h2);
    let from = &made.chat.folder;
    assert!(
        text[0].starts_with(&format!("Working folder changes from {from} to ")),
        "{}",
        text[0]
    );
    for part in ["first words", "first answer", &format!("In {from}:")] {
        assert!(text[0].contains(part), "{part} is missing in {}", text[0]);
    }
    assert_eq!(text[1], "Go on");
    // From then on it is a chat like any other.
    stop(&rig, &id).await;
    turn(&rig, &id, &h3, "And on").await;
    assert_eq!(lock(&starts)[2].resume.as_deref(), Some("two"));
    assert_eq!(told(&h3), ["And on"]);
    rig.manager.shutdown_all(Duration::from_secs(5)).await;
}

/// The agent started with the chat and nothing was said to it. There is nothing to tell.
#[tokio::test]
async fn a_chat_in_which_nothing_was_said_moves_without_a_word() {
    for spec in [mock(), keeps_its_session()] {
        let (second, h2) = turn_driver("two", "first answer");
        let (rig, starts) = watched(vec![idle("one"), second], spec);
        let made = loose(&rig).await;
        let project = project(&rig, "Website", &rig.folder).await;
        let id = &made.chat.id;
        rig.manager.chat_move(id, to(&project)).await.unwrap();
        assert_eq!(rig.manager.conversation_pending(id).await.unwrap(), None);
        assert!(notices(&rig, id).await.is_empty());
        turn(&rig, id, &h2, "first words").await;
        assert_eq!(told(&h2), ["first words"]);
        assert_eq!(lock(&starts)[1].resume, None);
        rig.manager.shutdown_all(Duration::from_secs(5)).await;
    }
}

/// Why a chat cannot be moved now, and that it stays just as it was then.
#[tokio::test]
async fn a_move_is_refused_with_the_reason_and_changes_nothing() {
    let (driver, handle) = working("busy");
    let (rig, _starts) = watched(vec![driver], mock());
    let made = loose(&rig).await;
    let id = &made.chat.id;
    let website = project(&rig, "Website", &rig.folder).await;
    let other = project(&rig, "Other", &rig._dir.path().join("other")).await;
    let refused = async |request: ChatMove, words: &str| {
        let error = rig.manager.chat_move(id, request).await.unwrap_err();
        assert!(error.to_string().contains(words), "{words}: {error}");
        let now = saved(&rig, id).await;
        assert!(now.marks.loose, "{words}");
        assert_eq!(now.chat.folder, made.chat.folder, "{words}");
        assert_eq!(now.project_id, made.project_id, "{words}");
    };
    refused(
        ChatMove {
            folder_id: None,
            ..to(&website)
        },
        "Choose which folder",
    )
    .await;
    refused(
        ChatMove {
            project_id: other.id.clone(),
            ..to(&website)
        },
        "does not belong to the destination project",
    )
    .await;
    // Another chat without a folder is no project to go on in, whoever asks.
    let second = rig.manager.create_loose_chat("mock", false).await.unwrap();
    let hidden = all(&rig)
        .await
        .projects
        .into_iter()
        .find(|project| project.id == second.project_id)
        .unwrap();
    refused(to(&hidden), "no longer here").await;
    // It works.
    rig.manager.send(id, "A long job".into()).await.unwrap();
    handle.wait_for(CommandMatch::Prompt).await;
    status(&rig, id, SessionStatus::Running).await;
    refused(to(&website), "It is working").await;
    let error = rig
        .manager
        .delete_loose_chat(id, Box::new(()))
        .await
        .unwrap_err();
    assert!(error.to_string().contains("then delete it"), "{error}");
    assert!(
        !handle.commands().contains(&LoggedCommand::Shutdown),
        "and was not stopped for it"
    );
    rig.manager.force_stop(id).await.unwrap();
    rig.manager.shutdown_all(Duration::from_secs(5)).await;
}

#[tokio::test]
async fn a_chat_that_waits_for_the_person_does_not_move() {
    let (driver, _handle) = ScriptedDriver::new(vec![
        ready_step("asks"),
        Step::Expect(CommandMatch::Prompt),
        super::stop_many::card(),
        Step::Hang,
    ]);
    let (rig, _starts) = watched(vec![driver], mock());
    let made = loose(&rig).await;
    let id = &made.chat.id;
    let website = project(&rig, "Website", &rig.folder).await;
    rig.manager.send(id, "Write it".into()).await.unwrap();
    eventually("it asks", || {
        rig.manager.shared().live.doing(id) == Some(super::super::live::Doing::Waiting)
    })
    .await;
    let error = rig.manager.chat_move(id, to(&website)).await.unwrap_err();
    assert!(
        error.to_string().contains("waits for your answer"),
        "{error}"
    );
    assert!(saved(&rig, id).await.marks.loose);
    rig.manager.force_stop(id).await.unwrap();
    rig.manager.shutdown_all(Duration::from_secs(5)).await;
}

/// Somebody works in the project's folder already: the person decides, as for a new chat there.
#[tokio::test]
async fn it_moves_beside_a_chat_that_works_there_only_when_the_person_says_so() {
    let (busy, busy_handle) = working("busy");
    let (rig, _starts) = watched(vec![idle("loose"), busy], mock());
    let made = loose(&rig).await;
    let website = project(&rig, "Website", &rig.folder).await;
    let there = rig
        .manager
        .chat_project_create(ProjectChatCreate {
            agent_id: "mock".into(),
            folder_id: website.folders[0].id.clone(),
            allow_busy_folder: false,
        })
        .await
        .unwrap()
        .chat
        .id;
    status(&rig, &there, SessionStatus::Ready).await;
    rig.manager.send(&there, "A long job".into()).await.unwrap();
    busy_handle.wait_for(CommandMatch::Prompt).await;
    status(&rig, &there, SessionStatus::Running).await;
    let error = rig
        .manager
        .chat_move(&made.chat.id, to(&website))
        .await
        .unwrap_err();
    assert!(error.to_string().contains("has an active chat"), "{error}");
    assert!(saved(&rig, &made.chat.id).await.marks.loose);
    let moved = rig
        .manager
        .chat_move(
            &made.chat.id,
            ChatMove {
                allow_busy_folder: true,
                ..to(&website)
            },
        )
        .await
        .unwrap();
    assert_eq!(moved.project_id, website.id);
    rig.manager.force_stop(&there).await.unwrap();
    rig.manager.shutdown_all(Duration::from_secs(5)).await;
}

/// A fork of what was said last in the chat, whose agent stopped for it.
async fn fork(rig: &Rig, chat: &str, turn_id: String) -> String {
    stop(rig, chat).await;
    let preview = rig
        .manager
        .continuation_preview(chat, ContinuationAction::Fork { turn_id })
        .await
        .unwrap();
    rig.manager
        .continuation_apply(chat, &preview.token)
        .await
        .unwrap()
        .chat_id
}

/// A fork the agent makes itself out of its own session has nothing to take along before it has
/// begun. Then it goes its own way, and the chat it came from stays.
#[tokio::test]
async fn a_fork_moves_once_it_has_started_and_the_other_stays() {
    let (first, h1) = turn_driver("source", "first answer");
    let (second, h2) = turn_driver("fork", "fork answer");
    let (rig, starts) = watched(vec![first, second], keeps_its_session());
    let made = loose(&rig).await;
    let source = turn(&rig, &made.chat.id, &h1, "first words").await;
    let fork = fork(&rig, &made.chat.id, source).await;
    let born = saved(&rig, &fork).await;
    assert!(born.marks.loose);
    assert_eq!(born.chat.folder, made.chat.folder);
    let website = project(&rig, "Website", &rig.folder).await;
    let error = rig
        .manager
        .chat_move(&fork, to(&website))
        .await
        .unwrap_err();
    assert!(error.to_string().contains("has not started yet"), "{error}");
    turn(&rig, &fork, &h2, "another way").await;
    assert_eq!(
        lock(&starts)[1].autonomy,
        Autonomy::AutoEdit,
        "a fork has the access of the chat it came from"
    );
    rig.manager.chat_move(&fork, to(&website)).await.unwrap();
    // The other one is where it was, in its hidden project.
    let left = saved(&rig, &made.chat.id).await;
    assert!(left.marks.loose);
    assert_eq!(left.project_id, made.project_id);
    assert_eq!(all(&rig).await.projects.len(), 2);
    rig.manager.shutdown_all(Duration::from_secs(5)).await;
}

/// Every other fork carries what was said before it in its first message, and still does after it
/// moved.
#[tokio::test]
async fn a_fork_that_was_told_nothing_yet_takes_what_was_said_before_it_along() {
    let (first, h1) = turn_driver("source", "first answer");
    let (second, h2) = turn_driver("fork", "fork answer");
    let (rig, starts) = watched(vec![first, second], mock());
    let made = loose(&rig).await;
    let source = turn(&rig, &made.chat.id, &h1, "first words").await;
    let fork = fork(&rig, &made.chat.id, source).await;
    let website = project(&rig, "Website", &rig.folder).await;
    let moved = rig.manager.chat_move(&fork, to(&website)).await.unwrap();
    turn(&rig, &fork, &h2, "another way").await;
    assert_eq!(
        lock(&starts)[1].folder,
        PathBuf::from(&moved.chat.folder),
        "it works in the project"
    );
    let text = told(&h2);
    assert!(
        text[0].starts_with("Working folder changes from ")
            && text[0].ends_with("End of handoff\n\nCurrent user prompt\n"),
        "{}",
        text[0]
    );
    for part in ["first words", "first answer"] {
        assert_eq!(text[0].matches(part).count(), 1, "{part}: {}", text[0]);
    }
    assert_eq!(text[1], "another way");
    rig.manager.shutdown_all(Duration::from_secs(5)).await;
}

/// Naming it is enough, also while its agent works. From then on it is a project: its memory
/// reaches every chat in it, the fork that was open beside it included.
#[tokio::test]
async fn it_becomes_a_project_where_it_stands_while_its_agent_works() {
    let (first, h1) = turn_driver("source", "first answer");
    let (second, h2) = ScriptedDriver::new(vec![
        ready_step("fork"),
        Step::Expect(CommandMatch::Prompt),
        Step::Expect(CommandMatch::Interrupt),
        Step::EndTurn {
            stop_reason: StopReason::Cancelled,
            usage: None,
            error: None,
        },
        Step::Expect(CommandMatch::Prompt),
        Step::Hang,
    ]);
    let (rig, _starts) = watched(vec![first, second], mock());
    let made = loose(&rig).await;
    let source = turn(&rig, &made.chat.id, &h1, "first words").await;
    let fork = fork(&rig, &made.chat.id, source).await;
    rig.manager.send(&fork, "A long job".into()).await.unwrap();
    h2.wait_for(CommandMatch::Prompt).await;
    status(&rig, &fork, SessionStatus::Running).await;
    for name in ["", " \n "] {
        assert!(rig.manager.chat_make_project(&fork, name).await.is_err());
    }
    // Asked for in the other chat, so the one that works has to be told.
    let project = rig
        .manager
        .chat_make_project(&made.chat.id, "  Crash log ")
        .await
        .unwrap();
    assert!(!project.marks.loose);
    assert_eq!(project.chat.folder, made.chat.folder);
    assert_eq!(project.project_id, made.project_id);
    let now = all(&rig).await;
    assert_eq!(now.projects.len(), 1);
    assert!(!now.projects[0].loose);
    assert_eq!(now.projects[0].name, "Crash log");
    assert_eq!(now.projects[0].default_agent.as_deref(), Some("mock"));
    assert!(now.chats.iter().all(|chat| !chat.marks.loose));
    assert!(
        !h2.commands().contains(&LoggedCommand::Shutdown),
        "its agent went on"
    );
    // A project has a memory, and both chats are in it.
    rig.manager
        .save_project_memory(SaveProjectMemory {
            project_id: made.project_id.clone(),
            expected_revision: None,
            markdown: "The log is from the old build".into(),
            reason: "Found".into(),
        })
        .await
        .unwrap();
    rig.manager.interrupt(&fork).await.unwrap();
    status(&rig, &fork, SessionStatus::Ready).await;
    rig.manager.send(&fork, "Now this".into()).await.unwrap();
    eventually("the second prompt", || {
        h2.commands()
            .iter()
            .filter(|command| matches!(command, LoggedCommand::Prompt { .. }))
            .count()
            == 2
    })
    .await;
    assert!(
        told(&h2)
            .join("\n")
            .contains("The log is from the old build"),
        "{:?}",
        told(&h2)
    );
    // Only once, and never for a chat that was in a project anyway.
    let error = rig
        .manager
        .chat_make_project(&made.chat.id, "Again")
        .await
        .unwrap_err();
    assert!(
        error.to_string().contains("in a project already"),
        "{error}"
    );
    rig.manager.force_stop(&fork).await.unwrap();
    rig.manager.shutdown_all(Duration::from_secs(5)).await;
}

/// A folder Ghost made is no repository, and undo works in it as anywhere. What was done there
/// cannot be undone from the folder the chat moved to, and that is said in words.
#[tokio::test]
async fn its_changes_can_be_undone_where_they_were_made() {
    let (first, h1) = turn_driver("one", "changed");
    let (second, h2) = turn_driver("two", "went on");
    let (mut rig, _starts) = watched(vec![first, second], mock());
    super::checkpoints::enable(&mut rig, true);
    let made = loose(&rig).await;
    let id = &made.chat.id;
    let file = Path::new(&made.chat.folder).join("notes.md");
    std::fs::write(&file, "before").unwrap();
    let change = turn(&rig, id, &h1, "Change the notes").await;
    std::fs::write(&file, "after").unwrap();
    let changes = rig
        .manager
        .chat_changes(id, Some(change.clone()))
        .await
        .unwrap();
    assert_eq!(changes.files.len(), 1, "{changes:?}");
    let checkpoint = changes.checkpoint.unwrap().id;
    let notes = || vec!["notes.md".to_owned()];
    let preview = rig
        .manager
        .checkpoint_revert_preview(id, &checkpoint, notes())
        .await
        .unwrap();
    let undone = rig
        .manager
        .checkpoint_revert(id, &preview.token)
        .await
        .unwrap();
    assert!(undone.error.is_none(), "{undone:?}");
    assert_eq!(std::fs::read_to_string(&file).unwrap(), "before");
    // Changed once more, and then the chat moves: its agent is told which files those are.
    std::fs::write(&file, "after").unwrap();
    let website = project(&rig, "Website", &rig.folder).await;
    rig.manager.chat_move(id, to(&website)).await.unwrap();
    let changes = rig.manager.chat_changes(id, Some(change)).await.unwrap();
    assert!(changes.checkpoint.is_none() && changes.files.is_empty());
    let why = changes.unavailable_reason.unwrap();
    assert!(why.contains("worked in another folder then"), "{why}");
    let error = rig
        .manager
        .checkpoint_revert_preview(id, &checkpoint, notes())
        .await
        .unwrap_err();
    assert!(error.to_string().contains("another folder"), "{error}");
    turn(&rig, id, &h2, "Go on").await;
    assert!(told(&h2)[0].contains("notes.md"), "{}", told(&h2)[0]);
    assert_eq!(std::fs::read_to_string(&file).unwrap(), "after");
    rig.manager.shutdown_all(Duration::from_secs(5)).await;
}

/// In its agent's own interface no project's memory goes along either, and while that is open
/// the chat stays where it is.
#[tokio::test]
async fn in_the_agents_terminal_it_shares_no_memory_and_does_not_move() {
    let (_home, rig) = with_home(claude_rig);
    rig.manager.set_loose_chats_folder(Some(place(&rig)));
    let shares_memory = |opened: &TerminalOpened| {
        argv(opened)
            .iter()
            .any(|arg| arg.contains("project_memory") || arg.contains("project-memory"))
    };
    let made = rig
        .manager
        .create_loose_chat("claude", false)
        .await
        .unwrap();
    let id = &made.chat.id;
    let opened = rig.manager.open_terminal(id).await.unwrap();
    assert_eq!(opened.spec.folder, Path::new(&made.chat.folder));
    assert!(!shares_memory(&opened), "{:?}", argv(&opened));
    let website = project(&rig, "Website", &rig.folder).await;
    let error = rig.manager.chat_move(id, to(&website)).await.unwrap_err();
    assert!(
        error.to_string().contains("open in its agent's terminal"),
        "{error}"
    );
    rig.manager.terminal_ended(id, opened.generation);
    let moved = rig.manager.chat_move(id, to(&website)).await.unwrap();
    assert_eq!(moved.project_id, website.id);
    // Now it is one of the project's chats, there as in Chat.
    let opened = rig.manager.open_terminal(id).await.unwrap();
    assert_eq!(
        opened.spec.folder.canonicalize().unwrap(),
        rig.folder.canonicalize().unwrap()
    );
    assert!(shares_memory(&opened), "{:?}", argv(&opened));
    rig.manager.terminal_ended(id, opened.generation);
    rig.manager.shutdown_all(Duration::from_secs(5)).await;
}

/// The chat and the project nobody saw are gone. Every file is where it was.
#[tokio::test]
async fn deleting_it_keeps_its_files() {
    let (driver, handle) = turn_driver("loose", "done");
    let (rig, _starts) = watched(vec![driver], mock());
    let made = loose(&rig).await;
    let id = &made.chat.id;
    turn(&rig, id, &handle, "Make a chart").await;
    let file = Path::new(&made.chat.folder).join("chart.svg");
    std::fs::write(&file, "<svg/>").unwrap();
    rig.manager.chat_pin(id, true).await.unwrap();
    // A chat somebody looks at stays, just as it was.
    let view = rig
        .manager
        .attach(id, Arc::new(Sink::default()))
        .await
        .unwrap();
    let error = rig
        .manager
        .delete_loose_chat(id, Box::new(()))
        .await
        .unwrap_err();
    assert!(
        error.to_string().contains("Close it on all devices"),
        "{error}"
    );
    let now = saved(&rig, id).await;
    assert!(now.pinned && !now.archived && now.marks.loose);
    rig.manager.detach(&view.subscription_id);
    rig.manager
        .delete_loose_chat(id, Box::new(()))
        .await
        .unwrap();
    let now = all(&rig).await;
    assert!(now.chats.is_empty() && now.projects.is_empty(), "{now:?}");
    assert_eq!(std::fs::read_to_string(&file).unwrap(), "<svg/>");
    // Only chats without a folder are deleted like this.
    let chat = rig
        .store
        .create_chat(NewChat {
            agent_host: Default::default(),
            agent_id: "mock".into(),
            folder: rig.folder.clone(),
            device_id: "device".into(),
            now: 1,
        })
        .await
        .unwrap()
        .id;
    let error = rig
        .manager
        .delete_loose_chat(&chat, Box::new(()))
        .await
        .unwrap_err();
    assert!(
        error.to_string().contains("in a project already"),
        "{error}"
    );
    assert_eq!(all(&rig).await.chats.len(), 1);
    rig.manager.shutdown_all(Duration::from_secs(5)).await;
}

/// The folders of a project reach its agents beside the chat's own. A chat without a folder gets
/// none of them, and its own folder reaches nobody.
#[tokio::test]
async fn no_other_chat_is_given_its_folder_and_it_is_given_no_other() {
    let (rig, starts) = watched(vec![idle("loose"), idle("project")], keeps_its_session());
    let website = project(&rig, "Website", &rig.folder).await;
    let extra = rig._dir.path().join("extra");
    std::fs::create_dir(&extra).unwrap();
    rig.manager
        .project_add_folder(&website.id, &extra.to_string_lossy())
        .await
        .unwrap();
    let made = loose(&rig).await;
    let chat = rig
        .manager
        .chat_project_create(ProjectChatCreate {
            agent_id: "mock".into(),
            folder_id: website.folders[0].id.clone(),
            allow_busy_folder: false,
        })
        .await
        .unwrap();
    status(&rig, &chat.chat.id, SessionStatus::Ready).await;
    let given = lock(&starts).clone();
    assert!(given[0].add_dirs.is_empty(), "{:?}", given[0]);
    assert_eq!(given[1].add_dirs, [std::fs::canonicalize(&extra).unwrap()]);
    // Nor does another chat start in it.
    let error = rig
        .manager
        .chat_project_create(ProjectChatCreate {
            agent_id: "mock".into(),
            folder_id: made.folder_id.clone().unwrap(),
            allow_busy_folder: true,
        })
        .await
        .unwrap_err();
    assert!(error.to_string().contains("belongs to one chat"), "{error}");
    // Its project can be given no second folder either.
    let error = rig
        .manager
        .project_add_folder(&made.project_id, &extra.to_string_lossy())
        .await;
    assert!(error.is_err(), "{error:?}");
    rig.manager.shutdown_all(Duration::from_secs(5)).await;
}

/// The place, or a folder in it, can be a project of its own. The chats that have their folders
/// there stay what they are.
#[tokio::test]
async fn the_place_and_a_folder_in_it_can_be_added_as_projects() {
    let (rig, _starts) = watched(vec![], mock());
    let made = rig.manager.create_loose_chat("mock", false).await.unwrap();
    let whole = project(&rig, "Everything", &place(&rig)).await;
    let one = project(&rig, "One of them", Path::new(&made.chat.folder)).await;
    assert!(!whole.loose && !one.loose);
    assert_ne!(one.id, made.project_id);
    assert_eq!(one.folders[0].path.as_deref(), Some(&*made.chat.folder));
    let now = saved(&rig, &made.chat.id).await;
    assert!(now.marks.loose);
    assert_eq!(now.project_id, made.project_id);
    // A chat started in the project is the project's.
    let chat = rig
        .manager
        .chat_project_create(ProjectChatCreate {
            agent_id: "mock".into(),
            folder_id: one.folders[0].id.clone(),
            allow_busy_folder: true,
        })
        .await
        .unwrap();
    assert_eq!(chat.project_id, one.id);
    assert!(!chat.marks.loose);
    // And one more without a folder still gets a new one.
    let another = rig.manager.create_loose_chat("mock", false).await.unwrap();
    assert_ne!(another.chat.folder, made.chat.folder);
    rig.manager.shutdown_all(Duration::from_secs(5)).await;
}
