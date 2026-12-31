//! The UI sends project folder identities only. Each operation resolves their current local
//! locations, including a fresh check before applying a reviewed Git operation.
use super::{
    SessionError, SessionManager,
    closing::{Of, WorkKind},
    live, storage_error,
};
use crate::chatstore::organization::OrganizationCommand;
use ghost_protocol::{
    git::{CommitInput, CommitPreview, CommitResult, GitWorkspace, PushPreview, PushResult},
    workspace::{ProjectFolder, RepoFolders, WorkspaceFilter},
};
use std::path::PathBuf;

fn invalid(reason: impl Into<String>) -> SessionError {
    SessionError::Organization(reason.into())
}

pub(super) fn check_distinct(paths: &[PathBuf]) -> Result<(), SessionError> {
    for (i, path) in paths.iter().enumerate() {
        if paths[..i]
            .iter()
            .any(|other| other.starts_with(path) || path.starts_with(other))
        {
            return Err(invalid(
                "Choose different folders that do not contain each other.",
            ));
        }
    }
    Ok(())
}

impl SessionManager {
    async fn project_choices(&self, primary: &str) -> Result<RepoFolders, SessionError> {
        let snapshot = self
            .workspace_snapshot(WorkspaceFilter {
                include_archived: false,
                project_id: None,
            })
            .await?;
        let project = snapshot
            .projects
            .into_iter()
            .find(|p| !p.loose && p.folders.iter().any(|f| f.id == primary))
            .ok_or_else(|| invalid("Choose a local project folder."))?;
        let (mut main, more): (Vec<_>, Vec<_>) =
            project.folders.into_iter().partition(|f| f.id == primary);
        let primary = main
            .pop()
            .ok_or_else(|| invalid("This folder is unavailable."))?;
        if primary.worktree_of.is_some() {
            return Err(invalid(
                "This worktree stays isolated. Choose Local in New chat to share project folders.",
            ));
        }
        let choices = more
            .into_iter()
            .filter(|folder| folder.worktree_of.is_none())
            .collect();
        Ok(RepoFolders {
            primary,
            choices,
            selected: Vec::new(),
            explicit: false,
        })
    }

    async fn repo_paths(
        &self,
        primary: &str,
        others: &[String],
    ) -> Result<Vec<PathBuf>, SessionError> {
        if others.len() > 32 || others.iter().any(|id| id.len() > 128) {
            return Err(invalid("Choose up to 32 additional project folders."));
        }
        let available = self.project_choices(primary).await?;
        let local = |f: &ProjectFolder| {
            f.path
                .as_ref()
                .map(PathBuf::from)
                .ok_or_else(|| invalid("Locate each folder on this computer before continuing."))
        };
        let mut paths = vec![local(&available.primary)?];
        for id in others {
            let folder = available
                .choices
                .iter()
                .find(|f| &f.id == id)
                .ok_or_else(|| invalid("Choose another folder of this project."))?;
            paths.push(local(folder)?);
        }
        tokio::task::spawn_blocking(move || {
            let mut seen = Vec::new();
            for path in &paths {
                super::check_new_folder(path)?;
                let found = path
                    .canonicalize()
                    .map_err(|_| invalid("A selected folder is no longer available."))?;
                if crate::fsutil::plain_path(path) != crate::fsutil::plain_path(&found) {
                    return Err(invalid(
                        "A selected folder now points elsewhere. Locate it again before sharing.",
                    ));
                }
                seen.push(live::normalize_path(found));
            }
            check_distinct(&seen)?;
            Ok(paths)
        })
        .await
        .map_err(|_| invalid("Checking the folders stopped."))?
    }

    pub(super) async fn review_repos(
        &self,
        primary: &str,
        others: &[String],
    ) -> Result<Vec<PathBuf>, SessionError> {
        let paths = self.repo_paths(primary, others).await?;
        let extra = self
            .spellings(paths.iter().skip(1).cloned().collect())
            .await;
        let active = &self.shared().live;
        if active
            .holders(&extra)
            .iter()
            .any(|id| active.busy(id, self.shared().knobs.busy_settle))
        {
            return Err(invalid(
                "Another chat is working in an additional folder. Wait for it to finish.",
            ));
        }
        Ok(paths)
    }

    pub async fn repo_folders(&self, chat_id: &str) -> Result<RepoFolders, SessionError> {
        let chat = self.git_chat(chat_id).await?;
        let primary = chat
            .folder_id
            .ok_or_else(|| invalid("Choose a project first."))?;
        let mut view = self.project_choices(&primary).await?;
        let ids = self
            .deps()
            .store
            .repos_of(chat_id.to_owned())
            .await
            .map_err(|error| storage_error(&error))?;
        view.explicit = !ids.is_empty();
        view.selected = if ids.first() == Some(&primary) {
            ids.into_iter().skip(1).collect()
        } else if view.explicit {
            Vec::new()
        } else {
            view.choices
                .iter()
                .filter(|f| f.path.is_some())
                .take(32)
                .map(|f| f.id.clone())
                .collect()
        };
        Ok(view)
    }

    pub async fn repo_select(
        &self,
        chat_id: &str,
        folders: Vec<String>,
    ) -> Result<RepoFolders, SessionError> {
        let primary = self
            .git_chat(chat_id)
            .await?
            .folder_id
            .ok_or_else(|| invalid("Choose a project first."))?;
        let paths = self.repo_paths(&primary, &folders).await?;
        let (_guard, chat) = self.hold_chat_folder(chat_id, &paths).await?;
        if chat.folder_id.as_ref() != Some(&primary)
            || self.repo_paths(&primary, &folders).await? != paths
        {
            return Err(invalid("The folders changed. Open Folders again."));
        }
        self.organization(OrganizationCommand::Repos {
            id: chat_id.to_owned(),
            folders: std::iter::once(primary).chain(folders).collect(),
        })
        .await?;
        self.repo_folders(chat_id).await
    }

    async fn repo_target(&self, chat_id: &str, folder: &str) -> Result<PathBuf, SessionError> {
        let view = self.repo_folders(chat_id).await?;
        if !view.explicit || !view.selected.iter().any(|id| id == folder) {
            return Err(invalid("Choose this folder in the chat first."));
        }
        self.repo_paths(&view.primary.id, &[folder.to_owned()])
            .await?
            .pop()
            .ok_or_else(|| invalid("The folder is unavailable."))
    }

    pub async fn repo_inspect(&self, id: &str, folder: &str) -> Result<GitWorkspace, SessionError> {
        let path = self.repo_target(id, folder).await?;
        self.worktrees()?
            .inspect(&path)
            .await
            .map_err(|e| invalid(e.to_string()))
    }
    pub async fn repo_commit_preview(
        &self,
        id: &str,
        folder: &str,
        input: CommitInput,
    ) -> Result<CommitPreview, SessionError> {
        let path = self.repo_target(id, folder).await?;
        self.worktrees()?
            .commit_preview(&path, input)
            .await
            .map_err(|e| invalid(e.to_string()))
    }
    pub async fn repo_commit_apply(
        &self,
        id: String,
        folder: String,
        token: String,
    ) -> Result<CommitResult, SessionError> {
        let manager = self.clone();
        self.deps()
            .rt
            .spawn(async move {
                let work = manager.begin(WorkKind::Commit, Of::Chat(id.clone()))?;
                let path = manager.repo_target(&id, &folder).await?;
                let (_guard, _chat) = manager
                    .hold_chat_folder(&id, std::slice::from_ref(&path))
                    .await?;
                if manager.repo_target(&id, &folder).await? != path {
                    return Err(invalid("The folder moved. Review the commit again."));
                }
                let _quiet = manager.hold_quiet(&work, vec![path.clone()]).await?;
                manager
                    .worktrees()?
                    .commit_apply(&path, &token)
                    .await
                    .map_err(|e| invalid(e.to_string()))
            })
            .await
            .map_err(|_| invalid("The commit stopped. Check the repository before trying again."))?
    }
    pub async fn repo_push_preview(
        &self,
        id: &str,
        folder: &str,
    ) -> Result<PushPreview, SessionError> {
        let path = self.repo_target(id, folder).await?;
        self.worktrees()?
            .push_preview(&path)
            .await
            .map_err(|e| invalid(e.to_string()))
    }
    pub async fn repo_push_apply(
        &self,
        id: String,
        folder: String,
        token: String,
    ) -> Result<PushResult, SessionError> {
        let manager = self.clone();
        self.deps()
            .rt
            .spawn(async move {
                let _work = manager.begin(WorkKind::Push, Of::Chat(id.clone()))?;
                let path = manager.repo_target(&id, &folder).await?;
                manager
                    .worktrees()?
                    .push_apply(&path, &token)
                    .await
                    .map_err(|e| invalid(e.to_string()))
            })
            .await
            .map_err(|_| invalid("The push stopped. Check the remote before trying again."))?
    }
}
