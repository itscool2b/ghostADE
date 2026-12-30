use super::*;
use crate::project_env::Masker;
use futures::future::join_all;
use ghost_protocol::search::SearchResults;
use ghost_protocol::workspace::{ProjectFolder, WorkspaceFilter};

/// A line of a project's files that has every word of a search.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProjectLine {
    /// Which of the project's folders it is in, when more than one was searched.
    pub folder: Option<String>,
    /// From that folder, with forward slashes.
    pub path: String,
    pub line: u32,
    pub text: String,
}

/// What a search of a project's files found.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ProjectLines {
    pub lines: Vec<ProjectLine>,
    /// There were more than are kept.
    pub more: bool,
    /// The folders that were not searched, by name, and why.
    pub left_out: Vec<(String, String)>,
}

impl SessionManager {
    pub async fn search(
        &self,
        query: String,
        include_archived: bool,
    ) -> Result<SearchResults, SessionError> {
        if query.len() > 512 || query.contains('\0') {
            return Err(SessionError::Organization(
                "Search is limited to 512 bytes and cannot contain a null character.".into(),
            ));
        }
        self.deps()
            .store
            .search(query, include_archived)
            .await
            .map_err(|error| storage_error(&error))
    }

    /// The lines of a project's files that have every one of `words`, in each of its folders
    /// `allowed` lets it read ([`crate::gitworkspaces::GitWorkspaces::find_lines`]). Files that hold
    /// keys and sign-ins are left out, and the values of the project's secrets are not shown.
    pub async fn find_code(
        &self,
        project_id: &str,
        words: &str,
        allowed: impl Fn(&ProjectFolder) -> bool,
    ) -> Result<ProjectLines, SessionError> {
        let project = self
            .workspace_snapshot(WorkspaceFilter {
                project_id: Some(project_id.into()),
                include_archived: false,
            })
            .await?
            .projects
            .into_iter()
            .find(|project| project.id == project_id)
            .ok_or_else(|| SessionError::Organization("This project is no longer here.".into()))?;
        let service = self.worktrees()?;
        // Without the variables nothing could be kept out of the answer, so nothing is answered.
        let masker = Masker::new(&self.project_command_env(project_id).await?);
        // A worktree Ghost made is one chat's copy of a folder that is searched itself.
        let folders: Vec<(ProjectFolder, PathBuf)> = project
            .folders
            .into_iter()
            .filter(|folder| folder.worktree_of.is_none() && allowed(folder))
            .filter_map(|folder| {
                let path = PathBuf::from(folder.path.clone()?);
                Some((folder, path))
            })
            .collect();
        if folders.is_empty() {
            return Err(SessionError::Organization(
                "This project has no folder on this computer that can be searched.".into(),
            ));
        }
        let several = folders.len() > 1;
        let searched = join_all(folders.into_iter().map(|(folder, path)| {
            let service = Arc::clone(&service);
            async move {
                let found = match folder.unavailable_reason {
                    Some(reason) => Err(reason),
                    None => service
                        .find_lines(&path, words)
                        .await
                        .map_err(|error| error.to_string()),
                };
                (folder.display_name, found)
            }
        }))
        .await;
        let mut all = ProjectLines::default();
        for (name, found) in searched {
            let found = match found {
                Ok(found) => found,
                Err(reason) if !several => return Err(SessionError::Organization(reason)),
                Err(reason) => {
                    all.left_out.push((name, reason));
                    continue;
                }
            };
            all.more |= found.more;
            all.lines
                .extend(found.lines.into_iter().map(|line| ProjectLine {
                    folder: several.then(|| name.clone()),
                    text: masker.mask(&line.text).unwrap_or(line.text),
                    path: line.path,
                    line: line.line,
                }));
        }
        Ok(all)
    }
}
