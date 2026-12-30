//! The bots' tools as somebody types them (`docs/command.md`). The tools, their rights and their
//! answers are the bots' own; what differs is what a person leaves out or says otherwise. A task
//! belongs to the project of the folder it is typed in, an answer needs no request's id where one
//! thing waits, and nobody in a terminal is told to "call wait".
//!
//! Nothing is decided here about who may do what: this only reads what the link sees, through the
//! link's fence, and the call that follows passes the same checks as any bot's.

use std::{path::Path, sync::Arc};

use ghost_protocol::{
    GhostEvent, PermissionOptionKind, PermissionRequest, SessionStatus, StopReason,
    session::HistoryItem,
};
use serde_json::{Map, Value, json};

use crate::{
    backend::Backend,
    bot::{self, Answer, NO_APPROVAL, Rights, fence::Fence},
    place,
    render::{self, Waiting},
};

/// The list a link with `rights` has, as the command types it.
pub(super) fn tools(rights: Rights) -> Vec<Value> {
    let mut tools = ghost_door::tools::listed_for(
        ghost_door::tools::Level {
            full: rights.full && !rights.read_only,
            read: rights.read_only,
            version: bot::TOOLS_VERSION,
        },
        rights.ship,
    );
    for tool in &mut tools {
        match tool["name"].as_str() {
            Some("task") => {
                let takes = &mut tool["inputSchema"]["properties"];
                takes["project"]["description"] = json!(
                    "A project's name or id. Without one: the project of the folder you are in."
                );
                if let Some(wait) = takes.get_mut("wait") {
                    wait["description"] = json!("Waits for the work, or for so many seconds.");
                }
                if rights.full {
                    takes["model"] = json!({
                        "type": "string",
                        "description": "The model it starts with, as set lists them.",
                    });
                    takes["access"] = json!({
                        "type": "string",
                        "enum": ["ask", "auto_edit", "full_auto"],
                        "description": "What it may do without asking.",
                    });
                }
            }
            Some("answer") => {
                tool["description"] = json!(
                    "Answers what a chat's agent asks: a permission by the name of one of its choices, yes or no, a question in words. Without words it shows what is asked."
                );
                tool["inputSchema"] = json!({
                    "type": "object",
                    "properties": {
                        "chat": { "type": "string" },
                        "words": {
                            "type": "string",
                            "description": "The answer: a choice by its name, yes or no, or words.",
                        },
                        "request": {
                            "type": "string",
                            "description": "Which request, by its id, where several wait.",
                        },
                        "decline": {
                            "type": "boolean",
                            "description": "Declines it.",
                        },
                        "wait": {
                            "type": "integer",
                            "minimum": 0,
                            "maximum": 200,
                            "description": "Waits for the turn to go on, or for so many seconds.",
                        },
                    },
                    "required": ["chat"],
                });
            }
            _ => {}
        }
    }
    tools
}

/// What the words come to: a call of the tool, or an answer already.
#[derive(Debug, PartialEq)]
pub(super) enum Words {
    Call(Value),
    Said(Answer),
}

/// Fills in what was typed of `tool`, from `cwd`, the folder it was typed in, and from what the
/// chat asks.
pub(super) async fn complete(
    app: &Arc<Fence>,
    tool: &str,
    args: Value,
    cwd: Option<&str>,
) -> Result<Words, Answer> {
    let Value::Object(args) = args else {
        return Ok(Words::Call(args));
    };
    match tool {
        "task" => task(app, args, cwd).await,
        "answer" => answer(app, args).await,
        _ => Ok(Words::Call(Value::Object(args))),
    }
}

fn text<'a>(args: &'a Map<String, Value>, name: &str) -> Option<&'a str> {
    args.get(name)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|text| !text.is_empty())
}

/// A task works in the project of the folder it is typed in.
async fn task(
    app: &Arc<Fence>,
    mut args: Map<String, Value>,
    cwd: Option<&str>,
) -> Result<Words, Answer> {
    let placed = text(&args, "project").is_some() || args.contains_key("cancel");
    let Some(cwd) = cwd.filter(|_| !placed) else {
        return Ok(Words::Call(Value::Object(args)));
    };
    let overview = app.overview().await?;
    let Some(found) = place::locate(&overview, cwd).await else {
        // From the tools' seventh set on a task without a project is a chat without a folder.
        if bot::TOOLS_VERSION >= 7 {
            return Ok(Words::Call(Value::Object(args)));
        }
        return Err(Answer::failed_for(
            "not_found",
            format!(
                "No project that the ghost command sees holds the folder {}. Open it in Ghost first (ghost open .), or name a project (--project).",
                render::cut(cwd, 200)
            ),
        ));
    };
    args.insert("project".into(), json!(found.project.id));
    if found.project.folders.len() > 1 {
        args.insert("folder".into(), json!(found.folder.id));
    }
    // The task works in a copy of its own, where the same folder has another name: it is told
    // which of the project's folders is meant, never the path of the person's own copy.
    if let Some(inside) = inside(found.folder.path.as_deref(), cwd).filter(|_| !found.exact)
        && let Some(goal) = args.get("goal").and_then(Value::as_str)
        && !goal.trim().is_empty()
    {
        let goal = format!("{goal}\n\n(Asked from the folder {inside} of the project.)");
        args.insert("goal".into(), json!(goal));
    }
    Ok(Words::Call(Value::Object(args)))
}

/// Where `folder` lies inside `above`, as it is written in a project: with slashes.
fn inside(above: Option<&str>, folder: &str) -> Option<String> {
    let steps = |path: &str| -> Vec<String> {
        Path::new(path)
            .components()
            .filter_map(|part| match part {
                std::path::Component::Normal(part) => part.to_str().map(str::to_owned),
                _ => None,
            })
            .collect()
    };
    let (above, folder) = (steps(above?), steps(folder));
    let inside = folder
        .get(above.len()..)
        .filter(|inside| !inside.is_empty())?;
    Some(inside.join("/"))
}

/// An answer: which request is meant, and which of its choices the words name.
async fn answer(app: &Arc<Fence>, mut args: Map<String, Value>) -> Result<Words, Answer> {
    let Some(chat) = text(&args, "chat").map(str::to_owned) else {
        return Ok(Words::Call(Value::Object(args)));
    };
    let decline = match args.remove("decline") {
        Some(Value::Bool(decline)) => decline,
        _ => false,
    };
    let page = app.history(&chat, u32::MAX).await?;
    let waiting = render::digest(&page.items).waiting;
    let mut words = match args.remove("words") {
        Some(Value::String(words)) => words.trim().to_owned(),
        _ => String::new(),
    };
    // The bots' way to say it is understood too.
    let said = ["option", "text"]
        .iter()
        .any(|name| args.contains_key(*name));
    let mut named = text(&args, "request").map(str::to_owned);
    if named.is_none() {
        let first = words.split_whitespace().next().unwrap_or_default();
        if waiting.iter().any(|request| request.id() == first) {
            named = Some(first.to_owned());
            words = words[first.len()..].trim_start().to_owned();
        }
    }
    let request = match (&named, waiting.as_slice()) {
        (Some(id), waiting) => waiting
            .iter()
            .find(|request| request.id() == id)
            .ok_or_else(|| {
                Answer::failed_for(
                    "request_not_pending",
                    format!("Nothing waits in chat {chat} under the id {id}."),
                )
            })?,
        (None, []) => {
            return Err(Answer::failed_for(
                "request_not_pending",
                format!("Chat {chat} asks nothing now."),
            ));
        }
        (None, [only]) => only,
        // Which one is meant is asked only when it matters: to show them, all are shown.
        (None, _) if words.is_empty() && !decline && !said => {
            return Ok(Words::Said(
                Answer::ok(asked(&chat, &page.items, None)).about(&chat, false),
            ));
        }
        (None, waiting) => {
            let ids: Vec<&str> = waiting.iter().map(Waiting::id).collect();
            return Err(Answer::failed_for(
                "invalid",
                format!(
                    "Chat {chat} asks {} things. Say which with --request: {}. Without words, ghost answer {chat} shows them.",
                    ids.len(),
                    ids.join(", ")
                ),
            ));
        }
    };
    args.insert("request".into(), json!(request.id()));
    if decline {
        if said || !words.is_empty() {
            return Err(Answer::failed_for(
                "invalid",
                "Give an answer or --decline, not both.",
            ));
        }
        return Ok(Words::Call(Value::Object(args)));
    }
    if words.is_empty() && !said {
        let shown = asked(&chat, &page.items, Some(request));
        return Ok(Words::Said(Answer::ok(shown).about(&chat, false)));
    }
    // Before the words are read: which choices there are is not what is wrong then.
    app.stands()?.may_answer(&chat).map_err(|error| {
        if error.message == NO_APPROVAL {
            Answer::failed_for(
                error.code,
                format!(
                    "The ghost command may not answer what an agent asks, or let one do more without asking. Answer it in Ghost, or allow it on the command's page: Settings, Terminal. To decline it: ghost answer {chat} --decline"
                ),
            )
        } else {
            error.into()
        }
    })?;
    if !said {
        match request {
            Waiting::Permission(request) => {
                args.insert("option".into(), json!(choice(request, &words)?));
            }
            Waiting::Question(_) => {
                args.insert("text".into(), json!(words));
            }
        }
    }
    Ok(Words::Call(Value::Object(args)))
}

/// The option of a permission request that `words` name: its id, its label, or a plain yes or no
/// for the one that holds this once.
fn choice(request: &PermissionRequest, words: &str) -> Result<String, Answer> {
    let is = |text: &str| text.trim().eq_ignore_ascii_case(words);
    let options = &request.options;
    let named = options
        .iter()
        .find(|option| option.option_id == words)
        .or_else(|| options.iter().find(|option| is(&option.label)));
    let meant = || {
        let kind = match words.to_ascii_lowercase().as_str() {
            "yes" | "y" | "allow" | "ok" => PermissionOptionKind::AllowOnce,
            "always" => PermissionOptionKind::AllowAlways,
            "no" | "n" | "deny" | "reject" => PermissionOptionKind::RejectOnce,
            _ => return None,
        };
        // Said of one thing alone: two that would do are asked about.
        let mut fit = options.iter().filter(|option| option.kind == kind);
        fit.next().filter(|_| fit.next().is_none())
    };
    named
        .or_else(meant)
        .map(|option| option.option_id.clone())
        .ok_or_else(|| {
            Answer::failed_for(
                "option_invalid",
                format!(
                    "That is none of its choices. They are: {}.",
                    (options.iter())
                        .map(|option| render::cut(option.label.trim(), 80))
                        .collect::<Vec<_>>()
                        .join("; ")
                ),
            )
        })
}

/// What a chat asks, for somebody who will answer: `one` request, or all of them.
fn asked(chat: &str, items: &[HistoryItem], one: Option<&Waiting>) -> String {
    let asks: Vec<render::Ask> = render::asked(items)
        .into_iter()
        .filter(|ask| one.is_none_or(|one| one.id() == ask.id))
        .collect();
    let mut out = String::new();
    for ask in &asks {
        out.push_str(&ask.words);
        if !ask.words.ends_with('\n') {
            out.push('\n');
        }
        if asks.len() > 1 {
            out.push_str(&format!("(--request {})\n", ask.id));
        }
    }
    out.push_str(&format!(
        "\nAnswer it with: ghost answer {chat} <words>. To decline it: ghost answer {chat} --decline"
    ));
    out
}

/// How a chat stands, for who waited for it, in one word: `working`, `asks`, `failed`, `stopped`
/// or `done`. Nothing for a chat the link does not see any more.
pub(super) async fn state(app: &Arc<Fence>, chat: &str) -> Option<&'static str> {
    let overview = app.overview().await.ok()?;
    let entry = overview.chats.iter().find(|entry| entry.chat.id == chat)?;
    if entry.chat.needs_attention {
        return Some("asks");
    }
    match entry.chat.status {
        SessionStatus::Running | SessionStatus::Starting | SessionStatus::Cancelling => {
            return Some("working");
        }
        SessionStatus::Failed | SessionStatus::AuthRequired => return Some("failed"),
        SessionStatus::Ready | SessionStatus::Stopped | SessionStatus::Stopping => {}
    }
    let page = app.history(chat, u32::MAX).await.ok()?;
    Some(ended(&page.items))
}

/// How the last turn ended.
fn ended(items: &[HistoryItem]) -> &'static str {
    // An error the agent went on after was a remark; the last thing in a turn, it is how it ended.
    let mut trouble = false;
    let mut last = "done";
    for item in items {
        match &item.event {
            GhostEvent::Error { .. } => trouble = true,
            GhostEvent::TurnStarted { .. }
            | GhostEvent::MessageDelta { .. }
            | GhostEvent::ThoughtDelta { .. }
            | GhostEvent::ToolCall(_) => trouble = false,
            GhostEvent::TurnEnded { stop_reason, .. } => {
                last = match stop_reason {
                    StopReason::Cancelled | StopReason::Interrupted => "stopped",
                    StopReason::Error => "failed",
                    _ if trouble => "failed",
                    _ => "done",
                };
                trouble = false;
            }
            _ => {}
        }
    }
    last
}

/// What the tools tell a bot to do next, and what is said in a terminal instead. `{chat}` is the
/// chat the answer is about.
const NEXT: [(&str, &str); 9] = [
    (
        " Ghost tells you when it is all done if this link has a call back; otherwise call wait with this chat.",
        " ghost wait {chat} waits for it.",
    ),
    (
        " If this link has a call back, Ghost tells you when each is done. inbox lists the queue; task with cancel ",
        " ghost inbox lists the queue; ghost task --cancel ",
    ),
    (
        " Call wait for the result.",
        " ghost wait {chat} says what comes of it.",
    ),
    (" Call wait.", " ghost wait {chat} says what comes of it."),
    (": call wait again.", ": ghost wait {chat} waits on."),
    (
        "It waits for an answer; call read for what it asks.",
        "It waits for an answer: ghost read shows what it asks.",
    ),
    ("more; chats lists them.", "more: ghost chats lists them."),
    (
        " Call set with this chat for what it offers, then send again.",
        " ghost set {chat} lists what it offers.",
    ),
    (
        "No agent is ready here. projects lists them.",
        "No agent is ready here. ghost projects lists them.",
    ),
];

/// An answer in the words of somebody who types.
pub(super) fn said(text: &str, chat: Option<&str>) -> String {
    let mut text = text.to_owned();
    for (bot, typed) in NEXT {
        if text.contains(bot) {
            let typed = match (typed.contains("{chat}"), chat) {
                (true, None) => continue,
                (_, chat) => typed.replace("{chat}", chat.unwrap_or_default()),
            };
            text = text.replace(bot, &typed);
        }
    }
    text
}
