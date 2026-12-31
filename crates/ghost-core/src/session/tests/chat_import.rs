//! Older chats from the agents' own records: looked for, brought in, gone on with and taken back.
use ghost_drivers::driver::{DriverError, LoggedCommand};
use ghost_drivers::testing::{ScriptHandle, ScriptedDriverFactory};
use ghost_protocol::chat_import::{
    ChatImportAnswer, ChatImportAsk, ChatImportFolder, ChatImportLeft, ChatImportPick,
    ChatImportReason, ChatImportRemoved, ChatImportResult, ChatImportStep,
};
use ghost_protocol::session::HistoryItem;
use ghost_protocol::workspace::{WorkspaceFilter, WorkspaceSnapshot};
use ghost_protocol::{ErrorKind, PromptPart};
use serde_json::json;

use super::conversation::{RecordingFactory, Starts, opened_driver, stop, turn, turn_driver};
use super::terminal_chats::{argv, conversation, reopened};
use super::*;
use crate::onboarding::GeneralPreferences;
use crate::session::import::made_up::{
    DAY, Home, MINUTE, MORNING, Talk, answering, calls, codex_said, hermes, lines, pack, script,
};

const CLAUDE: &str = "0b7f3a52-1c1d-4e0a-9f61-5a4d2b8c7e10";
const CODEX: &str = "019f2f0e-3f4b-7a60-8d0e-2b7f9a51c3d4";
const SAID: &[&str] = &[
    "why does an empty line fail",
    "The loop stops at it.",
    "mend it",
    "Mended the marmalade parser.",
];

struct Visit {
    /// Its folder goes with it.
    _home: Home,
    rig: Rig,
    starts: Starts,
}

fn ready_agent(id: &str, launch: LaunchSpec) -> FixedAgent {
    FixedAgent::new(
        ghost_agents::get(id).expect("an agent").clone(),
        ghost_protocol::session::Availability::Ready {
            version: None,
            path: "fixture".into(),
        },
        Some(launch),
    )
}

/// Ghost on a computer where `home` is the person's, with these agents besides Claude Code and
/// Codex.
fn visit(home: Home, drivers: Vec<ScriptedDriver>, more: Vec<FixedAgent>) -> Visit {
    let text = |os: &std::ffi::OsStr| os.to_string_lossy().into_owned();
    let theirs = home.env().vars.into_iter();
    let theirs = theirs.map(|(key, value)| (text(key.as_os_str()), text(&value)));
    // What a program needs to start at all.
    let ours = ["PATH", "SystemRoot", "ComSpec"].into_iter();
    let ours = ours.filter_map(|name| Some((name.to_owned(), text(&std::env::var_os(name)?))));
    let variables = theirs.chain(ours).collect();
    RIG_ENV.with(|extra| extra.replace(variables));
    let starts = Starts::default();
    let factory = Arc::new(RecordingFactory {
        inner: ScriptedDriverFactory::new(drivers),
        starts: Arc::clone(&starts),
    });
    let mut rig = rig_with(factory, WriterConfig::STANDARD, Knobs::STANDARD);
    RIG_ENV.with(|extra| extra.replace(Vec::new()));
    let mut agents = vec![
        ready_agent("claude", launch()),
        ready_agent("codex", launch()),
    ];
    agents.extend(more);
    let inner = Arc::get_mut(&mut rig.manager.inner).expect("only owner");
    let shared = Arc::get_mut(&mut inner.shared).expect("no actors");
    shared.deps.detector = Detector::fixed(agents);
    Visit {
        _home: home,
        rig,
        starts,
    }
}

fn talk<'a>(id: &'a str, cwd: &'a Path) -> Talk<'a> {
    Talk {
        id,
        cwd,
        at: MORNING,
        said: SAID,
    }
}

fn all(folder: &ChatImportFolder) -> ChatImportPick {
    ChatImportPick {
        folder: folder.key.clone(),
        all: true,
        chats: Vec::new(),
    }
}

impl Visit {
    /// The step it stands at once `wanted` holds.
    async fn step(&self, wanted: impl Fn(&ChatImportStep) -> bool) -> ChatImportStep {
        let mut changes = self.rig.manager.chat_import_changes();
        let waited = changes.wait_for(|(_, step)| wanted(step));
        let step = tokio::time::timeout(Duration::from_secs(120), waited).await;
        step.expect("in time").expect("open").1.clone()
    }

    async fn looked(&self) -> Vec<ChatImportFolder> {
        self.rig.manager.chat_import_look().await.expect("a look");
        self.step(|step| matches!(step, ChatImportStep::Ready { .. }))
            .await;
        self.found()
    }

    fn found(&self) -> Vec<ChatImportFolder> {
        let found = self.rig.manager.chat_import_found();
        found.expect("found").folders
    }

    async fn brought(&self, picks: Vec<ChatImportPick>) -> ChatImportResult {
        let manager = &self.rig.manager;
        manager.chat_import_bring(picks).await.expect("begun");
        self.done().await
    }

    async fn done(&self) -> ChatImportResult {
        let step = self.step(|step| matches!(step, ChatImportStep::Done { .. }));
        let ChatImportStep::Done { result } = step.await else {
            unreachable!()
        };
        result
    }

    /// Looks, and brings in all there is.
    async fn everything(&self) -> ChatImportResult {
        let picks = self.looked().await.iter().map(all).collect();
        self.brought(picks).await
    }

    async fn chats(&self) -> Vec<ChatSummary> {
        self.rig.manager.chats().await.expect("chats")
    }

    async fn only_chat(&self) -> String {
        let chats = self.chats().await;
        assert_eq!(chats.len(), 1);
        chats[0].id.clone()
    }

    async fn workspace(&self) -> WorkspaceSnapshot {
        let filter = WorkspaceFilter {
            include_archived: true,
            project_id: None,
        };
        let snapshot = self.rig.manager.workspace_snapshot(filter).await;
        snapshot.expect("the workspace")
    }

    /// What the chat's notices say, in order.
    async fn notices(&self, chat: &str) -> Vec<String> {
        let page = self.rig.manager.history(chat, u32::MAX, None).await;
        let notice = |item: HistoryItem| match item.event {
            GhostEvent::Notice { message, .. } => Some(message),
            _ => None,
        };
        page.expect("history")
            .items
            .into_iter()
            .filter_map(notice)
            .collect()
    }

    /// Changes the store behind Ghost's back.
    async fn sql(&self, sql: &'static str) {
        let (done, waits) = tokio::sync::oneshot::channel();
        self.rig.store.with_store(move |store| {
            store.conn().execute_batch(sql).expect(sql);
            let _ = done.send(());
        });
        waits.await.expect("done");
    }

    /// Which session each start of an agent asked for.
    fn started(&self) -> Vec<Option<String>> {
        let starts = lock(&self.starts);
        starts
            .iter()
            .map(|(_, session, _)| session.clone())
            .collect()
    }

    async fn end(self) {
        self.rig.manager.shutdown_all(Duration::from_secs(5)).await;
    }
}

fn whole(brought: u32) -> ChatImportResult {
    ChatImportResult {
        brought,
        ..ChatImportResult::default()
    }
}

/// The texts an agent was sent.
fn sent(agent: &ScriptHandle) -> Vec<String> {
    let parts = agent
        .commands()
        .into_iter()
        .filter_map(|command| match command {
            LoggedCommand::Prompt { parts, .. } => Some(parts),
            _ => None,
        });
    let text = |part| match part {
        PromptPart::Text { text } => Some(text),
        _ => None,
    };
    parts.flatten().filter_map(text).collect()
}

#[tokio::test]
async fn older_chats_are_found_chosen_and_brought_in_once() {
    let home = Home::new();
    let app = home.path().join("app");
    let gone = home.path().join("gone");
    std::fs::create_dir(&app).expect("folder");
    home.claude(&talk(CLAUDE, &app));
    home.codex(&Talk {
        at: MORNING + DAY,
        ..talk(CODEX, &app)
    });
    home.codex_name(CODEX, "Mend the parser");
    home.pi(
        ".pi",
        &Talk {
            at: MORNING - DAY,
            ..talk("p-1", &app)
        },
    );
    let day_before = Talk {
        at: MORNING - DAY,
        ..talk("p-2", &gone)
    };
    home.pi(".pi", &day_before);
    let visit = visit(home, Vec::new(), Vec::new());
    let manager = &visit.rig.manager;

    // Nothing is read before the person asks.
    let status = manager.chat_import_status().await;
    assert_eq!((status.step, status.last), (ChatImportStep::Idle, None));
    assert!(manager.chat_import_found().is_err());

    let folders = visit.looked().await;
    let names: Vec<(&str, u32)> = folders.iter().map(|f| (f.name.as_str(), f.chats)).collect();
    assert_eq!(names, [("app", 3), ("gone", 1)]);
    let page = manager
        .chat_import_chats(&folders[0].key, 0)
        .expect("a page");
    let titles: Vec<(&str, &str)> = page
        .chats
        .iter()
        .map(|chat| (chat.agent.as_str(), chat.title.as_str()))
        .collect();
    assert_eq!(
        titles,
        [
            ("codex", "Mend the parser"),
            ("claude", "why does an empty line fail"),
            ("pi", "why does an empty line fail"),
        ]
    );
    let rest = manager
        .chat_import_chats(&folders[0].key, 2)
        .expect("the rest");
    assert_eq!((rest.chats.len(), rest.total), (1, 3));

    // All of one folder but one, and one of the other.
    let picks = vec![
        ChatImportPick {
            chats: vec!["pi:p-1".into()],
            ..all(&folders[0])
        },
        ChatImportPick {
            all: false,
            chats: vec!["pi:p-2".into(), "pi:nobody".into()],
            ..all(&folders[1])
        },
    ];
    assert_eq!(visit.brought(picks).await, whole(3));

    let chats = visit.chats().await;
    let told: Vec<(&str, Option<&str>, i64)> = chats
        .iter()
        .map(|chat| {
            (
                chat.agent_id.as_str(),
                chat.title.as_deref(),
                chat.updated_at,
            )
        })
        .collect();
    let end = MORNING + 3 * MINUTE;
    assert_eq!(
        told,
        [
            ("codex", Some("Mend the parser"), end + DAY),
            ("claude", Some("why does an empty line fail"), end),
            ("pi", Some("why does an empty line fail"), end - DAY),
        ]
    );
    // Nobody is told of them, and none asks for anything.
    assert!(lock(&visit.rig.statuses.updates).is_empty());
    assert!(
        chats
            .iter()
            .all(|chat| !chat.needs_attention && chat.status == SessionStatus::Stopped)
    );
    let mut projects: Vec<String> = visit
        .workspace()
        .await
        .projects
        .into_iter()
        .map(|project| project.name)
        .collect();
    projects.sort();
    assert_eq!(projects, ["app", "gone"]);
    let status = manager.chat_import_status().await;
    assert_eq!(status.last.map(|last| last.chats), Some(3));

    // Whoever has read how it went closes it, and a second visit offers only what is new.
    manager.chat_import_stop();
    assert_eq!(
        manager.chat_import_status().await.step,
        ChatImportStep::Idle
    );
    let folders = visit.looked().await;
    assert_eq!(folders.len(), 1);
    assert_eq!((folders[0].chats, folders[0].agents[0].as_str()), (1, "pi"));
    assert_eq!(folders[0].project.as_deref(), Some("app"));
    assert_eq!(manager.chat_import_found().expect("found").known, 3);
    visit.end().await;
}

#[tokio::test]
async fn what_was_said_is_read_and_searched_like_any_chat() {
    let home = Home::new();
    let app = home.path().join("app");
    home.claude(&talk(CLAUDE, &app));
    let visit = visit(home, Vec::new(), Vec::new());
    assert_eq!(visit.everything().await, whole(1));
    let chat = visit.only_chat().await;
    let manager = &visit.rig.manager;
    let opened = manager
        .attach(&chat, Arc::new(Sink::default()))
        .await
        .expect("attach");
    let turns = manager.conversation_turns(&chat, None).await;
    assert_eq!(turns.expect("turns").turns.len(), 2);
    assert_eq!(
        visit.notices(&chat).await,
        ["Brought in from Claude Code. The steps between the messages stay in its own history."]
    );
    // Reading it starts no agent.
    assert!(lock(&visit.starts).is_empty());
    manager.detach(&opened.subscription_id);
    let deadline = tokio::time::Instant::now() + Duration::from_secs(60);
    loop {
        let hits = manager.search("marmalade".into(), false).await;
        if hits.expect("search").chats.iter().any(|hit| hit.id == chat) {
            break;
        }
        assert!(tokio::time::Instant::now() < deadline, "never found");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    visit.end().await;
}

#[tokio::test]
async fn a_choice_has_to_name_what_was_found() {
    let home = Home::new();
    let app = home.path().join("app");
    home.claude(&talk(CLAUDE, &app));
    let visit = visit(home, Vec::new(), Vec::new());
    let manager = &visit.rig.manager;
    let nothing = |folder: &str, all| ChatImportPick {
        folder: folder.into(),
        all,
        chats: Vec::new(),
    };
    // Before a look there is nothing to choose from, to ask or to take back.
    for refused in [
        manager.chat_import_bring(vec![nothing("app", true)]).await,
        manager.chat_import_ask("hermes".into()).await,
        manager.chat_import_chats("app", 0).map(drop),
        manager.chat_import_remove("nobody".into()).await.map(drop),
    ] {
        assert!(matches!(refused, Err(SessionError::Organization(_))));
    }
    let folders = visit.looked().await;
    for refused in [
        manager.chat_import_bring(Vec::new()).await,
        manager
            .chat_import_bring(vec![nothing(&folders[0].key, false)])
            .await,
        manager
            .chat_import_bring(vec![all(&folders[0]), nothing("elsewhere", true)])
            .await,
        manager.chat_import_chats("elsewhere", 0).map(drop),
        // Whoever names a program names no agent.
        manager.chat_import_ask("claude".into()).await,
        manager.chat_import_ask("../hermes".into()).await,
    ] {
        assert!(matches!(refused, Err(SessionError::Organization(_))));
    }
    // What was refused changed nothing.
    let step = manager.chat_import_status().await.step;
    assert_eq!(step, ChatImportStep::Ready { chats: 1 });
    assert!(visit.chats().await.is_empty());
    visit.end().await;
}

/// Many small sessions in one folder.
fn many(home: &Home, count: usize) {
    let app = home.path().join("app");
    for n in 0..count {
        let id = format!("p-{n}");
        home.pi(".pi", &talk(&id, &app));
    }
}

#[tokio::test]
async fn it_can_be_stopped_in_the_middle_and_gone_on_with_later() {
    let home = Home::new();
    many(&home, 40);
    let visit = visit(home, Vec::new(), Vec::new());
    let manager = &visit.rig.manager;
    let folders = visit.looked().await;
    manager
        .chat_import_bring(vec![all(&folders[0])])
        .await
        .expect("begun");
    let on = visit.step(
        |step| matches!(step, ChatImportStep::Bringing { done, total: 40, stopping: false } if *done > 2),
    );
    on.await;
    // One thing goes on at a time.
    assert!(
        manager
            .chat_import_bring(vec![all(&folders[0])])
            .await
            .is_err()
    );
    manager.chat_import_look().await.expect("nothing to do");
    manager.chat_import_stop();
    let now = manager.chat_import_status().await;
    assert!(
        matches!(
            now.step,
            ChatImportStep::Bringing { stopping: true, .. } | ChatImportStep::Done { .. }
        ),
        "{now:?}"
    );
    let result = visit.done().await;
    assert!(result.brought > 2 && result.stopped > 0, "{result:?}");
    assert_eq!(result.brought + result.stopped, 40);
    assert_eq!(result.left, []);
    // What came is whole, and the rest is offered the next time.
    assert_eq!(visit.chats().await.len(), result.brought as usize);
    let rest = visit.looked().await;
    assert_eq!(rest[0].chats, result.stopped);
    assert_eq!(
        visit.brought(vec![all(&rest[0])]).await,
        whole(result.stopped)
    );
    assert_eq!(visit.chats().await.len(), 40);
    visit.end().await;
}

#[tokio::test]
async fn nothing_comes_in_while_ghost_closes() {
    let home = Home::new();
    many(&home, 40);
    let visit = visit(home, Vec::new(), Vec::new());
    let manager = &visit.rig.manager;
    let folders = visit.looked().await;
    {
        let _closing = manager.close_gate().expect("open");
        let refused = manager.chat_import_bring(vec![all(&folders[0])]).await;
        assert!(matches!(refused, Err(SessionError::Closing)), "{refused:?}");
    }
    manager
        .chat_import_bring(vec![all(&folders[0])])
        .await
        .expect("begun");
    visit
        .step(|step| matches!(step, ChatImportStep::Bringing { done, .. } if *done > 0))
        .await;
    // It holds nothing open: closing waits for no chat that has not begun to come.
    let _closing = manager.close_gate().expect("open");
    assert!(manager.unfinished().await.is_empty());
    let result = visit.done().await;
    assert!(result.stopped > 0, "{result:?}");
    assert_eq!(result.brought + result.stopped, 40);
    assert_eq!(visit.chats().await.len(), result.brought as usize);
    drop(_closing);
    visit.end().await;
}

#[tokio::test]
async fn what_could_not_be_saved_is_said_and_offered_again() {
    let home = Home::new();
    many(&home, 5);
    let visit = visit(home, Vec::new(), Vec::new());
    let folders = visit.looked().await;
    fill_disk(&visit.rig.store);
    let result = visit.brought(vec![all(&folders[0])]).await;
    assert_eq!(
        result.left,
        [ChatImportLeft {
            reason: ChatImportReason::NotSaved,
            chats: 5 - result.brought,
        }]
    );
    assert_eq!(result.stopped, 0);
    free_disk(&visit.rig.store);
    let rest = visit.looked().await;
    assert_eq!(rest[0].chats, 5 - result.brought);
    visit.end().await;
}

#[tokio::test]
async fn a_look_can_be_stopped_and_leaves_nothing_behind() {
    let home = Home::new();
    many(&home, 3);
    // The look ends with asking whether Hermes is here, and the answer is held back.
    let gate = ghost_agents::Gate::new();
    let mut hermes = ready_agent("hermes", launch());
    hermes.detect_gate = Some(gate.clone());
    let visit = visit(home, Vec::new(), vec![hermes]);
    let manager = &visit.rig.manager;
    manager.chat_import_look().await.expect("a look");
    let looking = |step: &ChatImportStep| matches!(step, ChatImportStep::Looking { chats: 3, .. });
    visit.step(looking).await;
    assert!(manager.chat_import_found().is_err());
    manager.chat_import_stop();
    assert_eq!(
        manager.chat_import_status().await.step,
        ChatImportStep::Idle
    );
    gate.open();
    // The one that was stopped says nothing any more, and another finds all there is.
    let folders = visit.looked().await;
    assert_eq!(folders[0].chats, 3);
    visit.end().await;
}

#[tokio::test]
async fn an_agent_that_has_to_be_asked_is_asked_at_the_press_and_not_before() {
    let home = Home::new();
    let app = home.path().join("app");
    home.claude(&talk(CLAUDE, &app));
    let folders = ["hermes", "opencode"].map(|name| home.path().join(name));
    for folder in &folders {
        std::fs::create_dir(folder).expect("folder");
    }
    let said = lines(&[hermes("20260101_a", &json!({"cwd": app}))]);
    let asked = |folder: &Path, answers: &[(&str, &str)]| LaunchSpec {
        program: answering(folder, answers),
        args: vec!["acp".into()],
        ..launch()
    };
    let more = vec![
        ready_agent("hermes", asked(&folders[0], &[("sessions", &said)])),
        // It gives no answer.
        ready_agent("opencode", asked(&folders[1], &[])),
    ];
    let visit = visit(home, Vec::new(), more);
    let manager = &visit.rig.manager;
    let offered = |hermes, opencode| {
        [("hermes", hermes), ("opencode", opencode)].map(|(agent, answer)| ChatImportAsk {
            agent: agent.into(),
            answer,
        })
    };
    let ready = |step: &ChatImportStep| matches!(step, ChatImportStep::Ready { .. });
    let first = visit.looked().await;
    let (not_asked, answered) = (ChatImportAnswer::NotAsked, ChatImportAnswer::Asked);
    let found = manager.chat_import_found().expect("found");
    assert_eq!(found.ask, offered(not_asked, not_asked));
    assert_eq!((first[0].chats, calls(&folders[0]).len()), (1, 0));

    manager
        .chat_import_ask("hermes".into())
        .await
        .expect("asks");
    assert_eq!(visit.step(ready).await, ChatImportStep::Ready { chats: 2 });
    let found = manager.chat_import_found().expect("found");
    assert_eq!(found.ask, offered(answered, not_asked));
    assert_eq!(calls(&folders[0]), ["sessions export"]);
    // Whatever was found before is still there when the next one says nothing.
    manager
        .chat_import_ask("opencode".into())
        .await
        .expect("asks");
    assert_eq!(visit.step(ready).await, ChatImportStep::Ready { chats: 2 });
    let found = manager.chat_import_found().expect("found");
    assert_eq!(found.ask, offered(answered, ChatImportAnswer::Failed));
    assert_eq!(found.folders[0].agents, ["claude", "hermes"]);

    assert_eq!(visit.brought(vec![all(&found.folders[0])]).await, whole(2));
    let mut agents: Vec<String> = visit
        .chats()
        .await
        .into_iter()
        .map(|c| c.agent_id)
        .collect();
    agents.sort();
    assert_eq!(agents, ["claude", "hermes"]);
    visit.end().await;
}

#[tokio::test]
async fn a_question_that_is_taken_back_leaves_what_was_found() {
    let home = Home::new();
    let app = home.path().join("app");
    home.claude(&talk(CLAUDE, &app));
    // It never answers.
    let program = script(
        home.path(),
        "@echo off\r\n:again\r\ngoto again\r\n",
        "#!/bin/sh\nwhile :; do :; done\n",
    );
    let hermes = ready_agent(
        "hermes",
        LaunchSpec {
            program,
            ..launch()
        },
    );
    let visit = visit(home, Vec::new(), vec![hermes]);
    let manager = &visit.rig.manager;
    let folders = visit.looked().await;
    manager
        .chat_import_ask("hermes".into())
        .await
        .expect("asks");
    let asking = manager.chat_import_status().await.step;
    assert!(
        matches!(&asking, ChatImportStep::Looking { asking: Some(agent), .. } if agent == "hermes")
    );
    // It is one thing at a time here too.
    assert!(manager.chat_import_ask("opencode".into()).await.is_err());
    assert!(
        manager
            .chat_import_bring(vec![all(&folders[0])])
            .await
            .is_err()
    );
    manager.chat_import_stop();
    let back = manager.chat_import_status().await;
    assert_eq!(back.step, ChatImportStep::Ready { chats: 1 });
    // What was asked comes to its end and says nothing any more.
    tokio::time::sleep(Duration::from_millis(500)).await;
    assert_eq!(manager.chat_import_status().await, back);
    assert_eq!(visit.brought(vec![all(&folders[0])]).await, whole(1));
    visit.end().await;
}

#[tokio::test]
async fn a_store_that_cannot_be_read_ends_the_look_and_loses_no_chat() {
    let home = Home::new();
    many(&home, 3);
    let visit = visit(home, Vec::new(), Vec::new());
    let manager = &visit.rig.manager;
    let folders = visit.looked().await;
    visit
        .sql("ALTER TABLE chat_imports RENAME TO elsewhere")
        .await;
    let result = visit.brought(vec![all(&folders[0])]).await;
    let not_saved = |chats| {
        vec![ChatImportLeft {
            reason: ChatImportReason::NotSaved,
            chats,
        }]
    };
    assert_eq!((result.brought, result.left), (0, not_saved(3)));
    assert!(manager.chat_import_look().await.is_err());
    let status = manager.chat_import_status().await;
    assert_eq!((status.step, status.last), (ChatImportStep::Idle, None));
    visit
        .sql("ALTER TABLE elsewhere RENAME TO chat_imports")
        .await;
    assert_eq!(visit.everything().await, whole(3));
    visit.end().await;
}

#[tokio::test]
async fn the_last_visit_is_taken_back_but_for_what_somebody_went_on_with() {
    let home = Home::new();
    let app = home.path().join("app");
    std::fs::create_dir(&app).expect("folder");
    home.claude(&talk(CLAUDE, &app));
    home.codex(&talk(CODEX, &home.path().join("other")));
    many(&home, 3);
    let (driver, agent) = opened_driver(CLAUDE, ResumeOutcome::Resumed, "Gone on.");
    let visit = visit(home, vec![driver], Vec::new());
    let manager = &visit.rig.manager;
    assert_eq!(visit.everything().await, whole(5));
    let chats = visit.chats().await;
    let one = |agent: &str| {
        let chat = chats.iter().find(|chat| chat.agent_id == agent);
        chat.expect("a chat").id.clone()
    };
    let (gone_on, open) = (one("claude"), one("pi"));
    turn(&visit.rig, &gone_on, &agent, "go on").await;
    let opened = manager.attach(&open, Arc::new(Sink::default())).await;
    let last = manager.chat_import_status().await.last.expect("a visit");
    let kept = manager.chat_import_remove(last.id.clone()).await;
    let expected = ChatImportRemoved {
        removed: 3,
        kept: 2,
    };
    assert_eq!(kept.expect("removed"), expected);
    assert_eq!(
        manager.chat_import_status().await.step,
        ChatImportStep::Idle
    );
    let mut left: Vec<String> = visit.chats().await.into_iter().map(|c| c.id).collect();
    left.sort();
    let mut stay = vec![gone_on, open];
    stay.sort();
    assert_eq!(left, stay);
    // The project that was only there for one of them went with it.
    let projects = visit.workspace().await.projects;
    assert_eq!(projects.len(), 1);
    assert_eq!(projects[0].name, "app");
    // What was taken back is offered again.
    let folders = visit.looked().await;
    assert_eq!(folders.iter().map(|folder| folder.chats).sum::<u32>(), 3);
    manager.detach(&opened.expect("open").subscription_id);
    // The one that was only open goes the next time, and then nothing is left to take back.
    let again = manager.chat_import_remove(last.id.clone()).await;
    assert_eq!(again.expect("removed").removed, 1);
    let nothing = manager.chat_import_status().await.last;
    assert_eq!(nothing, None);
    assert!(manager.chat_import_remove(last.id).await.is_err());
    visit.end().await;
}

#[tokio::test]
async fn automatic_archiving_leaves_them_until_they_have_been_here_as_long() {
    let home = Home::new();
    many(&home, 2);
    let visit = visit(home, Vec::new(), Vec::new());
    assert_eq!(visit.everything().await, whole(2));
    let archive = || {
        let preferences = || Some(GeneralPreferences::default());
        visit.rig.manager.maintain_chats(preferences, Box::new(()))
    };
    assert_eq!(archive().await.expect("a pass"), 0);
    // Half a year later they are as old as any chat nobody opened.
    visit
        .sql("UPDATE chat_imports SET brought_at = brought_at - 15552000000")
        .await;
    assert_eq!(archive().await.expect("a pass"), 2);
    visit.end().await;
}

#[tokio::test]
async fn one_that_was_deleted_is_not_offered_again() {
    let home = Home::new();
    many(&home, 1);
    let visit = visit(home, Vec::new(), Vec::new());
    let manager = &visit.rig.manager;
    assert_eq!(visit.everything().await, whole(1));
    let chat = visit.only_chat().await;
    let archived = manager.chat_archive(&chat, true).await.expect("archived");
    manager
        .delete_archived_chat(chat, archived.chat.updated_at, Box::new(()))
        .await
        .expect("deleted");
    assert!(visit.chats().await.is_empty());
    assert!(visit.looked().await.is_empty());
    assert_eq!(manager.chat_import_found().expect("found").known, 1);
    visit.end().await;
}

#[tokio::test]
async fn going_on_takes_up_the_session_it_came_from() {
    let home = Home::new();
    let app = home.path().join("app");
    std::fs::create_dir(&app).expect("folder");
    home.claude(&talk(CLAUDE, &app));
    let (first, agent) = opened_driver(CLAUDE, ResumeOutcome::Resumed, "Gone on.");
    let (second, again) = opened_driver(CLAUDE, ResumeOutcome::Resumed, "And again.");
    let visit = visit(home, vec![first, second], Vec::new());
    assert_eq!(visit.everything().await, whole(1));
    let chat = visit.only_chat().await;
    turn(&visit.rig, &chat, &agent, "go on").await;
    assert_eq!(sent(&agent), ["go on"]);
    stop(&visit.rig, &chat).await;
    turn(&visit.rig, &chat, &again, "and now").await;
    assert_eq!(sent(&again), ["and now"]);
    let session = || Some(CLAUDE.to_owned());
    assert_eq!(visit.started(), [session(), session()]);
    // The first time the agent has to say when it cannot; from then on it is the chat's own.
    let told = |start: usize| lock(&visit.starts)[start].2.caller_tells;
    assert_eq!((told(0), told(1)), (true, false));
    assert_eq!(visit.notices(&chat).await.len(), 1);
    let mut said: Vec<String> = Vec::new();
    for (index, words) in SAID.iter().enumerate() {
        let who = if index % 2 == 0 { "you" } else { "agent" };
        said.push(format!("{who}: {words}"));
    }
    said.extend(
        [
            "you: go on",
            "agent: Gone on.",
            "you: and now",
            "agent: And again.",
        ]
        .map(str::to_owned),
    );
    assert_eq!(conversation(&visit.rig, &chat).await, said);
    visit.end().await;
}

/// Goes on with a chat whose session its agent cannot take up; `gone` when its file was deleted.
/// Gives the sessions it asked for.
async fn handed_over(
    drivers: Vec<ScriptedDriver>,
    agent: &ScriptHandle,
    gone: bool,
) -> Vec<Option<String>> {
    let home = Home::new();
    let app = home.path().join("app");
    std::fs::create_dir(&app).expect("folder");
    let file = home.claude(&talk(CLAUDE, &app));
    let visit = visit(home, drivers, Vec::new());
    assert_eq!(visit.everything().await, whole(1));
    if gone {
        std::fs::remove_file(file).expect("gone");
    }
    let chat = visit.only_chat().await;
    turn(&visit.rig, &chat, agent, "go on").await;
    let sent = sent(agent);
    assert_eq!((sent.len(), sent[1].as_str()), (2, "go on"));
    for words in SAID {
        assert!(sent[0].contains(words), "{words}");
    }
    let notices = visit.notices(&chat).await;
    assert_eq!(notices.len(), 2, "{notices:?}");
    assert!(
        notices[1].contains("can't go on in the session this chat came from"),
        "{notices:?}"
    );
    // Only that one message carries it.
    let pending = visit.rig.manager.conversation_pending(&chat).await;
    assert_eq!(pending.expect("pending"), None);
    let started = visit.started();
    visit.end().await;
    started
}

#[tokio::test]
async fn where_that_session_cannot_go_on_the_conversation_goes_along_once() {
    let session = Some(CLAUDE.to_owned());
    // Its file is gone: the agent is not even asked.
    let (driver, agent) = turn_driver("another", "Done.");
    assert_eq!(handed_over(vec![driver], &agent, true).await, [None]);
    // The agent opened another one.
    let fresh = ResumeOutcome::Fresh {
        reason: "no such session".into(),
    };
    let (driver, agent) = opened_driver("another", fresh, "Done.");
    assert_eq!(
        handed_over(vec![driver], &agent, false).await,
        std::slice::from_ref(&session)
    );
    // It would not start with it.
    let (refuses, _) = failing(ErrorKind::AgentError);
    let (driver, agent) = turn_driver("another", "Done.");
    assert_eq!(
        handed_over(vec![refuses, driver], &agent, false).await,
        [session, None]
    );
}

fn failing(kind: ErrorKind) -> (ScriptedDriver, ScriptHandle) {
    ScriptedDriver::new(vec![Step::Exit(DriverExit::StartFailed(DriverError {
        kind,
        message: "It did not start.".into(),
        detail: None,
    }))])
}

#[tokio::test]
async fn a_start_that_fails_for_another_reason_keeps_the_session() {
    let home = Home::new();
    let app = home.path().join("app");
    std::fs::create_dir(&app).expect("folder");
    home.claude(&talk(CLAUDE, &app));
    let (signed_out, _) = failing(ErrorKind::AuthRequired);
    let (driver, agent) = opened_driver(CLAUDE, ResumeOutcome::Resumed, "Gone on.");
    let visit = visit(home, vec![signed_out, driver], Vec::new());
    assert_eq!(visit.everything().await, whole(1));
    let chat = visit.only_chat().await;
    let _ = visit.rig.manager.start(&chat, false).await;
    status(&visit.rig, &chat, SessionStatus::AuthRequired).await;
    assert_eq!(visit.notices(&chat).await.len(), 1);
    turn(&visit.rig, &chat, &agent, "go on").await;
    assert_eq!(sent(&agent), ["go on"]);
    let session = || Some(CLAUDE.to_owned());
    assert_eq!(visit.started(), [session(), session()]);
    visit.end().await;
}

/// Codex packs its older threads, and unpacks one it goes on with.
#[tokio::test]
async fn its_agents_terminal_takes_it_up_and_only_what_it_adds_comes_back() {
    for packed in [false, true] {
        let home = Home::new();
        let app = home.path().join("app");
        std::fs::create_dir(&app).expect("folder");
        let file = home.codex(&talk(CODEX, &app));
        let mut text = std::fs::read_to_string(&file).expect("read");
        let packed = packed.then(|| pack(&file));
        let visit = visit(home, Vec::new(), Vec::new());
        assert_eq!(visit.everything().await, whole(1));
        let chat = visit.only_chat().await;
        let opened = visit.rig.manager.open_terminal(&chat).await.expect("opens");
        assert!(
            argv(&opened).contains(&CODEX.to_owned()),
            "{:?}",
            argv(&opened)
        );
        let now = crate::time::now_millis();
        text.push_str(&lines(&[
            codex_said(true, "one more thing", now),
            codex_said(false, "Done too.", now + MINUTE),
        ]));
        std::fs::write(&file, text).expect("written");
        if let Some(packed) = packed {
            std::fs::remove_file(packed).expect("unpacked");
        }
        visit.rig.manager.terminal_ended(&chat, opened.generation);
        let again = reopened(&visit.rig, &chat).await;
        assert!(argv(&again).contains(&CODEX.to_owned()));
        let said = conversation(&visit.rig, &chat).await;
        assert_eq!(said.len(), 6, "{said:?}");
        assert_eq!(said[4..], ["you: one more thing", "agent: Done too."]);
        visit.rig.manager.terminal_ended(&chat, again.generation);
        visit.end().await;
    }
}
