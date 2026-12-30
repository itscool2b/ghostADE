//! A program that speaks the protocol, against an app that does what each test says. Everything the
//! program hears is read by the protocol's own schema as well, and nothing may be lost in it.

use std::collections::{HashMap, HashSet, VecDeque};

use agent_client_protocol_schema::v1 as acp;
use ghost_protocol::{
    ErrorKind, EventBatch, GhostEvent, HoldCause, PermissionDecision, PermissionOption,
    PermissionOptionKind, PermissionRequest, PromptOrigin, PromptSender, PromptState, QueueWait,
    ResolvedBy, SessionInfo, SessionStatus, StopReason, ToolCall, ToolKind, ToolStatus, UiAnswer,
    UiPrompt, UiRequest,
    session::{ChatAttach, ChatStatusUpdate, HistoryItem, HistoryPage, PromptAck},
};
use tokio::io::{
    AsyncBufReadExt, AsyncWriteExt, BufReader, DuplexStream, Lines as TokioLines, ReadHalf,
    WriteHalf,
};

mod rights;

use super::*;
use crate::{
    backend::{BoxFuture, ChatOptions, Choice, Frames, Statuses},
    bot::{
        Needs, Rights,
        fence::{Gate, Stands},
        within::Within,
    },
    wire::RemoteAgent,
};

// ---- The app ---------------------------------------------------------------------------------

#[derive(Default)]
struct App(Mutex<Kept>);

#[derive(Default)]
struct Kept {
    projects: Vec<Value>,
    chats: Vec<Value>,
    events: HashMap<String, Vec<GhostEvent>>,
    info: HashMap<String, SessionInfo>,
    frames: HashMap<String, (String, Frames)>,
    statuses: HashMap<String, Statuses>,
    options: Option<ChatOptions>,
    /// The access of the chats that have another than `options` says.
    access: HashMap<String, String>,
    /// What reached the app, in order.
    calls: Vec<String>,
    /// What it refuses, by the first word of the call.
    refuses: HashMap<&'static str, BackendError>,
    hidden: HashSet<String>,
    /// Messages wait in the chat's queue instead of going at once.
    queues: bool,
    counted: usize,
}

fn folder(rest: &str) -> String {
    let root = if cfg!(windows) { "C:\\work" } else { "/work" };
    format!("{root}{rest}").replace('/', std::path::MAIN_SEPARATOR_STR)
}

impl App {
    fn kept(&self) -> MutexGuard<'_, Kept> {
        lock(&self.0)
    }

    fn with(projects: &[(&str, &str)], chats: &[(&str, &str)]) -> Arc<Self> {
        let app = Self::default();
        for (id, path) in projects {
            app.kept().projects.push(json!({
                "id": id, "name": id.to_uppercase(), "color": null, "default_agent": null,
                "default_model": null, "created_at": 1, "updated_at": 2,
                "folders": [{
                    "id": format!("f-{id}"), "project_id": id, "display_name": id, "path": path,
                    "folder_state": "ok", "unavailable_reason": null, "kind": "git",
                    "git_remote_url": null, "git_default_branch": "main",
                }],
            }));
        }
        for (id, path) in chats {
            app.add(id, path);
        }
        Arc::new(app)
    }

    fn add(&self, id: &str, path: &str) {
        self.add_to("web", id, path);
    }

    fn add_to(&self, project: &str, id: &str, path: &str) {
        let mut kept = self.kept();
        let at = kept.chats.len() as i64 * 86_400_000;
        kept.chats.push(json!({
            "chat": {
                "id": id, "title": format!("Chat {id}"), "agent_id": "mock", "agent_name": "Mock",
                "folder": path, "folder_state": "ok", "status": "ready",
                "needs_attention": false, "created_at": 1, "updated_at": at,
            },
            "project_id": project, "folder_id": format!("f-{project}"), "archived": false,
            "pinned": false, "marks": {},
        }));
    }

    fn did(&self, call: impl Into<String>) -> Result<(), BackendError> {
        let call = call.into();
        let mut kept = self.kept();
        let word = call.split(' ').next().unwrap_or_default().to_owned();
        kept.calls.push(call);
        match kept.refuses.get(word.as_str()) {
            Some(error) => Err(error.clone()),
            None => Ok(()),
        }
    }

    /// What reached the app since this was last asked.
    fn calls(&self) -> Vec<String> {
        std::mem::take(&mut self.kept().calls)
    }

    fn sees(&self, chat: &str) -> Result<(), BackendError> {
        let kept = self.kept();
        let there = kept.chats.iter().any(|entry| entry["chat"]["id"] == chat);
        if there && !kept.hidden.contains(chat) {
            Ok(())
        } else {
            Err(BackendError::new(
                "not_found",
                "There is no chat with that id.",
            ))
        }
    }

    /// Something happens in `chat`: whoever follows it is told.
    fn happens(&self, chat: &str, event: GhostEvent) {
        let batch = {
            let mut kept = self.kept();
            let events = kept.events.entry(chat.to_owned()).or_default();
            events.push(event.clone());
            EventBatch {
                chat_id: chat.to_owned(),
                seq_start: events.len() as u32 - 1,
                events: vec![event],
            }
        };
        let mut frames = std::mem::take(&mut self.kept().frames);
        frames.retain(|_, (of, frames)| of != chat || frames(&batch));
        self.kept().frames.extend(frames);
    }

    fn all(&self, chat: &str, events: impl IntoIterator<Item = GhostEvent>) {
        for event in events {
            self.happens(chat, event);
        }
    }

    fn stands(&self, chat: &str, change: impl FnOnce(&mut SessionInfo)) {
        let info = {
            let mut kept = self.kept();
            let info = kept.info.entry(chat.to_owned()).or_default();
            change(info);
            info.clone()
        };
        self.happens(chat, GhostEvent::SessionUpdated(info));
    }

    /// The turn `turn` of prompt `prompt` begins.
    fn begins(&self, chat: &str, turn: &str, prompt: &str, text: &str) {
        self.all(
            chat,
            [
                prompt_is(prompt, PromptState::Sending, None),
                started(turn, prompt, None),
                user(&format!("{turn}.u"), text),
                prompt_is(prompt, PromptState::Started, None),
            ],
        );
    }

    /// Fifty at a time, as pages of a chat's history are not all of it.
    fn page(&self, chat: &str, before: u32) -> HistoryPage {
        let kept = self.kept();
        let events = kept.events.get(chat).map(Vec::as_slice).unwrap_or_default();
        let end = (before as usize).min(events.len());
        let start = end.saturating_sub(50);
        HistoryPage {
            chat_id: chat.into(),
            items: (start..end)
                .filter(|at| events[*at].is_stored(true))
                .map(|at| HistoryItem {
                    seq: at as u32,
                    turn_id: None,
                    at: 0,
                    event: events[at].clone(),
                })
                .collect(),
            has_more: start > 0,
            before_seq: Some(start as u32),
            cut_turn_id: None,
            unsaved_from: None,
            skipped: 0,
            turn_agents: vec![],
        }
    }

    fn followed(&self) -> Vec<String> {
        let kept = self.kept();
        let mut chats: Vec<String> = kept.frames.values().map(|(chat, _)| chat.clone()).collect();
        chats.sort();
        chats
    }
}

impl Backend for App {
    fn bound(self: Arc<Self>, _profile: &str) -> Arc<dyn Backend> {
        self
    }

    fn overview(&self) -> BoxFuture<'_, Result<Overview, BackendError>> {
        Box::pin(async move {
            let kept = self.kept();
            let read = |values: &[Value]| values.to_vec();
            Ok(Overview {
                host_name: "test".into(),
                projects: serde_json::from_value(json!(read(&kept.projects))).expect("projects"),
                chats: serde_json::from_value(json!(
                    kept.chats
                        .iter()
                        .filter(|chat| {
                            !kept
                                .hidden
                                .contains(chat["chat"]["id"].as_str().expect("an id"))
                        })
                        .collect::<Vec<_>>()
                ))
                .expect("chats"),
                agents: vec![RemoteAgent {
                    id: "mock".into(),
                    name: "Mock".into(),
                    available: true,
                }],
                default_agent: Some("mock".into()),
            })
        })
    }

    fn watch(&self, owner: &str, statuses: Statuses) -> Result<(), BackendError> {
        self.kept().statuses.insert(owner.into(), statuses);
        Ok(())
    }

    fn attach<'a>(
        &'a self,
        chat_id: &'a str,
        owner: &'a str,
        frames: Frames,
    ) -> BoxFuture<'a, Result<ChatAttach, BackendError>> {
        Box::pin(async move {
            self.sees(chat_id)?;
            self.did(format!("attach {chat_id}"))?;
            let history = self.page(chat_id, u32::MAX);
            let mut kept = self.kept();
            kept.frames.insert(owner.into(), (chat_id.into(), frames));
            let chat = (kept.chats.iter())
                .find(|entry| entry["chat"]["id"] == chat_id)
                .expect("a chat");
            Ok(serde_json::from_value(json!({
                "subscription_id": "s",
                "next_seq": kept.events.get(chat_id).map_or(0, Vec::len),
                "snapshot": {
                    "chat": chat["chat"],
                    "session": kept.info.get(chat_id).cloned().unwrap_or_default(),
                    "queue": [], "open_turn_id": null, "usage": null, "limits": null,
                    "last_error": null, "auth": null,
                    "storage": ghost_protocol::session::StorageStatus::default(),
                },
                "history": history,
            }))
            .expect("attach"))
        })
    }

    fn release(&self, owner: &str) {
        let mut kept = self.kept();
        kept.frames.remove(owner);
        kept.statuses.remove(owner);
    }

    fn history<'a>(
        &'a self,
        chat_id: &'a str,
        before_seq: u32,
    ) -> BoxFuture<'a, Result<HistoryPage, BackendError>> {
        Box::pin(async move {
            self.sees(chat_id)?;
            Ok(self.page(chat_id, before_seq))
        })
    }

    fn send<'a>(
        &'a self,
        chat_id: &'a str,
        text: String,
    ) -> BoxFuture<'a, Result<PromptAck, BackendError>> {
        Box::pin(async move { self.send_input(chat_id, text, vec![]).await })
    }

    fn send_input<'a>(
        &'a self,
        chat_id: &'a str,
        text: String,
        attachments: Vec<String>,
    ) -> BoxFuture<'a, Result<PromptAck, BackendError>> {
        Box::pin(async move {
            let with = if attachments.is_empty() {
                String::new()
            } else {
                format!(" +{}", attachments.join(","))
            };
            self.did(format!("send {chat_id}: {text}{with}"))?;
            let (prompt_id, queued) = {
                let mut kept = self.kept();
                kept.counted += 1;
                (format!("p{}", kept.counted), kept.queues)
            };
            if queued {
                self.happens(
                    chat_id,
                    prompt_is(&prompt_id, PromptState::Queued, Some(false)),
                );
            }
            Ok(PromptAck { prompt_id, queued })
        })
    }

    fn attach_image<'a>(
        &'a self,
        chat_id: &'a str,
        _bytes: Vec<u8>,
        name: &'a str,
        _mime: &'a str,
    ) -> BoxFuture<'a, Result<String, BackendError>> {
        Box::pin(async move {
            self.did(format!("picture {chat_id} {name}"))?;
            Ok(format!("a-{name}"))
        })
    }

    fn withdraw<'a>(
        &'a self,
        chat_id: &'a str,
        prompt_id: &'a str,
    ) -> BoxFuture<'a, Result<(), BackendError>> {
        Box::pin(async move { self.did(format!("withdraw {chat_id} {prompt_id}")) })
    }

    fn interrupt<'a>(&'a self, chat_id: &'a str) -> BoxFuture<'a, Result<(), BackendError>> {
        Box::pin(async move { self.did(format!("interrupt {chat_id}")) })
    }

    fn permission<'a>(
        &'a self,
        chat_id: &'a str,
        request_id: &'a str,
        option_id: Option<String>,
    ) -> BoxFuture<'a, Result<(), BackendError>> {
        Box::pin(async move {
            let option = option_id.unwrap_or_else(|| "declined".into());
            self.did(format!("permission {chat_id} {request_id} {option}"))
        })
    }

    fn answer<'a>(
        &'a self,
        chat_id: &'a str,
        request_id: &'a str,
        answer: Option<UiAnswer>,
    ) -> BoxFuture<'a, Result<(), BackendError>> {
        Box::pin(async move { self.did(format!("answer {chat_id} {request_id} {answer:?}")) })
    }

    fn create<'a>(
        &'a self,
        folder_id: &'a str,
        agent_id: Option<&'a str>,
    ) -> BoxFuture<'a, Result<WorkspaceChat, BackendError>> {
        Box::pin(async move {
            self.did(format!("create {folder_id} {}", agent_id.unwrap_or("-")))?;
            let (id, path) = {
                self.kept().counted += 1;
                let kept = self.kept();
                let projects = kept.projects.iter();
                let mut folders = projects.map(|project| &project["folders"][0]);
                let path = folders.find(|folder| folder["id"] == folder_id);
                let path = path.expect("a folder")["path"].as_str().expect("a path");
                (format!("new{}", kept.counted), path.to_owned())
            };
            let project = folder_id.trim_start_matches("f-");
            self.add_to(project, &id, &path);
            let overview = self.overview().await?;
            let mut chats = overview.chats.into_iter();
            Ok(chats.find(|entry| entry.chat.id == id).expect("made"))
        })
    }

    fn act(&self, action: Action) -> BoxFuture<'_, Result<Outcome, BackendError>> {
        Box::pin(async move {
            match action {
                Action::Options { chat_id } => {
                    self.sees(&chat_id)?;
                    let kept = self.kept();
                    let mut options = kept.options.clone().unwrap_or_default();
                    if let Some(access) = kept.access.get(&chat_id) {
                        options.access_mode = Some(access.clone());
                    }
                    Ok(Outcome::Options(options))
                }
                Action::CreateProject { path, .. } => {
                    self.did(format!("project {path}"))?;
                    self.kept().projects.push(json!({
                        "id": "made", "name": "Made", "color": null, "default_agent": null,
                        "default_model": null, "created_at": 1, "updated_at": 2,
                        "folders": [{
                            "id": "f-made", "project_id": "made", "display_name": "made",
                            "path": path, "folder_state": "ok", "unavailable_reason": null,
                            "kind": "local", "git_remote_url": null, "git_default_branch": null,
                        }],
                    }));
                    Ok(Outcome::Project {
                        id: "made".into(),
                        name: "Made".into(),
                        folder_id: Some("f-made".into()),
                    })
                }
                Action::SetAccess { chat_id, access } => {
                    self.did(format!("access {chat_id} {access}"))?;
                    if let Some(options) = &mut self.kept().options {
                        options.access_mode = Some(access);
                    }
                    Ok(Outcome::Done("Set.".into()))
                }
                Action::SetModel { chat_id, model } => {
                    self.did(format!("model {chat_id} {model}"))?;
                    if let Some(options) = &mut self.kept().options {
                        options.model = Some(model);
                    }
                    Ok(Outcome::Done("Set.".into()))
                }
                Action::Rename { chat_id, title } => {
                    self.sees(&chat_id)?;
                    self.did(format!("rename {chat_id} {title}"))?;
                    let mut kept = self.kept();
                    let chat = (kept.chats.iter_mut())
                        .find(|entry| entry["chat"]["id"] == json!(chat_id))
                        .expect("a chat");
                    // The app keeps a title short.
                    chat["chat"]["title"] = json!(title.chars().take(12).collect::<String>());
                    Ok(Outcome::Done("Renamed.".into()))
                }
                Action::Archive { chat_id, archived } => {
                    assert!(archived, "nothing is taken out of the archive here");
                    self.did(format!("archive {chat_id}"))?;
                    Ok(Outcome::Done("Archived.".into()))
                }
                _ => Err(BackendError::new("unavailable", "Not in this test.")),
            }
        })
    }
}

// ---- What happens in a chat ------------------------------------------------------------------

fn started(turn: &str, prompt: &str, origin: Option<PromptOrigin>) -> GhostEvent {
    GhostEvent::TurnStarted {
        turn_id: turn.into(),
        prompt_id: Some(prompt.into()),
        origin,
        sender: None,
    }
}

fn ended(turn: &str, stop_reason: StopReason) -> GhostEvent {
    GhostEvent::TurnEnded {
        turn_id: turn.into(),
        speed: None,
        stop_reason,
        usage: None,
        duration_ms: None,
        recovered: false,
    }
}

fn user(message: &str, text: &str) -> GhostEvent {
    GhostEvent::UserMessageDelta {
        message_id: message.into(),
        text: text.into(),
    }
}

fn says(text: &str) -> GhostEvent {
    GhostEvent::MessageDelta {
        message_id: "m".into(),
        text: text.into(),
    }
}

fn error_event(kind: ErrorKind, message: &str) -> GhostEvent {
    GhostEvent::Error {
        kind,
        message: message.into(),
        detail: None,
        recoverable: true,
    }
}

fn prompt_is(prompt: &str, state: PromptState, held: Option<bool>) -> GhostEvent {
    GhostEvent::PromptLifecycle {
        prompt_id: prompt.into(),
        place: None,
        state,
        preview: None,
        held,
        origin: None,
        sender: None,
    }
}

fn tool(id: &str, status: ToolStatus) -> ToolCall {
    serde_json::from_value(json!({
        "tool_call_id": id, "title": "Run tests", "kind": ToolKind::Execute, "status": status,
        "locations": [{ "path": "src/a.rs", "line": 3 }], "raw_input": { "command": "npm test" },
        "content": [], "tool_name": "Bash", "truncated": null,
    }))
    .expect("a tool call")
}

fn wants(id: &str) -> PermissionRequest {
    let option = |id: &str, kind| PermissionOption {
        option_id: id.into(),
        label: id.to_uppercase(),
        kind,
    };
    let mut request: PermissionRequest = serde_json::from_value(json!({
        "request_id": id, "tool_call_id": "t1", "title": "Run npm test", "kind": "execute",
        "raw_input": { "command": "npm test" }, "content": [], "locations": [], "options": [],
        "truncated": null,
    }))
    .expect("a request");
    request.options = vec![
        option("yes", PermissionOptionKind::AllowOnce),
        option("no", PermissionOptionKind::RejectOnce),
    ];
    request
}

// ---- The link --------------------------------------------------------------------------------

/// How the link stands, as its owner set it: the fence around the app is the real one.
struct Owner {
    stands: Mutex<Result<Stands, BackendError>>,
    /// How many starts were counted and not given back, and how many a day has.
    starts: Mutex<(u32, u32)>,
    made: Mutex<Vec<String>>,
}

impl Gate for Owner {
    fn follows(&self, _: &str) -> bool {
        false
    }

    fn begin<'a>(&'a self, _: &'a str, _: i64) -> BoxFuture<'a, ()> {
        Box::pin(async {})
    }

    fn stands(&self) -> Result<Stands, BackendError> {
        lock(&self.stands).clone()
    }

    fn start(&self) -> Result<(), BackendError> {
        self.stands()?;
        let (started, limit) = &mut *lock(&self.starts);
        if started >= limit {
            let words = format!("This link started {limit} chats today.");
            return Err(BackendError::new("day_limit", words));
        }
        *started += 1;
        Ok(())
    }

    fn unstart(&self) {
        lock(&self.starts).0 -= 1;
    }

    fn made(&self, chat: &str) {
        lock(&self.made).push(chat.to_owned());
    }

    fn made_by(&self) -> BoxFuture<'_, Vec<String>> {
        Box::pin(async { lock(&self.made).clone() })
    }
}

struct Way {
    app: Arc<App>,
    owner: Arc<Owner>,
    moved: watch::Sender<u64>,
    notes: Mutex<Vec<String>>,
}

impl Way {
    fn new(app: &Arc<App>, rights: Rights) -> Self {
        let stands = Stands {
            rights,
            projects: None,
            within: None,
        };
        Self {
            app: app.clone(),
            owner: Arc::new(Owner {
                stands: Mutex::new(Ok(stands)),
                starts: Mutex::new((0, 1000)),
                made: Mutex::default(),
            }),
            moved: watch::Sender::new(0),
            notes: Mutex::default(),
        }
    }

    /// The owner changes how the link stands, and nobody hears of it yet.
    fn quietly(&self, stands: Result<Stands, BackendError>) {
        *lock(&self.owner.stands) = stands;
    }

    fn stand(&self, stands: Result<Stands, BackendError>) {
        self.quietly(stands);
        self.moved.send_modify(|count| *count += 1);
    }

    fn may(&self, rights: Rights) {
        self.stand(Ok(sees_all(rights)));
    }

    fn notes(&self) -> Vec<String> {
        std::mem::take(&mut lock(&self.notes))
    }

    fn started(&self) -> u32 {
        lock(&self.owner.starts).0
    }
}

fn sees_all(rights: Rights) -> Stands {
    Stands {
        rights,
        projects: None,
        within: None,
    }
}

fn paused() -> BackendError {
    BackendError::new("paused", "This link is paused.")
}

impl Link for Way {
    fn app(&self) -> Arc<Fence> {
        let sender = PromptSender {
            id: "l1".into(),
            name: "Terminal".into(),
            kind: "command".into(),
        };
        Fence::new(self.app.clone(), self.owner.clone(), sender)
    }

    fn moved(&self) -> watch::Receiver<u64> {
        self.moved.subscribe()
    }

    fn note(&self, tool: &str, args: &Value, chat: Option<&str>, failed: Option<&BackendError>) {
        let failed = failed.map_or(String::new(), |error| format!(" ({})", error.code));
        let chat = chat.unwrap_or("-");
        lock(&self.notes).push(format!("{tool} {args} {chat}{failed}"));
    }
}

/// Full control that approves nothing: what the command's link is until its person allows more.
const PLAIN: Rights = Rights::FULL;
const APPROVES: Rights = Rights {
    approve: true,
    ..Rights::FULL
};

// ---- The program -----------------------------------------------------------------------------

struct Program {
    write: Option<WriteHalf<DuplexStream>>,
    read: TokioLines<BufReader<ReadHalf<DuplexStream>>>,
    counted: u64,
    methods: HashMap<u64, String>,
    answers: HashMap<u64, Result<Value, Value>>,
    updates: VecDeque<Value>,
    /// What it was asked, and which of that was taken back.
    questions: VecDeque<Value>,
    taken_back: Vec<Value>,
    serving: tokio::task::JoinHandle<()>,
    link: Arc<Way>,
}

impl Program {
    fn start(app: &Arc<App>, rights: Rights, start: Start) -> Self {
        let link = Arc::new(Way::new(app, rights));
        let (mine, theirs) = tokio::io::duplex(1024 * 1024);
        let (read, write) = tokio::io::split(mine);
        let (their_read, their_write) = tokio::io::split(theirs);
        let by = link.clone();
        Self {
            write: Some(write),
            read: BufReader::new(read).lines(),
            counted: 0,
            methods: HashMap::new(),
            answers: HashMap::new(),
            updates: VecDeque::new(),
            questions: VecDeque::new(),
            taken_back: Vec::new(),
            serving: tokio::spawn(serve(BufReader::new(their_read), their_write, by, start)),
            link,
        }
    }

    /// One that introduced itself.
    async fn ready(app: &Arc<App>, rights: Rights) -> Self {
        Self::with(app, rights, json!({}), Start::default()).await
    }

    async fn with(app: &Arc<App>, rights: Rights, can: Value, start: Start) -> Self {
        let mut program = Self::start(app, rights, start);
        let params = json!({ "protocolVersion": 1, "clientCapabilities": can });
        program.ask("initialize", params).await.expect("introduced");
        program
    }

    async fn say(&mut self, line: &str) {
        let write = self.write.as_mut().expect("open");
        write.write_all(line.as_bytes()).await.expect("written");
        write.write_all(b"\n").await.expect("written");
    }

    async fn tell(&mut self, method: &str, params: Value) {
        let message = json!({ "jsonrpc": "2.0", "method": method, "params": params });
        self.say(&message.to_string()).await;
    }

    async fn request(&mut self, method: &str, params: Value) -> u64 {
        self.counted += 1;
        let id = self.counted;
        self.methods.insert(id, method.to_owned());
        let message = json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params });
        self.say(&message.to_string()).await;
        id
    }

    async fn ask(&mut self, method: &str, params: Value) -> Result<Value, Value> {
        let id = self.request(method, params).await;
        self.answer(id).await
    }

    async fn answer(&mut self, id: u64) -> Result<Value, Value> {
        loop {
            if let Some(answer) = self.answers.remove(&id) {
                return answer;
            }
            self.hear().await;
        }
    }

    async fn update(&mut self) -> Value {
        loop {
            if let Some(update) = self.updates.pop_front() {
                return update;
            }
            self.hear().await;
        }
    }

    /// The kind and the words of the next `count` updates.
    async fn told(&mut self, count: usize) -> Vec<(String, String)> {
        let mut told = Vec::new();
        for _ in 0..count {
            let update = &self.update().await["update"];
            let words = (update["content"]["text"].as_str()).or(update["title"].as_str());
            told.push((
                update["sessionUpdate"].as_str().unwrap_or_default().into(),
                words.unwrap_or_default().into(),
            ));
        }
        told
    }

    async fn question(&mut self) -> Value {
        loop {
            if let Some(question) = self.questions.pop_front() {
                return question;
            }
            self.hear().await;
        }
    }

    async fn reply(&mut self, question: &Value, result: Value) {
        let message = json!({ "jsonrpc": "2.0", "id": question["id"], "result": result });
        self.say(&message.to_string()).await;
    }

    /// Reads one message, with the protocol's own schema too.
    async fn hear(&mut self) {
        let line = tokio::time::timeout(Duration::from_secs(3600), self.read.next_line());
        let line = line.await.expect("in time").expect("read").expect("there");
        let message: Value = serde_json::from_str(&line).expect("JSON");
        assert_eq!(message["jsonrpc"], "2.0");
        match (message["method"].as_str(), message["id"].as_u64()) {
            (None, Some(id)) => {
                let answer = if message["error"].is_null() {
                    let result = message["result"].clone();
                    reads(&self.methods[&id], &result);
                    Ok(result)
                } else {
                    whole::<acp::Error>(&message["error"]);
                    Err(message["error"].clone())
                };
                assert!(self.answers.insert(id, answer).is_none(), "answered twice");
            }
            // One that could not be read has no id to answer to.
            (None, None) => {
                self.answers.insert(0, Err(message["error"].clone()));
            }
            (Some("session/update"), _) => {
                whole::<acp::SessionNotification>(&message["params"]);
                self.updates.push_back(message["params"].clone());
            }
            (Some("$/cancel_request"), _) => {
                whole::<acp::CancelRequestNotification>(&message["params"]);
                self.taken_back.push(message["params"]["requestId"].clone());
            }
            (Some("session/request_permission"), _) => {
                whole::<acp::RequestPermissionRequest>(&message["params"]);
                self.questions.push_back(message);
            }
            (Some("elicitation/create"), _) => {
                whole::<acp::CreateElicitationRequest>(&message["params"]);
                self.questions.push_back(message);
            }
            (Some(other), _) => panic!("the program was told {other}"),
        }
    }

    /// Lets everything that can happen now happen, without a second passing.
    async fn settle(&mut self) {
        for _ in 0..50 {
            tokio::task::yield_now().await;
        }
    }

    async fn new_session(&mut self) -> String {
        let answer = self.ask(
            "session/new",
            json!({ "cwd": folder("/web"), "mcpServers": [] }),
        );
        let answer = answer.await.expect("a session");
        answer["sessionId"].as_str().expect("an id").to_owned()
    }

    async fn prompt(&mut self, session: &str, text: &str) -> u64 {
        let params = json!({ "sessionId": session, "prompt": [{ "type": "text", "text": text }] });
        self.request("session/prompt", params).await
    }

    /// Nothing more comes from the program.
    async fn is_done(&mut self) {
        let mut write = self.write.take().expect("open");
        write.shutdown().await.expect("closed");
    }

    /// Nothing more comes from the program; what Ghost still says is read.
    async fn ends(mut self) {
        self.is_done().await;
        let rest = async {
            while let Ok(Some(_)) = self.read.next_line().await {}
            self.serving.await.expect("ended");
        };
        let rest = tokio::time::timeout(Duration::from_secs(3600), rest);
        rest.await.expect("in time");
    }
}

/// All of `value` is in `back`, but for what says nothing. The schema adds its defaults.
fn holds(back: &Value, value: &Value) -> bool {
    match (back, value) {
        (Value::Object(back), Value::Object(map)) => map.iter().all(|(key, value)| {
            let nothing = [Value::Null, json!([]), json!({})].contains(value);
            nothing || back.get(key).is_some_and(|back| holds(back, value))
        }),
        (Value::Array(back), Value::Array(list)) => {
            back.len() == list.len()
                && back
                    .iter()
                    .zip(list)
                    .all(|(back, value)| holds(back, value))
        }
        _ => back == value,
    }
}

/// The schema's type takes all of `value`: a field it does not know would be missing afterwards.
pub(super) fn whole<T: serde::Serialize + serde::de::DeserializeOwned>(value: &Value) {
    let read: T = serde_json::from_value(value.clone())
        .unwrap_or_else(|error| panic!("the schema does not take {value}: {error}"));
    let back = serde_json::to_value(read).expect("written");
    assert!(holds(&back, value), "the schema reads {back} of {value}");
}

fn reads(method: &str, result: &Value) {
    match method {
        "initialize" => whole::<acp::InitializeResponse>(&{
            // Titles are newer than this schema.
            let mut known = result.clone();
            let session = &mut known["agentCapabilities"]["sessionCapabilities"];
            session
                .as_object_mut()
                .expect("capabilities")
                .remove("title");
            known
        }),
        "session/new" => whole::<acp::NewSessionResponse>(result),
        "session/load" => whole::<acp::LoadSessionResponse>(result),
        "session/resume" => whole::<acp::ResumeSessionResponse>(result),
        "session/prompt" => whole::<acp::PromptResponse>(result),
        "session/list" => whole::<acp::ListSessionsResponse>(result),
        "session/set_config_option" => whole::<acp::SetSessionConfigOptionResponse>(result),
        "session/close" => whole::<acp::CloseSessionResponse>(result),
        "session/set_title" => {}
        other => panic!("{other} was answered"),
    }
}

fn web() -> Arc<App> {
    App::with(&[("web", &folder("/web"))], &[("c1", &folder("/web"))])
}

fn pair(kind: &str, text: &str) -> (String, String) {
    (kind.into(), text.into())
}

fn agent_says(text: &str) -> (String, String) {
    pair("agent_message_chunk", text)
}

fn options(access: &str) -> ChatOptions {
    let choices = |values: &[&str]| -> Vec<Choice> {
        let choice = |value: &&str| Choice {
            value: (*value).into(),
            name: value.to_uppercase(),
        };
        values.iter().map(choice).collect()
    };
    ChatOptions {
        speed: None,
        models: choices(&["small", "large"]),
        model: Some("small".into()),
        thinking: vec![],
        thinking_level: None,
        access: choices(&["ask", "auto_edit", "full_auto"]),
        access_mode: Some(access.into()),
    }
}

// ---- The tests -------------------------------------------------------------------------------

#[tokio::test(start_paused = true)]
async fn it_introduces_itself_and_answers_what_it_does_not_know() {
    let app = web();
    let mut program = Program::start(&app, PLAIN, Start::default());
    let early = program.ask("session/list", json!({})).await;
    assert_eq!(early.expect_err("too early")["code"], -32600);
    let hello = json!({ "protocolVersion": 99, "clientCapabilities": {} });
    let answer = program.ask("initialize", hello).await.expect("introduced");
    assert_eq!(answer["protocolVersion"], 1);
    assert_eq!(answer["agentInfo"]["name"], "ghost");
    assert_eq!(answer["agentCapabilities"]["loadSession"], true);
    for (method, params, code) in [
        ("session/fork", json!({ "sessionId": "c1" }), -32601),
        ("tools/list", json!({}), -32601),
        ("authenticate", json!({ "methodId": "x" }), -32602),
        ("session/prompt", json!({ "prompt": [] }), -32602),
        (
            "session/set_config_option",
            json!({ "sessionId": "c1" }),
            -32602,
        ),
        (
            "session/set_title",
            json!({ "sessionId": "c1", "title": " " }),
            -32602,
        ),
        ("session/list", json!({ "cursor": "nothing" }), -32602),
    ] {
        let answer = program.ask(method, params).await.expect_err(method);
        assert_eq!(answer["code"], code, "{method}: {answer}");
    }
    for (line, code) in [("{ half", -32700), ("42", -32600)] {
        program.say(line).await;
        assert_eq!(program.answer(0).await.expect_err(line)["code"], code);
    }
    // Something it is only told is never answered, and an empty line is nothing.
    program.say("").await;
    program.tell("session/something", json!({})).await;
    program
        .tell("session/cancel", json!({ "sessionId": "c1" }))
        .await;
    program
        .ask("session/list", json!({}))
        .await
        .expect("answered");
    assert_eq!(app.calls(), Vec::<String>::new());
}

#[tokio::test(start_paused = true)]
async fn a_whole_turn_is_told_as_it_happens() {
    let app = web();
    app.kept().options = Some(options("full_auto"));
    let mut program = Program::ready(&app, PLAIN).await;
    let params = json!({ "cwd": folder("/web"), "mcpServers": [] });
    let answer = program.ask("session/new", params).await.expect("a session");
    let chat = answer["sessionId"].as_str().expect("an id").to_owned();
    // The project lets its chats do everything; this link may not approve that.
    assert_eq!(
        app.calls(),
        [
            "create f-web -".to_owned(),
            format!("access {chat} ask"),
            format!("attach {chat}")
        ]
    );
    assert_eq!(answer["configOptions"][0]["id"], "model");
    assert_eq!(
        program.link.notes(),
        Vec::<String>::new(),
        "nothing was started yet"
    );

    let prompt = program.prompt(&chat, "Run the tests").await;
    program.settle().await;
    assert_eq!(app.calls(), [format!("send {chat}: Run the tests")]);
    app.begins(&chat, "t1", "p2", "Run the tests");
    app.all(
        &chat,
        [
            GhostEvent::ThoughtDelta {
                thought_id: "th".into(),
                text: "Tests.".into(),
            },
            GhostEvent::ToolCall(tool("t1", ToolStatus::InProgress)),
            GhostEvent::ToolUpdate(
                serde_json::from_value(json!({
                    "tool_call_id": "t1", "status": "completed", "title": null, "kind": null,
                    "locations": null, "raw_input": null, "tool_name": null, "truncated": null,
                    "content": [{ "type": "terminal", "output": "3 passed", "exit_code": 0, "truncated": null }],
                }))
                .expect("an update"),
            ),
            GhostEvent::PlanUpdated {
                entries: serde_json::from_value(json!([
                    { "content": "Run them", "status": "completed", "priority": "high" }
                ]))
                .expect("a plan"),
            },
            says("All "),
            says("pass."),
            ended("t1", StopReason::EndTurn),
        ],
    );
    assert_eq!(
        program.answer(prompt).await,
        Ok(json!({ "stopReason": "end_turn" }))
    );
    let updates: Vec<Value> = program.updates.drain(..).collect();
    let kinds: Vec<&str> = updates
        .iter()
        .map(|update| {
            assert_eq!(update["sessionId"], json!(chat));
            update["update"]["sessionUpdate"].as_str().expect("a kind")
        })
        .collect();
    assert_eq!(
        kinds,
        [
            "agent_thought_chunk",
            "tool_call",
            "tool_call_update",
            "plan",
            "agent_message_chunk",
            "agent_message_chunk"
        ],
        "its own words are not said to it again"
    );
    let call = &updates[1]["update"];
    assert_eq!(
        (&call["name"], &call["rawInput"]["command"]),
        (&json!("Bash"), &json!("npm test"))
    );
    assert_eq!(
        call["locations"][0]["path"],
        folder("/web/src/a.rs").as_str()
    );
    let content = &updates[2]["update"]["content"][0]["content"]["text"];
    assert_eq!(content, "3 passed");
    assert_eq!(
        program.link.notes(),
        [format!("send {} {chat}", json!({ "folder": "f-web" }))]
    );
}

#[tokio::test(start_paused = true)]
async fn a_session_works_in_the_project_of_its_folder() {
    let inner = folder("/web/packages/ui");
    let app = App::with(&[("web", &folder("/web")), ("api", &folder("/api"))], &[]);
    let mut program = Program::ready(&app, PLAIN).await;
    let params = |cwd: &str| json!({ "cwd": cwd, "mcpServers": [] });

    // Below a project's folder: the chat works in the project's, and its first message says where
    // the program stands, once.
    let answer = program
        .ask("session/new", params(&inner))
        .await
        .expect("made");
    let chat = answer["sessionId"].as_str().expect("an id").to_owned();
    for text in ["Fix it", "Again"] {
        program.prompt(&chat, text).await;
    }
    program.settle().await;
    assert_eq!(
        app.calls(),
        [
            "create f-web -".to_owned(),
            format!("attach {chat}"),
            format!("send {chat}: Fix it\n\n(This is asked from the folder {inner}.)"),
            format!("send {chat}: Again"),
        ]
    );

    // A folder of no project becomes one, where the link may do that.
    program.link.notes();
    let other = folder("/other");
    program
        .ask("session/new", params(&other))
        .await
        .expect("made");
    assert_eq!(
        app.calls()[..2],
        [format!("project {other}"), "create f-made -".into()]
    );
    assert_eq!(
        program.link.notes(),
        [format!("new_project {} -", json!({ "path": other }))]
    );
    program.link.may(Rights::CHATS);
    let third = folder("/third");
    let refused = program
        .ask("session/new", params(&third))
        .await
        .expect_err("refused");
    assert_eq!(refused["code"], 403);
    let words = refused["message"].as_str().expect("words");
    assert!(
        words.contains(&format!("ghost open \"{third}\"")),
        "{words}"
    );
    assert_eq!(app.calls(), Vec::<String>::new());
    assert_eq!(
        program.link.notes(),
        [format!(
            "new_project {} - (refused)",
            json!({ "path": third })
        )]
    );

    // Nobody means their whole home folder, and a path is a whole one.
    let home = std::env::home_dir()
        .expect("a home")
        .to_string_lossy()
        .into_owned();
    for cwd in [home.as_str(), "web", ""] {
        let refused = program.ask("session/new", params(cwd)).await;
        assert_eq!(refused.expect_err("refused")["code"], -32602, "{cwd}");
    }
    assert_eq!(app.calls(), Vec::<String>::new());

    // What the command was given goes before what the program names.
    let start = Start {
        project: Some("api".into()),
        agent: Some("mock".into()),
        model: Some("large".into()),
        ..Start::default()
    };
    let mut program = Program::with(&app, PLAIN, json!({}), start).await;
    program
        .ask("session/new", params(&inner))
        .await
        .expect("made");
    let calls = app.calls();
    assert_eq!(calls[0], "create f-api mock");
    assert!(
        calls[1].starts_with("model new") && calls[1].ends_with(" large"),
        "{calls:?}"
    );
    for start in [
        Start {
            project: Some("nothing".into()),
            ..Start::default()
        },
        Start {
            agent: Some("codex".into()),
            ..Start::default()
        },
    ] {
        let mut program = Program::with(&app, PLAIN, json!({}), start).await;
        let refused = program.ask("session/new", params(&inner)).await;
        let refused = refused.expect_err("refused");
        assert_eq!(refused["code"], -32602, "{refused}");
    }
    assert_eq!(app.calls(), Vec::<String>::new());
}

#[tokio::test(start_paused = true)]
async fn a_chat_that_cannot_be_held_to_the_link_is_put_away() {
    let app = web();
    app.kept().options = Some(options("full_auto"));
    let refusal = BackendError::new("failed", "No.");
    app.kept().refuses.insert("access", refusal);
    let mut program = Program::ready(&app, PLAIN).await;
    let params = json!({ "cwd": folder("/web"), "mcpServers": [] });
    let refused = program
        .ask("session/new", params)
        .await
        .expect_err("refused");
    assert!(
        refused["message"]
            .as_str()
            .is_some_and(|text| text.contains("held to ask"))
    );
    let calls = app.calls();
    assert!(calls[2].starts_with("archive new"), "{calls:?}");
    assert_eq!(app.followed(), Vec::<String>::new());
    assert_eq!(program.link.started(), 0, "its start is given back");
}

#[tokio::test(start_paused = true)]
async fn cancel_ends_a_prompt_wherever_it_is() {
    let app = web();
    let mut program = Program::ready(&app, PLAIN).await;
    let running = program.prompt("c1", "One").await;
    program.settle().await;
    app.begins("c1", "t1", "p1", "One");
    app.kept().queues = true;
    let waiting = program.prompt("c1", "Two").await;
    program.settle().await;
    app.calls();
    program
        .tell("session/cancel", json!({ "sessionId": "c1" }))
        .await;
    assert_eq!(
        program.answer(waiting).await,
        Ok(json!({ "stopReason": "cancelled" }))
    );
    // What waits goes before the turn that would let it begin.
    assert_eq!(app.calls(), ["withdraw c1 p2", "interrupt c1"]);
    // The running one is answered at its end, after what it still said, and however it ended.
    app.all(
        "c1",
        [
            says("Stopping."),
            error_event(ErrorKind::AgentError, "Aborted"),
            ended("t1", StopReason::Error),
        ],
    );
    assert_eq!(
        program.answer(running).await,
        Ok(json!({ "stopReason": "cancelled" }))
    );
    assert_eq!(
        program.told(2).await,
        [agent_says("Stopping."), agent_says("\n\nAborted\n\n")]
    );

    // One that is on its way already is stopped as it begins. This program takes back one request.
    app.kept().queues = false;
    let not_pending = BackendError::new("request_not_pending", "Gone.");
    app.kept().refuses.insert("withdraw", not_pending);
    let going = program.prompt("c1", "Three").await;
    program.settle().await;
    program
        .tell("$/cancel_request", json!({ "requestId": going }))
        .await;
    program.settle().await;
    assert_eq!(app.calls(), ["send c1: Three", "withdraw c1 p3"]);
    app.begins("c1", "t3", "p3", "Three");
    program.settle().await;
    assert_eq!(app.calls(), ["interrupt c1"]);
    app.happens("c1", ended("t3", StopReason::Cancelled));
    assert_eq!(
        program.answer(going).await,
        Ok(json!({ "stopReason": "cancelled" }))
    );

    // Somebody else's turn is not the program's to stop.
    app.begins("c1", "t4", "theirs", "Mine");
    program.settle().await;
    program
        .tell("session/cancel", json!({ "sessionId": "c1" }))
        .await;
    program.settle().await;
    assert_eq!(app.calls(), Vec::<String>::new());
}

#[tokio::test(start_paused = true)]
async fn an_error_is_the_answer_unless_ghost_goes_on() {
    let app = web();
    let mut program = Program::ready(&app, PLAIN).await;
    let limited = |turn: &str, prompt: &str| {
        [
            error_event(ErrorKind::UsageLimit, "Your limit resets at five."),
            ended(turn, StopReason::Error),
            prompt_is(prompt, PromptState::Failed, None),
            prompt_is(prompt, PromptState::Queued, Some(true)),
        ]
    };
    let first = program.prompt("c1", "One").await;
    program.settle().await;
    app.begins("c1", "t1", "p1", "One");
    app.all("c1", limited("t1", "p1"));
    let answer = program.answer(first).await.expect_err("an error");
    assert_eq!(
        (&answer["code"], &answer["message"]),
        (&json!(503), &json!("Your limit resets at five."))
    );
    // It stays for the person to go on with in the window, until the program says something else.
    assert_eq!(app.calls(), ["attach c1", "send c1: One"]);
    let second = program.prompt("c1", "Two").await;
    program.settle().await;
    assert_eq!(app.calls(), ["withdraw c1 p1", "send c1: Two"]);

    // This time Ghost goes on by itself, on another account, which takes its time to start.
    app.begins("c1", "t2", "p2", "Two");
    app.all("c1", limited("t2", "p2"));
    app.happens("c1", prompt_is("p2", PromptState::Queued, Some(false)));
    app.stands("c1", |info| {
        info.queue_wait = Some(QueueWait::Starting { account: None })
    });
    program.settle().await;
    tokio::time::sleep(Duration::from_secs(20)).await;
    assert!(program.answers.is_empty());
    app.happens("c1", started("t3", "p2", Some(PromptOrigin::Continuation)));
    app.happens("c1", user("t3.u", "Go on where you stopped."));
    app.happens("c1", says("Done."));
    app.happens("c1", ended("t3", StopReason::EndTurn));
    assert_eq!(
        program.answer(second).await,
        Ok(json!({ "stopReason": "end_turn" }))
    );
    assert_eq!(program.told(1).await, [agent_says("Done.")]);
    assert_eq!(app.calls(), Vec::<String>::new());
}

#[tokio::test(start_paused = true)]
async fn what_cannot_go_is_taken_back_and_said() {
    let app = web();
    app.kept().queues = true;
    let mut program = Program::ready(&app, PLAIN).await;
    // The agent does not start.
    let prompt = program.prompt("c1", "One").await;
    program.settle().await;
    app.stands("c1", |info| {
        info.queue_wait = Some(QueueWait::Starting { account: None })
    });
    app.happens(
        "c1",
        error_event(ErrorKind::SpawnFailed, "Codex is not installed."),
    );
    app.stands("c1", |info| {
        info.status = SessionStatus::Failed;
        info.queue_wait = Some(QueueWait::StartFailed);
    });
    let answer = program.answer(prompt).await.expect_err("an error");
    assert_eq!(answer["message"], "Codex is not installed.");
    assert_eq!(app.calls(), ["attach c1", "send c1: One", "withdraw c1 p1"]);

    // Something of the person's own waits before it.
    app.stands("c1", |info| {
        info.queue_wait = Some(QueueWait::Held {
            after: HoldCause::Restart,
        });
    });
    let prompt = program.prompt("c1", "Two").await;
    let answer = program.answer(prompt).await.expect_err("an error");
    let words = answer["message"].as_str().expect("words");
    assert!(words.contains("earlier ones wait"), "{words}");
    assert_eq!(app.calls(), ["send c1: Two", "withdraw c1 p2"]);

    // It stood still for a moment only: nothing is said, and it goes.
    let prompt = program.prompt("c1", "Three").await;
    program.settle().await;
    app.stands("c1", |info| info.queue_wait = Some(QueueWait::Stopped));
    tokio::time::sleep(Duration::from_millis(500)).await;
    app.stands("c1", |info| {
        info.queue_wait = Some(QueueWait::Starting { account: None })
    });
    tokio::time::sleep(Duration::from_secs(60)).await;
    app.begins("c1", "t3", "p3", "Three");
    app.happens("c1", ended("t3", StopReason::MaxTokens));
    assert_eq!(
        program.answer(prompt).await,
        Ok(json!({ "stopReason": "max_tokens" }))
    );

    // The person threw it away in Ghost.
    let prompt = program.prompt("c1", "Four").await;
    program.settle().await;
    app.happens("c1", prompt_is("p4", PromptState::Cancelled, None));
    assert_eq!(
        program.answer(prompt).await,
        Ok(json!({ "stopReason": "cancelled" }))
    );

    // The link's day is used up.
    app.calls();
    lock(&program.link.owner.starts).1 = 4;
    let prompt = program.prompt("c1", "Five").await;
    let answer = program.answer(prompt).await.expect_err("refused");
    assert_eq!(
        (&answer["code"], &answer["message"]),
        (&json!(403), &json!("This link started 4 chats today."))
    );
    assert_eq!(app.calls(), Vec::<String>::new());
    let notes = program.link.notes();
    assert_eq!(
        notes.last(),
        Some(&format!("send {} c1 (day_limit)", json!({ "chat": "c1" })))
    );
}

#[tokio::test(start_paused = true)]
async fn a_permission_is_asked_only_where_the_link_may_answer() {
    let app = web();
    let mut program = Program::ready(&app, PLAIN).await;
    let prompt = program.prompt("c1", "Test").await;
    program.settle().await;
    app.begins("c1", "t1", "p1", "Test");
    app.happens("c1", GhostEvent::PermissionRequested(wants("r1")));
    assert_eq!(
        program.told(1).await,
        [agent_says(
            "\n\nWaiting for an answer in Ghost: Run npm test\n\n"
        )]
    );
    assert!(program.questions.is_empty());

    // Its person allows it on the link's page: what waits is asked now.
    program.link.may(APPROVES);
    let question = program.question().await;
    assert_eq!(question["params"]["toolCall"]["toolCallId"], "t1");
    assert_eq!(question["params"]["options"][0]["kind"], "allow_once");
    app.calls();
    let yes = json!({ "outcome": { "outcome": "selected", "optionId": "yes" } });
    program.reply(&question, yes.clone()).await;
    program.settle().await;
    assert_eq!(app.calls(), ["permission c1 r1 yes"]);
    assert!(program.taken_back.is_empty());

    // An answer that is none allows nothing: it goes on waiting, in Ghost.
    for (request, answer) in [
        (
            "r2",
            json!({ "outcome": { "outcome": "selected", "optionId": "always" } }),
        ),
        ("r3", json!({ "outcome": "yes" })),
        ("r4", json!({})),
    ] {
        app.happens("c1", GhostEvent::PermissionRequested(wants(request)));
        let question = program.question().await;
        program.reply(&question, answer).await;
        assert_eq!(program.told(1).await.len(), 1);
        assert_eq!(app.calls(), Vec::<String>::new());
        app.happens(
            "c1",
            GhostEvent::PermissionResolved {
                request_id: request.into(),
                decision: PermissionDecision::Cancelled,
                by: ResolvedBy::User,
            },
        );
    }

    // Dismissed without a cancelled turn: no.
    app.happens("c1", GhostEvent::PermissionRequested(wants("r5")));
    let question = program.question().await;
    let dismissed = json!({ "outcome": { "outcome": "cancelled" } });
    program.reply(&question, dismissed.clone()).await;
    program.settle().await;
    assert_eq!(app.calls(), ["permission c1 r5 declined"]);

    // Somebody in Ghost answers first, and the program's late answer is nothing any more.
    app.happens("c1", GhostEvent::PermissionRequested(wants("r6")));
    let question = program.question().await;
    app.happens(
        "c1",
        GhostEvent::PermissionResolved {
            request_id: "r6".into(),
            decision: PermissionDecision::Cancelled,
            by: ResolvedBy::User,
        },
    );
    app.happens("c1", says("On."));
    assert_eq!(program.told(1).await, [agent_says("On.")]);
    assert_eq!(program.taken_back, [question["id"].clone()]);
    program.reply(&question, yes.clone()).await;
    program.settle().await;
    assert_eq!(app.calls(), Vec::<String>::new());

    // The right is taken away while the program asks: its answer does not count.
    app.happens("c1", GhostEvent::PermissionRequested(wants("r7")));
    let question = program.question().await;
    program.link.may(PLAIN);
    assert_eq!(program.told(1).await.len(), 1);
    assert_eq!(program.taken_back.last(), Some(&question["id"]));
    program.reply(&question, yes).await;
    program.settle().await;
    assert_eq!(app.calls(), Vec::<String>::new());

    // A program that cancels answers its questions so: they end with the turn.
    program.link.may(APPROVES);
    let question = program.question().await;
    program
        .tell("session/cancel", json!({ "sessionId": "c1" }))
        .await;
    program.reply(&question, dismissed).await;
    program.settle().await;
    assert_eq!(app.calls(), ["interrupt c1"]);
    app.happens("c1", ended("t1", StopReason::Cancelled));
    assert_eq!(
        program.answer(prompt).await,
        Ok(json!({ "stopReason": "cancelled" }))
    );
    let notes = program.link.notes();
    let answered: Vec<&String> = notes
        .iter()
        .filter(|note| note.starts_with("answer"))
        .collect();
    assert_eq!(answered.len(), 2, "{notes:?}");
}

#[tokio::test(start_paused = true)]
async fn a_question_is_a_form_for_a_program_that_shows_forms() {
    let app = web();
    let ask = |id: &str| {
        GhostEvent::UiRequest(UiRequest {
            request_id: id.into(),
            prompt: UiPrompt::Select {
                message: "Which one?".into(),
                options: vec!["Red".into(), "Blue".into()],
            },
        })
    };
    let can = json!({ "elicitation": { "form": {} } });
    let mut program = Program::with(&app, APPROVES, can, Start::default()).await;
    program.prompt("c1", "Paint").await;
    program.settle().await;
    app.begins("c1", "t1", "p1", "Paint");
    app.calls();
    app.happens("c1", ask("q1"));
    let question = program.question().await;
    assert_eq!(question["params"]["message"], "Which one?");
    let blue = json!({ "action": "accept", "content": { "answer": "1" } });
    program.reply(&question, blue).await;
    program.settle().await;
    assert_eq!(app.calls(), ["answer c1 q1 Some(Select { index: 1 })"]);
    app.happens("c1", ask("q2"));
    let question = program.question().await;
    program
        .reply(&question, json!({ "action": "decline" }))
        .await;
    program.settle().await;
    assert_eq!(app.calls(), ["answer c1 q2 None"]);

    // One that shows none tells its person where to answer.
    let mut plain = Program::ready(&app, APPROVES).await;
    plain
        .ask(
            "session/resume",
            json!({ "sessionId": "c1", "cwd": folder("/web") }),
        )
        .await
        .expect("open");
    app.happens("c1", ask("q3"));
    assert_eq!(
        plain.told(1).await,
        [agent_says(
            "\n\nWaiting for an answer in Ghost: Which one?\n\n"
        )]
    );
}

#[tokio::test(start_paused = true)]
async fn a_link_that_is_paused_ends_its_sessions() {
    let app = web();
    app.add("c2", &folder("/web"));
    let mut program = Program::ready(&app, APPROVES).await;
    let prompt = program.prompt("c1", "Work").await;
    program.settle().await;
    app.begins("c1", "t1", "p1", "Work");
    app.happens("c1", GhostEvent::PermissionRequested(wants("r1")));
    let question = program.question().await;
    program.link.stand(Err(paused()));
    let answer = program.answer(prompt).await.expect_err("ended");
    assert_eq!(
        (&answer["code"], &answer["message"]),
        (&json!(403), &json!("This link is paused."))
    );
    program.settle().await;
    assert_eq!(app.followed(), Vec::<String>::new());
    // The work goes on in Ghost, and nothing of it is told here.
    app.happens("c1", says("Working."));
    app.calls();
    let yes = json!({ "outcome": { "outcome": "selected", "optionId": "yes" } });
    program.reply(&question, yes).await;
    let refused = program
        .ask(
            "session/new",
            json!({ "cwd": folder("/web"), "mcpServers": [] }),
        )
        .await;
    assert_eq!(refused.expect_err("paused")["code"], 403);
    assert_eq!(app.calls(), Vec::<String>::new());
    assert!(program.updates.is_empty());
    assert_eq!(program.taken_back, [question["id"].clone()]);

    // Back on: the same session goes on, and what still waits is asked again.
    program.link.may(APPROVES);
    program.prompt("c1", "And?").await;
    let again = program.question().await;
    assert_ne!(
        again["id"], question["id"],
        "a late answer to the first one is none to this one"
    );
}

#[tokio::test(start_paused = true)]
async fn a_chat_the_link_does_not_see_does_not_exist() {
    let app = web();
    app.add("c2", &folder("/web"));
    let mut program = Program::ready(&app, PLAIN).await;
    let never = program.prompt("nothing", "Hello").await;
    let never = program.answer(never).await.expect_err("unknown");
    program.prompt("c2", "Hello").await;
    program.settle().await;
    // The person moves it into a project the link does not see.
    app.kept().hidden.insert("c2".into());
    app.begins("c2", "t9", "theirs", "Something private");
    app.happens("c2", says("Private too."));
    let prompt = program.prompt("c2", "And now?").await;
    let hidden = program.answer(prompt).await.expect_err("unknown");
    assert!(program.updates.is_empty(), "{:?}", program.updates);
    for (answer, chat) in [(never, "nothing"), (hidden, "c2")] {
        assert_eq!(answer["code"], -32002);
        assert_eq!(answer["data"], json!({ "sessionId": chat }));
    }
}

#[tokio::test(start_paused = true)]
async fn a_chat_with_a_past_is_told_once() {
    let app = web();
    app.begins("c1", "t0", "p0", "Hello");
    app.all("c1", [says("Hi."), ended("t0", StopReason::EndTurn)]);
    app.begins("c1", "t1", "p1", "Test it");
    app.happens("c1", GhostEvent::PermissionRequested(wants("r1")));
    let params = || json!({ "sessionId": "c1", "cwd": folder("/web"), "mcpServers": [] });
    let mut program = Program::ready(&app, APPROVES).await;
    program.ask("session/load", params()).await.expect("loaded");
    assert_eq!(
        program.told(3).await,
        [
            pair("user_message_chunk", "Hello"),
            agent_says("Hi."),
            pair("user_message_chunk", "Test it"),
        ]
    );
    // What waits is asked after the answer, when the program knows the session.
    let question = program.question().await;
    assert_eq!(question["params"]["sessionId"], "c1");
    app.happens("c1", says("Waiting."));
    assert_eq!(program.told(1).await, [agent_says("Waiting.")]);
    // Again, by the same program: all of it, and nothing twice.
    program.ask("session/load", params()).await.expect("loaded");
    app.happens("c1", says("Still."));
    let told = program.told(5).await;
    assert_eq!(told[3..], [agent_says("Waiting."), agent_says("Still.")]);
    assert!(program.questions.is_empty(), "it was asked that already");

    // One that knows the past is not told it.
    let mut program = Program::ready(&app, PLAIN).await;
    program.ask("session/resume", params()).await.expect("open");
    app.happens("c1", says("New."));
    let told = program.told(2).await;
    assert_eq!(told[1], agent_says("New."), "{told:?}");
}

#[tokio::test(start_paused = true)]
async fn a_long_past_is_told_from_where_it_fits() {
    let app = web();
    for at in 0..300 {
        app.happens("c1", says(&format!("{at} ")));
    }
    let mut program = Program::ready(&app, PLAIN).await;
    let params = json!({ "sessionId": "c1", "cwd": folder("/web"), "mcpServers": [] });
    program
        .ask("session/load", params.clone())
        .await
        .expect("loaded");
    assert_eq!(program.updates.len(), 300);
    assert_eq!(program.told(1).await, [agent_says("0 ")]);
    for at in 300..2000 {
        app.happens("c1", says(&format!("{at} ")));
    }
    let mut program = Program::ready(&app, PLAIN).await;
    program.ask("session/load", params).await.expect("loaded");
    let told = program.told(2).await;
    assert!(told[0].1.contains("is in Ghost"), "{told:?}");
    assert_eq!(told[1], agent_says(&format!("{} ", 2000 - 50 * 24)));
}

#[tokio::test(start_paused = true)]
async fn two_sessions_do_not_mix() {
    let app = web();
    let mut program = Program::ready(&app, PLAIN).await;
    let (one, two) = (program.new_session().await, program.new_session().await);
    let (first, second) = (
        program.prompt(&one, "First").await,
        program.prompt(&two, "Second").await,
    );
    program.settle().await;
    app.begins(&two, "tb", "p4", "Second");
    app.begins(&one, "ta", "p3", "First");
    app.happens(&one, says("One."));
    app.happens(&two, says("Two."));
    app.happens(&two, ended("tb", StopReason::EndTurn));
    assert_eq!(
        program.answer(second).await,
        Ok(json!({ "stopReason": "end_turn" }))
    );
    assert!(!program.answers.contains_key(&first));
    app.happens(&one, ended("ta", StopReason::Refusal));
    assert_eq!(
        program.answer(first).await,
        Ok(json!({ "stopReason": "refusal" }))
    );
    let mut said: Vec<(String, String)> = (program.updates.iter())
        .map(|update| {
            let text = update["update"]["content"]["text"]
                .as_str()
                .unwrap_or_default();
            (
                update["sessionId"].as_str().unwrap_or_default().into(),
                text.into(),
            )
        })
        .collect();
    said.sort();
    let mut expected = vec![pair(&one, "One."), pair(&two, "Two.")];
    expected.sort();
    assert_eq!(said, expected);
}

#[tokio::test(start_paused = true)]
async fn what_others_say_in_the_chat_is_told() {
    let app = web();
    let mut program = Program::ready(&app, PLAIN).await;
    program
        .ask(
            "session/resume",
            json!({ "sessionId": "c1", "cwd": folder("/web") }),
        )
        .await
        .expect("open");
    app.begins("c1", "t1", "theirs", "From the window");
    app.all(
        "c1",
        [
            says("Yes."),
            error_event(ErrorKind::AgentExited, "The agent stopped."),
            ended("t1", StopReason::Error),
            started("t2", "check", Some(PromptOrigin::Check)),
            user("t2.u", "1 failed"),
            says("Fixing."),
        ],
    );
    app.stands("c1", |info| info.title = Some("Repairs".into()));
    assert_eq!(
        program.told(6).await,
        [
            pair("user_message_chunk", "From the window"),
            agent_says("Yes."),
            agent_says("\n\nThe agent stopped.\n\n"),
            pair(
                "user_message_chunk",
                "Ghost, with the output of the project's own check:\n\n1 failed"
            ),
            agent_says("Fixing."),
            pair("session_info_update", "Repairs"),
        ]
    );
}

#[tokio::test(start_paused = true)]
async fn closing_ends_what_the_program_asked_and_keeps_the_chat() {
    let app = web();
    let mut program = Program::ready(&app, PLAIN).await;
    let close = |chat: &str| json!({ "sessionId": chat });
    let prompt = program.prompt("c1", "Work").await;
    program.settle().await;
    app.begins("c1", "t1", "p1", "Work");
    program.settle().await;
    app.calls();
    assert_eq!(
        program.ask("session/close", close("c1")).await,
        Ok(json!({}))
    );
    assert_eq!(
        program.answer(prompt).await,
        Ok(json!({ "stopReason": "cancelled" }))
    );
    program.settle().await;
    assert_eq!(app.calls(), ["interrupt c1"]);
    assert_eq!(app.followed(), Vec::<String>::new());
    // Again, and one that never was: closed is closed.
    for chat in ["c1", "nothing"] {
        assert_eq!(
            program.ask("session/close", close(chat)).await,
            Ok(json!({}))
        );
    }

    // A chat nobody said anything in is put away with its session; one that was used stays.
    let (unused, used) = (program.new_session().await, program.new_session().await);
    program.prompt(&used, "Work").await;
    program.settle().await;
    app.calls();
    assert_eq!(
        program.ask("session/close", close(&unused)).await,
        Ok(json!({}))
    );
    program.settle().await;
    assert_eq!(app.calls(), [format!("archive {unused}")]);
    // The same when the program just ends. What it asked for goes on.
    let last = program.new_session().await;
    let theirs = program.new_session().await;
    app.begins(&theirs, "t5", "theirs", "Written in the window");
    app.calls();
    program.ends().await;
    assert_eq!(app.calls(), [format!("archive {last}")]);
    assert_eq!(app.followed(), Vec::<String>::new());
}

#[tokio::test(start_paused = true)]
async fn a_program_that_is_done_still_hears_its_last_answer() {
    let app = web();
    let mut program = Program::ready(&app, PLAIN).await;
    let prompt = program.prompt("c1", "Work").await;
    program.settle().await;
    program.is_done().await;
    program.settle().await;
    app.begins("c1", "t1", "p1", "Work");
    app.all("c1", [says("Done."), ended("t1", StopReason::EndTurn)]);
    assert_eq!(
        program.answer(prompt).await,
        Ok(json!({ "stopReason": "end_turn" }))
    );
    assert_eq!(program.told(1).await, [agent_says("Done.")]);
}

#[tokio::test(start_paused = true)]
async fn a_session_nobody_uses_lets_go_of_the_chat_and_misses_nothing() {
    let app = web();
    let mut program = Program::ready(&app, PLAIN).await;
    app.stands("c1", |info| info.status = SessionStatus::Ready);
    program
        .ask(
            "session/resume",
            json!({ "sessionId": "c1", "cwd": folder("/web") }),
        )
        .await
        .expect("open");
    assert_eq!(app.followed(), ["c1"]);
    tokio::time::sleep(Duration::from_secs(60)).await;
    program.settle().await;
    assert_eq!(app.followed(), ["c1"]);
    tokio::time::sleep(Duration::from_secs(300)).await;
    program.settle().await;
    assert_eq!(app.followed(), Vec::<String>::new());
    // A turn nobody here follows begins; the chat's status says so.
    app.begins("c1", "t1", "theirs", "Later");
    app.happens("c1", says("On it."));
    let status = ChatStatusUpdate {
        chat_id: "c1".into(),
        snoozed: None,
        goes_on_at: None,
        status: SessionStatus::Running,
        needs_attention: false,
        title: None,
        updated_at: 0,
    };
    let watchers: Vec<Statuses> = app.kept().statuses.values().cloned().collect();
    assert_eq!(watchers.len(), 1);
    assert!(watchers.iter().all(|statuses| statuses(&status)));
    assert_eq!(
        program.told(2).await,
        [pair("user_message_chunk", "Later"), agent_says("On it.")]
    );
    assert_eq!(app.followed(), ["c1"]);
    // While its turn runs, and while a prompt of the program's waits, it stays.
    app.stands("c1", |info| info.status = SessionStatus::Running);
    tokio::time::sleep(Duration::from_secs(4000)).await;
    program.settle().await;
    assert_eq!(app.followed(), ["c1"]);
}

#[tokio::test(start_paused = true)]
async fn a_session_that_falls_behind_reads_what_it_missed() {
    let app = web();
    let mut program = Program::ready(&app, PLAIN).await;
    let prompt = program.prompt("c1", "Work").await;
    program.settle().await;
    app.begins("c1", "t1", "p1", "Work");
    // All at once: the session has had no chance to read any of it.
    for at in 0..(4096 + 100) {
        app.happens("c1", says(&format!("{at} ")));
    }
    assert_eq!(
        app.followed(),
        Vec::<String>::new(),
        "the chat let go of it"
    );
    app.happens("c1", ended("t1", StopReason::EndTurn));
    assert_eq!(
        program.answer(prompt).await,
        Ok(json!({ "stopReason": "end_turn" }))
    );
    let words: Vec<String> = (program.updates.iter())
        .map(|update| {
            update["update"]["content"]["text"]
                .as_str()
                .unwrap_or_default()
                .to_owned()
        })
        .collect();
    let expected: Vec<String> = (0..(4096 + 100)).map(|at| format!("{at} ")).collect();
    assert_eq!(words, expected, "all of it, in order and once");
}

#[tokio::test(start_paused = true)]
async fn the_programs_tool_servers_are_not_started() {
    let app = web();
    let can = json!({ "session": { "notices": {} } });
    let mut program = Program::with(&app, PLAIN, can, Start::default()).await;
    let server = json!({ "name": "x", "command": "x", "args": [], "env": [] });
    let params = json!({ "cwd": folder("/web"), "mcpServers": [server] });
    let answer = program.ask("session/new", params).await.expect("made");
    let note = answer["_meta"]["onghost.dev/note"]
        .as_str()
        .expect("a note");
    assert!(note.contains("does not start"), "{note}");
    assert_eq!(program.told(1).await, [pair("notice", note)]);
}

#[tokio::test(start_paused = true)]
async fn a_program_sets_what_the_link_may_set() {
    let app = web();
    app.kept().options = Some(options("ask"));
    let mut program = Program::ready(&app, APPROVES).await;
    let set = |id: &str, value: &str| json!({ "sessionId": "c1", "configId": id, "value": value });
    // Not opened before, as after a restart of Ghost.
    let answer = program
        .ask("session/set_config_option", set("access", "auto_edit"))
        .await;
    let answer = answer.expect("set");
    let now = |answer: &Value, id: &str| {
        let options = answer["configOptions"].as_array().expect("options").clone();
        let option = options.into_iter().find(|option| option["id"] == id);
        option.map(|option| option["currentValue"].clone())
    };
    assert_eq!(now(&answer, "access"), Some(json!("auto_edit")));
    app.calls();
    let refused = program
        .ask("session/set_config_option", set("access", "full_auto"))
        .await;
    let refused = refused.expect_err("above the link");
    assert_eq!(refused["code"], 403);
    let words = refused["message"].as_str().expect("words");
    assert!(words.contains("full access"), "{words}");
    assert_eq!(app.calls(), Vec::<String>::new());
    // Changed in the window: the program is told all of it.
    if let Some(options) = &mut app.kept().options {
        options.model = Some("large".into());
    }
    app.stands("c1", |info| info.revision = 7);
    let update = program.update().await["update"].clone();
    assert_eq!(update["sessionUpdate"], "config_option_update");
    assert_eq!(now(&update, "model"), Some(json!("large")));
    // The right to approve goes: the agent may be told to ask for more, and that is the end of it.
    program.link.may(PLAIN);
    let answer = program
        .ask("session/set_config_option", set("access", "ask"))
        .await;
    assert_eq!(
        now(&answer.expect("lowered"), "access"),
        None,
        "nothing is left to choose"
    );
    let refused = program
        .ask("session/set_config_option", set("access", "auto_edit"))
        .await;
    assert_eq!(refused.expect_err("above the link")["code"], 403);
    program.link.may(Rights::CHATS);
    let update = program.update().await["update"].clone();
    assert_eq!(update["configOptions"], json!([]));
    let notes = program.link.notes();
    assert_eq!(
        notes[0],
        format!("set {} c1", json!({ "chat": "c1", "access": "auto_edit" }))
    );
}

#[tokio::test(start_paused = true)]
async fn the_list_is_the_links_and_the_newest_first() {
    let app = web();
    for at in 0..60 {
        app.add(&format!("n{at}"), &folder("/web"));
    }
    app.add("elsewhere", &folder("/api"));
    app.add("secret", &folder("/web"));
    app.kept().hidden.insert("secret".into());
    let mut program = Program::ready(&app, PLAIN).await;
    let first = program
        .ask("session/list", json!({}))
        .await
        .expect("a list");
    let ids = |answer: &Value| -> Vec<String> {
        let sessions = answer["sessions"].as_array().expect("sessions");
        let id = |session: &Value| session["sessionId"].as_str().expect("an id").to_owned();
        sessions.iter().map(id).collect()
    };
    assert_eq!(ids(&first).len(), 50);
    assert_eq!(ids(&first)[..2], ["elsewhere", "n59"]);
    assert_eq!(first["sessions"][1]["updatedAt"], "1970-03-02T00:00:00Z");
    let next = json!({ "cursor": first["nextCursor"] });
    let second = program.ask("session/list", next).await.expect("a list");
    assert_eq!(ids(&second).len(), 12);
    assert_eq!(ids(&second).last().map(String::as_str), Some("c1"));
    assert!(second["nextCursor"].is_null());
    let there = json!({ "cwd": folder("/api") });
    let there = program.ask("session/list", there).await.expect("a list");
    assert_eq!(ids(&there), ["elsewhere"]);
}

#[tokio::test(start_paused = true)]
async fn a_title_is_answered_as_ghost_keeps_it() {
    let app = web();
    let mut program = Program::ready(&app, PLAIN).await;
    let params = json!({ "sessionId": "c1", "title": " A title that is long " });
    let answer = program.ask("session/set_title", params).await;
    assert_eq!(answer, Ok(json!({ "title": "A title that" })));
    let params = json!({ "sessionId": "nothing", "title": "x" });
    let answer = program
        .ask("session/set_title", params)
        .await
        .expect_err("unknown");
    assert_eq!(answer["code"], -32002);
}

#[tokio::test(start_paused = true)]
async fn a_program_has_so_many_sessions_and_requests_at_most() {
    let app = web();
    for at in 0..MAX_SESSIONS {
        app.add(&format!("n{at}"), &folder("/web"));
    }
    let mut program = Program::ready(&app, PLAIN).await;
    let resume = |chat: &str| json!({ "sessionId": chat, "cwd": folder("/web") });
    for at in 0..MAX_SESSIONS {
        program
            .ask("session/resume", resume(&format!("n{at}")))
            .await
            .expect("open");
    }
    let refused = program
        .ask("session/resume", resume("c1"))
        .await
        .expect_err("too many");
    assert_eq!(refused["code"], 503);
    program
        .ask("session/close", json!({ "sessionId": "n0" }))
        .await
        .expect("closed");
    program.settle().await;
    program
        .ask("session/resume", resume("c1"))
        .await
        .expect("room again");
    for _ in 0..MAX_OPEN {
        program.prompt("c1", "Work").await;
    }
    program.settle().await;
    let refused = program.prompt("c1", "One too many").await;
    assert_eq!(
        program.answer(refused).await.expect_err("too many")["code"],
        503
    );
}

#[tokio::test(start_paused = true)]
async fn pictures_go_with_the_words() {
    let app = web();
    let mut program = Program::ready(&app, PLAIN).await;
    let blocks = json!([
        { "type": "text", "text": "Like this" },
        { "type": "image", "mimeType": "image/png", "data": "aGk=" },
    ]);
    program
        .request(
            "session/prompt",
            json!({ "sessionId": "c1", "prompt": blocks }),
        )
        .await;
    program.settle().await;
    assert_eq!(
        app.calls(),
        [
            "attach c1",
            "picture c1 picture-1.png",
            "send c1: Like this +a-picture-1.png"
        ]
    );
    let wrong = json!([{ "type": "audio", "mimeType": "audio/wav", "data": "aGk=" }]);
    let refused = program
        .ask(
            "session/prompt",
            json!({ "sessionId": "c1", "prompt": wrong }),
        )
        .await;
    assert_eq!(refused.expect_err("no sound")["code"], -32602);
}

#[tokio::test(start_paused = true)]
async fn when_the_link_ends_so_does_the_connection() {
    let app = web();
    let mut program = Program::ready(&app, PLAIN).await;
    program
        .ask(
            "session/resume",
            json!({ "sessionId": "c1", "cwd": folder("/web") }),
        )
        .await
        .expect("open");
    let prompt = program.prompt("c1", "Work").await;
    program.settle().await;
    // Its owner removed it, or made it anew: what is open ends with why, and so does the
    // connection. The next one begins with the link as it is then.
    let removed = BackendError::new("removed", "This link was removed.");
    program.link.stand(Err(removed));
    let answer = program.answer(prompt).await.expect_err("ended");
    assert_eq!(
        (&answer["code"], &answer["message"]),
        (&json!(403), &json!("This link was removed."))
    );
    assert_eq!(program.read.next_line().await.expect("read"), None);
    program.serving.await.expect("ended");
    assert_eq!(app.followed(), Vec::<String>::new());

    // The service that had it is gone.
    let gone = Way::new(&app, PLAIN);
    let (mine, theirs) = tokio::io::duplex(4096);
    let (read, write) = tokio::io::split(theirs);
    let ended = Ended(gone.app(), gone.moved());
    drop(gone);
    struct Ended(Arc<Fence>, watch::Receiver<u64>);
    impl Link for Ended {
        fn app(&self) -> Arc<Fence> {
            self.0.clone()
        }
        fn moved(&self) -> watch::Receiver<u64> {
            self.1.clone()
        }
        fn note(&self, _: &str, _: &Value, _: Option<&str>, _: Option<&BackendError>) {}
    }
    let read = BufReader::new(read);
    serve(read, write, Arc::new(ended), Start::default()).await;
    let mut lines = BufReader::new(mine).lines();
    assert_eq!(lines.next_line().await.expect("read"), None, "closed");
}

#[test]
fn moments_are_written_as_the_protocol_has_them() {
    for (ms, text) in [
        (0, "1970-01-01T00:00:00Z"),
        (951_782_400_000, "2000-02-29T00:00:00Z"),
        (1_798_617_599_999, "2026-12-30T07:59:59Z"),
        (4_107_542_400_000, "2100-03-01T00:00:00Z"),
        (-1, "1969-12-31T23:59:59Z"),
    ] {
        assert_eq!(utc(ms), text);
    }
}
