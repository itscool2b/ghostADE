//! The tools a linked bot calls. Each call is one answer in plain text; a failure is text too,
//! marked as an error, so the bot can read why and try something else.
//!
//! There are two sets. The current one is in [`lean`] and `apps/relay/src/tools.json` describes
//! it to the bot. The first one, here, is what a relay from before it lists
//! (`apps/relay/src/tools-first.json`): a copy of the app and the relay are updated apart, so
//! each answers the other's set.
//!
//! What a link may do is one table ([`rules`]) that every call passes, and one wall around the
//! app ([`fence`]) that whatever a tool does passes again, step by step. The first lines of
//! [`rules`] say what a new tool has to write, and where.

mod checks;
pub mod control;
pub(crate) mod fence;
mod history;
mod lean;
pub mod log;
mod look;
mod mcp;
pub(crate) mod once;
mod place;
mod plan;
pub mod preview;
pub mod project;
pub mod resources;
pub mod rules;
mod ship;
mod uploads;
mod usage;
pub(crate) mod within;

pub(crate) use fence::THE_PERSONS;
pub(crate) use lean::{
    HandedBy, Handover, NIGHT_BUDGET, NIGHT_HOURS, Place, pick_project, queue_task, start_task,
};
pub use rules::{NO_SHIPPING, NOT_ALLOWED, Needs, READ_ONLY};
pub use within::Caller;

use std::{sync::Arc, time::Duration};

use ghost_protocol::session::ChatSummary;
use serde::Deserialize;
use serde_json::Value;

use crate::{
    backend::{Action, Backend, BackendError, ChatOptions, Choice, Outcome, Statuses},
    render,
    wire::Overview,
};

/// The tools every bot link has: following chats and working in them.
pub const CHAT_TOOLS: [&str; 8] = [
    "list_chats",
    "list_projects",
    "read_chat",
    "send_message",
    "wait_for_chat",
    "respond_to_request",
    "stop_chat",
    "start_chat",
];

/// The tools only a full-control link has: the rest of what a person does with chats and
/// projects in the app's window.
pub const FULL_TOOLS: [&str; 13] = [
    "create_project",
    "chat_options",
    "set_model",
    "set_thinking",
    "set_access",
    "switch_agent",
    "rename_chat",
    "archive_chat",
    "start_agent",
    "list_changes",
    "read_change",
    "read_memory",
    "write_memory",
];

/// What a bot link may do, chosen when it is made, changed on its page in Settings, and kept with
/// it (`crate::registry::Bot`). The computer checks it on every call, whatever the relay listed.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct Rights {
    /// Every tool, where a link without it has the chat tools only.
    pub full: bool,
    /// Reads only: nothing that sends, answers, stops or changes.
    pub read_only: bool,
    /// May answer what an agent asks: a permission request or a question. Without it a bot may
    /// only decline: the model that reads what agents write must not be the one that approves
    /// what they do, unless the link's owner chose so. It also sets an access level other than
    /// `ask`, which approves on the person's behalf.
    pub approve: bool,
    /// May set a chat's access to full access (`full_auto`). Only with `full` and `approve`: a chat
    /// that never asks is approved in advance.
    pub full_access: bool,
    /// May commit, push and open pull requests.
    pub ship: bool,
    /// Does so without its owner seeing each one first. Only with `ship`.
    pub ship_unasked: bool,
    /// May show its person a form in its own chat for what an agent asks. The answer is the
    /// person's as far as the bot's app says; Ghost cannot see it, so its owner turns it on.
    pub forms: bool,
}

impl Rights {
    /// A chats link that approves nothing: what a new link is unless its owner chooses more.
    pub const CHATS: Self = Self {
        full: false,
        read_only: false,
        approve: false,
        full_access: false,
        ship: false,
        ship_unasked: false,
        forms: false,
    };
    /// Full control, approving nothing and never turning on full access.
    pub const FULL: Self = Self {
        full: true,
        ..Self::CHATS
    };

    pub fn of(bot: &crate::registry::Bot) -> Self {
        Self {
            full: bot.full,
            read_only: bot.read_only,
            approve: bot.approve,
            full_access: bot.full_access,
            ship: bot.ship,
            ship_unasked: bot.ship_unasked,
            // Only for a bot whose address proved who it is: what a form in its chat says the
            // person answered is that bot's word alone.
            forms: bot.forms && bot.client.as_ref().is_some_and(|client| client.proven),
        }
        .coherent()
    }

    /// The parts that only mean something together, made to fit: a read-only link has no more
    /// than reading, and full access is a choice only full control has, where it may approve too.
    pub fn coherent(self) -> Self {
        if self.read_only {
            return Self {
                read_only: true,
                ..Self::default()
            };
        }
        Self {
            full_access: self.full_access && self.full && self.approve,
            ship_unasked: self.ship_unasked && self.ship,
            ..self
        }
    }
}

/// The tools a read-only link has, in both sets.
pub const READ_TOOLS: [&str; 12] = [
    "usage",
    "checks",
    "find",
    "inbox",
    "chats",
    "projects",
    "read",
    "wait",
    "list_chats",
    "list_projects",
    "read_chat",
    "wait_for_chat",
];
/// What a link that may not approve is told when it tries to.
pub const NO_APPROVAL: &str = "This link may not answer what an agent asks (a permission or a question) or loosen a chat's access: its person does, in Ghost or on their phone. You may decline what it asks (answer with neither option nor text), or tell your person it waits.";
/// What a link that may not turn on full access is told when it tries to.
pub const NO_FULL_ACCESS: &str = "This link may not turn on full access (full_auto). Use ask or auto_edit, or ask your person to change it in Ghost.";

/// The current tools every bot link has, and the ones only a full-control link has.
pub use lean::{CHAT_TOOLS as LEAN_CHAT_TOOLS, FULL_TOOLS as LEAN_FULL_TOOLS};

/// The set of tools this copy of the app answers, which it tells the relay with its bot links.
/// A relay that knows the number lists that set; one that does not lists the first.
pub const TOOLS_VERSION: u32 = 7;

/// Whether `tool` is one the relay offers at all. A name outside is refused before anything runs.
pub fn known(tool: &str) -> bool {
    rules::of(tool).is_some()
}

/// Whether a link with `rights` may call `tool` at all ([`rules::RULES`]). What a call asks for
/// (an approval, full access, a project, a start) is checked where it reaches the app ([`fence`]).
pub fn allowed(tool: &str, rights: Rights) -> bool {
    rules::of(tool).is_some_and(|rule| rule.needs.met_by(rights))
}

/// Why a link with `rights` may not call `tool`, in words for its bot.
pub fn refusal(tool: &str, rights: Rights) -> &'static str {
    rules::of(tool).map_or(NOT_ALLOWED, |rule| rule.needs.refusal(rights))
}

/// The longest project memory a bot may write, in bytes: the app's own limit for the brief, which
/// is the part of memory a bot reads and writes (every chat of the project receives it).
const MAX_MEMORY: usize = 4 * 1024;
/// How much of one side of a change is shown.
const MAX_DIFF: usize = 24 * 1024;

const LISTED_CHATS: usize = 60;
/// The longest message a bot may send, in bytes.
const MAX_TEXT: usize = 64 * 1024;
const WAIT_DEFAULT: u64 = 30;
const WAIT_MAX: u64 = 45;

#[derive(Debug, PartialEq, Eq)]
pub struct Answer {
    pub text: String,
    pub error: bool,
    /// The chat the call was about, when it was about one: the link's bot has now been told
    /// how that chat stands, so it is not told again of the same state (`crate::callback`).
    pub chat: Option<String>,
    /// The call started the chat, sent to it or answered it: the link is told about that chat
    /// from now on.
    pub acted: bool,
    /// The call started a task (`task`): the service keeps it, to start its review when the
    /// work is done. Boxed, as the picture is: an answer travels in every `Result` here.
    pub task: Option<Box<crate::registry::Task>>,
    /// A picture that goes with the text (`look`).
    pub image: Option<Box<crate::backend::Picture>>,
    /// Why it did not work, as one of a few fixed words ([`log::reason`]): what the link's log may
    /// keep. The text may name anything, so the log never holds it.
    pub why: Option<&'static str>,
    /// What the log says of the call, where the tool's own words would not be true: it only asked.
    pub says: Option<&'static str>,
    /// The signals it says (`inbox`), by their numbers: its bot has them once it has the answer.
    pub heard: Box<[i64]>,
}

impl Answer {
    pub(crate) fn ok(text: impl Into<String>) -> Self {
        Self {
            text: text.into(),
            error: false,
            chat: None,
            acted: false,
            task: None,
            image: None,
            why: None,
            says: None,
            heard: Box::default(),
        }
    }

    pub(crate) fn failed(text: impl Into<String>) -> Self {
        Self {
            error: true,
            ..Self::ok(text)
        }
    }

    /// A failure whose reason the link's log can say.
    pub(crate) fn failed_for(why: &'static str, text: impl Into<String>) -> Self {
        Self {
            why: Some(why),
            ..Self::failed(text)
        }
    }

    /// The link may not do that.
    fn refused(text: impl Into<String>) -> Self {
        Self::failed_for("refused", text)
    }

    /// The same answer, as one about `chat`.
    pub(crate) fn about(mut self, chat: &str, acted: bool) -> Self {
        self.chat = Some(chat.to_owned());
        self.acted = acted;
        self
    }
}

impl From<BackendError> for Answer {
    fn from(error: BackendError) -> Self {
        Self::failed_for(error.code, error.message)
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Nothing {}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ChatOnly {
    chat_id: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Read {
    chat_id: String,
    turns: Option<u8>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Send {
    chat_id: String,
    text: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Wait {
    chat_id: String,
    timeout_seconds: Option<u64>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Respond {
    chat_id: String,
    request_id: String,
    option_id: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Start {
    folder_id: String,
    agent_id: Option<String>,
    text: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct NewProject {
    path: String,
    name: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Model {
    chat_id: String,
    model: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Thinking {
    chat_id: String,
    level: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Access {
    chat_id: String,
    access: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Switch {
    chat_id: String,
    agent_id: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Rename {
    chat_id: String,
    title: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Archive {
    chat_id: String,
    archived: Option<bool>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Change {
    chat_id: String,
    path: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ProjectOnly {
    project_id: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Memory {
    project_id: String,
    markdown: String,
}

fn arguments<T: for<'de> Deserialize<'de>>(args: &Value) -> Result<T, Answer> {
    // A bot may send no arguments at all for a tool that takes none.
    let args = if args.is_null() {
        Value::Object(Default::default())
    } else {
        args.clone()
    };
    serde_json::from_value(args).map_err(|error| {
        Answer::failed_for(
            "invalid",
            format!("The tool's arguments are not valid: {error}."),
        )
    })
}

fn message(text: &str) -> Result<(), Answer> {
    if text.trim().is_empty() {
        Err(Answer::failed("The message is empty."))
    } else if text.len() > MAX_TEXT {
        Err(Answer::failed(
            "The message is too long. Keep it under 64 KiB.",
        ))
    } else {
        Ok(())
    }
}

/// Runs one tool call. `owner` is unique to the call: whatever it watches is released at the end.
/// `full` is the link's level; a tool above it is refused here too, whoever let the call through.
/// The most a chat started by a bot's call or an automation may do without asking. A new chat
/// takes its project's default access, which its person may have set to approve edits or
/// everything; what started the chat may approve less, and the chat must not do more than it
/// could approve.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Most {
    /// Ask before every edit and command: a link that may not approve, and every automation,
    /// whose agent reads what a service outside sent.
    Ask,
    /// Edit without asking, ask before commands: a link that may approve but not give full
    /// access.
    AutoEdit,
    /// The project's default, whatever it is: a link that may give full access.
    Anything,
}

impl Most {
    /// What a link's chats may do without asking: no more than the link may approve.
    pub fn of(rights: Rights) -> Self {
        let rights = rights.coherent();
        if !rights.approve {
            Self::Ask
        } else if !rights.full_access {
            Self::AutoEdit
        } else {
            Self::Anything
        }
    }
}

/// Holds a chat just made to `most`, before anything is sent to it. Its access is read first
/// and lowered only when it is above `most`; a backend that cannot say leaves it. When it
/// cannot be lowered, nothing must be sent: the error says so.
pub(crate) async fn hold_access(
    backend: &Arc<dyn Backend>,
    chat_id: &str,
    most: Most,
) -> Result<(), Answer> {
    let lowered = match most {
        Most::Anything => return Ok(()),
        Most::Ask => "ask",
        Most::AutoEdit => "auto_edit",
    };
    // What it is now: lowered only when above; when the backend does not say (a stand-in), left;
    // when it cannot be read at all, lowered all the same.
    let above = match backend
        .act(Action::Options {
            chat_id: chat_id.to_owned(),
        })
        .await
    {
        Ok(Outcome::Options(options)) => matches!(
            (most, options.access_mode.as_deref()),
            (Most::Ask, Some("auto_edit" | "full_auto")) | (Most::AutoEdit, Some("full_auto"))
        ),
        Ok(_) => false,
        Err(_) => true,
    };
    if !above {
        return Ok(());
    }
    backend
        .act(Action::SetAccess {
            chat_id: chat_id.to_owned(),
            access: lowered.into(),
        })
        .await
        .map(|_| ())
        .map_err(|error| {
            Answer::failed_for(
                error.code,
                format!(
                    "Chat {chat_id} was made, but its access could not be held to {lowered}, so nothing was sent to it: {}",
                    error.message
                ),
            )
        })
}

/// The computer as what the person did not ask for reaches it ([`Backend::for_links`]).
pub(crate) fn for_links(backend: &Arc<dyn Backend>) -> Arc<dyn Backend> {
    backend.for_links().unwrap_or_else(|| Arc::clone(backend))
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Wake {
    pub kind: Option<String>,
    pub url: Option<String>,
    pub key: Option<String>,
    pub proof: Option<String>,
}

// Events subscriptions carry a verified callback address and a short-lived key.
// Never derive Debug or Serialize for them.
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Subscription {
    pub url: String,
    pub secret: Option<String>,
    pub cursor: Option<String>,
    pub ttl_ms: Option<u64>,
    pub max_age_ms: Option<i64>,
    #[serde(default)]
    pub remove: bool,
}
/// A stateless page of MCP activity for the link itself.
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Poll {
    pub cursor: Option<String>,
    pub max_events: Option<u32>,
    pub max_age_ms: Option<i64>,
}

/// A bot link's own queue of work for tonight, as its calls reach it (`task` with
/// `when: "tonight"` or `cancel`, and `inbox`). The service keeps it.
pub trait Later: std::marker::Send + Sync {
    /// Queues `item` for this link, or says why not.
    fn queue(&self, item: crate::registry::Queued) -> Result<(), String>;
    /// Takes this link's queued `id` off; false when it has none such.
    fn cancel(&self, id: &str) -> bool;
    /// What this link left for tonight, oldest first.
    fn queued(&self) -> Vec<crate::registry::Queued>;
    /// The call comes from the `ghost` command: a person or their script, not an assistant.
    fn typed(&self) -> bool {
        false
    }
    /// Shows this link's person in `chat` what `act` would do, and does it once they allow it
    /// ([`preview`]). Answers at once: that it waits, or what came of it where the link may do it
    /// unasked.
    fn ask_first<'a>(
        &'a self,
        _chat: &'a str,
        _act: Arc<dyn preview::Act>,
    ) -> crate::backend::BoxFuture<'a, Answer> {
        Box::pin(async { Answer::refused("Nobody can be asked for that here.") })
    }
    /// What came of what this link asked its person for in the last day, oldest first: the chat,
    /// and what to say of it.
    fn outcomes(&self) -> Vec<(String, String)> {
        Vec::new()
    }
    fn answer_assistant(
        &self,
        _chat: String,
        _request: String,
        _text: String,
    ) -> crate::backend::BoxFuture<'_, Answer> {
        Box::pin(async { Answer::failed("Only a linked assistant can answer that question.") })
    }
    fn daily_brief(
        &self,
    ) -> crate::backend::BoxFuture<'_, Result<Answer, crate::backend::BackendError>> {
        Box::pin(async { Ok(Answer::failed("Daily briefs need a bot link.")) })
    }
    fn subscription(&self, _request: Subscription) -> crate::backend::BoxFuture<'_, Answer> {
        Box::pin(async { Answer::failed("unavailable") })
    }
    fn wake(&self, _request: Wake) -> crate::backend::BoxFuture<'_, Answer> {
        Box::pin(async { Answer::failed("Settings on the computer manage callbacks.") })
    }
    /// What this link has not heard of yet, oldest first, each thing once.
    fn missed(&self) -> crate::backend::BoxFuture<'_, Vec<crate::signals::Item>> {
        Box::pin(async { Vec::new() })
    }
    fn poll(
        &self,
        _page: Poll,
    ) -> crate::backend::BoxFuture<'_, Result<Answer, crate::backend::BackendError>> {
        Box::pin(async {
            Err(crate::backend::BackendError::new(
                "unavailable",
                "This computer does not keep events.",
            ))
        })
    }
    /// Whether this link's bot is told by itself when something happens.
    fn woken(&self) -> bool {
        false
    }
}

pub async fn call(
    backend: &Arc<dyn Backend>,
    owner: &str,
    tool: &str,
    args: &Value,
    rights: Rights,
    later: &dyn Later,
) -> Answer {
    let rights = rights.coherent();
    if known(tool) && !allowed(tool, rights) {
        return Answer::refused(refusal(tool, rights));
    }
    let answer =
        if tool == "ship" || lean::CHAT_TOOLS.contains(&tool) || lean::FULL_TOOLS.contains(&tool) {
            lean::run(backend, owner, tool, args, rights, later).await
        } else {
            run(backend, owner, tool, args, rights).await
        };
    match answer {
        Ok(answer) | Err(answer) => answer,
    }
}

/// One full-control action, answered in words.
async fn act(backend: &Arc<dyn Backend>, action: Action) -> Result<Answer, Answer> {
    Ok(Answer::ok(outcome(backend.act(action).await?)))
}

fn outcome(outcome: Outcome) -> String {
    match outcome {
        Outcome::Done(text) => text,
        Outcome::Project {
            id,
            name,
            folder_id,
        } => match folder_id {
            Some(folder) => format!(
                "Created project \"{name}\" ({id}). Its folder id is {folder}: start a chat there with start_chat."
            ),
            None => {
                format!("Created project \"{name}\" ({id}). Call list_projects for its folder.")
            }
        },
        Outcome::Chat { id } => format!(
            "Done. The chat to use from here is {id}. Send its next message with send_message."
        ),
        Outcome::Options(options) => chat_options(&options),
        Outcome::Changes { files, unavailable } => {
            if let Some(reason) = unavailable {
                return format!("The changes are not available: {reason}");
            }
            if files.is_empty() {
                return "The last turn changed no files.".into();
            }
            let mut text = format!("{} changed in the last turn:\n", count(files.len(), "file"));
            for (path, kind) in files.iter().take(200) {
                text.push_str(&format!("- {path} ({kind})\n"));
            }
            if files.len() > 200 {
                text.push_str(&format!("and {} more.\n", files.len() - 200));
            }
            text.push_str("Read one by its path.");
            text
        }
        Outcome::Diff {
            before,
            after,
            binary,
            truncated,
        } => {
            if binary {
                return "That file is binary: there is nothing to show.".into();
            }
            let side = |name: &str, text: Option<String>| match text {
                None => format!("{name}: the file did not exist.\n"),
                Some(text) => format!("{name}:\n{}\n", render::cut(&text, MAX_DIFF)),
            };
            format!(
                "{}{}{}",
                side("Before", before),
                side("After", after),
                if truncated {
                    "The file is larger than what is kept; this is its start.\n"
                } else {
                    ""
                }
            )
        }
        Outcome::Memory { markdown, .. } => {
            if markdown.trim().is_empty() {
                "This project's memory is empty.".into()
            } else {
                format!("This project's memory:\n\n{markdown}")
            }
        }
    }
}

fn count(number: usize, noun: &str) -> String {
    format!("{number} {noun}{}", if number == 1 { "" } else { "s" })
}

fn chat_options(options: &ChatOptions) -> String {
    let list = |title: &str, tool: &str, choices: &[Choice], current: &Option<String>| {
        if choices.is_empty() {
            return format!("{title}: this agent offers no choice here.\n");
        }
        let mut text = format!("{title} (change with {tool}):\n");
        for choice in choices.iter().take(60) {
            let chosen = current.as_deref() == Some(choice.value.as_str());
            text.push_str(&format!(
                "- {}{}{}\n",
                choice.value,
                if choice.name == choice.value {
                    String::new()
                } else {
                    format!(" ({})", choice.name)
                },
                if chosen { " [current]" } else { "" }
            ));
        }
        text
    };
    format!(
        "{}{}{}",
        list("Models", "set_model", &options.models, &options.model),
        list(
            "Thinking levels",
            "set_thinking",
            &options.thinking,
            &options.thinking_level
        ),
        list(
            "Access",
            "set_access",
            &options.access,
            &options.access_mode
        ),
    )
}

async fn run(
    backend: &Arc<dyn Backend>,
    owner: &str,
    tool: &str,
    args: &Value,
    rights: Rights,
) -> Result<Answer, Answer> {
    match tool {
        "list_chats" => {
            arguments::<Nothing>(args)?;
            Ok(Answer::ok(chats(&backend.overview().await?)))
        }
        "list_projects" => {
            arguments::<Nothing>(args)?;
            Ok(Answer::ok(projects(&backend.overview().await?)))
        }
        "read_chat" => {
            let args: Read = arguments(args)?;
            let turns = usize::from(args.turns.unwrap_or(2).clamp(1, 10));
            Ok(Answer::ok(read(backend, &args.chat_id, turns).await?))
        }
        "send_message" => {
            let args: Send = arguments(args)?;
            message(&args.text)?;
            let ack = backend
                .send_unattended(&args.chat_id, args.text, Vec::new(), None)
                .await?;
            Ok(Answer::ok(if ack.queued {
                "Queued: the agent is working, and gets this message when its turn ends. Call wait_for_chat for the result."
            } else {
                "Sent: the agent is working on it. Call wait_for_chat for the result."
            }))
        }
        "wait_for_chat" => {
            let args: Wait = arguments(args)?;
            let seconds = args
                .timeout_seconds
                .unwrap_or(WAIT_DEFAULT)
                .clamp(1, WAIT_MAX);
            let result = wait(backend, owner, &args.chat_id, Duration::from_secs(seconds)).await;
            backend.release(owner);
            Ok(Answer::ok(result?))
        }
        "respond_to_request" => {
            let args: Respond = arguments(args)?;
            match args.option_id {
                Some(_) if !rights.approve => Err(Answer::refused(NO_APPROVAL)),
                Some(option) => {
                    backend
                        .permission(&args.chat_id, &args.request_id, Some(option))
                        .await?;
                    Ok(Answer::ok(
                        "Answered. The agent continues; call wait_for_chat.",
                    ))
                }
                None => {
                    // Without an option the request is declined, whichever kind it is.
                    match backend
                        .permission(&args.chat_id, &args.request_id, None)
                        .await
                    {
                        Err(error) if error.not_pending() => {
                            backend
                                .answer(&args.chat_id, &args.request_id, None)
                                .await?;
                        }
                        other => other?,
                    }
                    Ok(Answer::ok(
                        "Declined. Send a message to tell the agent what to do instead.",
                    ))
                }
            }
        }
        "stop_chat" => {
            let args: ChatOnly = arguments(args)?;
            backend.interrupt(&args.chat_id).await?;
            Ok(Answer::ok("Stopping the turn."))
        }
        "start_chat" => {
            let args: Start = arguments(args)?;
            message(&args.text)?;
            let created = backend
                .create(&args.folder_id, args.agent_id.as_deref())
                .await?;
            let id = created.chat.id;
            hold_access(backend, &id, Most::of(rights)).await?;
            match backend
                .send_unattended(&id, args.text, Vec::new(), None)
                .await
            {
                Ok(_) => Ok(Answer::ok(format!(
                    "Started chat {id} with {}. The agent is working on the message; call wait_for_chat with this chat id.",
                    created.chat.agent_name
                ))),
                Err(error) => Err(Answer::failed_for(
                    error.code,
                    format!(
                        "Chat {id} was created, but its first message was not sent: {} Send it with send_message.",
                        error.message
                    ),
                )),
            }
        }
        "create_project" => {
            let args: NewProject = arguments(args)?;
            if args.path.trim().is_empty() {
                return Err(Answer::failed(
                    "Give the folder's full path on the computer.",
                ));
            }
            act(
                backend,
                Action::CreateProject {
                    path: args.path,
                    name: args.name.filter(|name| !name.trim().is_empty()),
                },
            )
            .await
        }
        "chat_options" => {
            let args: ChatOnly = arguments(args)?;
            act(
                backend,
                Action::Options {
                    chat_id: args.chat_id,
                },
            )
            .await
        }
        "set_model" => {
            let args: Model = arguments(args)?;
            act(
                backend,
                Action::SetModel {
                    chat_id: args.chat_id,
                    model: args.model,
                },
            )
            .await
        }
        "set_thinking" => {
            let args: Thinking = arguments(args)?;
            act(
                backend,
                Action::SetThinking {
                    chat_id: args.chat_id,
                    level: args.level,
                },
            )
            .await
        }
        "set_access" => {
            let args: Access = arguments(args)?;
            if !matches!(args.access.as_str(), "ask" | "auto_edit" | "full_auto") {
                return Err(Answer::failed(
                    "access is one of ask, auto_edit and full_auto.",
                ));
            }
            // Any level that asks less than "ask" approves on the person's behalf.
            if args.access != "ask" && !rights.approve {
                return Err(Answer::refused(NO_APPROVAL));
            }
            if args.access == "full_auto" && !rights.full_access {
                return Err(Answer::refused(NO_FULL_ACCESS));
            }
            act(
                backend,
                Action::SetAccess {
                    chat_id: args.chat_id,
                    access: args.access,
                },
            )
            .await
        }
        "switch_agent" => {
            let args: Switch = arguments(args)?;
            act(
                backend,
                Action::SwitchAgent {
                    chat_id: args.chat_id,
                    agent_id: args.agent_id,
                },
            )
            .await
        }
        "rename_chat" => {
            let args: Rename = arguments(args)?;
            if args.title.trim().is_empty() {
                return Err(Answer::failed("The title is empty."));
            }
            act(
                backend,
                Action::Rename {
                    chat_id: args.chat_id,
                    title: args.title,
                },
            )
            .await
        }
        "archive_chat" => {
            let args: Archive = arguments(args)?;
            act(
                backend,
                Action::Archive {
                    chat_id: args.chat_id,
                    archived: args.archived.unwrap_or(true),
                },
            )
            .await
        }
        "start_agent" => {
            let args: ChatOnly = arguments(args)?;
            act(
                backend,
                Action::StartAgent {
                    chat_id: args.chat_id,
                },
            )
            .await
        }
        "list_changes" => {
            let args: ChatOnly = arguments(args)?;
            act(
                backend,
                Action::Changes {
                    chat_id: args.chat_id,
                },
            )
            .await
        }
        "read_change" => {
            let args: Change = arguments(args)?;
            act(
                backend,
                Action::Diff {
                    chat_id: args.chat_id,
                    path: args.path,
                },
            )
            .await
        }
        "read_memory" => {
            let args: ProjectOnly = arguments(args)?;
            act(
                backend,
                Action::ReadMemory {
                    project_id: args.project_id,
                },
            )
            .await
        }
        "write_memory" => {
            let args: Memory = arguments(args)?;
            if args.markdown.len() > MAX_MEMORY {
                return Err(Answer::failed(
                    "Project memory holds at most 4 KiB here, because every chat receives it. Shorten it.",
                ));
            }
            act(
                backend,
                Action::WriteMemory {
                    project_id: args.project_id,
                    markdown: args.markdown,
                },
            )
            .await
        }
        _ => Err(Answer::failed("There is no such tool.")),
    }
}

fn find<'a>(overview: &'a Overview, chat_id: &str) -> Result<&'a ChatSummary, Answer> {
    overview
        .chats
        .iter()
        .map(|entry| &entry.chat)
        .find(|chat| chat.id == chat_id)
        .ok_or_else(|| Answer::failed_for("not_found", fence::NO_CHAT))
}

async fn read(backend: &Arc<dyn Backend>, chat_id: &str, turns: usize) -> Result<String, Answer> {
    let overview = backend.overview().await?;
    let chat = find(&overview, chat_id)?;
    let page = backend.history(chat_id, u32::MAX).await?;
    backend.shown(chat, &page.items);
    Ok(render::chat(chat, &page.items, turns))
}

/// Waits until the chat is between turns or asks for something, then reads its last turn.
async fn wait(
    backend: &Arc<dyn Backend>,
    owner: &str,
    chat_id: &str,
    timeout: Duration,
) -> Result<String, Answer> {
    // Watch before looking, so a change between the two is not missed.
    let (changed, mut changes) = tokio::sync::watch::channel(());
    let watched = chat_id.to_owned();
    let statuses: Statuses = Arc::new(move |update| {
        if update.chat_id == watched {
            let _ = changed.send(());
        }
        !changed.is_closed()
    });
    backend.watch(owner, statuses)?;
    let deadline = tokio::time::Instant::now() + timeout;
    let timed_out = loop {
        let overview = backend.overview().await?;
        if render::settled(find(&overview, chat_id)?, backend.only_bots_ask(chat_id)) {
            break false;
        }
        match tokio::time::timeout_at(deadline, changes.changed()).await {
            Ok(Ok(())) => {}
            // The watch ended (another profile opened): report what is known now.
            Ok(Err(_)) => break false,
            Err(_) => break true,
        }
    };
    let text = read(backend, chat_id, 1).await?;
    Ok(if timed_out {
        format!(
            "Still working after {} seconds. Call wait_for_chat again to keep waiting.\n\n{text}",
            timeout.as_secs()
        )
    } else {
        text
    })
}

fn chats(overview: &Overview) -> String {
    let open: Vec<_> = overview
        .chats
        .iter()
        .filter(|entry| !entry.archived)
        .collect();
    if open.is_empty() {
        return format!(
            "No chats are open on {}. Use list_projects and start_chat to start one.",
            overview.host_name
        );
    }
    let mut out = format!(
        "Chats on {}, most recently active first:\n",
        overview.host_name
    );
    for entry in open.iter().take(LISTED_CHATS) {
        let project = overview
            .projects
            .iter()
            .find(|project| project.id == entry.project_id)
            .map_or("no project", |project| project.name.as_str());
        out.push_str(&format!(
            "- {} \"{}\" in {} with {}: {}\n",
            entry.chat.id,
            render::title(&entry.chat),
            project,
            entry.chat.agent_name,
            render::listed(&entry.chat, crate::host::now())
        ));
    }
    if open.len() > LISTED_CHATS {
        out.push_str(&format!("And {} older chats.\n", open.len() - LISTED_CHATS));
    }
    out
}

fn projects(overview: &Overview) -> String {
    let mut out = String::new();
    if overview.projects.is_empty() {
        out.push_str("There are no projects yet. Its owner adds one in Ghost.\n");
    }
    for project in &overview.projects {
        out.push_str(&format!("Project \"{}\"", project.name));
        if let Some(agent) = &project.default_agent {
            out.push_str(&format!(" (usual agent: {agent})"));
        }
        out.push('\n');
        for folder in &project.folders {
            out.push_str(&format!(
                "- folder {}: {}\n",
                folder.id, folder.display_name
            ));
        }
    }
    out.push_str("\nAgents:\n");
    for agent in &overview.agents {
        out.push_str(&format!(
            "- {}: {}{}\n",
            agent.id,
            agent.name,
            if agent.available {
                ""
            } else {
                " (not ready on this computer)"
            }
        ));
    }
    if let Some(agent) = &overview.default_agent {
        out.push_str(&format!(
            "New chats use {agent} unless the project names another.\n"
        ));
    }
    out
}
