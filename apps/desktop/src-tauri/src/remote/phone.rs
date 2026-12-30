//! Additional controls for Ghost for iPhone. Use only the session manager leased to the
//! connection's profile. This route never goes through the bot or command dispatchers.

use ghost_core::session::{SessionError, SessionManager};
use ghost_protocol::{composer::ComposerInput, workspace::WorkspaceFilter};
use ghost_remote::{
    BackendError,
    wire::{PhoneAction, PhoneCheck, PhoneReply, PhoneSchedule},
};

use super::{access_word, failed};

fn error(e: SessionError) -> BackendError {
    failed(e.into())
}

fn changed() -> BackendError {
    BackendError::new("changed", "This changed on your computer. Open it again.")
}

async fn schedules(sessions: &SessionManager) -> Result<Vec<PhoneSchedule>, BackendError> {
    let visible = sessions
        .workspace_snapshot(WorkspaceFilter {
            include_archived: false,
            project_id: None,
        })
        .await
        .map_err(error)?
        .projects;
    let list = sessions.schedules().await.map_err(error)?;
    Ok(list
        .schedules
        .into_iter()
        .filter(|s| {
            s.project_id
                .as_ref()
                .is_none_or(|id| visible.iter().any(|p| !p.loose && &p.id == id))
        })
        .map(|s| PhoneSchedule {
            id: s.id,
            name: s.name,
            project_id: s.project_id,
            enabled: s.enabled,
            next_at: s.next_at,
            last: s.last.map(|r| r.state),
            updated_at: s.updated_at,
            access: access_word(s.access),
        })
        .collect())
}

async fn checks(sessions: &SessionManager, chat_id: &str) -> Result<Vec<PhoneCheck>, BackendError> {
    let mut found = Vec::new();
    for run in sessions
        .chat_checks(chat_id)
        .await
        .map_err(error)?
        .into_iter()
        .rev()
    {
        let Some(turn_id) = run.turn_id else { continue };
        if found.iter().any(|c: &PhoneCheck| c.turn_id == turn_id) {
            continue;
        }
        found.push(PhoneCheck {
            id: run.id,
            turn_id,
            state: run.state,
            sent: run.sent,
        });
        if found.len() == 20 {
            break;
        }
    }
    Ok(found)
}

fn tail(output: Vec<String>) -> String {
    // Take the last 8 Ki characters after masking, without splitting a scalar.
    let text = output.join("\n");
    let start = text.char_indices().rev().nth(8191).map_or(0, |(i, _)| i);
    text[start..].to_owned()
}

pub(super) async fn work(
    sessions: &SessionManager,
    action: PhoneAction,
) -> Result<PhoneReply, BackendError> {
    match action {
        PhoneAction::Checks { chat_id } => {
            let checks = checks(sessions, &chat_id).await?;
            let steer = sessions
                .lists(&chat_id)
                .await
                .map_err(error)?
                .capabilities
                .is_some_and(|c| c.steer);
            Ok(PhoneReply::Checks { checks, steer })
        }
        PhoneAction::CheckOutput { chat_id, run_id } => {
            if !checks(sessions, &chat_id)
                .await?
                .iter()
                .any(|c| c.id == run_id)
            {
                return Err(changed());
            }
            let output = sessions.checks_output(&run_id).await.map_err(error)?;
            Ok(PhoneReply::Output {
                output: tail(output),
            })
        }
        PhoneAction::SendCheck { chat_id, run_id } => {
            // The desktop action checks the current run again, including whether it went already.
            sessions
                .fix_checks(&chat_id, &run_id)
                .await
                .map_err(error)?;
            Ok(PhoneReply::Done {})
        }
        PhoneAction::Steer {
            chat_id,
            turn_id,
            text,
        } => {
            // Never interrupt, substitute a later turn or silently retry a message.
            let input = ComposerInput {
                text,
                attachments: Vec::new(),
                mentions: Vec::new(),
                annotations: Vec::new(),
                issues: Vec::new(),
            };
            let ack = sessions
                .composer_steer(&chat_id, turn_id, input)
                .await
                .map_err(error)?;
            Ok(PhoneReply::Steered(ack))
        }
        PhoneAction::Limit { chat_id, at, now } => {
            let planned = sessions
                .chats()
                .await
                .map_err(error)?
                .into_iter()
                .find(|c| c.id == chat_id)
                .and_then(|c| c.goes_on_at);
            if planned != Some(at) {
                return Err(changed());
            }
            if now {
                sessions.resume_queue(&chat_id).await.map_err(error)?;
            } else {
                sessions
                    .go_on_after_limit(&chat_id, false)
                    .await
                    .map_err(error)?;
            }
            Ok(PhoneReply::Done {})
        }
        PhoneAction::Schedules => Ok(PhoneReply::Schedules {
            schedules: schedules(sessions).await?,
        }),
        PhoneAction::Schedule {
            id,
            updated_at,
            run,
        } => {
            // Never elevate beyond the access shown with the version the person approved.
            let current = schedules(sessions)
                .await?
                .into_iter()
                .find(|s| s.id == id && s.updated_at == updated_at)
                .ok_or_else(changed)?;
            if run {
                let most = match current.access {
                    "full_auto" => ghost_protocol::Autonomy::FullAuto,
                    "auto_edit" => ghost_protocol::Autonomy::AutoEdit,
                    _ => ghost_protocol::Autonomy::Ask,
                };
                let chat_id = sessions.schedule_run(&id, most).await.map_err(error)?;
                Ok(PhoneReply::Started { chat_id })
            } else {
                sessions
                    .schedule_enable(&id, false, ghost_protocol::Autonomy::Ask)
                    .await
                    .map_err(error)?;
                Ok(PhoneReply::Done {})
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn output_is_limited_after_combining_checks_and_at_a_scalar_boundary() {
        assert_eq!(tail(vec!["a".into(), "b".into()]), "a\nb");
        let end = "ø".repeat(8192);
        assert_eq!(tail(vec!["old".into(), end.clone()]), end);
    }
}
