//! Bot access to existing checks. The program to run is never an argument.
use super::{Answer, Rights, arguments, control::Operation};
use crate::backend::Backend;
use serde::Deserialize;
use serde_json::Value;
use std::sync::Arc;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    chat: String,
    action: Option<String>,
    run: Option<String>,
}

pub(super) async fn call(
    backend: &Arc<dyn Backend>,
    args: &Value,
    rights: Rights,
) -> Result<Answer, Answer> {
    let Request { chat, action, run } = arguments(args)?;
    let operation = match (action.as_deref(), run) {
        (None | Some("list"), None) => Operation::CheckResults,
        (Some("run"), again) => Operation::RunChecks { again },
        (Some("fix"), Some(run)) if !run.is_empty() => {
            if rights.read_only || !rights.full {
                return Err(Answer::refused(super::rules::Needs::Full.refusal(rights)));
            }
            super::hold_access(backend, &chat, super::Most::of(rights)).await?;
            Operation::FixChecks { run }
        }
        _ => {
            return Err(Answer::failed(
                "List or run existing checks. To fix, name a failed run.",
            ));
        }
    };
    Ok(Answer::ok(
        backend.bot_control(&chat, operation, None).await?,
    ))
}
