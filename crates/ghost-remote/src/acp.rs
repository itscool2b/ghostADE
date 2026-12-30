//! Ghost as an agent: the Agent Client Protocol, spoken to a program on this computer that came by
//! `ghost acp` (`docs/command.md`). A session is a chat and goes by the chat's own id, so the
//! person sees it in Ghost while it works, and a program can open any chat its link sees.
//!
//! Nothing is decided here about who may do what. The program came by a link ([`Link`]), and every
//! step goes through that link's fence ([`crate::bot::fence`]), which asks at that moment whether
//! the link may: what its owner takes away, and a pause, hold from the next step on. What a link
//! may is looked at here only to know what to show: which options to offer, and whether to put to
//! the program what an agent asks. For a link that may not answer, the program is told that the
//! answer is given in Ghost.
//!
//! The tool servers a program names for its session are never started. Each is a command line, and
//! no link may have this computer run one.

mod asks;
mod options;
mod prompt;
mod session;
mod story;
mod updates;
mod wire;

use std::{
    collections::HashMap,
    path::Path,
    sync::{Arc, Mutex, MutexGuard, PoisonError},
    time::Duration,
};

use ghost_door::proof;
use ghost_drivers::jsonrpc::{Incoming, RpcError, codes, parse_line};
use ghost_protocol::workspace::WorkspaceChat;
use serde_json::{Value, json};
use tokio::{
    io::{AsyncBufRead, AsyncWrite},
    sync::{mpsc, watch},
    task::JoinSet,
};

use crate::{
    backend::{Action, Backend, BackendError, Outcome},
    bot::{Most, fence::Fence, hold_access, pick_project},
    place,
    wire::Overview,
};
use session::{Made, Message, Opening};
use story::Shows;
use wire::{Heard, Lines, Out, Reply, error, failed, invalid, refused, unavailable};

/// The protocol's version this speaks.
const VERSION: u64 = 1;
/// Chats one program may have open at once.
const MAX_SESSIONS: usize = 32;
/// Requests that may wait for an answer at once, prompts among them.
const MAX_OPEN: usize = 64;
/// Chats in one answer of `session/list`.
const PAGE: usize = 50;
/// How long the last answers are waited for once the program has nothing more to say, and how long
/// its sessions take to let go of their chats.
const LAST: Duration = Duration::from_secs(15);
const LEAVE: Duration = Duration::from_secs(5);

/// Every request a program can make. No other gets any further, so a new one begins here, and a
/// test asks what it needs of the link (`tests.rs`, `WHAT_IT_TAKES`).
const REQUESTS: [&str; 10] = [
    "initialize",
    "authenticate",
    "session/new",
    "session/list",
    "session/load",
    "session/resume",
    "session/prompt",
    "session/set_config_option",
    "session/set_title",
    "session/close",
];
/// What it can only tell, the same way.
const TOLD: [&str; 2] = ["session/cancel", "$/cancel_request"];

/// What a program is told that named tool servers of its own.
const SERVERS: &str = "Ghost does not start the tool servers a program names. The ones set up in Ghost work in this chat: Settings, MCP servers.";

/// What a program came by: a bot link of this computer, as a rule the command's own.
pub(crate) trait Link: Send + Sync + 'static {
    /// The app as the link reaches it, for one step: always behind the link's own fence, never
    /// the app itself. It is asked for anew each time, so that where a chat lies counts from the
    /// next step on, as what the link may do does.
    fn app(&self) -> Arc<Fence>;
    /// Changes whenever what the link may do may have changed. It ends with the service.
    fn moved(&self) -> watch::Receiver<u64>;
    /// Keeps what the program did or tried, for the link's page: the tool that does the same,
    /// what that would have been given, and the chat it was in.
    fn note(&self, tool: &str, args: &Value, chat: Option<&str>, failed: Option<&BackendError>);
}

/// How the program was started: what `ghost acp` was given.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct Start {
    /// The folder it runs in, for a session that names none.
    pub cwd: Option<String>,
    /// The agent of new chats, and its model.
    pub agent: Option<String>,
    pub model: Option<String>,
    /// One project for every new chat, by its name or id.
    pub project: Option<String>,
}

/// What everything on one connection shares.
struct Shared {
    link: Arc<dyn Link>,
    start: Start,
    out: Out,
    /// Begins every id made here: an answer to a Ghost from before is no answer to this one.
    mark: String,
    /// How many of the program's requests wait for an answer.
    open: watch::Sender<usize>,
    state: Mutex<State>,
    tasks: Mutex<JoinSet<()>>,
}

#[derive(Default)]
struct State {
    /// What the program can show, once it introduced itself.
    shows: Option<Shows>,
    sessions: HashMap<String, Handle>,
    /// The chat each question is about that the program was asked, by the question's id.
    asks: HashMap<String, String>,
    counted: u64,
}

struct Handle {
    number: u64,
    inbox: mpsc::UnboundedSender<Message>,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Speaks to one program until it has nothing more to say, or `link` ends. The chats go on.
pub(crate) async fn serve(
    read: impl AsyncBufRead + Unpin + Send,
    write: impl AsyncWrite + Unpin + Send + 'static,
    link: Arc<dyn Link>,
    start: Start,
) {
    let Some(mark) = proof::random::<8>() else {
        return;
    };
    let (out, mut writing) = Out::new(write);
    let mut moved = link.moved();
    let shared = Arc::new(Shared {
        link,
        start,
        out: out.clone(),
        mark: format!("ghost-{}", proof::encode(&mark)),
        open: watch::Sender::new(0),
        state: Mutex::default(),
        tasks: Mutex::default(),
    });
    let mut lines = Lines::new(read);
    let there = loop {
        tokio::select! {
            heard = lines.next() => match heard {
                Heard::Line(line) if line.trim().is_empty() => {}
                Heard::Line(line) => shared.line(&line),
                Heard::TooLong => out.answer(
                    &Value::Null,
                    Err(error(
                        codes::INVALID_REQUEST,
                        "This message is larger than Ghost takes (8 MB).",
                    )),
                ),
                Heard::End => break true,
            },
            changed = moved.changed() => {
                if changed.is_err() {
                    break false;
                }
                // Every session hears it, and says why when it ends with the link.
                shared.moved();
                if shared.gone() {
                    break false;
                }
            }
            () = out.over() => break false,
        }
    };
    if there {
        // What it asked last is still answered.
        let mut open = shared.open.subscribe();
        let answered = open.wait_for(|open| *open == 0);
        tokio::select! {
            _ = tokio::time::timeout(LAST, answered) => {}
            () = out.over() => {}
        }
    }
    // Every session lets go of its chat, which goes on without it.
    lock(&shared.state).sessions.clear();
    let mut tasks = std::mem::take(&mut *lock(&shared.tasks));
    let left = async { while tasks.join_next().await.is_some() {} };
    let _ = tokio::time::timeout(LEAVE, left).await;
    drop((tasks, shared, out));
    if tokio::time::timeout(LEAVE, &mut writing).await.is_err() {
        writing.abort();
    }
}

impl Shared {
    fn shows(&self) -> Shows {
        lock(&self.state).shows.unwrap_or_default()
    }

    /// The name under which session `number` follows its chat.
    fn owner(&self, number: u64) -> String {
        format!("acp:{}:{number}", self.mark)
    }

    /// An id for a question to the program about `chat`.
    fn ask(&self, chat: &str) -> String {
        let mut state = lock(&self.state);
        state.counted += 1;
        let id = format!("{}-{}", self.mark, state.counted);
        state.asks.insert(id.clone(), chat.to_owned());
        id
    }

    /// The question with this id is answered elsewhere, or gone.
    fn take_back(&self, id: &str) {
        if lock(&self.state).asks.remove(id).is_some() {
            self.out
                .notify("$/cancel_request", json!({ "requestId": id }));
        }
    }

    fn spawn(&self, work: impl Future<Output = ()> + Send + 'static) {
        let mut tasks = lock(&self.tasks);
        while tasks.try_join_next().is_some() {}
        tasks.spawn(work);
    }

    /// Passes `message` on to the session of `chat`, which is opened for it when it is not.
    fn pass(self: &Arc<Self>, chat: &str, made: Option<Made>, message: Message) {
        let mut state = lock(&self.state);
        if !state.sessions.contains_key(chat) {
            if state.sessions.len() >= MAX_SESSIONS {
                drop(state);
                return message.refuse(&unavailable(format!(
                    "This program has {MAX_SESSIONS} sessions open. Close one first."
                )));
            }
            state.counted += 1;
            let number = state.counted;
            let (inbox, messages) = mpsc::unbounded_channel();
            state
                .sessions
                .insert(chat.to_owned(), Handle { number, inbox });
            let session = session::run(Arc::clone(self), chat.to_owned(), number, made, messages);
            self.spawn(session);
        }
        if let Some(handle) = state.sessions.get(chat) {
            let _ = handle.inbox.send(message);
        }
    }

    /// The same for a message that means nothing to a chat which is not open.
    fn pass_open(&self, chat: &str, message: Message) -> Option<Message> {
        match lock(&self.state).sessions.get(chat) {
            Some(handle) => handle.inbox.send(message).err().map(|unsent| unsent.0),
            None => Some(message),
        }
    }

    /// Session `number` of `chat` is over.
    fn forget(&self, chat: &str, number: u64) {
        let mut state = lock(&self.state);
        if state
            .sessions
            .get(chat)
            .is_some_and(|one| one.number == number)
        {
            state.sessions.remove(chat);
        }
    }

    /// Whether the link the program came by is not there any more: it was removed or renewed, or
    /// another workspace is open. One that is paused is, and the program hears of it at each step.
    fn gone(&self) -> bool {
        (self.link.app().stands()).is_err_and(|error| error.code != "paused")
    }

    /// Tells every session that what the link may do may have changed.
    fn moved(&self) {
        for handle in lock(&self.state).sessions.values() {
            let _ = handle.inbox.send(Message::Moved);
        }
    }

    fn line(self: &Arc<Self>, line: &str) {
        for message in parse_line(line) {
            match message {
                Incoming::Request { id, method, params } => self.request(id, &method, params),
                Incoming::Notification { method, params } => self.told(&method, &params),
                Incoming::Response { id, result } => {
                    let Some(ask) = id.as_str() else { continue };
                    let Some(chat) = lock(&self.state).asks.remove(ask) else {
                        continue;
                    };
                    let ask = ask.to_owned();
                    let _ = self.pass_open(&chat, Message::Answered { ask, result });
                }
                Incoming::Invalid { reason } => {
                    let code = if serde_json::from_str::<Value>(line).is_ok() {
                        codes::INVALID_REQUEST
                    } else {
                        codes::PARSE_ERROR
                    };
                    self.out.answer(&Value::Null, Err(error(code, reason)));
                }
            }
        }
    }

    fn told(self: &Arc<Self>, method: &str, params: &Value) {
        // A notification that is not known is nothing to answer.
        if !TOLD.contains(&method) {
            return;
        }
        match method {
            "session/cancel" => {
                if let Some(chat) = params["sessionId"].as_str() {
                    let _ = self.pass_open(chat, Message::Cancel);
                }
            }
            "$/cancel_request" => {
                for handle in lock(&self.state).sessions.values() {
                    let id = params["requestId"].clone();
                    let _ = handle.inbox.send(Message::Withdrawn(id));
                }
            }
            _ => {}
        }
    }

    fn request(self: &Arc<Self>, id: Value, method: &str, mut params: Value) {
        let reply = Reply::new(id, self.out.clone(), &self.open);
        if !REQUESTS.contains(&method) {
            return reply.send(Err(unknown_method(method)));
        }
        if method == "initialize" {
            return reply.send(Ok(self.introduced(&params)));
        }
        if lock(&self.state).shows.is_none() {
            return reply.send(Err(error(
                codes::INVALID_REQUEST,
                "The first request is initialize.",
            )));
        }
        if *self.open.borrow() > MAX_OPEN {
            return reply.send(Err(unavailable("Too many requests at once.")));
        }
        match method {
            "session/new" => {
                let shared = Arc::clone(self);
                return self.spawn(async move { shared.begin(reply, &params).await });
            }
            "session/list" => {
                let shared = Arc::clone(self);
                return self.spawn(async move { reply.send(shared.list(&params).await) });
            }
            "session/set_title" => {
                let shared = Arc::clone(self);
                return self.spawn(async move { reply.send(shared.rename(&params).await) });
            }
            "authenticate" => {
                return reply.send(Err(invalid(
                    "Ghost has nothing to sign in to here. Agents sign in in Ghost.",
                )));
            }
            _ => {}
        }
        let Some(chat) = params["sessionId"].as_str().map(str::to_owned) else {
            return reply.send(Err(invalid("The session's id is missing (sessionId).")));
        };
        let open = |reply, how| Message::Open {
            reply,
            how,
            note: servers(&params),
        };
        match method {
            "session/load" => self.pass(&chat, None, open(reply, Opening::Load)),
            "session/resume" => self.pass(&chat, None, open(reply, Opening::Resume)),
            "session/prompt" => {
                let blocks = params["prompt"].take();
                self.pass(&chat, None, Message::Prompt { reply, blocks });
            }
            "session/set_config_option" => match params["configId"].as_str() {
                Some(id) => {
                    let id = id.to_owned();
                    let value = params["value"].take();
                    self.pass(&chat, None, Message::Set { reply, id, value });
                }
                None => reply.send(Err(invalid("The option's id is missing (configId)."))),
            },
            "session/close" => {
                if let Some(message) = self.pass_open(&chat, Message::Close { reply }) {
                    message.refuse(&wire::gone());
                }
            }
            _ => reply.send(Err(unknown_method(method))),
        }
    }

    fn introduced(&self, params: &Value) -> Value {
        lock(&self.state).shows = Some(Shows::of(&params["clientCapabilities"]));
        json!({
            "protocolVersion": VERSION,
            "agentCapabilities": {
                "loadSession": true,
                "promptCapabilities": { "image": true, "audio": false, "embeddedContext": true },
                "mcpCapabilities": { "http": false, "sse": false },
                "sessionCapabilities": { "list": {}, "resume": {}, "close": {}, "title": {} },
            },
            "agentInfo": {
                "name": "ghost",
                "title": "Ghost",
                "version": env!("CARGO_PKG_VERSION"),
            },
            "authMethods": [],
        })
    }

    async fn begin(self: Arc<Self>, reply: Reply, params: &Value) {
        match self.make(params).await {
            Ok((chat, made)) => {
                let message = Message::Open {
                    reply,
                    how: Opening::New,
                    note: servers(params),
                };
                self.pass(&chat, Some(made), message);
            }
            Err(error) => reply.send(Err(error)),
        }
    }

    /// Makes a chat for a new session.
    async fn make(&self, params: &Value) -> Result<(String, Made), RpcError> {
        let failed = |error| failed(error, None);
        let app = self.link.app();
        let cwd = params["cwd"].as_str().filter(|cwd| !cwd.is_empty());
        let cwd = cwd
            .or(self.start.cwd.as_deref())
            .ok_or_else(|| invalid("Name the folder to work in (cwd)."))?;
        if !Path::new(cwd).is_absolute() {
            return Err(invalid(
                "The folder to work in (cwd) is not an absolute path.",
            ));
        }
        let overview = app.overview().await.map_err(failed)?;
        let agent = self.start.agent.as_deref();
        if let Some(agent) = agent
            && !(overview.agents.iter()).any(|known| known.id == agent && known.available)
        {
            let ready: Vec<&str> = (overview.agents.iter())
                .filter(|known| known.available)
                .map(|known| known.id.as_str())
                .collect();
            return Err(invalid(format!(
                "No agent \"{agent}\" is ready in Ghost. Ready: {}.",
                if ready.is_empty() {
                    "none".to_owned()
                } else {
                    ready.join(", ")
                }
            )));
        }
        let (folder, from) = self.folder(&app, &overview, cwd).await?;
        let made = app.create(&folder, agent).await;
        if let Err(error) = &made {
            // What came of it is noted with its first message; what was refused, here.
            let what = json!({ "folder": folder });
            self.link.note("send", &what, None, Some(error));
        }
        let chat = made.map_err(failed)?.chat.id;
        if let Err(error) = self.settle(&app, &chat).await {
            // Nobody will say anything in it.
            app.put_back(&chat).await;
            return Err(error);
        }
        Ok((chat, Made { app, folder, from }))
    }

    /// Holds a new chat to what the link may approve, and gives it the model asked for.
    async fn settle(&self, app: &Arc<Fence>, chat: &str) -> Result<(), RpcError> {
        let stands = app.stands().map_err(|error| failed(error, None))?;
        let reached: Arc<dyn Backend> = app.clone();
        hold_access(&reached, chat, Most::of(stands.rights))
            .await
            .map_err(|answer| {
                let why = answer.why.unwrap_or("unavailable");
                failed(BackendError::new(why, answer.text), None)
            })?;
        if let Some(model) = &self.start.model {
            let action = Action::SetModel {
                chat_id: chat.to_owned(),
                model: model.clone(),
            };
            app.act(action).await.map_err(|error| failed(error, None))?;
        }
        Ok(())
    }

    /// The project's folder a new chat works in: the one the command was given, else the one
    /// `cwd` is or lies in, else a new project of it. And what the chat's first message says of
    /// `cwd` when the chat works in a folder above it.
    async fn folder(
        &self,
        app: &Arc<Fence>,
        overview: &Overview,
        cwd: &str,
    ) -> Result<(String, Option<String>), RpcError> {
        if let Some(project) = self.start.project.as_deref() {
            let project =
                pick_project(overview, Some(project)).map_err(|answer| invalid(answer.text))?;
            let folder = project.folders.first().ok_or_else(|| {
                invalid(format!("The project \"{}\" has no folder.", project.name))
            })?;
            return Ok((folder.id.clone(), None));
        }
        if let Some(found) = place::locate(overview, cwd).await {
            let from = (!found.exact).then(|| format!("(This is asked from the folder {cwd}.)"));
            return Ok((found.folder.id.clone(), from));
        }
        if place::whole(cwd) {
            return Err(invalid(format!(
                "{cwd} holds everything, and no project is that large. Name a project's folder, or start ghost acp with --project."
            )));
        }
        let project = Action::CreateProject {
            path: cwd.to_owned(),
            name: None,
        };
        let made = app.act(project).await;
        let what = json!({ "path": cwd });
        self.link
            .note("new_project", &what, None, made.as_ref().err());
        match made {
            Ok(Outcome::Project {
                folder_id: Some(folder),
                ..
            }) => Ok((folder, None)),
            Ok(_) => Err(unavailable(format!("Ghost could not open {cwd}."))),
            // One that only reads is told so: a project would not help it.
            Err(error)
                if error.code == "refused"
                    && app.stands().is_ok_and(|now| !now.rights.read_only) =>
            {
                Err(refused(format!(
                    "Ghost has no project for {cwd} that this link sees, and the link may not add one. Its person opens the folder in Ghost once (ghost open \"{cwd}\"), and lets the link see it where the link sees only some projects."
                )))
            }
            Err(error) => Err(failed(error, None)),
        }
    }

    /// The chats the link sees, the newest first.
    async fn list(&self, params: &Value) -> Result<Value, RpcError> {
        let overview = self.link.app().overview().await;
        let overview = overview.map_err(|error| failed(error, None))?;
        let cwd = params["cwd"].as_str();
        let mut chats: Vec<&WorkspaceChat> = (overview.chats.iter())
            .filter(|entry| !entry.archived)
            .filter(|entry| cwd.is_none_or(|cwd| place::same(cwd, &entry.chat.folder)))
            .collect();
        chats.sort_by(|a, b| {
            (b.chat.updated_at.cmp(&a.chat.updated_at)).then_with(|| a.chat.id.cmp(&b.chat.id))
        });
        // The last chat of the page before.
        let from = match params["cursor"].as_str() {
            None => 0,
            Some(cursor) => {
                1 + (chats.iter())
                    .position(|entry| entry.chat.id == cursor)
                    .ok_or_else(|| {
                        invalid("There is no such page. Start again without a cursor.")
                    })?
            }
        };
        let page = &chats[from..chats.len().min(from + PAGE)];
        let sessions: Vec<Value> = page
            .iter()
            .map(|entry| {
                let mut session = json!({
                    "sessionId": entry.chat.id,
                    "cwd": entry.chat.folder,
                    "updatedAt": utc(entry.chat.updated_at),
                });
                if let Some(title) = &entry.chat.title {
                    session["title"] = json!(title);
                }
                session
            })
            .collect();
        let mut answer = json!({ "sessions": sessions });
        if from + page.len() < chats.len()
            && let Some(last) = page.last()
        {
            answer["nextCursor"] = json!(last.chat.id);
        }
        Ok(answer)
    }

    async fn rename(&self, params: &Value) -> Result<Value, RpcError> {
        let chat = params["sessionId"]
            .as_str()
            .ok_or_else(|| invalid("The session's id is missing (sessionId)."))?;
        let title = params["title"].as_str().unwrap_or_default().trim();
        if title.is_empty() {
            return Err(invalid("A title has at least one letter."));
        }
        let action = Action::Rename {
            chat_id: chat.to_owned(),
            title: title.to_owned(),
        };
        let app = self.link.app();
        let done = app.act(action).await;
        let what = json!({ "chat": chat, "title": title });
        (self.link).note("set", &what, Some(chat), done.as_ref().err());
        done.map_err(|error| failed(error, Some(chat)))?;
        // As Ghost keeps it, which may be shorter.
        let kept = app.overview().await.ok().and_then(|overview| {
            let chats = overview.chats.into_iter();
            let mut found = chats.filter(|entry| entry.chat.id == chat);
            found.next().and_then(|entry| entry.chat.title)
        });
        Ok(json!({ "title": kept.unwrap_or_else(|| title.to_owned()) }))
    }
}

fn unknown_method(method: &str) -> RpcError {
    error(
        codes::METHOD_NOT_FOUND,
        format!("Ghost does not know the method {method}."),
    )
}

/// What is said to a program that names tool servers of its own.
fn servers(params: &Value) -> Option<&'static str> {
    params["mcpServers"]
        .as_array()
        .is_some_and(|servers| !servers.is_empty())
        .then_some(SERVERS)
}

/// A moment as ISO 8601 writes it, in UTC.
fn utc(ms: i64) -> String {
    let seconds = ms.div_euclid(1000);
    let (days, of_day) = (seconds.div_euclid(86_400), seconds.rem_euclid(86_400));
    // Days as years, months and days: the year begins in March, so that a leap day is its last,
    // and every 400 years are the same.
    let days = days + 719_468;
    let (era, of_era) = (days.div_euclid(146_097), days.rem_euclid(146_097));
    let year = (of_era - of_era / 1_460 + of_era / 36_524 - of_era / 146_096) / 365;
    let of_year = of_era - (365 * year + year / 4 - year / 100);
    let month = (5 * of_year + 2) / 153;
    let day = of_year - (153 * month + 2) / 5 + 1;
    let month = if month < 10 { month + 3 } else { month - 9 };
    let year = year + era * 400 + i64::from(month <= 2);
    format!(
        "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}Z",
        of_day / 3600,
        of_day / 60 % 60,
        of_day % 60
    )
}

#[cfg(test)]
mod tests;
