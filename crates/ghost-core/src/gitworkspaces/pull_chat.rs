//! The worktree of a chat that starts on a pull request.
//!
//! Where its branch is in a repository this folder works with, the chat gets that branch: fetched,
//! checked out in a worktree of its own and set to push back to where it came from. A branch of
//! the same name that is here already is used as it is, only ever moved forward, and never
//! deleted. Where the branch is in somebody else's repository nothing of theirs is checked out:
//! their files may hold instructions, hooks and tools for an agent. The chat starts from the
//! branch the pull request goes to, on a new branch, and their commits are fetched beside it
//! under a name only Ghost uses, to be read.
//!
//! A number alone never says which pull request it is: a clone can have two remotes, and both
//! have a number 12. So what is fetched is kept under its repository, and it counts only when it
//! is the commit GitHub says the pull request stands at.

use std::collections::HashSet;

use ghost_protocol::git::{ManagedWorktree, WorktreeChatPlan};
use sha2::{Digest as _, Sha256};

use super::{
    create::{branch_exists, local_branches},
    git::{Git, args, registrations, resolve_commit, same_path_text, text},
    inspect::{Inspection, inspect},
    new_chat::{Reviewed, checked_branch_name, conflicts, direct_reason, generated_branch},
    start_point::{Fetch, StartPoint, remotes},
    *,
};
use crate::pulls::shape::Repository;

/// Where the commits of somebody else's pull request are kept in the person's repository. The
/// repository it was opened in is part of the name, as a hash of its one spelling: GitHub allows
/// names that Git does not (`.github`, `a..b`, `x.lock`).
pub(crate) fn pull_reference(repository: &Repository, number: u32) -> String {
    format!("{}{number}", kept_under(repository))
}

fn kept_under(repository: &Repository) -> String {
    let hash = crate::chatstore::rows::hex(&Sha256::digest(repository.key().as_bytes()));
    format!("refs/ghost/pull/{}/", &hash[..32])
}

pub(crate) struct PullChatRequest<'a> {
    pub(crate) chat_id: &'a str,
    pub(crate) folder: &'a Path,
    pub(crate) number: u32,
    /// The repository to fetch from, by every name it answers to, the one GitHub gives it now
    /// first: a folder's settings may still hold the one from before it was renamed.
    pub(crate) repository: &'a [Repository],
    /// The commit GitHub says the pull request stands at.
    pub(crate) head: &'a str,
    pub(crate) from: PullFrom<'a>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum PullFrom<'a> {
    /// Its own branch, which the chat works on.
    Branch(&'a str),
    /// The branch it goes to; its own is in somebody else's repository.
    Base(&'a str),
}

#[derive(Debug)]
pub(crate) enum PullChatPlan {
    Worktree(Box<WorktreeChatPlan>),
    /// The branch is checked out in another folder, and Git keeps one in one folder at a time.
    Taken {
        branch: String,
        path: PathBuf,
        /// That folder has every commit GitHub shows for the pull request.
        whole: bool,
    },
}

/// How a new worktree gets its branch, when that is more than a new one from the reviewed commit.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(super) struct Onto {
    /// The branch was here before, at this commit. It is moved forward to the reviewed commit and
    /// checked out, and never deleted.
    pub(super) before: Option<String>,
    /// The remote and the branch there that it follows from now on.
    pub(super) follow: Option<(String, String)>,
}

/// How many worktrees' [`Onto`] are remembered for a chat that cannot be saved after all.
const REMEMBERED: usize = 64;

fn invalid(message: impl Into<String>) -> GitError {
    GitError::Message(message.into())
}

fn exit(output: &ghost_process::HelperOutput) -> Option<i32> {
    output.exit.as_ref().and_then(|exit| exit.code)
}

impl GitWorkspaces {
    /// Reviews a worktree for a new chat on a pull request. What it needs of the pull request is
    /// fetched; nothing the person works on changes.
    pub(crate) async fn pull_chat_preview(
        &self,
        request: PullChatRequest<'_>,
    ) -> Result<PullChatPlan> {
        if request.chat_id.is_empty() || request.chat_id.len() > 128 || request.number == 0 {
            return Err(invalid("The pull request or the chat is not valid."));
        }
        let git = self.git().await?;
        if direct_reason(&git, request.folder).await?.is_some() {
            return Err(invalid(
                "This project's folder is not the top folder of a Git repository, so Ghost can't make a worktree for the pull request there. Add the repository's own folder to the project first.",
            ));
        }
        let source = inspect(&git, request.folder).await?;
        let remote = remote_of(&git, &source.root, request.repository)
            .await?
            .ok_or_else(|| {
                invalid(format!(
                    "This folder is not a copy of {}. Choose a project that has one, or add it to this folder as a Git remote.",
                    request
                        .repository
                        .first()
                        .map_or("that repository", Repository::name)
                ))
            })?;
        let branches = local_branches(&git, &source.root, "refs/heads/").await?;
        match request.from {
            PullFrom::Branch(branch) => {
                self.on_its_branch(&git, source, branches, &request, &remote, branch)
                    .await
            }
            PullFrom::Base(base) => {
                self.beside_it(&git, source, branches, &request, &remote, base)
                    .await
            }
        }
    }

    async fn on_its_branch(
        &self,
        git: &Git,
        source: Inspection,
        branches: Vec<String>,
        request: &PullChatRequest<'_>,
        remote: &str,
        branch: &str,
    ) -> Result<PullChatPlan> {
        let root = source.root.clone();
        checked_branch_name(git, &root, branch).await.map_err(|_| {
            invalid(
                "Ghost can't check out this pull request's branch: its name holds more than letters, numbers, hyphens, underscores, dots and slashes. Check it out yourself, then start the chat in that folder.",
            )
        })?;
        let reference = format!("refs/heads/{branch}");
        if let Some(entry) = registrations(git, &root)
            .await?
            .into_iter()
            .find(|entry| entry.branch.as_deref() == Some(reference.as_str()))
        {
            let here = resolve_commit(git, &root, &reference).await?;
            return Ok(PullChatPlan::Taken {
                whole: holds(git, &root, &here, request.head).await?,
                branch: branch.into(),
                path: crate::fsutil::plain_path(Path::new(&entry.path)),
            });
        }
        let here = branches.iter().any(|name| name == branch);
        let others = branches
            .iter()
            .filter(|name| name.as_str() != branch)
            .map(|name| name.to_ascii_lowercase())
            .collect::<HashSet<_>>();
        if conflicts(branch, &others) {
            return Err(invalid(format!(
                "This repository already has a branch whose name overlaps {branch}, and Git can't keep both. Rename that one first."
            )));
        }
        let shown = format!("{remote}/{branch}");
        let tracking = format!("refs/remotes/{remote}/{branch}");
        let outcome = self
            .fetch_what_github_says(
                git,
                &source,
                remote,
                (&reference, &tracking),
                request.number,
                request.head,
            )
            .await?;
        let late = match &outcome {
            Fetch::Fetched => None,
            Fetch::Missing => {
                return Err(invalid(format!(
                    "{shown} is no longer there: the pull request's branch was deleted."
                )));
            }
            Fetch::Failed => Some(format!(
                "Git could not fetch {shown}. If it needs a sign-in, run git fetch {remote} in a terminal once so Git keeps it, then try again."
            )),
            Fetch::Refused(reason) => Some(reason.clone()),
        };
        let there = resolve_commit(git, &root, &tracking).await.ok();
        let local = match here {
            true => Some(resolve_commit(git, &root, &reference).await?),
            false => None,
        };
        let mut start = StartPoint {
            branch: branch.into(),
            reference: tracking.clone(),
            commit: String::new(),
            remote: Some(remote.into()),
            remote_branch: Some(shown.clone()),
            note: None,
            warnings: Vec::new(),
        };
        match (&there, &local) {
            (None, None) => {
                return Err(invalid(late.unwrap_or_else(|| {
                    format!("Git fetched {shown} but it has no commit to start from.")
                })));
            }
            (Some(there), None) => start.commit = there.clone(),
            (None, Some(local)) => {
                start.commit = local.clone();
                start.reference = reference;
                start.remote_branch = None;
            }
            (Some(there), Some(local)) => {
                let extra = count(git, &root, there, local).await?;
                let missing = count(git, &root, local, there).await?;
                if extra == 0 {
                    // Level or behind: everything here is there too, so moving forward loses nothing.
                    start.commit = there.clone();
                    if missing > 0 {
                        start.warnings.push(format!(
                            "Your local {branch} is {} behind {shown} and is brought up to it.",
                            commits(missing)
                        ));
                    }
                } else {
                    start.commit = local.clone();
                    start.reference = reference;
                    start.remote_branch = None;
                    if missing == 0 {
                        start.warnings.push(format!(
                            "Your local {branch} has {} that {shown} does not, so the chat starts from it.",
                            commits(extra)
                        ));
                    } else {
                        start.note = Some(format!(
                            "Your local {branch} and {shown} have both moved on. The chat starts from your local {branch}, which lacks {} from {shown}.",
                            commits(missing)
                        ));
                    }
                }
            }
        }
        if let Some(reason) = late {
            start.note = Some(format!(
                "{reason} The chat starts from what was fetched earlier, which may miss recent changes."
            ));
        }
        let follow = match local.is_some() && follows(git, &root, branch).await? {
            true => None,
            false => Some((remote.to_owned(), branch.to_owned())),
        };
        let (id, path) = self.allocate_path(&root)?;
        let warnings = start.warnings.clone();
        self.keep_review(Reviewed {
            chat_id: request.chat_id,
            id,
            path,
            source,
            label: format!("Worktree on {branch}"),
            branch: branch.into(),
            branch_generated: false,
            start,
            fetched: true,
            transfer: None,
            local_branches: Vec::new(),
            warnings,
            onto: Onto {
                before: local,
                follow,
            },
        })
        .map(|plan| PullChatPlan::Worktree(Box::new(plan)))
    }

    async fn beside_it(
        &self,
        git: &Git,
        source: Inspection,
        branches: Vec<String>,
        request: &PullChatRequest<'_>,
        remote: &str,
        base: &str,
    ) -> Result<PullChatPlan> {
        let root = source.root.clone();
        let number = request.number;
        checked_branch_name(git, &root, base).await.map_err(|_| {
            invalid("Ghost can't use the name of the branch this pull request goes to.")
        })?;
        let kept = pull_reference(name_now(request.repository)?, number);
        let theirs = format!("refs/pull/{number}/head");
        match self
            .fetch_what_github_says(git, &source, remote, (&theirs, &kept), number, request.head)
            .await?
        {
            Fetch::Fetched => {}
            Fetch::Missing => {
                return Err(invalid(format!(
                    "GitHub no longer has the commits of pull request {number}."
                )));
            }
            Fetch::Failed => {
                return Err(invalid(format!(
                    "Git could not fetch pull request {number} from {remote}. If it needs a sign-in, run git fetch {remote} in a terminal once so Git keeps it, then try again."
                )));
            }
            Fetch::Refused(reason) => return Err(invalid(reason)),
        }
        let shown = format!("{remote}/{base}");
        let late = match self.fetch_branch(git, &source, remote, base).await {
            Fetch::Fetched => None,
            Fetch::Missing => Some(format!("{shown} is no longer there.")),
            Fetch::Failed => Some(format!("Could not fetch the latest {shown}.")),
            Fetch::Refused(reason) => Some(reason),
        };
        let tracking = format!("refs/remotes/{remote}/{base}");
        let commit = resolve_commit(git, &root, &tracking).await.map_err(|_| {
            invalid(late.clone().unwrap_or_else(|| {
                format!("Git fetched {shown} but it has no commit to start from.")
            }))
        })?;
        let existing = branches
            .iter()
            .map(|name| name.to_ascii_lowercase())
            .collect::<HashSet<_>>();
        let branch = generated_branch(&format!("review-{number}"), &existing)?;
        let (id, path) = self.allocate_path(&root)?;
        self.keep_review(Reviewed {
            chat_id: request.chat_id,
            id,
            path,
            source,
            label: format!("Worktree from {shown} on {branch}"),
            branch,
            branch_generated: true,
            start: StartPoint {
                branch: base.into(),
                reference: tracking,
                commit,
                remote: Some(remote.into()),
                remote_branch: Some(shown),
                note: late.map(|reason| {
                    format!("{reason} The chat starts from what was fetched earlier, which may miss recent changes.")
                }),
                warnings: Vec::new(),
            },
            fetched: true,
            transfer: None,
            local_branches: Vec::new(),
            warnings: vec![format!(
                "This pull request comes from somebody else's copy of the repository. Its commits are fetched to read as {kept}; none of its files are checked out, and the chat can't push to its branch."
            )],
            onto: Onto::default(),
        })
        .map(|plan| PullChatPlan::Worktree(Box::new(plan)))
    }

    /// Fetches one name of `remote`'s into one here, and makes sure that what came is what GitHub
    /// speaks of: the commit the pull request stands at, or one that was put on top of it since.
    /// An address can lead to another repository than it did, and that one has a number 12 and a
    /// `main` too.
    async fn fetch_what_github_says(
        &self,
        git: &Git,
        source: &Inspection,
        remote: &str,
        (there, here): (&str, &str),
        number: u32,
        head: &str,
    ) -> Result<Fetch> {
        let refspec = format!("+{there}:{here}");
        for again in [false, true] {
            let outcome = self.fetch_once(git, source, remote, &refspec, again).await;
            if !matches!(outcome, Fetch::Fetched) {
                return Ok(outcome);
            }
            // What was fetched a moment ago can be older than what GitHub said since, so it is
            // fetched once more before this is a refusal.
            if let Ok(came) = resolve_commit(git, &source.root, here).await
                && holds(git, &source.root, &came, head).await?
            {
                return Ok(outcome);
            }
        }
        Err(invalid(format!(
            "What {remote} has is not what GitHub shows for pull request {number}. If it changed just now, try again in a minute. Otherwise the address of {remote} in this folder leads to another repository."
        )))
    }

    /// The name under which the commits of somebody else's pull request are in `folder`'s
    /// repository, where they were fetched for a chat: `names` are the repository's, and `head` is
    /// the commit GitHub says it stands at. When it has moved on since, they are fetched again.
    pub(crate) async fn kept_pull(
        &self,
        folder: &Path,
        names: &[Repository],
        number: u32,
        head: &str,
    ) -> Option<String> {
        let git = self.git().await.ok()?;
        let mut fetched = false;
        for name in names {
            let reference = pull_reference(name, number);
            if let Ok(commit) = resolve_commit(&git, folder, &reference).await {
                if commit == head {
                    return Some(reference);
                }
                fetched = true;
            }
        }
        if !fetched {
            return None;
        }
        let source = inspect(&git, folder).await.ok()?;
        let remote = remote_of(&git, &source.root, names).await.ok()??;
        let reference = pull_reference(name_now(names).ok()?, number);
        let theirs = format!("refs/pull/{number}/head");
        let outcome = self
            .fetch_what_github_says(&git, &source, &remote, (&theirs, &reference), number, head)
            .await;
        matches!(outcome, Ok(Fetch::Fetched)).then_some(reference)
    }

    /// Takes away the commits of one repository's pull requests that no chat is about any more.
    /// `names` are all that repository's; what belongs to another stays.
    pub(crate) async fn drop_pulls(
        &self,
        folder: &Path,
        names: &[Repository],
        keep: &HashSet<u32>,
    ) -> Result<()> {
        let git = self.git().await?;
        for under in names.iter().map(kept_under) {
            let output = git
                .run(
                    folder,
                    args(&["for-each-ref", "--format=%(refname)", &under]),
                    1024 * 1024,
                )
                .await?;
            for reference in String::from_utf8_lossy(&output).lines() {
                let over = reference
                    .strip_prefix(&under)
                    .and_then(|number| number.parse::<u32>().ok())
                    .is_some_and(|number| !keep.contains(&number));
                if over {
                    git.run(folder, args(&["update-ref", "-d", reference]), 4096)
                        .await?;
                }
            }
        }
        Ok(())
    }

    /// Adds the worktree Git keeps for `record`: on a new branch from the reviewed commit, or on
    /// one that was here before.
    pub(super) async fn check_out(
        &self,
        git: &Git,
        root: &Path,
        record: &ManagedWorktree,
        onto: &Onto,
    ) -> Result<()> {
        if let Some(before) = &onto.before
            && *before != record.base_commit
        {
            // The review saw that the reviewed commit holds everything this one does. Naming the
            // old commit makes Git refuse when the branch moved since.
            git.run(
                root,
                args(&[
                    "update-ref",
                    "-m",
                    "Ghost: brought up to its pull request",
                    &format!("refs/heads/{}", record.branch),
                    &record.base_commit,
                    before,
                ]),
                4096,
            )
            .await?;
        }
        let mut command = args(&["worktree", "add", "--lock", "--reason"]);
        command.push(format!("auracode {}", record.id).into());
        if onto.before.is_none() {
            command.push("-b".into());
            command.push(record.branch.clone().into());
        }
        command.push("--".into());
        command.push(record.path.clone().into());
        command.push(match onto.before {
            Some(_) => record.branch.clone().into(),
            None => record.base_commit.clone().into(),
        });
        git.run(root, command, 64 * 1024).await.map(|_| ())
    }

    /// Says where the branch pushes to and pulls from, so a push goes back to the pull request.
    pub(super) async fn follow(
        &self,
        git: &Git,
        root: &Path,
        branch: &str,
        onto: &Onto,
    ) -> Result<()> {
        let Some((remote, there)) = &onto.follow else {
            return Ok(());
        };
        for (key, value) in [
            ("remote", remote.clone()),
            ("merge", format!("refs/heads/{there}")),
        ] {
            git.run(
                root,
                args(&[
                    "config",
                    "--local",
                    &format!("branch.{branch}.{key}"),
                    &value,
                ]),
                4096,
            )
            .await?;
        }
        Ok(())
    }

    pub(super) fn remember_onto(&self, id: &str, onto: &Onto) {
        if *onto == Onto::default() {
            return;
        }
        let mut known = self
            .onto
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if known.len() >= REMEMBERED {
            known.remove(0);
        }
        known.push((id.to_owned(), onto.clone()));
    }

    fn onto_of(&self, id: &str) -> Onto {
        self.onto
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .iter()
            .find(|(known, _)| known == id)
            .map(|(_, onto)| onto.clone())
            .unwrap_or_default()
    }

    /// The branch of a worktree that is taken back: a new one is deleted, one that was here before
    /// is put back to where it was. Either only while it stands where this operation put it.
    pub(super) async fn put_branch_back(
        &self,
        git: &Git,
        root: &Path,
        record: &ManagedWorktree,
    ) -> Result<()> {
        let onto = self.onto_of(&record.id);
        let reference = format!("refs/heads/{}", record.branch);
        match &onto.before {
            None if branch_exists(git, root, &record.branch).await? => {
                git.run(
                    root,
                    args(&["update-ref", "-d", &reference, &record.base_commit]),
                    4096,
                )
                .await
                .map_err(|_| {
                    invalid("The new branch has commits or moved. It was kept for review.")
                })?;
            }
            None => {}
            // Anywhere else it is where the person, or a Git that refused to move it, left it.
            Some(before) => {
                let now = resolve_commit(git, root, &reference).await?;
                if now == record.base_commit && now != *before {
                    git.run(
                        root,
                        args(&["update-ref", &reference, before, &record.base_commit]),
                        4096,
                    )
                    .await
                    .map_err(|_| invalid("The branch moved. It was kept as it is."))?;
                }
            }
        }
        if onto.follow.is_some() {
            for key in ["remote", "merge"] {
                // Nothing depends on these two lines once the branch is as it was.
                let _ = git
                    .output(
                        root,
                        args(&[
                            "config",
                            "--local",
                            "--unset",
                            &format!("branch.{}.{key}", record.branch),
                        ]),
                        4096,
                    )
                    .await;
            }
        }
        Ok(())
    }
}

fn commits(count: u64) -> String {
    format!("{count} {}", if count == 1 { "commit" } else { "commits" })
}

/// What GitHub calls the repository now.
fn name_now(names: &[Repository]) -> Result<&Repository> {
    names
        .first()
        .ok_or_else(|| invalid("The pull request's repository has no name."))
}

/// Whether `commit` is `head` or stands on top of it. A `head` that is not here is neither.
async fn holds(git: &Git, root: &Path, commit: &str, head: &str) -> Result<bool> {
    if commit == head {
        return Ok(true);
    }
    let output = git
        .output(
            root,
            args(&["merge-base", "--is-ancestor", head, commit]),
            4096,
        )
        .await?;
    Ok(exit(&output) == Some(0))
}

/// How many commits `to` has that `from` lacks.
async fn count(git: &Git, root: &Path, from: &str, to: &str) -> Result<u64> {
    let output = git
        .run(
            root,
            args(&["rev-list", "--count", &format!("{from}..{to}"), "--"]),
            256,
        )
        .await?;
    text(&output)?
        .trim()
        .parse()
        .map_err(|_| invalid("Git returned an unsupported commit count."))
}

/// Whether a local branch follows one on a remote already.
async fn follows(git: &Git, root: &Path, branch: &str) -> Result<bool> {
    let output = git
        .output(
            root,
            args(&["config", "--get", &format!("branch.{branch}.remote")]),
            4096,
        )
        .await?;
    Ok(exit(&output) == Some(0)
        && text(&output.stdout)
            .ok()
            .is_some_and(|remote| !remote.is_empty() && remote != "."))
}

/// The remote whose address is one of `wanted`, as the settings write it or as Git reads it
/// after its own replacements. `origin` comes first when several are.
async fn remote_of(git: &Git, root: &Path, wanted: &[Repository]) -> Result<Option<String>> {
    let mut names = remotes(git, root).await?;
    names.sort_by_key(|name| name != "origin");
    for name in names {
        for command in [
            args(&["config", "--get-all", &format!("remote.{name}.url")]),
            args(&["remote", "get-url", "--all", &name]),
        ] {
            let output = git.output(root, command, 8192).await?;
            // The first is the one Git fetches from.
            let address = text(&output.stdout)
                .ok()
                .filter(|_| exit(&output) == Some(0))
                .and_then(|text| text.lines().next().map(str::to_owned));
            if address
                .and_then(|address| Repository::from_remote(&address))
                .is_some_and(|found| wanted.contains(&found))
            {
                return Ok(Some(name));
            }
        }
    }
    Ok(None)
}

/// Whether two paths name the same folder, however Git and the records write them.
pub(crate) fn same_folder(left: &Path, right: &Path) -> bool {
    same_path_text(&left.to_string_lossy(), right)
}
