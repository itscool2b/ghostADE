//! What happens in a chat, as the protocol says it: one `session/update` for one event. The words
//! for kinds and states are the protocol's own already, since the events were made after it.

use std::path::Path;

use ghost_protocol::{
    NoticeLevel, PlanEntry, PlanPriority, StopReason, ToolCall, ToolContent, ToolLocation,
    ToolUpdate, Truncation, UsageInfo,
};
use serde_json::{Map, Value, json};

/// A piece of text somebody said.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Voice {
    /// Somebody other than this program: the person in Ghost, or Ghost itself.
    User,
    Agent,
    Thought,
}

pub(super) fn chunk(voice: Voice, id: &str, text: &str) -> Value {
    json!({
        "sessionUpdate": match voice {
            Voice::User => "user_message_chunk",
            Voice::Agent => "agent_message_chunk",
            Voice::Thought => "agent_thought_chunk",
        },
        "messageId": id,
        "content": { "type": "text", "text": text },
    })
}

/// Something the program shows beside the conversation, for one that can.
pub(super) fn notice(level: NoticeLevel, title: &str) -> Value {
    json!({
        "sessionUpdate": "notice",
        "severity": match level {
            NoticeLevel::Info => "info",
            NoticeLevel::Warning => "warning",
            NoticeLevel::Error => "error",
        },
        "title": title,
    })
}

/// `folder`: where the chat works, for paths an agent named from there.
pub(super) fn tool_call(call: &ToolCall, folder: &str) -> Value {
    let mut update = json!({
        "sessionUpdate": "tool_call",
        "toolCallId": call.tool_call_id,
        "title": call.title,
        "kind": call.kind,
        "status": call.status,
        "content": contents(&call.content, folder),
        "locations": locations(&call.locations, folder),
    });
    if let Some(name) = &call.tool_name {
        update["name"] = json!(name);
    }
    if let Some(input) = &call.raw_input {
        update["rawInput"] = input.clone();
    }
    update
}

/// Only what changed is in an update; what an update names replaces what was there.
pub(super) fn tool_update(change: &ToolUpdate, folder: &str) -> Value {
    let mut update = Map::new();
    update.insert("sessionUpdate".into(), json!("tool_call_update"));
    update.insert("toolCallId".into(), json!(change.tool_call_id));
    let named = [
        ("title", change.title.as_ref().map(|title| json!(title))),
        ("kind", change.kind.map(|kind| json!(kind))),
        ("status", change.status.map(|status| json!(status))),
        ("name", change.tool_name.as_ref().map(|name| json!(name))),
        ("rawInput", change.raw_input.clone()),
        (
            "content",
            (change.content.as_ref()).map(|content| json!(contents(content, folder))),
        ),
        (
            "locations",
            (change.locations.as_ref()).map(|places| json!(locations(places, folder))),
        ),
    ];
    for (name, value) in named {
        if let Some(value) = value {
            update.insert(name.into(), value);
        }
    }
    Value::Object(update)
}

/// The agent's plan, whole. `items`: the program takes plans in their newer form.
pub(super) fn plan(entries: &[PlanEntry], items: bool) -> Value {
    let entries: Vec<Value> = entries
        .iter()
        .map(|entry| {
            json!({
                "content": entry.content,
                "priority": entry.priority.unwrap_or(PlanPriority::Medium),
                "status": entry.status,
            })
        })
        .collect();
    if items {
        json!({
            "sessionUpdate": "plan_update",
            "plan": { "type": "items", "planId": "plan", "entries": entries },
        })
    } else {
        json!({ "sessionUpdate": "plan", "entries": entries })
    }
}

/// How full the agent's memory of the chat is. The protocol has no word for half of it.
pub(super) fn usage(usage: &UsageInfo) -> Option<Value> {
    let mut update = json!({
        "sessionUpdate": "usage_update",
        "used": usage.context_used?,
        "size": usage.context_size?,
    });
    if let Some(cost) = &usage.cost {
        update["cost"] = json!({ "amount": cost.amount, "currency": cost.currency });
    }
    Some(update)
}

pub(super) fn contents(contents: &[ToolContent], folder: &str) -> Vec<Value> {
    contents
        .iter()
        .map(|content| match content {
            ToolContent::Text { text, truncated } => words(cut(text, truncated.as_ref())),
            ToolContent::Diff {
                path,
                old_text,
                new_text,
                ..
            } => json!({
                "type": "diff",
                "path": absolute(path, folder),
                "oldText": old_text,
                "newText": new_text,
            }),
            // The program has no terminal of this chat's to show: what the command wrote is text.
            ToolContent::Terminal {
                output,
                exit_code,
                truncated,
            } => {
                let mut text = cut(output, truncated.as_ref());
                if let Some(code) = exit_code.filter(|code| *code != 0) {
                    if !text.is_empty() && !text.ends_with('\n') {
                        text.push('\n');
                    }
                    text.push_str(&format!("Exit code {code}."));
                }
                words(text)
            }
        })
        .collect()
}

fn words(text: String) -> Value {
    json!({ "type": "content", "content": { "type": "text", "text": text } })
}

/// A text Ghost keeps whole and shows the start of.
fn cut(text: &str, truncated: Option<&Truncation>) -> String {
    match truncated {
        Some(whole) => format!(
            "{text}\n[The rest of this is in Ghost: {} KB in all.]",
            whole.total_bytes.div_ceil(1024)
        ),
        None => text.to_owned(),
    }
}

pub(super) fn locations(locations: &[ToolLocation], folder: &str) -> Vec<Value> {
    locations
        .iter()
        .map(|place| {
            let mut location = json!({ "path": absolute(&place.path, folder) });
            if let Some(line) = place.line {
                location["line"] = json!(line);
            }
            location
        })
        .collect()
}

/// The protocol's paths are absolute; agents name files from the chat's folder too.
fn absolute(path: &str, folder: &str) -> String {
    let named = Path::new(path);
    if path.is_empty() || named.has_root() || named.is_absolute() || path.contains("://") {
        return path.to_owned();
    }
    let whole = Path::new(folder).join(named);
    let whole = whole.to_string_lossy();
    if cfg!(windows) {
        // Agents write both kinds of slash; a program may compare the path with one of its own.
        whole.replace('/', "\\")
    } else {
        whole.into_owned()
    }
}

/// Why the turn of a program's prompt ended, in the protocol's words; none when it ended with an
/// error, which is an answer of its own.
pub(super) fn stop_reason(reason: StopReason) -> Option<&'static str> {
    match reason {
        StopReason::EndTurn | StopReason::Other => Some("end_turn"),
        StopReason::MaxTokens => Some("max_tokens"),
        StopReason::MaxTurnRequests => Some("max_turn_requests"),
        StopReason::Refusal => Some("refusal"),
        StopReason::Cancelled | StopReason::Interrupted => Some("cancelled"),
        StopReason::Error => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use ghost_protocol::{ToolKind, ToolStatus};

    #[test]
    fn paths_are_whole_ones() {
        let folder = if cfg!(windows) { "C:\\web" } else { "/web" };
        let whole = if cfg!(windows) {
            "C:\\other\\a.rs"
        } else {
            "/other/a.rs"
        };
        assert_eq!(absolute(whole, folder), whole);
        assert_eq!(
            Path::new(&absolute("src/a.rs", folder)),
            Path::new(folder).join("src/a.rs")
        );
        assert_eq!(
            absolute("https://ghost.test/a", folder),
            "https://ghost.test/a"
        );
        assert_eq!(absolute("", folder), "");
    }

    #[test]
    fn a_command_is_told_with_what_it_wrote_and_how_it_ended() {
        let said = |output: &str, exit_code, truncated| {
            let content = [ToolContent::Terminal {
                output: output.into(),
                exit_code,
                truncated,
            }];
            contents(&content, "/web")[0]["content"]["text"].clone()
        };
        assert_eq!(said("ok\n", Some(0), None), "ok\n");
        assert_eq!(said("1 failed", Some(1), None), "1 failed\nExit code 1.");
        assert_eq!(said("", Some(2), None), "Exit code 2.");
        let long = Truncation {
            total_bytes: 5000,
            blob: None,
        };
        assert_eq!(
            said("start", None, Some(long)),
            "start\n[The rest of this is in Ghost: 5 KB in all.]"
        );
    }

    #[test]
    fn an_update_names_only_what_changed() {
        let change = ToolUpdate {
            tool_call_id: "t1".into(),
            status: Some(ToolStatus::Completed),
            title: None,
            kind: None,
            locations: None,
            raw_input: None,
            tool_name: None,
            content: Some(vec![]),
            truncated: None,
            partial: false,
        };
        assert_eq!(
            tool_update(&change, "/web"),
            json!({
                "sessionUpdate": "tool_call_update",
                "toolCallId": "t1",
                "status": "completed",
                "content": [],
            })
        );
        assert_eq!(json!(ToolKind::SwitchMode), "switch_mode");
    }

    #[test]
    fn half_a_reading_of_the_usage_is_none() {
        let mut info = UsageInfo {
            context_used: Some(10),
            ..UsageInfo::default()
        };
        assert_eq!(usage(&info), None);
        info.context_size = Some(100);
        assert_eq!(
            usage(&info),
            Some(json!({ "sessionUpdate": "usage_update", "used": 10, "size": 100 }))
        );
    }
}
