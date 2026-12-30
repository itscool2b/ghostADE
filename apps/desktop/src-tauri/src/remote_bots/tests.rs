//! Linked bots through the app's own parts: its backend, a real store, the demo agent, and the
//! door on this computer, asked as an assistant's helper asks it (`bot_helper.rs`). Only the
//! window and the relay are missing.

use std::sync::atomic::{AtomicUsize, Ordering};

use ghost_core::{paths::DataRoot, session::SessionManager};
use ghost_protocol::{
    Autonomy, GhostEvent, PromptSender, SessionStatus,
    session::{ChatSummary, HistoryItem},
    workspace::{ProjectChatCreate, ProjectCreate, ProjectInput, ProjectSummary},
};
use ghost_remote::{
    Backend, BoxFuture, Service,
    bot::{
        Answer, Rights,
        preview::{Act as Asking, Preview},
    },
    registry::BotRights,
};
use serde_json::{Value, json};
use tokio::time::Duration;

use super::*;
use crate::{
    boot, glass::GlassEffect, launch::LaunchOptions, os::OsInfo, profile_commands, sessions,
    state::AppState,
};

/// Nothing outside is reached, and the demo agent really runs: it lives in this process.
fn outside(
    registry: &Arc<ghost_process::LeftoverRegistry>,
    redactor: &Arc<ghost_process::Redactor>,
    data_dir: &std::path::Path,
    rt: &tokio::runtime::Handle,
) -> sessions::Outside {
    sessions::Outside {
        drivers: ghost_drivers::factory::StandardDriverFactory::new(),
        ..sessions::testing::outside(registry, redactor, data_dir, rt)
    }
}

/// Ghost, open on a folder of its own.
struct Rig {
    temp: tempfile::TempDir,
    state: Arc<AppState>,
    service: Service,
}

/// What a bot has: its address, and the id it goes by here.
struct Link {
    id: String,
    address: String,
}

impl Rig {
    async fn new() -> Self {
        Self::on(tempfile::tempdir().expect("a folder")).await
    }

    async fn on(temp: tempfile::TempDir) -> Self {
        let root = DataRoot::at(temp.path().join("data"));
        let mut booted = boot::boot(Ok(root.clone()));
        // The run before lets the workspace go a moment after it ended.
        for _ in 0..500 {
            if booted.fatal.is_none() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
            booted = boot::boot(Ok(root.clone()));
        }
        assert_eq!(booted.fatal, None);
        let rt = tokio::runtime::Handle::current();
        let chats = sessions::start_chats(&mut booted, "0.1.0", &rt, outside);
        let state = Arc::new(AppState::new(
            booted,
            chats,
            &OsInfo {
                os: "windows",
                version: None,
                display: "test".into(),
            },
            GlassEffect::None,
            LaunchOptions::from_lookup(|_| None),
            "0.1.0".into(),
        ));
        let config = ghost_remote::Config {
            path: root.root().join("remote.json"),
            // Nobody is there: what a bot asks comes through the door.
            relay: "ws://127.0.0.1:9".into(),
            site: "https://ghost.test".into(),
            host_name: "Studio".into(),
            profile: state.profile().expect("a workspace").id,
            backend: Arc::new(crate::remote::AppBackend::alone(state.clone())),
            changed: Arc::new(|| {}),
            deliver: Arc::new(|_| Box::pin(async { ghost_remote::Sent::delivered() })),
        };
        let service = Service::start(config, &rt).expect("the service");
        service.set_enabled(true).expect("on");
        let rig = Self {
            temp,
            state,
            service,
        };
        until("the door opens", async || rig.door().exists()).await;
        rig
    }

    /// Ghost quits and is opened again.
    async fn again(self) -> Self {
        self.service.shutdown();
        until("the door closes", async || !self.door().exists()).await;
        self.close().await;
        let Self { temp, .. } = self;
        Self::on(temp).await
    }

    async fn close(&self) {
        profile_commands::discard(&self.state.chats().expect("chats")).await;
    }

    fn door(&self) -> std::path::PathBuf {
        self.temp.path().join("data").join("door.json")
    }

    fn chats(&self) -> SessionManager {
        self.state.chats().expect("chats").manager.clone()
    }

    async fn project(&self, name: &str) -> ProjectSummary {
        let folder = self.temp.path().join(name);
        std::fs::create_dir_all(&folder).expect("a folder");
        self.chats()
            .project_create(ProjectCreate {
                project: ProjectInput {
                    name: name.into(),
                    color: None,
                    default_agent: Some("mock".into()),
                    default_model: None,
                },
                folder: folder.display().to_string(),
            })
            .await
            .expect("a project")
    }

    /// A chat whose agent is ready.
    async fn chat(&self, project: &ProjectSummary) -> String {
        let made = self
            .chats()
            .chat_project_create(ProjectChatCreate {
                agent_id: "mock".into(),
                folder_id: project.folders[0].id.clone(),
                allow_busy_folder: true,
            })
            .await
            .expect("a chat");
        self.is(&made.chat.id, SessionStatus::Ready).await;
        made.chat.id
    }

    fn link(&self, name: &str, rights: Rights) -> Link {
        let made = self.service.create_bot(name, rights).expect("a link");
        Link {
            id: made.id,
            address: made.url,
        }
    }

    fn set(&self, link: &Link, rights: Rights, projects: Option<&str>, day_limit: Option<u32>) {
        let set = BotRights {
            rights,
            projects: projects.map(|id| vec![id.to_owned()]),
            day_limit,
            brief_hour: None,
            ask_assistant: false,
        };
        assert!(self.service.set_bot_rights(&link.id, set).expect("saved"));
    }

    /// One call of the bot's: whether it was refused, and what it was told.
    async fn call(&self, link: &Link, tool: &str, args: Value) -> (bool, String) {
        let (door, tool) = (self.door(), tool.to_owned());
        let request = json!({ "link": link.address, "op": "call", "tool": tool, "args": args });
        let answer = tokio::task::spawn_blocking(move || {
            ghost_door::Door::of(door.parent().expect("data folder"))
                .and_then(|door| door.ask(&request, LONG))
        })
        .await
        .expect("asked")
        .expect("answered");
        (
            answer["error"].as_bool().expect("error"),
            answer["text"].as_str().expect("text").to_owned(),
        )
    }

    /// A call that has to work.
    async fn done(&self, link: &Link, tool: &str, args: Value) -> String {
        let (refused, said) = self.call(link, tool, args).await;
        assert!(!refused, "{tool}: {said}");
        said
    }

    /// A call that has to be refused.
    async fn refused(&self, link: &Link, tool: &str, args: Value) -> String {
        let (refused, said) = self.call(link, tool, args).await;
        assert!(refused, "{tool} went through: {said}");
        said
    }

    async fn row(&self, chat: &str) -> ChatSummary {
        let chats = self.chats().chats().await.expect("the chats");
        chats
            .into_iter()
            .find(|row| row.id == chat)
            .expect("the chat is listed")
    }

    async fn is(&self, chat: &str, status: SessionStatus) {
        until("the chat's status", async || {
            self.row(chat).await.status == status
        })
        .await;
    }

    async fn history(&self, chat: &str) -> Vec<HistoryItem> {
        let page = self.chats().history(chat, u32::MAX, None).await;
        page.expect("the history").items
    }

    /// Every prompt of the chat, and the bot that sent it.
    async fn prompts(&self, chat: &str) -> Vec<(String, Option<PromptSender>)> {
        let mut prompts: Vec<(String, Option<PromptSender>)> = Vec::new();
        for item in self.history(chat).await {
            match item.event {
                GhostEvent::TurnStarted { sender, .. } => prompts.push((String::new(), sender)),
                GhostEvent::UserMessageDelta { text, .. } => {
                    if let Some(last) = prompts.last_mut() {
                        last.0.push_str(&text);
                    }
                }
                _ => {}
            }
        }
        prompts
    }

    async fn log(&self, link: &Link) -> Vec<(String, Option<String>, bool)> {
        let log = self.service.bot_log(&link.id, None).await.expect("the log");
        log.acts
            .into_iter()
            .map(|act| (act.what, act.chat, act.ok))
            .collect()
    }
}

/// How long a busy computer may take for anything.
const LONG: Duration = Duration::from_secs(60);

/// Waits until `holds`.
async fn until(what: &str, holds: impl AsyncFn() -> bool) {
    for _ in 0..LONG.as_millis() / 20 {
        if holds().await {
            return;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    panic!("it did not come to this: {what}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_message_and_the_log_say_which_bot_it_was() {
    let rig = Rig::new().await;
    let project = rig.project("app").await;
    let chat = rig.chat(&project).await;
    let link = rig.link("Grok Bot", Rights::CHATS);
    let send = json!({ "chat": chat, "text": "/echo from the bot", "wait": 60, "once": "a-1" });
    let said = rig.done(&link, "send", send.clone()).await;
    assert!(said.contains("from the bot"), "{said}");
    rig.chats()
        .send(&chat, "/echo by hand".into())
        .await
        .expect("sent");
    until("both were answered", async || {
        rig.prompts(&chat).await.len() == 2 && rig.row(&chat).await.status == SessionStatus::Ready
    })
    .await;
    let bot = PromptSender {
        id: link.id.clone(),
        name: "Grok Bot".into(),
        kind: String::new(),
    };
    let prompts = [
        ("/echo from the bot".to_owned(), Some(bot)),
        ("/echo by hand".to_owned(), None),
    ];
    assert_eq!(rig.prompts(&chat).await, prompts);
    let line = ("Sent a message".to_owned(), Some(chat.clone()), true);
    assert_eq!(rig.log(&link).await.as_slice(), std::slice::from_ref(&line));

    // Over a restart both stay, and so does the number: asked again, it is told the same, and
    // nothing is sent a second time.
    let rig = rig.again().await;
    assert_eq!(rig.prompts(&chat).await, prompts);
    assert_eq!(rig.log(&link).await, [line]);
    assert_eq!(rig.done(&link, "send", send).await, said);
    assert_eq!(rig.prompts(&chat).await.len(), 2);

    // The log goes with the link. What it said in the chat stays, and who said it.
    rig.service.remove_bot(&link.id).expect("removed");
    assert!(rig.service.bot_log(&link.id, None).await.is_err());
    let books = books(&rig.chats());
    until("its books are gone", async || {
        books
            .acts(&link.id, None)
            .await
            .expect("read")
            .acts
            .is_empty()
    })
    .await;
    assert_eq!(rig.prompts(&chat).await, prompts);
    rig.close().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn stopping_every_bot_ends_what_they_run_and_nothing_else() {
    let rig = Rig::new().await;
    let project = rig.project("app").await;
    let (bots, own) = (rig.chat(&project).await, rig.chat(&project).await);
    let link = rig.link("Grok Bot", Rights::CHATS);
    assert_eq!(rig.service.bots_working().await.expect("counted"), 0);
    rig.done(
        &link,
        "send",
        json!({ "chat": bots, "text": "/hang", "wait": 0 }),
    )
    .await;
    rig.chats().send(&own, "/hang".into()).await.expect("sent");
    rig.is(&bots, SessionStatus::Running).await;
    rig.is(&own, SessionStatus::Running).await;
    // Waits behind the person's own turn.
    rig.done(
        &link,
        "send",
        json!({ "chat": own, "text": "/echo later", "wait": 0 }),
    )
    .await;
    assert_eq!(rig.service.bots_working().await.expect("counted"), 2);

    assert!(rig.service.pause_bots(None, true).expect("saved"));
    assert_eq!(rig.service.stop_bots().await.expect("stopped"), 2);
    rig.is(&bots, SessionStatus::Ready).await;
    assert_eq!(rig.row(&own).await.status, SessionStatus::Running);
    assert_eq!(rig.service.bots_working().await.expect("counted"), 0);
    let said = rig
        .refused(&link, "send", json!({ "chat": bots, "text": "/echo no" }))
        .await;
    assert!(said.contains("paused by the person"), "{said}");

    assert!(rig.service.pause_bots(None, false).expect("saved"));
    let said = json!({ "chat": bots, "text": "/echo again", "wait": 60 });
    assert!(rig.done(&link, "send", said).await.contains("again"));
    // The person's turn ends when they say so, and the message that was taken off its line never
    // comes.
    rig.chats().interrupt(&own).await.expect("stopped");
    rig.is(&own, SessionStatus::Ready).await;
    assert_eq!(rig.prompts(&own).await.len(), 1);
    rig.close().await;
}

/// The day is the computer's own, and what a bot starts is counted in it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_bot_starts_as_much_in_a_day_as_it_may() {
    let rig = Rig::new().await;
    let project = rig.project("app").await;
    let chat = rig.chat(&project).await;
    let link = rig.link("Grok Bot", Rights::CHATS);
    rig.set(&link, Rights::CHATS, None, Some(1));
    let send = |text: &str| json!({ "chat": chat, "text": text, "wait": 60 });
    rig.done(&link, "send", send("/echo one")).await;
    let said = rig.refused(&link, "send", send("/echo two")).await;
    assert!(said.contains("at midnight"), "{said}");
    assert_eq!(rig.service.status().bots[0].started_today, 1);
    // It counts from the person's side at once, and what only reads was never counted.
    rig.done(&link, "read", json!({ "chat": chat })).await;
    rig.set(&link, Rights::CHATS, None, Some(2));
    rig.done(&link, "send", send("/echo two")).await;
    assert_eq!(rig.prompts(&chat).await.len(), 2);
    rig.close().await;
}

/// What a bot does not see is not there for it, and what it may no longer do its chats do not do
/// for it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn narrower_rights_hold_for_what_it_reads_and_for_what_it_started() {
    let rig = Rig::new().await;
    let (app, tax) = (rig.project("app").await, rig.project("tax").await);
    let hidden = rig.chat(&tax).await;
    let full = Rights {
        full: true,
        approve: true,
        full_access: true,
        ..Rights::CHATS
    };
    let link = rig.link("Grok Bot", full);
    let start = json!({
        "folder": app.folders[0].id, "agent": "mock", "text": "/echo free",
        "access": "full_auto", "wait": 60,
    });
    rig.done(&link, "send", start).await;
    let made = {
        let chats = rig.chats().chats().await.expect("the chats");
        let made = chats.into_iter().find(|chat| chat.id != hidden);
        made.expect("the chat it started").id
    };
    let asks = async || {
        let lists = rig.chats().lists(&made).await.expect("its settings");
        lists.autonomy.requested
    };
    assert_eq!(asks().await, Autonomy::FullAuto);

    rig.set(&link, Rights::CHATS, Some(&app.id), None);
    rig.service.look_after_bots().await;
    until("the chat asks again", async || {
        asks().await == Autonomy::Ask
    })
    .await;
    let listed = rig.done(&link, "chats", json!({})).await;
    assert!(
        listed.contains(&made) && !listed.contains(&hidden),
        "{listed}"
    );
    let projects = rig.done(&link, "projects", json!({})).await;
    assert!(
        projects.contains("app") && !projects.contains("tax"),
        "{projects}"
    );
    let said = rig.refused(&link, "read", json!({ "chat": hidden })).await;
    let nothing = rig
        .refused(&link, "read", json!({ "chat": "no-such-chat" }))
        .await;
    assert_eq!(
        said.replace(&hidden, "it"),
        nothing.replace("no-such-chat", "it")
    );
    rig.close().await;
}

/// What leaves the computer here: nothing. It counts how often it was done.
#[derive(Default)]
struct Pushing(AtomicUsize);

impl Asking for Pushing {
    fn tool(&self) -> &'static str {
        "send"
    }
    fn asked(&self) -> &'static str {
        "Asked to push"
    }
    fn did(&self) -> &'static str {
        "Pushed"
    }
    fn preview<'a>(
        &'a self,
        _app: &'a Arc<dyn Backend>,
    ) -> BoxFuture<'a, Result<Preview, BackendError>> {
        Box::pin(async {
            Ok(Preview {
                wants: "push 1 commit".into(),
                branch: Some("ghost/login".into()),
                commits: vec!["a1b2c3 Fix the login".into()],
                ..Preview::default()
            })
        })
    }
    fn run<'a>(
        &'a self,
        _app: &'a Arc<dyn Backend>,
        _seen: &'a Preview,
    ) -> BoxFuture<'a, Result<String, BackendError>> {
        self.0.fetch_add(1, Ordering::Relaxed);
        Box::pin(async { Ok("It is pushed to origin/ghost/login.".into()) })
    }
}

impl Rig {
    /// Asks the person whether `link` may push, and answers with the request in the chat.
    async fn asks(&self, link: &Link, chat: &str, act: &Arc<Pushing>) -> (Answer, String) {
        let answer = self.service.ask_first(&link.id, chat, act.clone()).await;
        assert!(!answer.error, "{}", answer.text);
        let open = self.open(chat).await;
        assert_eq!(open.len(), 1);
        (answer, open[0].clone())
    }

    /// The requests that wait in the chat.
    async fn open(&self, chat: &str) -> Vec<String> {
        let mut open = Vec::new();
        for item in self.history(chat).await {
            match item.event {
                GhostEvent::PermissionRequested(request) => open.push(request.request_id),
                GhostEvent::PermissionResolved { request_id, .. } => {
                    open.retain(|id| id != &request_id);
                }
                _ => {}
            }
        }
        open
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_push_waits_for_the_person_in_the_chat() {
    let rig = Rig::new().await;
    let project = rig.project("app").await;
    let chat = rig.chat(&project).await;
    let approves = Rights {
        approve: true,
        ..Rights::CHATS
    };
    let link = rig.link("Grok Bot", approves);
    let act = Arc::new(Pushing::default());
    let pushed = |times: usize| act.0.load(Ordering::Relaxed) == times;

    let app = rig.service.reach(&link.id);
    assert!(!app.only_bots_ask(&chat));
    let (said, request) = rig.asks(&link, &chat, &act).await;
    assert!(
        said.text.contains("Waiting for the person"),
        "{}",
        said.text
    );
    assert!(request.starts_with(ghost_protocol::BOT_REQUEST));
    assert!(rig.row(&chat).await.needs_attention);
    // The agent asks nothing, so nobody who waits for it waits for this.
    assert!(app.only_bots_ask(&chat));
    // Not even a bot that may approve answers it.
    let yes = json!({ "chat": chat, "request": request, "option": "allow" });
    rig.refused(&link, "answer", yes).await;
    assert!(pushed(0));
    let by_hand = |option: &str| {
        let (chats, chat, request) = (rig.chats(), chat.clone(), request.clone());
        let option = option.to_owned();
        async move {
            chats
                .respond_permission(&chat, &request, Some(option))
                .await
        }
    };
    by_hand("ghost-bot-allow").await.expect("answered");
    until("it was done", async || pushed(1)).await;
    until("the chat says so", async || {
        rig.history(&chat).await.iter().any(|item| {
            matches!(&item.event, GhostEvent::Notice { message, .. }
                if message.contains("It is pushed to origin/ghost/login."))
        })
    })
    .await;
    assert_eq!(rig.open(&chat).await, Vec::<String>::new());
    assert!(!app.only_bots_ask(&chat));
    // An answer that comes twice does it once.
    assert!(by_hand("ghost-bot-allow").await.is_err());
    assert!(pushed(1));
    let line = |what: &str| (what.to_owned(), Some(chat.clone()), true);
    until("the log says so", async || {
        rig.log(&link).await.first() == Some(&line("Pushed"))
    })
    .await;
    rig.close().await;
}

/// A request may wait for days. It keeps nobody from opening another workspace, and is closed in
/// the chat it stood in.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_request_that_waits_holds_up_no_other_workspace() {
    let rig = Rig::new().await;
    let project = rig.project("app").await;
    let chat = rig.chat(&project).await;
    let link = rig.link("Grok Bot", Rights::CHATS);
    let act = Arc::new(Pushing::default());
    rig.asks(&link, &chat, &act).await;

    let profiles = ghost_core::profile::Profiles::new(DataRoot::at(rig.temp.path().join("data")));
    let first = profiles.open_active().expect("the workspace");
    let other = profiles.create("Another").expect("another workspace");
    let open = async |profile: ghost_core::profile::Profile| {
        let id = profile.meta.id.clone();
        profile_commands::activate(&rig.state, profile, outside)
            .await
            .expect("it opens");
        rig.service.profile_changed(&id);
    };
    open(other).await;
    // The link is another workspace's: it is nobody here, and its log is not shown.
    let said = rig.refused(&link, "chats", json!({})).await;
    assert!(!said.contains("paused"), "{said}");
    assert!(rig.service.status().bots.is_empty());
    assert!(rig.service.bot_log(&link.id, None).await.is_err());

    open(first).await;
    assert_eq!(rig.open(&chat).await, Vec::<String>::new());
    assert_eq!(act.0.load(Ordering::Relaxed), 0);
    // The bot is told that nothing came of it.
    let said = rig.done(&link, "inbox", json!({})).await;
    assert!(said.contains("push 1 commit"), "{said}");
    rig.close().await;
}
