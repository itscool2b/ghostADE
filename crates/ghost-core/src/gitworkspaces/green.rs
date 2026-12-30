//! The branch of a pull request a chat keeps working on until it is green
//! (`session/until_green.rs`): where the chat's folder stands against it, and the one push Ghost
//! makes while nobody looks.
//!
//! What that push may do is decided here, whatever the agent did meanwhile. It goes from the branch
//! that was checked out when the switch was set, to the pull request's own branch in the pull
//! request's own repository, and only forward from the commit Ghost saw there last: never forced,
//! never another branch. And it does not take along what a person should look at first: a new file
//! that looks like a secret, or a change to what runs on GitHub, unless the pull request had them
//! already.

#[cfg(test)]
#[path = "green_tests.rs"]
mod tests;

use std::path::{Path, PathBuf};

use ghost_protocol::git::CommitInput;

use super::{
    GitWorkspaces, Result,
    commit::{Forward, REMOTE_PROGRAMS, exit, push_forward, push_urls, ready},
    commit::{refuse_repository_programs, remote_pins},
    git::{Git, args, text},
    github::GitHub,
    inspect::{Inspection, inspect},
    publish::{GithubCli, remote_head, validate_branch},
    start_point::{Fetch, fetch, remotes},
};

/// The branch a chat may push to, as it was when the switch was set, and how far Ghost knows it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Target {
    /// `owner/name` of the repository the branch is in.
    pub(crate) repository: String,
    /// Its name there.
    pub(crate) branch: String,
    /// The branch checked out in the chat's folder, which holds its commits.
    pub(crate) local: String,
    /// The commit the branch was at when Ghost last saw it.
    pub(crate) head: String,
}

/// Where a chat's folder stands.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Stand {
    /// `None`: no branch is checked out.
    pub(crate) branch: Option<String>,
    pub(crate) head: Option<String>,
    /// No file is changed or new.
    pub(crate) clean: bool,
    /// Something is half done there: a merge, a rebase.
    pub(crate) blocked: Option<String>,
}

/// Commits ready to go to the pull request's branch.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Fix {
    root: PathBuf,
    common: PathBuf,
    remote: String,
    target: String,
    from: String,
    pub(crate) head: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Ready {
    /// The folder has no commit that the pull request does not have.
    Nothing,
    /// The branch on GitHub is where the folder is: the agent pushed it itself.
    There(String),
    Push(Fix),
}

/// Why Ghost does not push.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum NotPushed {
    /// The folder has another branch checked out now, or none.
    Elsewhere(Option<String>),
    /// Somebody else pushed to the pull request's branch.
    Moved,
    /// The branch is not on GitHub any more.
    Gone,
    /// The folder's branch no longer holds the commits the pull request has: only a forced push
    /// could replace them.
    Rewritten,
    /// No remote of this folder leads to the pull request's repository.
    NoRemote,
    /// A new file that looks like a secret.
    Private(String),
    /// A change to what runs on GitHub.
    Runs(String),
    /// Git or GitHub refused, in a sentence.
    Refused(String),
}

/// Folders whose files decide what runs when a branch is pushed, with the repository's secrets.
const RUNS: [&str; 4] = [
    ".github/workflows/",
    ".github/actions/",
    ".circleci/",
    ".buildkite/",
];

/// The first of `changes` (how Git names the change, and the file) that a person should look at
/// before it goes anywhere, unless the pull request changes that file already.
fn kept_back(changes: &[(char, String)], known: &[String]) -> Option<NotPushed> {
    changes
        .iter()
        .filter(|(_, path)| !known.contains(path))
        .find_map(|(change, path)| {
            if *change == 'A' && crate::session::restricted(Path::new(path)) {
                return Some(NotPushed::Private(path.clone()));
            }
            RUNS.iter()
                .any(|folder| path.starts_with(folder))
                .then(|| NotPushed::Runs(path.clone()))
        })
}

fn refused(error: impl std::fmt::Display) -> NotPushed {
    NotPushed::Refused(error.to_string())
}

impl GitWorkspaces {
    /// GitHub as the person is signed in to it here; `None` without GitHub CLI.
    pub(crate) async fn github(&self) -> Option<std::sync::Arc<dyn GitHub>> {
        #[cfg(test)]
        if let Some(github) = self
            .github
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone()
        {
            return Some(github);
        }
        GithubCli::new(self)
            .await
            .ok()
            .map(|cli| std::sync::Arc::new(cli) as std::sync::Arc<dyn GitHub>)
    }

    /// Tests: `github` answers for GitHub.
    #[cfg(test)]
    pub(crate) fn set_github(&self, github: std::sync::Arc<dyn GitHub>) {
        *self
            .github
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = Some(github);
    }

    pub(crate) async fn stand(&self, folder: &Path) -> Result<Stand> {
        let source = inspect(&self.git().await?, folder).await?;
        Ok(Stand {
            blocked: match &source.view.branch {
                Some(_) => ready(&source).err().map(|error| error.to_string()),
                None => None,
            },
            clean: source.view.files.is_empty(),
            branch: source.view.branch,
            head: source.view.head,
        })
    }

    /// Whether `newer` has `older` among the commits before it (or is it), as far as this folder's
    /// repository knows both.
    pub(crate) async fn descends(&self, folder: &Path, newer: &str, older: &str) -> bool {
        match self.git().await {
            Ok(git) => descends(&git, folder, newer, older).await,
            Err(_) => false,
        }
    }

    /// Gets the latest commits of the pull request's base, for the agent to merge. Answers the name
    /// they have here (`origin/main`), `None` when they could not be fetched.
    pub(crate) async fn fetch_base(
        &self,
        github: &dyn GitHub,
        folder: &Path,
        repository: &str,
        base: &str,
    ) -> Option<String> {
        validate_branch(base).ok()?;
        let git = self.git().await.ok()?;
        let source = inspect(&git, folder).await.ok()?;
        let _repository = self.hold_common(&source.common).await;
        let mut found = None;
        for remote in remotes(&git, &source.root).await.ok()? {
            let urls = git
                .output(
                    &source.root,
                    args(&["remote", "get-url", "--all", &remote]),
                    8192,
                )
                .await
                .ok()?;
            let leads = text(&urls.stdout)
                .ok()?
                .lines()
                .next()
                .and_then(|url| github.repository_of(url));
            if leads.is_some_and(|leads| leads.eq_ignore_ascii_case(repository)) {
                found = Some(remote);
                break;
            }
        }
        let remote = found?;
        matches!(fetch(&git, &source, &remote, base).await, Fetch::Fetched)
            .then(|| format!("{remote}/{base}"))
    }

    /// Commits every changed file of the folder, for an agent that may not commit where it runs.
    /// `false`: nothing is changed. Hooks do not run, as in every commit of Ghost's.
    pub(crate) async fn commit_left(
        &self,
        folder: &Path,
        local: &str,
        message: &str,
        known: &[String],
    ) -> std::result::Result<bool, NotPushed> {
        let source = inspect(&self.git().await.map_err(refused)?, folder)
            .await
            .map_err(refused)?;
        if source.view.branch.as_deref() != Some(local) {
            return Err(NotPushed::Elsewhere(source.view.branch));
        }
        if source.view.files.is_empty() {
            return Ok(false);
        }
        let changes: Vec<(char, String)> = source
            .view
            .files
            .iter()
            .map(|file| {
                let new = file.index == "?" || file.index == "A" || file.original_path.is_some();
                (if new { 'A' } else { 'M' }, file.path.clone())
            })
            .collect();
        if let Some(kept) = kept_back(&changes, known) {
            return Err(kept);
        }
        let review = self
            .commit_preview(
                folder,
                CommitInput {
                    message: message.into(),
                    paths: changes.into_iter().map(|(_, path)| path).collect(),
                },
            )
            .await
            .map_err(refused)?;
        self.commit_apply(folder, &review.token)
            .await
            .map_err(refused)?;
        Ok(true)
    }

    /// Looks whether the folder's commits may go to the pull request's branch, and nowhere else.
    /// `known` are the files the pull request changes already.
    pub(crate) async fn ready_to_push(
        &self,
        github: &dyn GitHub,
        folder: &Path,
        target: &Target,
        known: &[String],
    ) -> std::result::Result<Ready, NotPushed> {
        let git = self.git().await.map_err(refused)?;
        let source = inspect(&git, folder).await.map_err(refused)?;
        if source.view.branch.as_deref() != Some(target.local.as_str()) {
            return Err(NotPushed::Elsewhere(source.view.branch));
        }
        ready(&source).map_err(refused)?;
        let head = source.view.head.clone().ok_or(NotPushed::Gone)?;
        validate_branch(&target.branch)
            .map_err(|_| refused("The pull request's branch has a name Ghost does not push to."))?;
        // Before Git reaches a remote, which runs any program the settings name.
        refuse_repository_programs(&git, &source.root, REMOTE_PROGRAMS, "push")
            .await
            .map_err(refused)?;
        let remote = push_remote(&git, &source, github, &target.repository, &target.local)
            .await
            .map_err(refused)?
            .ok_or(NotPushed::NoRemote)?;
        let pins = remote_pins(&git, &source.root, Some(&remote))
            .await
            .map_err(refused)?;
        let there = remote_head(&git, &source.root, &remote, &target.branch, &pins)
            .await
            .map_err(|_| {
                refused(format!(
                    "Git could not reach {remote}. If it needs a sign-in, run git fetch {remote} in a terminal once so Git keeps it."
                ))
            })?
            .ok_or(NotPushed::Gone)?;
        if there == head {
            return Ok(if there == target.head {
                Ready::Nothing
            } else {
                Ready::There(there)
            });
        }
        if there != target.head {
            return Err(NotPushed::Moved);
        }
        if !descends(&git, &source.root, &head, &there).await {
            return Err(NotPushed::Rewritten);
        }
        let changes = changes(&git, &source.root, &there, &head)
            .await
            .map_err(refused)?;
        if let Some(kept) = kept_back(&changes, known) {
            return Err(kept);
        }
        Ok(Ready::Push(Fix {
            root: source.root,
            common: source.common,
            remote,
            target: target.branch.clone(),
            from: there,
            head,
        }))
    }

    /// Pushes what [`Self::ready_to_push`] found ready: one commit, one branch, forward only.
    pub(crate) async fn push_fix(&self, fix: Fix) -> std::result::Result<(), NotPushed> {
        let _repository = self.hold_common(&fix.common).await;
        let git = self.git().await.map_err(refused)?;
        push_forward(
            &git,
            Forward {
                root: &fix.root,
                remote: &fix.remote,
                target: &fix.target,
                head: &fix.head,
                from: Some(&fix.from),
            },
        )
        .await
        .map_err(refused)
    }
}

/// Whether `newer` descends from `older`. Git says so by its exit code; it fails for a commit it
/// does not have.
async fn descends(git: &Git, root: &Path, newer: &str, older: &str) -> bool {
    git.output(
        root,
        args(&["merge-base", "--is-ancestor", older, newer]),
        256,
    )
    .await
    .is_ok_and(|output| exit(&output) == Some(0))
}

/// The files that differ between two commits, each with how: `A` new, `D` gone, else changed.
async fn changes(git: &Git, root: &Path, from: &str, to: &str) -> Result<Vec<(char, String)>> {
    let bytes = git
        .run(
            root,
            args(&[
                "diff",
                "--name-status",
                "-z",
                "--no-renames",
                "--no-ext-diff",
                "--no-textconv",
                from,
                to,
                "--",
            ]),
            4 * 1024 * 1024,
        )
        .await?;
    let listed = String::from_utf8_lossy(&bytes);
    let mut fields = listed.split('\0');
    let mut changes = Vec::new();
    while let (Some(how), Some(path)) = (fields.next(), fields.next()) {
        changes.push((how.chars().next().unwrap_or('M'), path.to_owned()));
    }
    Ok(changes)
}

/// The remote that pushes to `repository` and nowhere else: the one the branch is set up with, then
/// `origin`, then any other.
async fn push_remote(
    git: &Git,
    source: &Inspection,
    github: &dyn GitHub,
    repository: &str,
    local: &str,
) -> Result<Option<String>> {
    let own = git
        .output(
            &source.root,
            args(&["config", "--get", &format!("branch.{local}.remote")]),
            4096,
        )
        .await?;
    let own = text(&own.stdout).unwrap_or_default();
    let mut names = remotes(git, &source.root).await?;
    names.sort_by_key(|name| (*name != own, name != "origin"));
    for name in names {
        // One without an address, or reached through a program of its own, is not it.
        let Ok(urls) = push_urls(git, &source.root, &name).await else {
            continue;
        };
        if urls.iter().all(|url| {
            github
                .repository_of(url)
                .is_some_and(|leads| leads.eq_ignore_ascii_case(repository))
        }) {
            return Ok(Some(name));
        }
    }
    Ok(None)
}
