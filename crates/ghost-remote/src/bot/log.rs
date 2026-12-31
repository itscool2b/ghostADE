//! What a link's log says of a call: one sentence of Ghost's own words, from the tool, which
//! things it named, and whether it worked. Nothing a bot wrote and nothing an agent wrote is ever
//! in it: a name, a title or a message could be anything, a key too. The chat is kept beside the
//! sentence by its id, and the window shows its title from the chat itself.

use serde_json::Value;

use super::{Answer, rules};

/// Whether a call names `key` with something in it.
fn names(args: &Value, key: &str) -> bool {
    args.get(key).is_some_and(|value| !value.is_null())
}

/// An access level in the words the window has for it; none for anything else.
fn access(args: &Value) -> Option<&'static str> {
    match args.get("access").and_then(Value::as_str) {
        Some("ask") => Some("asking first"),
        Some("auto_edit") => Some("allowing edits"),
        Some("full_auto") => Some("full access"),
        _ => None,
    }
}

/// What a call of `tool` did, or tried to.
pub fn sentence(tool: &str, args: &Value) -> String {
    let plain = rules::of(tool).map_or("Called a tool Ghost does not have", |rule| rule.says);
    let with_access = |did: &str| match access(args) {
        Some(level) => format!("{did}, with {level}"),
        None => did.to_owned(),
    };
    let action = args.get("action").and_then(Value::as_str);
    match tool {
        "send" if names(args, "folder") => with_access("Started a chat"),
        "send" => with_access(plain),
        "task" if names(args, "cancel") => "Took a task off tonight's list".into(),
        "task" if args.get("when").and_then(Value::as_str) == Some("tonight") => {
            "Left a task for tonight".into()
        }
        "answer" if !names(args, "option") && !names(args, "text") => {
            "Declined what a chat asked".into()
        }
        "respond_to_request" if !names(args, "option_id") => "Declined what a chat asked".into(),
        "set" => {
            let mut changed: Vec<String> = [
                ("project", "its project"),
                ("folder", "its folder"),
                ("title", "its title"),
                ("model", "its model"),
                ("thinking", "its thinking"),
            ]
            .into_iter()
            .filter(|(key, _)| names(args, key))
            .map(|(_, what)| what.to_owned())
            .collect();
            if names(args, "access") {
                changed.push(match access(args) {
                    Some(level) => format!("its access to {level}"),
                    None => "its access".into(),
                });
            }
            if args.get("start") == Some(&Value::Bool(true)) {
                changed.push("its agent, started".into());
            }
            match args.get("archived").and_then(Value::as_bool) {
                Some(true) => changed.push("into the archive".into()),
                Some(false) => changed.push("out of the archive".into()),
                None => {}
            }
            if names(args, "agent") {
                changed.push("handed to another agent".into());
            }
            if changed.is_empty() {
                "Looked at a chat's settings".into()
            } else {
                format!("{plain}: {}", changed.join(", "))
            }
        }
        "set_access" => match access(args) {
            Some(level) => format!("{plain} to {level}"),
            None => plain.into(),
        },
        "look" if action.is_some() => match action {
            Some("click") => "Clicked in a chat's browser",
            Some("type") => "Typed in a chat's browser",
            Some("press") => "Pressed a key in a chat's browser",
            Some("open") => "Opened a page in a chat's browser",
            Some("scroll") => "Scrolled a chat's browser",
            Some("tap") => "Tapped a chat's emulator",
            _ => plain,
        }
        .into(),
        "look" if args.get("of").and_then(Value::as_str) == Some("device") => {
            "Took a picture of a chat's emulator".into()
        }
        "memory" if names(args, "markdown") => "Edited a project's memory".into(),
        "usage" if names(args, "switch") => "Switched a chat to another sign-in".into(),
        "memory" if args.get("list") == Some(&Value::Bool(true)) => {
            "Listed a project's notes".into()
        }
        "memory" if names(args, "note") => "Read a project note".into(),
        "plan" | "checks" | "run" | "factory" | "automation" => match (tool, action) {
            ("plan", Some("accept")) => "Accepted a plan",
            ("plan", Some("decline")) => "Declined a plan",
            ("plan", Some("changes")) => "Asked for changes to a plan",
            ("checks", Some("run")) => "Started checks",
            ("checks", Some("fix")) => "Asked an agent to fix failed checks",
            ("run", Some("start")) => "Started the app",
            ("run", Some("stop")) => "Stopped the app",
            ("factory", Some("goal")) => "Gave Software Factory a goal",
            ("factory", Some("pause")) => "Paused Software Factory",
            ("factory", Some("resume")) => "Resumed Software Factory",
            ("automation", Some("make")) => "Made a schedule",
            ("automation", Some("pause")) => "Paused an automation",
            ("automation", Some("run")) => "Started an automation",
            _ => plain,
        }
        .into(),
        "archive_chat" if args.get("archived") == Some(&Value::Bool(false)) => {
            "Took a chat out of the archive".into()
        }
        _ => plain.into(),
    }
}

/// The words a failed call's reason is kept in, by its fixed code; a code without words of its
/// own only says that it did not work.
pub fn reason(why: Option<&str>) -> &'static str {
    match why {
        Some("refused") => "It may not do that.",
        Some("paused") => "It was paused.",
        Some("removed") => "It was removed.",
        Some("day_limit") => "Its starts for the day were used up.",
        Some("not_found") => "There was no such chat, folder or project.",
        Some("request_not_pending") => "Somebody had answered already.",
        Some("invalid") => "What it asked for could not be read.",
        Some("busy") => "Too many calls were running.",
        Some("again") => "It had just asked for the same, so nothing new was started.",
        Some("taken") => "It used one number for two different calls.",
        Some("changed") => "What would happen changed before it was allowed.",
        Some("waits") => "It waits for the person.",
        Some("allowed") => "The person allowed it.",
        Some("declined") => "The person declined.",
        Some("withdrawn") => "It was taken back before anybody answered.",
        Some("unavailable") => "This computer could not do that.",
        _ => "It did not work.",
    }
}

/// The chat a call was about, where its arguments or its answer name one.
pub fn chat(args: &Value, answer: &Answer) -> Option<String> {
    answer.chat.clone().or_else(|| {
        ["chat", "chat_id"]
            .iter()
            .find_map(|key| args.get(key).and_then(Value::as_str))
            .map(str::to_owned)
    })
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn a_sentence_says_what_was_done_and_nothing_a_bot_wrote() {
        for (tool, args, said) in [
            ("inbox", json!({}), "Looked at what needs somebody"),
            ("send", json!({"chat": "c1", "text": "x"}), "Sent a message"),
            (
                "send",
                json!({"folder": "f1", "text": "x", "access": "full_auto"}),
                "Started a chat, with full access",
            ),
            ("task", json!({"goal": "x"}), "Started a task"),
            (
                "task",
                json!({"goal": "x", "when": "tonight"}),
                "Left a task for tonight",
            ),
            (
                "task",
                json!({"cancel": "q1"}),
                "Took a task off tonight's list",
            ),
            (
                "answer",
                json!({"chat": "c1", "request": "r", "option": "allow"}),
                "Answered what a chat asked",
            ),
            (
                "answer",
                json!({"chat": "c1", "request": "r"}),
                "Declined what a chat asked",
            ),
            (
                "respond_to_request",
                json!({"chat_id": "c1", "request_id": "r"}),
                "Declined what a chat asked",
            ),
            (
                "set",
                json!({"chat": "c1", "model": "x", "access": "auto_edit", "archived": true}),
                "Changed a chat: its model, its access to allowing edits, into the archive",
            ),
            ("set", json!({"chat": "c1"}), "Looked at a chat's settings"),
            (
                "set_access",
                json!({"chat_id": "c1", "access": "ask"}),
                "Changed a chat's access to asking first",
            ),
            (
                "look",
                json!({"chat": "c1", "of": "device"}),
                "Took a picture of a chat's emulator",
            ),
            (
                "memory",
                json!({"project": "p1", "markdown": "x"}),
                "Edited a project's memory",
            ),
            (
                "archive_chat",
                json!({"chat_id": "c1", "archived": false}),
                "Took a chat out of the archive",
            ),
            (
                "no_such_tool",
                json!({}),
                "Called a tool Ghost does not have",
            ),
        ] {
            assert_eq!(sentence(tool, &args), said, "{tool} {args}");
        }
    }

    /// Whatever a bot puts in whichever argument, its words are not in the sentence.
    #[test]
    fn no_argument_of_any_tool_reaches_the_log() {
        let secret = ["sk", "1234567890abcdef"].join("-");
        let keys = [
            "chat",
            "chat_id",
            "folder",
            "folder_id",
            "agent",
            "agent_id",
            "text",
            "model",
            "thinking",
            "level",
            "access",
            "goal",
            "project",
            "project_id",
            "when",
            "cancel",
            "option",
            "option_id",
            "request",
            "request_id",
            "title",
            "markdown",
            "path",
            "name",
            "query",
            "of",
            "once",
        ];
        for rule in rules::RULES {
            for key in keys {
                let said = sentence(rule.tool, &json!({ key: secret }));
                assert!(!said.contains(&secret), "{} {key}: {said}", rule.tool);
            }
        }
    }
}
