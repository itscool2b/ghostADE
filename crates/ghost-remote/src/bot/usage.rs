//! Agent limits. Only the computer maps a temporary handle back to a saved sign-in.
use super::{Answer, arguments, control::Operation};
use crate::backend::Backend;
use serde::Deserialize;
use serde_json::Value;
use std::sync::Arc;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    chat: String,
    switch: Option<String>,
}

pub(super) async fn call(backend: &Arc<dyn Backend>, args: &Value) -> Result<Answer, Answer> {
    let Request { chat, switch } = arguments(args)?;
    if switch
        .as_ref()
        .is_some_and(|s| s.len() > 64 || s.is_empty())
    {
        return Err(Answer::failed("Use a handle from usage for this chat."));
    }
    Ok(Answer::ok(
        backend
            .bot_control(&chat, Operation::Usage { switch }, None)
            .await?,
    ))
}
