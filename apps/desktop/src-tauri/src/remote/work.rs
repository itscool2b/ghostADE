//! Operations against the chat's own workspace. The remote service checks the link
//! before each call. Nothing from a tool argument selects a destination or Git ref.

use ghost_core::session::{SessionError, SessionManager};
use ghost_protocol::{
    conversation::ContinuationAction,
    git::{CommitInput, PullRequestInput, WorktreeState},
};
use ghost_remote::{
    backend::{HistoryAction, HistoryResult, Publication},
    bot::preview::Preview,
};

/// Only the bot's reply is redacted. Each approval must retain its exact, original
/// preview and token so a second review cannot silently accept a changed destination.
pub(super) struct Reader(ghost_core::project_env::Masker);

impl Reader {
    pub(super) async fn open(
        chats: &SessionManager,
        chat: &str,
    ) -> Result<Self, ghost_remote::backend::BackendError> {
        chats
            .chat_masker(chat)
            .await
            .map(Self)
            .map_err(|error| super::failed(error.into()))
    }

    pub(super) fn show(&self, message: String) -> String {
        self.0.mask_for_reader(&message).unwrap_or(message)
    }

    pub(super) fn failed(&self, error: SessionError) -> ghost_remote::backend::BackendError {
        let mut reply = super::failed(error.into());
        reply.message = self.show(reply.message);
        reply
    }
}

fn refused(reason: &str) -> SessionError {
    SessionError::Organization(reason.to_owned())
}

pub(super) async fn history(
    chats: &SessionManager,
    chat: &str,
    turn: &str,
    action: HistoryAction,
    confirm: bool,
) -> Result<HistoryResult, SessionError> {
    let mut fork = None;
    let text = match action {
        HistoryAction::Fork => {
            let review = chats
                .continuation_preview(
                    chat,
                    ContinuationAction::Fork {
                        turn_id: turn.to_owned(),
                    },
                )
                .await?;
            if !review.creates_chat || review.prompt.is_some() {
                return Err(refused(
                    "This turn cannot be forked without sending a message.",
                ));
            }
            if confirm {
                let id = chats.continuation_apply(chat, &review.token).await?.chat_id;
                let text = format!("Created chat {id} from this turn.");
                fork = Some(id);
                text
            } else {
                format!(
                    "Create a new chat using {} up to this turn. The original chat stays as it is. {}",
                    review.agent_id,
                    review.warnings.join(" ")
                )
            }
        }
        HistoryAction::Rewind => {
            let review = chats
                .chat_rewind_files(chat, turn.to_owned(), !confirm)
                .await?;
            let files = review.files.join(", ");
            let what = if confirm { "Restored" } else { "Would restore" };
            let changes = match (review.insertions, review.deletions) {
                (Some(added), Some(removed)) => format!(" (+{added} -{removed})"),
                _ => String::new(),
            };
            format!(
                "{what} {} files from this turn{changes}. {files}",
                review.files.len()
            )
        }
        HistoryAction::Undo => {
            let changes = chats.chat_changes(chat, Some(turn.to_owned())).await?;
            let Some(point) = changes.checkpoint.filter(|c| c.turn_id == turn) else {
                return Err(refused("This turn has no saved checkpoint."));
            };
            let paths = changes
                .files
                .into_iter()
                .map(|f| f.path)
                .collect::<Vec<_>>();
            if paths.is_empty() {
                return Err(refused("No saved file changes to undo."));
            }
            let review = chats
                .checkpoint_revert_preview(chat, &point.id, paths)
                .await?;
            if confirm {
                let result = chats.checkpoint_revert(chat, &review.token).await?;
                if let Some(error) = result.error {
                    return Err(refused(&format!(
                        "Restored {} files before stopping. {error}",
                        result.applied.len()
                    )));
                }
                format!(
                    "Restored {} files to the saved checkpoint.",
                    result.applied.len()
                )
            } else {
                let paths = review
                    .files
                    .iter()
                    .map(|f| f.path.as_str())
                    .collect::<Vec<_>>()
                    .join(", ");
                format!(
                    "Would restore {} files to the saved checkpoint. {paths} {}",
                    review.files.len(),
                    review.warnings.join(" ")
                )
            }
        }
    };
    Ok(HistoryResult { text, fork })
}

pub(super) async fn review(
    chats: &SessionManager,
    chat: &str,
    what: &Publication,
) -> Result<(Preview, String), SessionError> {
    Ok(match what {
        Publication::Commit { message, paths } => {
            let p = chats
                .git_commit_preview(
                    chat,
                    CommitInput {
                        message: message.clone(),
                        paths: paths.clone(),
                    },
                )
                .await?;
            (
                Preview {
                    wants: format!("commit {} files", p.files.len()),
                    branch: Some(p.branch),
                    text: Some(p.message),
                    files: p.files.into_iter().map(|file| file.path).collect(),
                    ..Preview::default()
                },
                p.token,
            )
        }
        Publication::Push => {
            let p = chats.git_push_preview(chat).await?;
            (
                Preview {
                    wants: format!("push {} commits", p.count),
                    branch: Some(p.branch),
                    remote: Some(format!(
                        "{} ({}) to {}",
                        p.remote,
                        p.remote_urls.join(", "),
                        p.target
                    )),
                    commits: p.commits.into_iter().rev().collect(),
                    ..Preview::default()
                },
                p.token,
            )
        }
        Publication::PullRequest { title, body } => {
            let current = chats.git_workspace(chat).await?;
            let tree = chats
                .managed_worktrees(chat)
                .await?
                .into_iter()
                .find(|tree| {
                    tree.chat_id == chat
                        && tree.state == WorktreeState::Ready
                        && current.branch.as_ref() == Some(&tree.branch)
                })
                .ok_or_else(|| refused("Open a pull request from a chat on its own branch."))?;
            let p = chats
                .worktree_pr_preview(
                    chat,
                    &tree.id,
                    PullRequestInput {
                        title: title.clone(),
                        body: body.clone(),
                        base_branch: None,
                    },
                )
                .await?;
            if p.head_branch != tree.branch || current.head.as_ref() != Some(&p.head_commit) {
                return Err(refused(
                    "This worktree has changed. Review its branch first.",
                ));
            }
            (
                Preview {
                    wants: "open a pull request".to_owned(),
                    branch: Some(p.head_branch),
                    remote: Some(format!("{} into {}", p.repository, p.base_branch)),
                    title: Some(p.title),
                    text: Some(p.body),
                    commits: vec![p.head_commit],
                    ..Preview::default()
                },
                p.token,
            )
        }
        Publication::UntilGreen => {
            let (p, target) = chats.review_until_green(chat).await?;
            (
                Preview {
                    wants: format!(
                        "keep working until the checks pass, with up to {} attempts to fix and push changes",
                        p.most
                    ),
                    branch: Some(p.branch),
                    remote: Some(p.url),
                    ..Preview::default()
                },
                target,
            )
        }
    })
}

fn with_warning(mut line: String, warning: Option<String>) -> String {
    if let Some(warning) = warning {
        line.push(' ');
        line.push_str(&warning);
    }
    line
}

pub(super) async fn apply(
    chats: &SessionManager,
    chat: &str,
    what: &Publication,
    token: &str,
) -> Result<String, SessionError> {
    Ok(match what {
        Publication::Commit { .. } => {
            let p = chats.git_commit_apply(chat, token).await?;
            with_warning(
                format!("Committed {} on {}.", p.commit, p.branch),
                p.warning,
            )
        }
        Publication::Push => {
            let p = chats.git_push_apply(chat, token).await?;
            with_warning(
                format!("Pushed {} to {} on {}.", p.head, p.target, p.remote),
                p.warning,
            )
        }
        Publication::PullRequest { .. } => {
            let p = chats.worktree_pr_apply(chat, token).await?;
            with_warning(format!("Pull request {}", p.url), p.warning)
        }
        Publication::UntilGreen => {
            let p = chats.keep_reviewed_until_green(chat, token).await?;
            format!("Watching {} until checks pass.", p.url)
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use ghost_core::project_env::{ChatEnv, Masker, OpenVar};

    #[test]
    fn linked_work_replies_mask_paths_and_warnings_even_on_errors() {
        let reader = Reader(Masker::new(&ChatEnv::new(
            None,
            vec![OpenVar {
                name: "LABEL".into(),
                secret: true,
                value: Some(zeroize::Zeroizing::new("orchid".into())),
                updated_at: 0,
            }],
        )));
        let message = with_warning(
            "Restored docs/orchid.md.".into(),
            Some("Warning on orchid.".into()),
        );
        assert_eq!(
            reader.show(message.clone()),
            "Restored docs/<SECRET>.md. Warning on <SECRET>."
        );
        let original = super::super::failed(refused(&message).into());
        let error = reader.failed(refused(&message));
        assert_eq!(original.code, error.code);
        assert!(!error.message.contains("orchid"));
        assert_eq!(error.message, reader.show(original.message));
    }
}
