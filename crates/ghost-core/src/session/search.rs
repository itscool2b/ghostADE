use std::time::Duration;

use futures::future::join_all;
use ghost_protocol::search::{ChatSearchHit, SearchResults};
use ghost_protocol::workspace::{ProjectFolder, WorkspaceFilter};

use super::find_code::{self, Words};
use super::*;

/// The most chats one search from outside answers, and how long it looks.
const MOST_CHATS: usize = 20;
const LONGEST: Duration = Duration::from_secs(5);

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
    /// Every file was read, and not only as many as one search reads.
    pub whole: bool,
    /// The folders that were not searched, by name, and why.
    pub left_out: Vec<(String, String)>,
}

/// What a search of chats from outside found.
#[derive(Debug, Clone, Default)]
pub struct ChatsFound {
    pub chats: Vec<ChatSearchHit>,
    /// There were more than are kept.
    pub more: bool,
    /// Every message was looked at, and not only those there was time for.
    pub whole: bool,
    /// The projects that were not searched, by name: a secret of theirs could not be read, so it
    /// could not be hidden either.
    pub left_out: Vec<String>,
}

impl SessionManager {
    pub async fn search(
        &self,
        query: String,
        include_archived: bool,
    ) -> Result<SearchResults, SessionError> {
        searchable(&query)?;
        self.deps()
            .store
            .search(query, include_archived)
            .await
            .map_err(|error| storage_error(&error))
    }

    /// The chats of `projects` (of every one, when none are named), archived ones too, that have
    /// every one of `words` in their title or in one message, for who asks from outside. A
    /// project's secrets are neither shown nor found.
    pub async fn find_chats(
        &self,
        words: &str,
        projects: Option<Vec<String>>,
    ) -> Result<ChatsFound, SessionError> {
        searchable(words)?;
        if !words.chars().any(char::is_alphanumeric) {
            return Err(SessionError::OptionInvalid(
                "Say which words to look for.".into(),
            ));
        }
        let mut maskers = HashMap::new();
        let mut left_out = Vec::new();
        for (id, hiding) in self.maskers(projects).await? {
            match hiding.masker {
                Some(masker) => drop(maskers.insert(id, masker)),
                None => left_out.push(hiding.name),
            }
        }
        left_out.sort_unstable();
        let found = self
            .deps()
            .store
            .search_outside(words.to_owned(), maskers, MOST_CHATS, LONGEST)
            .await
            .map_err(|error| storage_error(&error))?;
        Ok(ChatsFound {
            chats: found.chats,
            more: found.more,
            whole: found.whole,
            left_out,
        })
    }

    /// The lines of a project's files that have every one of `words`, in each of its folders
    /// `allowed` lets it read, for who asks from outside ([`find_code`]).
    pub async fn find_code(
        &self,
        project_id: &str,
        words: &str,
        allowed: impl Fn(&ProjectFolder) -> bool,
    ) -> Result<ProjectLines, SessionError> {
        let words = Arc::new(Words::read(words)?);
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
        // Without it nothing is read: what could not be hidden is not shown.
        let masker = self.project_masker(project_id).await?;
        let several = folders.len() > 1;
        let searched = join_all(folders.into_iter().map(|(folder, path)| {
            let (service, words, masker) = (Arc::clone(&service), Arc::clone(&words), &masker);
            async move {
                let found = match folder.unavailable_reason {
                    Some(reason) => Err(reason),
                    None => find_in(&service, path, words, masker.clone()).await,
                };
                (folder.display_name, found)
            }
        }))
        .await;
        let mut all = ProjectLines {
            whole: true,
            ..ProjectLines::default()
        };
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
            all.whole &= found.whole;
            all.lines
                .extend(found.lines.into_iter().map(|line| ProjectLine {
                    folder: several.then(|| name.clone()),
                    path: line.path,
                    line: line.line,
                    text: line.text,
                }));
        }
        Ok(all)
    }
}

/// The lines of one folder's files.
async fn find_in(
    service: &crate::gitworkspaces::GitWorkspaces,
    folder: PathBuf,
    words: Arc<Words>,
    masker: crate::project_env::Masker,
) -> Result<find_code::Lines, String> {
    let listing = service
        .own_files(&folder)
        .await
        .map_err(|error| error.to_string())?;
    tokio::task::spawn_blocking(move || find_code::find(&folder, listing, &words, &masker))
        .await
        .map_err(|_| "The search stopped.".to_owned())?
        .map_err(|error| error.to_string())
}

fn searchable(query: &str) -> Result<(), SessionError> {
    if query.len() > 512 || query.contains('\0') {
        return Err(SessionError::Organization(
            "Search is limited to 512 bytes and cannot contain a null character.".into(),
        ));
    }
    Ok(())
}
