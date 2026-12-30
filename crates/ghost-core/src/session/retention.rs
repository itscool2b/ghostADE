//! Maintenance is local to the active profile. Never start an agent to inspect an idle chat.
use super::*;
use crate::{
    chatstore::{
        retention::{Action, Candidate, Policy},
        workspace_removal::{Command, Reply},
    },
    onboarding::GeneralPreferences,
};

impl SessionManager {
    /// Read the host's saved policy again before each change. A setting changed during a long
    /// pass takes effect before the next chat. Never accept a clock or cutoff from the webview.
    pub async fn maintain_chats(
        &self,
        preferences: impl Fn() -> Option<GeneralPreferences> + Send + Sync + 'static,
        lifetime: Box<dyn Send + Sync>,
    ) -> Result<u32, SessionError> {
        let manager = self.clone();
        self.deps()
            .rt
            .spawn(async move {
                let _lifetime = lifetime;
                let Some(policy) = preferences().as_ref().map(Policy::from) else {
                    return Ok(0);
                };
                let Reply::Due(candidates) = manager
                    .deps()
                    .store
                    .workspace_removal(Command::Due(policy))
                    .await
                    .map_err(|e| storage_error(&e))?
                else {
                    return Err(stopped());
                };
                let mut changed = 0;
                for candidate in candidates {
                    if changed == 128 || preferences().as_ref().map(Policy::from) != Some(policy) {
                        break;
                    }
                    if manager.retain_chat(candidate, Some(policy)).await? {
                        changed += 1;
                    }
                }
                Ok(changed)
            })
            .await
            .map_err(|_| stopped())?
    }

    pub async fn delete_archived_chat(
        &self,
        id: String,
        updated_at: i64,
        lifetime: Box<dyn Send + Sync>,
    ) -> Result<(), SessionError> {
        if id.is_empty() || id.len() > 128 {
            return Err(SessionError::Organization(
                "Choose an archived chat.".into(),
            ));
        }
        let manager = self.clone();
        self.deps().rt.spawn(async move {
            let _lifetime = lifetime;
            let candidate = Candidate { id, updated_at, action: Action::Manual };
            if manager.retain_chat(candidate, None).await? {
                Ok(())
            } else {
                Err(SessionError::Organization(
                    "This chat changed or is protected. Close it on all devices, clear drafts and queued work, then try again. Chats needed by another chat or project are kept.".into()
                ))
            }
        }).await.map_err(|_| stopped())?
    }

    pub(super) async fn retain_chat(
        &self,
        candidate: Candidate,
        policy: Option<Policy>,
    ) -> Result<bool, SessionError> {
        let _organization = self.shared().organization.exclusive().await;
        // Ghost never waits for a cleanup of its own: it goes on another time.
        self.shared().may_begin()?;
        if self
            .shared()
            .agent_terminals()
            .is_some_and(|t| t.list(&candidate.id).iter().any(|v| v.running))
            || self.chat_checks_run(&candidate.id)
        {
            return Ok(false);
        }
        let mut reservations = gitworkspaces::Reservations::new(Arc::clone(self.shared()));
        // Even a chat without an actor can be opened between this check and the write.
        let mut expected_loads = self.deps().store.chat_load_count(&candidate.id);
        if let Some(mailbox) = self.existing_actor(&candidate.id) {
            let id = crate::ids::new_id();
            let (reply, answer) = oneshot::channel();
            if mailbox
                .send(ChatMsg::ReserveRetention {
                    id: id.clone(),
                    reply,
                })
                .is_err()
            {
                return Ok(false);
            }
            reservations.actors.push((mailbox, id));
            match answer.await {
                Ok(Ok(())) => expected_loads = self.deps().store.chat_load_count(&candidate.id),
                Ok(Err(SessionError::Organization(_))) | Err(_) => return Ok(false),
                Ok(Err(error)) => return Err(error),
            }
            self.ask(&candidate.id, |reply| ChatMsg::CheckpointContext {
                turn_id: None,
                reply,
            })
            .await?;
        }
        match self
            .deps()
            .store
            .workspace_removal(Command::Retain {
                candidate,
                policy,
                expected_loads,
            })
            .await
            .map_err(|error| storage_error(&error))?
        {
            Reply::Changed(changed) => Ok(changed),
            _ => Err(stopped()),
        }
    }
}
