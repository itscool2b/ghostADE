//! Structured reads for MCP hosts. All data comes through the same scoped backend as read.
//! A card never parses text from an agent to find a chat, a request or an action.
use super::{Answer, Rights, find};
use crate::{
    backend::Backend,
    render::{self, Waiting},
};
use ghost_protocol::{
    PermissionOptionKind, SessionStatus, StopReason, UiPrompt, session::HistoryItem,
};
use serde_json::{Value, json};
use std::sync::Arc;

pub(super) async fn snapshot(
    backend: &Arc<dyn Backend>,
    chat: &str,
    rights: Rights,
    card: bool,
) -> Result<Answer, Answer> {
    let overview = backend.overview().await?;
    let row = find(&overview, chat)?;
    let page = backend.history(chat, u32::MAX).await?;
    let items = &page.items;
    let digest = render::digest(items);
    let last = digest.turns.last();
    let busy = matches!(
        row.status,
        SessionStatus::Starting | SessionStatus::Running | SessionStatus::Cancelling
    );
    let state = match (busy, row.status, last.and_then(|turn| turn.ended)) {
        (true, _, _) => "working",
        (_, SessionStatus::Failed | SessionStatus::AuthRequired, _) => "failed",
        (_, _, Some(StopReason::Cancelled | StopReason::Interrupted)) => "cancelled",
        (_, _, Some(StopReason::Error | StopReason::Refusal)) => "failed",
        _ => "completed",
    };
    let question = if row.needs_attention && may_show(backend, chat, rights).await {
        digest.waiting.iter().find_map(form)
    } else {
        None
    };
    let mut snapshot = json!({
        "chat": chat, "title": render::title(row), "agent": row.agent_name,
        "status": state, "updated": row.updated_at, "turn": turn(items),
        "waiting": row.needs_attention, "form": question,
        "last": last.and_then(|turn| turn.said.last()).map(|text| render::cut(text, 1800)),
    });
    if card {
        // Count only completed edits with a reported file. No paths or command output
        // enter the presentation metadata. A check may belong to an earlier turn.
        if let Some(last) = last {
            snapshot["files"] = json!(edited(&last.calls));
        }
        if let Ok(checks) = backend
            .bot_control(chat, super::control::Operation::CheckResults, None)
            .await
        {
            snapshot["checks"] = json!(check_state(&checks));
        }
    }
    Ok(Answer::ok(snapshot.to_string()))
}

fn edited(calls: &[ghost_protocol::ToolCall]) -> usize {
    use ghost_protocol::{ToolContent, ToolKind, ToolStatus};
    let mut paths = std::collections::HashSet::new();
    for call in calls
        .iter()
        .filter(|call| call.status == ToolStatus::Completed)
    {
        if matches!(
            call.kind,
            ToolKind::Edit | ToolKind::Delete | ToolKind::Move
        ) {
            paths.extend(call.locations.iter().map(|where_| where_.path.as_str()));
        }
        for item in &call.content {
            if let ToolContent::Diff { path, .. } = item {
                paths.insert(path.as_str());
            }
        }
    }
    paths.remove("");
    paths.len()
}

/// Only the state in the host's fixed check summary. Unknown formats carry no claim.
fn check_state(summary: &str) -> Option<&str> {
    let (_, info) = summary.lines().next()?.split_once(": ")?;
    let (state, _) = info.split_once(", ")?;
    matches!(
        state,
        "running" | "waiting" | "passed" | "failed" | "timed_out" | "stopped"
    )
    .then_some(state)
}

fn turn(items: &[HistoryItem]) -> Option<&str> {
    items.iter().rev().find_map(|item| item.turn_id.as_deref())
}

/// Never infer that the owner pressed a button from the client's claim alone.
async fn may_show(backend: &Arc<dyn Backend>, chat: &str, rights: Rights) -> bool {
    rights.forms
        && rights.approve
        && !rights.read_only
        && !rights.full_access
        && backend.bot_form_allowed(chat).await
}

/// No free text, credentials, URL requests or permanent permission grants. A request that
/// cannot be shown in full stays on the computer. Every submitted choice is checked again.
fn form(request: &Waiting) -> Option<Value> {
    let (message, field, choices) = match request {
        Waiting::Question(question) => match &question.prompt {
            UiPrompt::Confirm { message } => (message, "text", vec![("yes", "Yes"), ("no", "No")]),
            UiPrompt::Select { message, options } => (
                message,
                "text",
                options.iter().map(|s| (s.as_str(), s.as_str())).collect(),
            ),
            _ => return None,
        },
        Waiting::Permission(ask)
            if ask.truncated.is_none()
                && ask.content.is_empty()
                && ask.raw_input.as_ref().is_none_or(Value::is_null)
                && ask.locations.is_empty() =>
        {
            (
                &ask.title,
                "option",
                ask.options
                    .iter()
                    .filter(|entry| {
                        matches!(
                            entry.kind,
                            PermissionOptionKind::AllowOnce | PermissionOptionKind::RejectOnce
                        )
                    })
                    .map(|entry| (entry.option_id.as_str(), entry.label.as_str()))
                    .collect(),
            )
        }
        Waiting::Permission(_) => return None,
    };
    if message.trim().is_empty()
        || message.len() > 4096
        || choices.is_empty()
        || choices.len() > 20
        || choices.iter().any(|(key, title)| {
            key.is_empty() || key.len() > 256 || title.trim().is_empty() || title.len() > 256
        })
    {
        return None;
    }
    Some(json!({
        "request": request.id(), "message": message, "field": field,
        "options": choices.iter().map(|(value, label)| json!({"const": value, "title": label})).collect::<Vec<_>>(),
    }))
}

pub(super) async fn verify(
    backend: &Arc<dyn Backend>,
    rights: Rights,
    chat: &str,
    request: &str,
    option: Option<&str>,
    text: Option<&str>,
) -> Result<(), Answer> {
    let refuse =
        || Answer::refused("This question cannot be answered in a bot's chat. Open Ghost.");
    if !may_show(backend, chat, rights).await {
        return Err(refuse());
    }
    let page = backend.history(chat, u32::MAX).await?;
    let shape = render::request(&page.items, request)
        .as_ref()
        .and_then(form)
        .ok_or_else(refuse)?;
    let choice = match (shape["field"].as_str(), option, text) {
        (Some("text"), None, Some(value)) | (Some("option"), Some(value), None) => value,
        (_, None, None) => return Ok(()),
        _ => return Err(refuse()),
    };
    if !shape["options"]
        .as_array()
        .is_some_and(|list| list.iter().any(|entry| entry["const"] == choice))
    {
        return Err(refuse());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use ghost_protocol::UiRequest;

    #[test]
    fn a_card_has_the_latest_check_state_without_an_id_or_output() {
        assert_eq!(
            check_state("id: passed, 3 checks\nold: failed, 1 checks"),
            Some("passed")
        );
        assert_eq!(check_state("No check results for this chat."), None);
        assert_eq!(check_state("id: unknown, output"), None);
    }

    #[test]
    fn a_card_counts_distinct_completed_file_changes_only() {
        use ghost_protocol::{ToolCall, ToolContent, ToolKind, ToolLocation, ToolStatus};
        let call = |kind, status, path: &str| ToolCall {
            kind,
            status,
            locations: vec![ToolLocation {
                path: path.to_owned(),
                line: None,
            }],
            tool_call_id: "call".into(),
            title: "Not a file".into(),
            raw_input: None,
            tool_name: None,
            content: vec![],
            truncated: None,
        };
        let mut write = call(ToolKind::Edit, ToolStatus::Completed, "first");
        for path in ["first", "second", ""] {
            write.content.push(ToolContent::Diff {
                path: path.into(),
                old_text: None,
                new_text: "private".into(),
                truncated: None,
            });
        }
        assert_eq!(
            edited(&[
                write,
                call(ToolKind::Delete, ToolStatus::Completed, "third"),
                call(ToolKind::Read, ToolStatus::Completed, "not edited"),
                call(ToolKind::Move, ToolStatus::Failed, "failed"),
                call(ToolKind::Edit, ToolStatus::Completed, "first"),
            ]),
            3
        );
    }

    fn question(prompt: UiPrompt) -> Waiting {
        Waiting::Question(UiRequest {
            request_id: "rq".into(),
            prompt,
        })
    }

    #[test]
    fn forms_are_only_complete_bounded_choices() {
        let select = question(UiPrompt::Select {
            message: "Which?".into(),
            options: vec!["One".into(), "Two".into()],
        });
        let visible = form(&select).unwrap();
        assert_eq!(visible["options"][1]["const"], "Two");
        assert_eq!(visible["request"], "rq");
        assert!(
            form(&question(UiPrompt::Input {
                message: "Key".into(),
                placeholder: None
            }))
            .is_none()
        );
        assert!(
            form(&question(UiPrompt::Confirm {
                message: "a".repeat(4097)
            }))
            .is_none()
        );
        assert!(
            form(&question(UiPrompt::Select {
                message: "Choose".into(),
                options: vec![]
            }))
            .is_none()
        );
    }
}
