//! The pull requests and issues of the person's projects, and chats that begin with one
//! (docs/pull-requests.md). [`Pulls`] asks GitHub and Linear; here it meets the projects, their
//! folders and the chats.
//!
//! An issue chooses nothing. Which agent, folder, access and branch a chat gets comes from the
//! person, from the project and from numbers Ghost checked; the issue's words only ever travel
//! quoted, in a part of a message of their own.

use std::cmp::Reverse;
use std::collections::{HashMap, HashSet};

use futures::StreamExt as _;
use futures::stream::{self, FuturesUnordered};
use ghost_protocol::git::{WorktreeChatInput, WorktreeChatPreview, WorktreeChatResult};
use ghost_protocol::pulls::{
    AskProblem, IssueChatStart, IssuePick, IssueSearch, IssueText, IssuesPage, PullsChanged,
    PullsPage, PullsTab,
};
use ghost_protocol::workspace::{IssueRef, ProjectSummary, WorkspaceChat, WorkspaceFilter};
use tokio::sync::broadcast;

use super::workspace::bounded;
use super::worktree_chat::Begin;
use super::*;
use crate::gitworkspaces::same_folder;
use crate::pulls::places::{self, Place};
use crate::pulls::quote::{self, Here, Thread};
use crate::pulls::shape::{self, Repository};
use crate::pulls::view::{ChatFacts, ProjectPlace};
use crate::pulls::{PullBranch, Pulls, Want};

/// What was read of a folder's Git files is used again this long.
const READ_AGAIN: Duration = Duration::from_secs(4);
/// And stands in for a folder that does not answer this long.
const FORGET: Duration = Duration::from_secs(600);
/// The projects and the chats the page looks at, those used last first.
const MOST_PROJECTS: usize = 100;
const MOST_CHATS: usize = 400;
/// The longest search, in bytes.
const LONGEST_SEARCH: usize = 300;
/// How many issues of one message are read at once.
const READ_AT_ONCE: usize = 3;

/// What Git's own files said about folders.
#[derive(Default)]
pub(super) struct Places {
    read: HashMap<PathBuf, (Instant, Option<Place>)>,
    /// Being read now. One on a drive that does not answer is not asked again meanwhile.
    reading: HashSet<PathBuf>,
    /// Pull requests whose commits were fetched for a chat that is about to begin.
    fetched: Vec<(Instant, Repository, u32)>,
}

/// A project's folder that is a working copy of something.
struct WorkFolder {
    project_id: String,
    folder_id: String,
    path: PathBuf,
    place: Place,
}

impl WorkFolder {
    fn holds(&self, names: &[Repository]) -> bool {
        self.place
            .repositories
            .iter()
            .any(|repository| names.contains(repository))
    }
}

/// The folder to begin in, and whether it is a copy of the repository the branch is in: that one
/// comes first, then the project the person is looking at, then what they used last.
fn best<'a>(
    folders: &'a [WorkFolder],
    project: Option<&str>,
    home: &[Repository],
    goes_to: &[Repository],
) -> Option<(&'a WorkFolder, bool)> {
    folders
        .iter()
        .enumerate()
        .filter_map(|(at, folder)| {
            let works = folder.holds(home);
            (works || folder.holds(goes_to)).then(|| {
                let chosen = project == Some(folder.project_id.as_str());
                ((works, chosen, Reverse(at)), (folder, works))
            })
        })
        .max_by_key(|(weight, _)| *weight)
        .map(|(_, found)| found)
}

fn nowhere(repository: &Repository) -> SessionError {
    invalid(format!(
        "No project here has a folder of {}. Clone it from New project, then try again.",
        repository.name()
    ))
}

/// The projects and the chats as they are now.
struct Work {
    projects: Vec<ProjectPlace>,
    folders: Vec<WorkFolder>,
    chats: Vec<ChatFacts>,
}

/// An issue as one message carries it.
pub(super) struct QuotedIssue {
    pub(super) issue: IssueRef,
    /// What stands for it among the words shown.
    pub(super) shown: String,
    pub(super) text: String,
}

fn invalid(message: impl Into<String>) -> SessionError {
    SessionError::Organization(message.into())
}

fn problem(problem: AskProblem) -> SessionError {
    invalid(problem.text)
}

/// The pull request a pick names, checked by its shape.
fn pulled(pick: &IssuePick) -> Result<(Repository, u32), SessionError> {
    shape::github_key(&pick.key)
        .filter(|_| pick.pull && pick.source == "github")
        .ok_or_else(|| invalid("This is not a pull request Ghost knows how to open."))
}

/// Whether a pick may stand in a message or a draft: a key of the right shape and a short title.
pub(super) fn fits(pick: &IssuePick) -> bool {
    let named = match pick.source.as_str() {
        "github" => shape::github_key(&pick.key).is_some(),
        "linear" => shape::linear_key(&pick.key) && !pick.pull,
        _ => false,
    };
    named && pick.title.len() <= 1024 && !pick.title.chars().any(char::is_control)
}

/// Which issue or pull request a pick names, in one spelling: what a reviewed chat is bound to.
fn which(pick: &IssuePick) -> String {
    let kind = if pick.pull { "pull" } else { "issue" };
    format!("{kind} {} {}", pick.source, pick.key.to_ascii_lowercase())
}

impl SessionManager {
    /// Gives the profile's service for pull requests and issues. Without one (tests, the CLI) the
    /// page and the plus menu say that they are not available.
    pub fn set_pulls(&self, pulls: Option<Arc<Pulls>>) {
        *lock(&self.shared().pulls) = pulls;
    }

    /// Says when more is known than before; `None` without the service.
    pub fn pulls_changes(&self) -> Option<broadcast::Receiver<PullsChanged>> {
        lock(&self.shared().pulls)
            .as_ref()
            .map(|pulls| pulls.changes())
    }

    fn pulls(&self) -> Result<Arc<Pulls>, SessionError> {
        lock(&self.shared().pulls)
            .clone()
            .ok_or_else(|| invalid("Pull requests and issues are not available here."))
    }

    /// The pull requests as they were last heard of, sorted by what to do. Asks nobody.
    pub async fn pulls_page(&self) -> Result<PullsPage, SessionError> {
        let pulls = self.pulls()?;
        let work = self.work().await?;
        Ok(pulls.pulls_page(&work.projects, &work.chats).await)
    }

    /// The issues as they were last heard of. Asks nobody.
    pub async fn issues_page(&self) -> Result<IssuesPage, SessionError> {
        let pulls = self.pulls()?;
        let work = self.work().await?;
        Ok(pulls.issues_page(&work.projects, &work.chats).await)
    }

    /// Begins to ask again, a few repositories at a time, and returns at once. By itself the page
    /// is answered from what was said a moment ago; `by_hand` asks whatever is known.
    pub async fn pulls_refresh(
        &self,
        tab: PullsTab,
        project: Option<String>,
        by_hand: bool,
    ) -> Result<(), SessionError> {
        if let Some(project) = &project {
            bounded(project, "Project ID", 128)?;
        }
        if self.shared().is_shutting_down() {
            return Err(SessionError::ShuttingDown);
        }
        let pulls = self.pulls()?;
        let work = self.work().await?;
        let branches = work
            .chats
            .iter()
            .filter_map(|chat| chat.place.as_ref())
            .flat_map(|place| {
                place.repositories.iter().flat_map(|repository| {
                    place
                        .branch
                        .iter()
                        .chain(&place.follows)
                        .map(|branch| (repository.key().to_owned(), branch.clone()))
                })
            })
            .collect();
        pulls
            .refresh(
                tab,
                Want {
                    projects: work.projects,
                    branches,
                    project,
                    by_hand,
                },
            )
            .await;
        Ok(())
    }

    /// Stops asking: the page was closed, or the person said so. What was learned stays.
    pub async fn pulls_stop(&self, tab: PullsTab) -> Result<(), SessionError> {
        self.pulls()?.stop(tab).await;
        Ok(())
    }

    /// Open issues that hold these words, or the one a number, a key or an address names.
    pub async fn issues_search(
        &self,
        words: &str,
        project: Option<String>,
    ) -> Result<IssueSearch, SessionError> {
        let words = words.trim();
        if words.len() > LONGEST_SEARCH || words.chars().any(char::is_control) {
            return Err(invalid("Search with fewer words."));
        }
        let pulls = self.pulls()?;
        let work = self.work().await?;
        let mut projects = work.projects;
        if let Some(id) = &project
            && projects.iter().any(|project| project.id == *id)
        {
            projects.retain(|project| project.id == *id);
        }
        Ok(pulls.search(words, &projects, &work.chats).await)
    }

    /// One issue or pull request for the person to read first: the words an agent would be given,
    /// without the marks around them and without what only an agent has to be told.
    pub async fn issue_read(&self, pick: &IssuePick) -> Result<IssueText, SessionError> {
        if !fits(pick) {
            return Err(invalid("This is not an issue Ghost knows how to read."));
        }
        let thread = self.pulls()?.thread(pick, true).await.map_err(problem)?;
        let (text, cut) = quote::quoted(&thread, &quote::fresh_mark(), &Here::Nothing);
        let read = quote::read_back(&text).map(|read| read.text);
        Ok(IssueText {
            issue: thread.issue,
            author: thread.author,
            opened_at: thread.opened_at,
            text: read.unwrap_or_else(|| text.trim_start().into()),
            cut,
            others: thread.others,
        })
    }

    /// Tries a key of the person's for Linear, and keeps it in the system's secure storage when
    /// Linear takes it. It is never given back.
    pub async fn linear_connect(&self, key: String) -> Result<(), SessionError> {
        self.pulls()?.linear_connect(key).await.map_err(invalid)
    }

    pub async fn linear_disconnect(&self) -> Result<(), SessionError> {
        self.pulls()?.linear_disconnect().await.map_err(invalid)
    }

    /// Which team's issues are listed; without one, those assigned to the person.
    pub async fn linear_team(&self, team: Option<String>) -> Result<(), SessionError> {
        if let Some(team) = &team {
            bounded(team, "Team", 128)?;
        }
        self.pulls()?.linear_team(team).await.map_err(invalid)
    }

    pub async fn linear_more(&self) -> Result<(), SessionError> {
        self.pulls()?.linear_more().await;
        Ok(())
    }

    /// Where a chat on an issue of GitHub's or on a pull request would start: in which project's
    /// folder, and whether it can work on a pull request's branch or only read it. An issue asks
    /// nobody.
    pub async fn issue_chat_start(
        &self,
        pick: &IssuePick,
        project: Option<String>,
    ) -> Result<IssueChatStart, SessionError> {
        let (repository, number) = shape::github_key(&pick.key)
            .filter(|_| pick.source == "github")
            .ok_or_else(|| invalid("This is not an issue Ghost knows how to open."))?;
        let pulls = self.pulls()?;
        let project = project.as_deref();
        if !pick.pull {
            let work = self.work().await?;
            let (folder, _) = best(&work.folders, project, &[], &pulls.names(&repository))
                .ok_or_else(|| nowhere(&repository))?;
            return Ok(IssueChatStart {
                project_id: folder.project_id.clone(),
                folder_id: folder.folder_id.clone(),
                branch: String::new(),
                fork: false,
                in_folder: false,
            });
        }
        let pull = match pulls.known_branch(&repository, number).await {
            Some(pull) => pull,
            None => pulls.branch(&repository, number).await.map_err(problem)?,
        };
        let work = self.work().await?;
        let home = pull.home.as_ref().map(|home| pulls.names(home));
        let (folder, works) = best(
            &work.folders,
            project,
            &home.unwrap_or_default(),
            &pulls.names(&pull.repository),
        )
        .ok_or_else(|| nowhere(&pull.repository))?;
        Ok(IssueChatStart {
            project_id: folder.project_id.clone(),
            folder_id: folder.folder_id.clone(),
            in_folder: works && folder.place.on(&pull.branch),
            fork: !works,
            branch: crate::pulls::line(&pull.branch, 120),
        })
    }

    /// Reviews a new chat's worktree for an issue or a pull request, as
    /// [`worktree_chat_preview`](Self::worktree_chat_preview) does for any other. An issue gives
    /// the new branch its number and nothing else; a pull request's chat gets its branch, or a
    /// place beside it when that is somebody else's.
    pub async fn issue_chat_preview(
        &self,
        mut input: WorktreeChatInput,
        pick: &IssuePick,
    ) -> Result<WorktreeChatPreview, SessionError> {
        if !pick.pull {
            let words = Some(pick)
                .filter(|pick| fits(pick))
                .and_then(|pick| shape::branch_words(&pick.key))
                .ok_or_else(|| invalid("This is not an issue Ghost knows how to read."))?;
            let begin = Begin::Issue {
                which: which(pick),
                words,
            };
            return self.review_worktree_chat(input, begin).await;
        }
        let (repository, number) = pulled(pick)?;
        let pulls = self.pulls()?;
        let pull = pulls.branch(&repository, number).await.map_err(problem)?;
        if !pull.open {
            return Err(invalid(format!(
                "Pull request {number} of {} is no longer open.",
                pull.repository.name()
            )));
        }
        let work = self.work().await?;
        let folder = work
            .folders
            .iter()
            .find(|folder| folder.folder_id == input.folder_id)
            .ok_or_else(|| {
                invalid(format!(
                    "This folder is not a copy of {}. Choose a project that has one.",
                    pull.repository.name()
                ))
            })?;
        let home = pull
            .home
            .as_ref()
            .map(|home| pulls.names(home))
            .filter(|home| folder.holds(home));
        // What is asked for is on the pull request, not in the form.
        input.start_branch = None;
        input.branch = None;
        input.bring_changes = false;
        let PullBranch {
            branch, base, head, ..
        } = pull.clone();
        let which = which(pick);
        let begin = match home {
            Some(home) => Begin::Pull {
                which,
                number,
                repository: home,
                branch: Some(branch),
                base,
                head,
            },
            None => {
                self.make_room_for(&pulls, folder, &pull).await;
                Begin::Pull {
                    which,
                    number,
                    repository: pulls.names(&pull.repository),
                    branch: None,
                    base,
                    head,
                }
            }
        };
        self.review_worktree_chat(input, begin).await
    }

    /// Makes the chat of a review [`issue_chat_preview`](Self::issue_chat_preview) gave for this
    /// issue or pull request. Whether a pull request's branch is worked on or only read beside was
    /// decided there, from the pull request itself: a review made for anything else, an ordinary
    /// new chat included, starts nothing here.
    pub async fn issue_chat_apply(
        &self,
        token: &str,
        pick: &IssuePick,
    ) -> Result<WorktreeChatResult, SessionError> {
        self.issue_chat_apply_with(token, pick, Default::default())
            .await
    }

    pub async fn issue_chat_apply_with(
        &self,
        token: &str,
        pick: &IssuePick,
        choices: ghost_protocol::start::StartChoices,
    ) -> Result<WorktreeChatResult, SessionError> {
        super::actor::check_choices(&choices)?;
        self.apply_worktree_chat_owned(token, Some(which(pick)), true, choices)
            .await
    }

    /// Takes away what was fetched of pull requests no chat is about any more, before the commits
    /// of another one join them.
    async fn make_room_for(&self, pulls: &Pulls, folder: &WorkFolder, pull: &PullBranch) {
        let names = pulls.names(&pull.repository);
        let mut keep = HashSet::from([pull.number]);
        {
            let mut places = lock(&self.shared().places);
            places
                .fetched
                .retain(|(at, ..)| at.elapsed() < Duration::from_secs(3600));
            places
                .fetched
                .push((Instant::now(), pull.repository.clone(), pull.number));
            keep.extend(
                places
                    .fetched
                    .iter()
                    .filter(|(_, repository, _)| names.contains(repository))
                    .map(|(_, _, number)| *number),
            );
        }
        let every = WorkspaceFilter {
            include_archived: true,
            project_id: None,
        };
        // Without the list of chats nothing is known to be over.
        let (Ok(workspace), Ok(git)) = (self.workspace_snapshot(every).await, self.worktrees())
        else {
            return;
        };
        keep.extend(
            workspace
                .chats
                .iter()
                .filter_map(|chat| chat.marks.issue.as_ref())
                .filter(|issue| issue.pull && issue.source == "github")
                .filter_map(|issue| shape::github_key(&issue.key))
                .filter(|(repository, _)| names.contains(repository))
                .map(|(_, number)| number),
        );
        if let Err(error) = git.drop_pulls(&folder.path, &names, &keep).await {
            tracing::debug!(%error, "older pull requests' commits stay");
        }
    }

    /// Why a branch can't be checked out: it already is, and where.
    pub(super) async fn taken(&self, branch: &str, path: &Path) -> SessionError {
        let every = WorkspaceFilter {
            include_archived: true,
            project_id: None,
        };
        let chat = self
            .workspace_snapshot(every)
            .await
            .ok()
            .and_then(|workspace| {
                workspace
                    .chats
                    .into_iter()
                    .filter(|chat| same_folder(path, Path::new(&chat.chat.folder)))
                    .max_by_key(|chat| (!chat.archived, chat.chat.updated_at))
            });
        invalid(match chat {
            Some(chat) => format!(
                "{branch} is checked out in the folder of the chat \"{}\"{}, and Git keeps a branch in one folder at a time. Go on in that chat.",
                chat.chat
                    .title
                    .as_deref()
                    .map_or("Untitled".into(), |title| crate::pulls::line(title, 80)),
                if chat.archived {
                    ", which is archived"
                } else {
                    ""
                }
            ),
            None => format!(
                "{branch} is checked out in {}, and Git keeps a branch in one folder at a time. Switch that folder to another branch, then try again.",
                path.display()
            ),
        })
    }

    /// The issues of a message, read now, as the agent is given them. One that can't be read
    /// keeps the message from going: it would say less than it shows.
    pub(super) async fn quoted_issues(
        &self,
        folder: &Path,
        picks: &[IssuePick],
    ) -> Result<Vec<QuotedIssue>, SessionError> {
        if picks.is_empty() {
            return Ok(Vec::new());
        }
        let pulls = self.pulls()?;
        let mut threads = stream::iter(picks.iter().cloned())
            .map(|pick| {
                let pulls = Arc::clone(&pulls);
                async move {
                    pulls.thread(&pick, false).await.map_err(|problem| {
                        SessionError::OptionInvalid(format!(
                            "The message was not sent. {} To send it without {}, take that out.",
                            problem.text, pick.key
                        ))
                    })
                }
            })
            .buffered(READ_AT_ONCE);
        let mut found: Vec<QuotedIssue> = Vec::new();
        while let Some(thread) = threads.next().await {
            let thread = thread?;
            if found.iter().any(|known| known.issue == thread.issue) {
                continue;
            }
            let here = self.here(folder, &thread).await;
            let (text, _) = quote::quoted(&thread, &quote::fresh_mark(), &here);
            found.push(QuotedIssue {
                shown: quote::marker(&thread.issue),
                issue: thread.issue,
                text,
            });
        }
        Ok(found)
    }

    /// What a chat's folder has to do with a pull request.
    async fn here(&self, folder: &Path, thread: &Thread) -> Here {
        let (Some(branch), Some((repository, number))) =
            (&thread.branch, shape::github_key(&thread.issue.key))
        else {
            return Here::Nothing;
        };
        let names = |repository: &Repository| {
            self.pulls().map_or_else(
                |_| vec![repository.clone()],
                |pulls| pulls.names(repository),
            )
        };
        let home = match &branch.fork {
            Some(fork) => Repository::parse(fork),
            None => Some(repository.clone()),
        };
        let place = self.places(vec![folder.to_path_buf()]).await.remove(folder);
        // A copy of the repository its branch is in: the person's own, whether a fork or not.
        let own = place.as_ref().is_some_and(|place| {
            home.is_some_and(|home| {
                let names = names(&home);
                place
                    .repositories
                    .iter()
                    .any(|repository| names.contains(repository))
            })
        });
        if own && place.is_some_and(|place| place.on(&branch.name)) {
            return Here::OnBranch;
        }
        if branch.fork.is_none() {
            return Here::Nothing;
        }
        let kept = match self.worktrees() {
            Ok(git) => {
                git.kept_pull(folder, &names(&repository), number, &branch.head)
                    .await
            }
            Err(_) => None,
        };
        match kept {
            Some(name) => Here::Fetched(name),
            None if own => Here::Nothing,
            None => Here::Theirs,
        }
    }

    /// Writes down what a chat was started from, once its message was taken.
    pub(super) async fn began_with(&self, chat_id: &str, issue: Option<IssueRef>) {
        let Some(issue) = issue else { return };
        if let Err(error) = self.deps().store.mark_issue(chat_id, issue).await {
            tracing::warn!(%error, chat_id, "the chat's issue could not be kept");
        }
    }

    /// The projects with the repositories of their folders, and the chats with their branches.
    async fn work(&self) -> Result<Work, SessionError> {
        let workspace = self
            .workspace_snapshot(WorkspaceFilter {
                include_archived: false,
                project_id: None,
            })
            .await?;
        let mut used: HashMap<&str, Millis> = HashMap::new();
        for chat in &workspace.chats {
            let last = used.entry(&chat.project_id).or_default();
            *last = (*last).max(chat.chat.updated_at);
        }
        let mut projects: Vec<&ProjectSummary> = workspace
            .projects
            .iter()
            .filter(|project| !project.loose)
            .collect();
        projects.sort_by_key(|project| {
            Reverse(
                used.get(project.id.as_str())
                    .copied()
                    .unwrap_or(project.updated_at),
            )
        });
        projects.truncate(MOST_PROJECTS);
        // A side chat is about a chat, not at work on a branch.
        let mut chats: Vec<&WorkspaceChat> = workspace
            .chats
            .iter()
            .filter(|chat| !chat.marks.loose && chat.marks.about.is_none())
            .collect();
        chats.sort_by_key(|chat| Reverse(chat.chat.updated_at));
        chats.truncate(MOST_CHATS);
        let mut own_folders: HashSet<&str> = HashSet::new();
        let mut folders = Vec::new();
        for folder in projects.iter().flat_map(|project| &project.folders) {
            if folder.worktree_of.is_some() {
                own_folders.insert(&folder.id);
            } else if folder.folder_state == FolderState::Ok
                && let Some(path) = &folder.path
            {
                folders.push((folder, PathBuf::from(path)));
            }
        }
        let read = folders
            .iter()
            .map(|(_, path)| path.clone())
            .chain(
                chats
                    .iter()
                    .filter(|chat| chat.chat.folder_state == FolderState::Ok)
                    .map(|chat| PathBuf::from(&chat.chat.folder)),
            )
            .filter(|path| !path.as_os_str().is_empty())
            .collect();
        let places = self.places(read).await;
        let folders: Vec<WorkFolder> = folders
            .into_iter()
            .filter_map(|(folder, path)| {
                Some(WorkFolder {
                    project_id: folder.project_id.clone(),
                    folder_id: folder.id.clone(),
                    place: places.get(&path)?.clone(),
                    path,
                })
            })
            .collect();
        let projects = projects
            .iter()
            .map(|project| ProjectPlace {
                id: project.id.clone(),
                repositories: folders
                    .iter()
                    .filter(|folder| folder.project_id == project.id)
                    .flat_map(|folder| folder.place.repositories.clone())
                    .collect(),
            })
            .collect();
        let shared = self.shared();
        let chats = chats
            .into_iter()
            .map(|chat| ChatFacts {
                id: chat.chat.id.clone(),
                title: chat.chat.title.clone(),
                working: shared.live.busy(&chat.chat.id, shared.knobs.busy_settle),
                asks: chat.chat.needs_attention,
                kept: false,
                own_folder: chat
                    .folder_id
                    .as_deref()
                    .is_some_and(|id| own_folders.contains(id)),
                updated_at: chat.chat.updated_at,
                place: places.get(Path::new(&chat.chat.folder)).cloned(),
                issue: chat.marks.issue.clone(),
            })
            .collect();
        Ok(Work {
            projects,
            folders,
            chats,
        })
    }

    /// Where each folder stands, each read on a thread of its own and all within the folder
    /// check's short wait. One that does not answer in time stands where it was read last.
    async fn places(&self, mut folders: Vec<PathBuf>) -> HashMap<PathBuf, Place> {
        folders.sort();
        folders.dedup();
        let shared = Arc::clone(self.shared());
        let started: Vec<PathBuf> = {
            let mut places = lock(&shared.places);
            let Places { read, reading, .. } = &mut *places;
            read.retain(|_, (at, _)| at.elapsed() < FORGET);
            folders
                .iter()
                .filter(|folder| {
                    read.get(*folder)
                        .is_none_or(|(at, _)| at.elapsed() >= READ_AGAIN)
                        && reading.insert((*folder).clone())
                })
                .cloned()
                .collect()
        };
        let tasks: FuturesUnordered<_> = started
            .into_iter()
            .map(|folder| {
                let shared = Arc::clone(&shared);
                self.deps().rt.spawn_blocking(move || {
                    shared.slow_disk(&folder);
                    let place = places::read(&folder);
                    let mut places = lock(&shared.places);
                    places.reading.remove(&folder);
                    places.read.insert(folder, (Instant::now(), place));
                })
            })
            .collect();
        let _ = tokio::time::timeout(
            shared.knobs.folder_check_wait,
            futures::StreamExt::collect::<Vec<_>>(tasks),
        )
        .await;
        let places = lock(&shared.places);
        folders
            .into_iter()
            .filter_map(|folder| {
                let place = places.read.get(&folder)?.1.clone()?;
                Some((folder, place))
            })
            .collect()
    }

    /// Tests: what was read of folders is read again at once.
    #[cfg(test)]
    pub(super) fn forget_places(&self) {
        lock(&self.shared().places).read.clear();
    }
}
