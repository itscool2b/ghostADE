//! Two or three independent chats. Validate every agent and plan before creating a folder.
//! No first message is sent until the group and all copies of its attachments are present.
use super::{SessionError, SessionManager, actor, storage_error};
use crate::chatstore::{organization::OrganizationCommand, several::Change};
use crate::ids::new_id;
use ghost_protocol::composer::ComposerInput;
use ghost_protocol::git::{WorktreeChatInput, WorktreeChatPreview};
use ghost_protocol::several::{SeveralAction, SeveralComparison, SeveralReport, SeveralTask};
use ghost_protocol::workspace::WorkspaceFilter;

fn refused(why: impl Into<String>) -> SessionError {
    SessionError::Organization(why.into())
}

impl SessionManager {
    async fn group_change(&self, id: &str, op: Change) -> Result<(), SessionError> {
        self.organization(OrganizationCommand::Group {
            group: id.to_owned(),
            op,
        })
        .await?;
        Ok(())
    }

    pub async fn several_create(&self, task: SeveralTask) -> Result<SeveralReport, SessionError> {
        let manager = self.clone();
        self.deps()
            .rt
            .spawn(async move { manager.create_several(task).await })
            .await
            .map_err(|_| refused("The new group stopped. Check its chats before trying again."))?
    }

    async fn create_several(&self, task: SeveralTask) -> Result<SeveralReport, SessionError> {
        let _guard = self.shared().groups.lock().await;
        if !(2..=3).contains(&task.agents.len())
            || task.text.len() > self.deps().limits.max_prompt_bytes
            || task.attachments.len() > 8
            || (task.text.trim().is_empty() && task.attachments.is_empty())
        {
            return Err(refused(
                "Choose two or three agents and write a message that fits in one chat.",
            ));
        }
        self.shared().may_begin()?;
        for agent in &task.agents {
            actor::check_choices(&agent.start)?;
            if self.deps().detector.agent(&agent.agent_id).is_none() {
                return Err(SessionError::UnknownAgent(agent.agent_id.clone()));
            }
        }
        for file in &task.attachments {
            self.staged_attachment(file)?;
        }
        let group = new_id();
        let mut plans = Vec::new();
        let mut base = None;
        for (i, pick) in task.agents.iter().enumerate() {
            let token = if let Some(folder) = &task.folder_id {
                let input = WorktreeChatInput {
                    agent_id: pick.agent_id.clone(),
                    folder_id: folder.clone(),
                    title: None,
                    branch: Some(format!("ghost/task-{}-{}", &group[..8], i + 1)),
                    start_branch: task.start_branch.clone(),
                    bring_changes: false,
                    run_setup: false,
                    from_remote: false,
                };
                let WorktreeChatPreview::Worktree { plan } =
                    self.worktree_chat_preview(input).await?
                else {
                    return Err(refused(
                        "Select a Git project or choose No folder for independent chats.",
                    ));
                };
                if base.get_or_insert_with(|| plan.starting_commit.clone()) != &plan.starting_commit
                {
                    return Err(refused(
                        "The starting commit changed. Review the branch and try again.",
                    ));
                }
                Some(plan.token)
            } else {
                None
            };
            plans.push(token);
        }
        let mut report = SeveralReport {
            group_id: group.clone(),
            ..Default::default()
        };
        let mut drafts = Vec::new();
        let prepared = async {
            for (pick, plan) in task.agents.iter().zip(plans) {
                let chat = if let Some(token) = plan {
                    self.worktree_chat_apply_stopped(&token).await?.chat.chat
                } else {
                    self.create_loose_chat(&pick.agent_id, false).await?.chat
                };
                let id = chat.id.clone();
                report.chats.push(chat);
                if !self.keep_choices(&id, pick.start.clone()).await {
                    return Err(refused(
                        "An agent could not use the selected controls. No messages were sent.",
                    ));
                }
                let mut input = ComposerInput {
                    text: task.text.clone(),
                    ..Default::default()
                };
                for file in &task.attachments {
                    input
                        .attachments
                        .push(self.copy_staged(&id, file).await?.id);
                }
                drafts.push(input);
            }
            self.group_change(
                &group,
                Change::Create(report.chats.iter().map(|c| c.id.clone()).collect()),
            )
            .await
        }
        .await;
        if let Err(error) = prepared {
            for chat in &report.chats {
                let _ = self.chat_archive(&chat.id, true).await;
            }
            return Err(refused(format!(
                "No messages were sent. Check Archived chats for any folders created before setup stopped. {error}"
            )));
        }
        for file in task.attachments {
            let _ = self.composer_finish_staged(None, file).await;
        }
        for (chat, input) in report.chats.iter().zip(drafts) {
            if let Err(error) = self.composer_send(&chat.id, input.clone()).await {
                let saved = self.composer_save_draft(&chat.id, input).await.is_ok();
                let note = if saved {
                    "The first message is in this chat’s draft."
                } else {
                    "Open this chat and send the message again."
                };
                report
                    .refused
                    .insert(chat.id.clone(), format!("{error} {note}"));
            }
        }
        Ok(report)
    }

    pub async fn several_action(
        &self,
        group: String,
        action: SeveralAction,
    ) -> Result<SeveralReport, SessionError> {
        let _guard = self.shared().groups.lock().await;
        self.shared().may_begin()?;
        let undo = matches!(action, SeveralAction::Undo);
        let ids = self
            .deps()
            .store
            .group_members(group.clone(), undo)
            .await
            .map_err(|e| storage_error(&e))?;
        if !(2..=3).contains(&ids.len()) {
            return Err(refused("This group is no longer available."));
        }
        let all = self
            .workspace_snapshot(WorkspaceFilter {
                include_archived: undo,
                project_id: None,
            })
            .await?;
        let chats = ids
            .iter()
            .filter_map(|id| {
                all.chats
                    .iter()
                    .find(|entry| &entry.chat.id == id)
                    .map(|entry| entry.chat.clone())
            })
            .collect::<Vec<_>>();
        if chats.len() != ids.len() {
            return Err(refused("A chat in this group is no longer available."));
        }
        let mut report = SeveralReport {
            group_id: group.clone(),
            chats,
            ..Default::default()
        };
        match action {
            SeveralAction::Send { text } => {
                if text.trim().is_empty() || text.len() > self.deps().limits.max_prompt_bytes {
                    return Err(refused("Write a message that fits in one chat."));
                }
                for id in ids {
                    if let Err(error) = self.send(&id, text.clone()).await {
                        report.refused.insert(id, error.to_string());
                    }
                }
            }
            SeveralAction::KeepAll => self.group_change(&group, Change::Forget).await?,
            SeveralAction::Keep { chat_id } => {
                if !ids.contains(&chat_id) {
                    return Err(refused("Choose a chat in this group."));
                }
                let others = ids.iter().filter(|id| **id != chat_id).collect::<Vec<_>>();
                for id in &others {
                    self.stop(id).await?;
                }
                self.group_change(&group, Change::Close).await?;
                for id in others {
                    if let Err(error) = self.chat_archive(id, true).await {
                        report.refused.insert(id.clone(), error.to_string());
                    }
                }
            }
            SeveralAction::Undo => {
                for id in ids {
                    self.chat_archive(&id, false).await?;
                }
                self.group_change(&group, Change::Restore).await?;
            }
            SeveralAction::Compare => {
                for id in ids {
                    let changes = self.chat_changes(&id, None).await.ok();
                    let checks = self
                        .chat_checks(&id)
                        .await
                        .unwrap_or_default()
                        .into_iter()
                        .take(4)
                        .map(|run| format!("{:?} · {} checks", run.state, run.results.len()))
                        .collect();
                    let answer = self
                        .deps()
                        .store
                        .side_record(id.clone())
                        .await
                        .ok()
                        .and_then(|record| {
                            record.turns.iter().rev().find_map(|turn| {
                                turn.answer().map(|text| crate::side_chat::clip(text, 8192))
                            })
                        });
                    report.comparison.insert(
                        id,
                        SeveralComparison {
                            changes,
                            checks,
                            answer,
                        },
                    );
                }
            }
        }
        Ok(report)
    }
}
