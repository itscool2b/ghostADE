//! Remote access to one headless profile. The relay owns authentication and scopes. The
//! backend never opens an arbitrary path or changes the account, profile or permission policy.

use std::sync::Arc;

use crate::{FrameAdapter, StatusAdapter, bots};
use ghost_core::session::{NewChatDefaults, SessionError, SessionManager};
use ghost_protocol::{
    Autonomy, UiAnswer,
    session::{Availability, ChatAttach, HistoryPage, PromptAck},
    workspace::{ProjectChatCreate, WorkspaceChat, WorkspaceFilter},
};
use ghost_remote::{Backend, BackendError, BoxFuture, Frames, Overview, RemoteAgent, Statuses};

const PAGE_BYTES: u32 = 256 * 1024;

fn failed(error: SessionError) -> BackendError {
    match error {
        SessionError::RequestNotPending => BackendError::new(
            "request_not_pending",
            "This request is no longer waiting for an answer.",
        ),
        SessionError::TooManySubscriptions
        | SessionError::FolderBusy { .. }
        | SessionError::TooManyAgents { .. } => BackendError::new(
            "busy",
            "This chat or folder is busy. Try again after the other work finishes.",
        ),
        SessionError::SessionNotReady => {
            BackendError::new("not_ready", "Start the agent in this chat and try again.")
        }
        SessionError::ChatNotFound(_) => {
            BackendError::new("not_found", "This chat is no longer here.")
        }
        _ => BackendError::new(
            "unavailable",
            "Ghost couldn't complete that request on this server.",
        ),
    }
}

/// A server never changes profiles. A mismatched binding cannot be rebound to gain access.
#[derive(Clone)]
pub struct ServerBackend {
    manager: SessionManager,
    profile: String,
    valid: bool,
    host_name: String,
}

impl ServerBackend {
    pub fn new(manager: SessionManager, profile: String, host_name: String) -> Self {
        manager.set_new_chat_defaults(NewChatDefaults {
            autonomy: Autonomy::Ask,
            autonomy_chosen: true,
            ..Default::default()
        });
        Self {
            manager,
            valid: !profile.is_empty(),
            profile,
            host_name,
        }
    }

    fn sessions(&self) -> Result<&SessionManager, BackendError> {
        if !self.valid {
            return Err(BackendError::new(
                "unavailable",
                "This workspace is closed.",
            ));
        }
        Ok(&self.manager)
    }

    async fn agent_for(
        &self,
        folder_id: Option<&str>,
        asked: Option<&str>,
    ) -> Result<String, BackendError> {
        let sessions = self.sessions()?;
        let default = if let Some(id) = folder_id {
            let snapshot = sessions
                .workspace_snapshot(WorkspaceFilter {
                    include_archived: false,
                    project_id: None,
                })
                .await
                .map_err(failed)?;
            let project = snapshot
                .projects
                .into_iter()
                .find(|p| !p.loose && p.folders.iter().any(|f| f.id == id))
                .ok_or_else(|| {
                    BackendError::new("not_found", "Choose a folder the server owner added.")
                })?;
            project.default_agent
        } else {
            None
        };
        let desired = asked.or(default.as_deref());
        let agent = sessions
            .agents(false)
            .await
            .into_iter()
            .filter(|a| a.added.is_none() && matches!(a.availability, Availability::Ready { .. }))
            .find(|a| desired.is_none_or(|id| a.id == id))
            .ok_or_else(|| {
                BackendError::new("unavailable", "No matching agent is ready on this server.")
            })?;
        sessions.refuse_unattended(&agent.id).map_err(failed)?;
        Ok(agent.id)
    }
}

impl Backend for ServerBackend {
    fn bound(self: Arc<Self>, profile: &str) -> Arc<dyn Backend> {
        Arc::new(Self {
            valid: self.valid && self.profile == profile,
            ..(*self).clone()
        })
    }

    fn overview(&self) -> BoxFuture<'_, Result<Overview, BackendError>> {
        Box::pin(async move {
            let sessions = self.sessions()?;
            let snapshot = sessions
                .workspace_snapshot(WorkspaceFilter {
                    include_archived: false,
                    project_id: None,
                })
                .await
                .map_err(failed)?;
            let agents = sessions
                .agents(false)
                .await
                .into_iter()
                .filter(|agent| agent.added.is_none())
                .map(|agent| RemoteAgent {
                    available: matches!(agent.availability, Availability::Ready { .. }),
                    id: agent.id,
                    name: agent.name,
                })
                .collect();
            Ok(Overview {
                host_name: self.host_name.clone(),
                projects: snapshot.projects.into_iter().filter(|p| !p.loose).collect(),
                chats: snapshot.chats,
                agents,
                default_agent: None,
            })
        })
    }

    fn watch(&self, owner: &str, statuses: Statuses) -> Result<(), BackendError> {
        self.sessions()?.status_subscribe(Arc::new(StatusAdapter {
            owner: owner.to_owned(),
            statuses,
        }));
        Ok(())
    }

    fn attach<'a>(
        &'a self,
        chat_id: &'a str,
        owner: &'a str,
        frames: Frames,
    ) -> BoxFuture<'a, Result<ChatAttach, BackendError>> {
        Box::pin(async move {
            let sessions = self.sessions()?;
            // One chat per browser: what it followed before is let go first.
            sessions.drop_owner(owner);
            sessions
                .attach(
                    chat_id,
                    Arc::new(FrameAdapter {
                        owner: owner.to_owned(),
                        frames,
                    }),
                )
                .await
                .map_err(failed)
        })
    }

    fn release(&self, owner: &str) {
        if let Ok(sessions) = self.sessions() {
            sessions.drop_owner(owner);
        }
    }

    fn followers(&self, chat_id: &str) -> Vec<String> {
        self.sessions()
            .map(|chats| chats.chat_followers(chat_id))
            .unwrap_or_default()
    }

    fn history<'a>(
        &'a self,
        chat_id: &'a str,
        before_seq: u32,
    ) -> BoxFuture<'a, Result<HistoryPage, BackendError>> {
        Box::pin(async move {
            let sessions = self.sessions()?;
            sessions
                .history(chat_id, before_seq, Some(PAGE_BYTES))
                .await
                .map_err(failed)
        })
    }

    fn send<'a>(
        &'a self,
        chat_id: &'a str,
        text: String,
    ) -> BoxFuture<'a, Result<PromptAck, BackendError>> {
        Box::pin(async move {
            let sessions = self.sessions()?;
            sessions.send(chat_id, text).await.map_err(failed)
        })
    }

    fn bot_control<'a>(
        &'a self,
        chat: &'a str,
        op: ghost_remote::bot::control::Operation,
        sender: Option<&'a ghost_protocol::PromptSender>,
    ) -> BoxFuture<'a, Result<String, BackendError>> {
        Box::pin(async move {
            let sender = sender
                .ok_or_else(|| BackendError::new("refused", "A verified bot link is required."))?;
            let sessions = self.sessions()?;
            if matches!(
                op,
                ghost_remote::bot::control::Operation::Usage { switch: Some(_) }
            ) {
                return Err(BackendError::new(
                    "refused",
                    "Account changes require the desktop.",
                ));
            }
            bots::control(sessions, chat, op, sender)
                .await
                .map_err(failed)
        })
    }

    fn bot_uploads<'a>(
        &'a self,
        chat: &'a str,
        files: Vec<(String, Vec<u8>)>,
    ) -> BoxFuture<'a, Result<Vec<String>, BackendError>> {
        Box::pin(async move {
            self.sessions()?
                .composer_paste_batch(chat, files)
                .await
                .map_err(failed)
        })
    }
    fn saved_prompt<'a>(
        &'a self,
        project: Option<&'a str>,
        name: &'a str,
        values: &'a std::collections::BTreeMap<String, String>,
    ) -> BoxFuture<'a, Result<String, BackendError>> {
        Box::pin(async move {
            bots::saved_prompt(self.sessions()?, project, name, values)
                .await
                .map_err(failed)
        })
    }

    fn find_code<'a>(
        &'a self,
        project: &'a str,
        query: &'a str,
    ) -> BoxFuture<'a, Result<String, BackendError>> {
        Box::pin(async move {
            let sessions = self.sessions()?;
            bots::find_code(sessions, project, query)
                .await
                .map_err(failed)
        })
    }

    fn send_from<'a>(
        &'a self,
        chat_id: &'a str,
        text: String,
        attachments: Vec<String>,
        sender: &'a ghost_protocol::PromptSender,
    ) -> BoxFuture<'a, Result<PromptAck, BackendError>> {
        Box::pin(async move {
            let sessions = self.sessions()?;
            bots::send(sessions, chat_id, text, attachments, sender)
                .await
                .map_err(failed)
        })
    }

    fn stop_sent_by<'a>(
        &'a self,
        senders: Vec<String>,
        chats: Option<Vec<String>>,
        count_only: bool,
    ) -> BoxFuture<'a, Result<Vec<String>, BackendError>> {
        Box::pin(async move {
            let sessions = self.sessions()?;
            sessions
                .stop_sent_by(senders, chats.as_deref(), count_only)
                .await
                .map_err(failed)
        })
    }

    fn send_unattended<'a>(
        &'a self,
        chat_id: &'a str,
        text: String,
        attachments: Vec<String>,
        speed: Option<ghost_protocol::session::ConfigValue>,
    ) -> BoxFuture<'a, Result<PromptAck, BackendError>> {
        Box::pin(async move {
            let sessions = self.sessions()?;
            sessions
                .send_unattended(chat_id, text, attachments, speed)
                .await
                .map_err(failed)
        })
    }

    fn ask_person<'a>(
        &'a self,
        chat_id: &'a str,
        card: ghost_remote::PersonCard,
    ) -> BoxFuture<'a, Result<ghost_remote::Asked, BackendError>> {
        Box::pin(async move {
            let sessions = self.sessions()?;
            bots::ask(sessions, chat_id, card).await.map_err(failed)
        })
    }

    fn take_back<'a>(
        &'a self,
        chat_id: &'a str,
        request_id: &'a str,
    ) -> BoxFuture<'a, Result<(), BackendError>> {
        Box::pin(async move {
            let sessions = self.sessions()?;
            sessions
                .take_back_ask(chat_id, request_id)
                .await
                .map_err(failed)
        })
    }

    fn only_bots_ask(&self, chat_id: &str) -> bool {
        self.sessions().is_ok_and(|s| s.only_bots_ask(chat_id))
    }

    fn note_in_chat(&self, chat_id: &str, line: String) {
        if let Ok(s) = self.sessions() {
            s.note_in_chat(chat_id, line);
        }
    }

    fn postbox(&self) -> Result<Option<Arc<dyn ghost_remote::Postbox>>, BackendError> {
        Ok(Some(bots::postbox(self.sessions()?, failed)))
    }

    fn books(&self) -> Option<Arc<dyn ghost_remote::Books>> {
        Some(bots::books(self.sessions().ok()?, failed))
    }

    fn interrupt<'a>(&'a self, chat_id: &'a str) -> BoxFuture<'a, Result<(), BackendError>> {
        Box::pin(async move {
            let sessions = self.sessions()?;
            sessions.interrupt(chat_id).await.map_err(failed)
        })
    }

    fn permission<'a>(
        &'a self,
        chat_id: &'a str,
        request_id: &'a str,
        option_id: Option<String>,
    ) -> BoxFuture<'a, Result<(), BackendError>> {
        Box::pin(async move {
            let sessions = self.sessions()?;
            sessions
                .respond_permission(chat_id, request_id, option_id)
                .await
                .map_err(failed)
        })
    }

    fn answer<'a>(
        &'a self,
        chat_id: &'a str,
        request_id: &'a str,
        answer: Option<UiAnswer>,
    ) -> BoxFuture<'a, Result<(), BackendError>> {
        Box::pin(async move {
            let sessions = self.sessions()?;
            sessions
                .respond_ui(chat_id, request_id, answer)
                .await
                .map_err(failed)
        })
    }

    fn create<'a>(
        &'a self,
        folder_id: &'a str,
        agent_id: Option<&'a str>,
    ) -> BoxFuture<'a, Result<WorkspaceChat, BackendError>> {
        Box::pin(async move {
            let agent_id = self.agent_for(Some(folder_id), agent_id).await?;
            let sessions = self.sessions()?;
            sessions
                .chat_project_create(ProjectChatCreate {
                    agent_id,
                    folder_id: folder_id.to_owned(),
                    allow_busy_folder: false,
                })
                .await
                .map_err(failed)
        })
    }

    fn create_loose<'a>(
        &'a self,
        agent_id: Option<&'a str>,
    ) -> BoxFuture<'a, Result<WorkspaceChat, BackendError>> {
        Box::pin(async move {
            let agent_id = self.agent_for(None, agent_id).await?;
            self.sessions()?
                .chat_loose_create(&agent_id)
                .await
                .map_err(failed)
        })
    }

    /// A task's chat in a new worktree of the folder, as the window's "new chat in a worktree"
    /// makes it, without the saved setup (it would wait for a terminal nobody watches): the agent
    /// is told the checkout is fresh. A folder that is not a repository gets an ordinary chat.
    fn create_task_chat<'a>(
        &'a self,
        folder_id: &'a str,
        agent_id: Option<&'a str>,
        title: &'a str,
    ) -> BoxFuture<'a, Result<ghost_remote::TaskChat, BackendError>> {
        use ghost_protocol::git::{WorktreeChatInput, WorktreeChatPreview};
        Box::pin(async move {
            let agent_id = self.agent_for(Some(folder_id), agent_id).await?;
            let sessions = self.sessions()?;
            let preview = sessions
                .worktree_chat_preview(WorktreeChatInput {
                    folder_id: folder_id.to_owned(),
                    agent_id: agent_id.clone(),
                    start_branch: None,
                    branch: None,
                    title: Some(title.to_owned()),
                    bring_changes: false,
                    run_setup: false,
                    from_remote: true,
                })
                .await
                .map_err(failed)?;
            match preview {
                WorktreeChatPreview::Worktree { plan } => {
                    let made = sessions
                        .worktree_chat_apply(&plan.token)
                        .await
                        .map_err(failed)?;
                    Ok(ghost_remote::TaskChat {
                        chat: made.chat,
                        branch: Some(made.worktree.branch),
                        path: Some(made.worktree.path),
                        base: Some(made.worktree.base_commit),
                    })
                }
                WorktreeChatPreview::NotGitRepository { .. }
                | WorktreeChatPreview::InFolder { .. } => Ok(ghost_remote::TaskChat {
                    chat: sessions
                        .chat_project_create(ProjectChatCreate {
                            agent_id,
                            folder_id: folder_id.to_owned(),
                            allow_busy_folder: false,
                        })
                        .await
                        .map_err(failed)?,
                    branch: None,
                    path: None,
                    base: None,
                }),
            }
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::headless::{EnvChoice, Headless, HeadlessConfig, Roots};
    use ghost_process::{EnvSource, ResolvedEnv};
    use ghost_protocol::workspace::{ProjectCreate, ProjectInput};

    #[tokio::test]
    async fn wrong_profile_cant_rebind_subscribe_or_reach_the_store() {
        let home = tempfile::tempdir().unwrap();
        let headless = Headless::start(HeadlessConfig {
            roots: Roots {
                profile: home.path().into(),
                machine: home.path().into(),
            },
            env: EnvChoice::Fixed(ResolvedEnv {
                vars: Default::default(),
                source: EnvSource::Fallback {
                    reason: "test".into(),
                },
                warnings: vec![],
                resolved_at_ms: 0,
            }),
            set_env: vec![],
            checkpoints: false,
            app_version: "test".into(),
        })
        .await
        .unwrap();
        let live = Arc::new(ServerBackend::new(
            headless.manager.clone(),
            "local".into(),
            "Test".into(),
        ));
        let other = live.clone().bound("other").bound("local");
        assert!(other.watch("owner", Arc::new(|_| true)).is_err());
        assert!(other.books().is_none());
        assert!(other.postbox().is_err());
        assert!(other.send("chat", "test".into()).await.is_err());
        assert!(other.create_loose(None).await.is_err());
        assert!(other.overview().await.is_err());
        let good = live.bound("local");
        assert!(good.books().is_some());
        assert!(good.postbox().is_ok());
        assert!(good.watch("owner", Arc::new(|_| true)).is_ok());
        good.release("owner");
        let project = tempfile::tempdir().unwrap();
        headless
            .manager
            .project_create(ProjectCreate {
                folder: project.path().to_str().unwrap().to_owned(),
                project: ProjectInput {
                    name: "One".into(),
                    default_agent: None,
                    default_model: None,
                    color: None,
                },
            })
            .await
            .unwrap();
        let overview = good.overview().await.unwrap();
        assert_eq!(overview.projects.len(), 1);
        assert_eq!(overview.projects[0].name, "One");
        assert!(good.create("not-added", None).await.is_err());
        assert!(
            good.create(&overview.projects[0].folders[0].id, Some("not-an-agent"))
                .await
                .is_err()
        );
        assert!(headless.shutdown().await.saved);
    }
}
