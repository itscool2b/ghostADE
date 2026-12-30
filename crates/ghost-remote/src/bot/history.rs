//! A review of one saved turn, with a separate, explicit confirmation.
use std::sync::Arc;

use serde::Deserialize;
use serde_json::Value;

use super::{Answer, Rights};
use crate::backend::{Backend, HistoryAction};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    chat: String,
    turn: String,
    action: HistoryAction,
    #[serde(default)]
    confirm: bool,
}

pub(super) async fn run(
    backend: &Arc<dyn Backend>,
    args: &Value,
    rights: Rights,
) -> Result<Answer, Answer> {
    if !super::allowed("history", rights) {
        return Err(Answer::refused(super::refusal("history", rights)));
    }
    let Request {
        chat,
        turn,
        action,
        confirm,
    } = super::arguments(args)?;
    if turn.trim().is_empty() || turn.len() > 512 {
        return Err(Answer::failed_for("invalid", "Give the saved turn's id."));
    }
    super::find(&backend.overview().await?, &chat)?;
    let result = backend.turn_history(&chat, &turn, action, confirm).await?;
    Ok(Answer::ok(result.text).about(&chat, confirm))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_turn_is_only_reviewed_by_default() {
        let mut request = json!({"chat":"c","turn":"t","action":"undo"});
        assert!(
            !serde_json::from_value::<Request>(request.clone())
                .unwrap()
                .confirm
        );
        request["confirm"] = json!("true");
        assert!(serde_json::from_value::<Request>(request.clone()).is_err());
        request["confirm"] = json!(true);
        request["paths"] = json!(["../elsewhere"]);
        assert!(serde_json::from_value::<Request>(request).is_err());
    }
}
