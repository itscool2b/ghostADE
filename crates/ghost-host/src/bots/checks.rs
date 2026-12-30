//! Only checks attached to this chat. Never disclose command bodies or logs.
use ghost_core::session::{SessionError, SessionManager};
use ghost_protocol::checks::CheckRun;

pub(super) fn summary(run: &CheckRun) -> String {
    format!(
        "{}: {}, {} checks{}",
        run.id,
        run.state.word(),
        run.results.len(),
        if run.sent {
            ", already sent to agent"
        } else {
            ""
        }
    )
}

pub(super) async fn results(chats: &SessionManager, chat: &str) -> Result<String, SessionError> {
    let lines: Vec<_> = chats
        .chat_checks(chat)
        .await?
        .into_iter()
        .rev()
        .filter(|run| run.chat_id.as_deref() == Some(chat))
        .take(20)
        .map(|run| summary(&run))
        .collect();
    Ok(if lines.is_empty() {
        "No check results for this chat.".into()
    } else {
        lines.join("\n")
    })
}
