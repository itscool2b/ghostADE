//! Plans are separate from ordinary permission requests. An answer is tied to the exact
//! pending request, never a label, the last approval, or an option chosen by the caller.
use super::{Answer, arguments, control::Operation, message};
use crate::{backend::Backend, render};
use ghost_protocol::{BOT_REQUEST, GhostEvent, PermissionOptionKind, PermissionRequest, ToolKind};
use serde::Deserialize;
use serde_json::{Value, json};
use std::sync::Arc;

const CAP: usize = 16 * 1024;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    chat: String,
    action: Option<String>,
    request: Option<String>,
    text: Option<String>,
}

fn proposal(request: &PermissionRequest) -> Option<&str> {
    if request.kind != Some(ToolKind::SwitchMode)
        || request.request_id.starts_with(BOT_REQUEST)
        || request.truncated.is_some()
    {
        return None;
    }
    let raw = request.raw_input.as_ref()?;
    if raw.get("_auracode_truncated").is_some() {
        return None;
    }
    raw.get("plan")?
        .as_str()
        .filter(|text| !text.trim().is_empty())
}

fn option(request: &PermissionRequest, kind: PermissionOptionKind) -> Result<String, Answer> {
    request
        .options
        .iter()
        .find(|o| o.kind == kind)
        .map(|o| o.option_id.clone())
        .ok_or_else(|| {
            Answer::failed("This agent does not offer that answer. Review the plan in Ghost.")
        })
}

fn excerpt(text: &str) -> &str {
    &text[..text.floor_char_boundary(CAP.min(text.len()))]
}

pub(super) async fn call(backend: &Arc<dyn Backend>, args: &Value) -> Result<Answer, Answer> {
    let Request {
        chat,
        action,
        request,
        text,
    } = arguments(args)?;
    let page = backend.history(&chat, u32::MAX).await?;
    // Use only a plan embedded in the permission event. The display digest may also fill
    // in a missing input from another tool event, which is not an approval to act on.
    let pending = render::digest(&page.items).waiting;
    let current = page.items.iter().rev().find_map(|item| {
        let GhostEvent::PermissionRequested(p) = &item.event else {
            return None;
        };
        let plan = proposal(p)?;
        pending
            .iter()
            .any(|w| {
                matches!(w, render::Waiting::Permission(waiting)
            if waiting.request_id == p.request_id)
            })
            .then_some((p, plan))
    });
    if action.as_deref().unwrap_or("read") == "read" {
        if request.is_some() || text.is_some() {
            return Err(Answer::failed(
                "Choose the answer to send with this request.",
            ));
        }
        if let Some((p, plan)) = current {
            return Ok(Answer::ok(
                json!({
                    "request": (plan.len() <= CAP).then_some(&p.request_id),
                    "plan": excerpt(plan), "truncated": plan.len() > CAP
                })
                .to_string(),
            ));
        }
        for item in page.items.iter().rev() {
            match &item.event {
                GhostEvent::TurnStarted { .. } => break,
                GhostEvent::PlanUpdated { entries } => {
                    let mut rest = CAP;
                    let mut steps = Vec::new();
                    for entry in entries.iter().take(100) {
                        if entry.content.len() > rest {
                            break;
                        }
                        rest -= entry.content.len();
                        steps.push(json!({"step":entry.content,"status":entry.status}));
                    }
                    return Ok(Answer::ok(
                        json!({
                            "truncated": steps.len() < entries.len(), "steps": steps
                        })
                        .to_string(),
                    ));
                }
                _ => {}
            }
        }
        return Ok(Answer::ok("No current plan in this chat."));
    }
    let Some((p, _)) =
        current.filter(|(p, plan)| plan.len() <= CAP && request.as_deref() == Some(&p.request_id))
    else {
        return Err(Answer::failed(
            "Read the current plan and supply its request id. Review longer plans in Ghost.",
        ));
    };
    match (action.as_deref(), text) {
        (Some("accept"), None) => {
            let allow = option(p, PermissionOptionKind::AllowOnce)?;
            backend
                .permission(&chat, &p.request_id, Some(allow))
                .await?;
            Ok(Answer::ok("Accepted this plan."))
        }
        (Some("decline"), None) => {
            backend.permission(&chat, &p.request_id, None).await?;
            Ok(Answer::ok("Declined this plan."))
        }
        (Some("changes"), Some(note)) => {
            message(&note)?;
            let op = Operation::PlanNote {
                request: p.request_id.clone(),
                option: option(p, PermissionOptionKind::RejectOnce)?,
                note,
            };
            Ok(Answer::ok(backend.bot_control(&chat, op, None).await?))
        }
        _ => Err(Answer::failed(
            "Accept or decline a plan, or send text asking for changes.",
        )),
    }
}
